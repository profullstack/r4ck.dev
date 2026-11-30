import { config } from '@r4ck/config';

/**
 * Vast.ai on the house account. Only the calls rentals need, and only ever on
 * instance ids r4ck created (the same account runs other machines).
 *
 * API facts (checked 2026-11): offers = POST /api/v0/bundles/, create =
 * PUT /api/v0/asks/{offer}/ answering `new_contract`, one instance =
 * GET /api/v0/instances/{id}/ -> { instances: {...} }, destroy =
 * DELETE /api/v0/instances/{id}/, account = GET /api/v0/users/current/.
 * gpu_ram and cpu_ram are MB in REST. A stopped instance still bills disk, so
 * a rental that ends is destroyed, never stopped.
 */
const BASE = 'https://console.vast.ai';

/** Images a rental may run. A house account must not run arbitrary images. */
export const IMAGES = Object.freeze({
  pytorch: 'pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime',
  cuda: 'nvidia/cuda:12.4.1-runtime-ubuntu22.04',
  'cuda-devel': 'nvidia/cuda:12.4.1-cudnn-devel-ubuntu22.04',
  vllm: 'vllm/vllm-openai:v0.6.4',
  ollama: 'ollama/ollama:0.5.4',
});
export const DEFAULT_IMAGE = 'pytorch';

const SSH_KEY_RE =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/]+={0,3}( [A-Za-z0-9@._+-]{1,64})?$/;
export const validSshKey = (k) =>
  typeof k === 'string' && k.length < 2000 && SSH_KEY_RE.test(k.trim());

export class VastError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export function createVast({ key = config.rentals.vastKey, fetch: f = globalThis.fetch } = {}) {
  const call = async (method, path, body) => {
    if (!key) throw new VastError('GPU rentals are not configured (no provider key)', 503);
    const res = await f(`${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (res.status === 404) return null;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    // Never echo headers or the URL: the key rides in them.
    if (!res.ok)
      throw new VastError(
        `vast ${method} -> ${res.status}: ${String(json?.msg ?? json?.error ?? text).slice(0, 200)}`,
      );
    return json;
  };

  return {
    /** Available credit on the house account: credit less anything owed. */
    async funds() {
      const v = await call('GET', '/api/v0/users/current/');
      const credit = Number(v?.credit);
      if (!Number.isFinite(credit)) throw new VastError('vast account has no credit field');
      const balance = Number(v?.balance);
      return credit + (Number.isFinite(balance) ? Math.min(balance, 0) : 0);
    },

    /** Rentable on-demand offers, cheapest first, all-in $/h at or under the cap. */
    async offers({ gpu, numGpus = 1, minGpuRamGb = 0, maxUsdPerHour, diskGb = 40, limit = 20 }) {
      const q = {
        verified: { eq: true },
        external: { eq: false },
        rentable: { eq: true },
        rented: { eq: false },
        num_gpus: { eq: numGpus },
        reliability2: { gte: 0.97 },
        dph_total: { lte: maxUsdPerHour },
        order: [['dph_total', 'asc']],
        type: 'on-demand',
        allocated_storage: diskGb,
        limit: Math.min(Math.max(1, limit), 64),
      };
      if (gpu) q.gpu_name = { in: Array.isArray(gpu) ? gpu : [gpu] };
      if (minGpuRamGb > 0) q.gpu_ram = { gte: minGpuRamGb * 1000 };
      const v = await call('POST', '/api/v0/bundles/', q);
      return offerRows(v, maxUsdPerHour);
    },

    async create(offerId, { image, diskGb, label, onstart }) {
      const v = await call('PUT', `/api/v0/asks/${encodeURIComponent(offerId)}/`, {
        client_id: 'me',
        image,
        disk: diskGb,
        label,
        onstart,
        runtype: 'ssh_direc ssh_proxy',
        cancel_unavail: true,
      });
      const id = v?.new_contract;
      if (id === undefined || id === null)
        throw new VastError(`vast create gave no instance id: ${JSON.stringify(v).slice(0, 200)}`);
      return String(id);
    },

    async status(instanceId) {
      const v = await call('GET', `/api/v0/instances/${encodeURIComponent(instanceId)}/`);
      return instanceState(v);
    },

    async destroy(instanceId) {
      await call('DELETE', `/api/v0/instances/${encodeURIComponent(instanceId)}/`, {});
    },
  };
}

/** Offers within the cap, cheapest first, in our shape. */
export function offerRows(v, cap) {
  return (v?.offers ?? [])
    .map((o) => ({
      offer_id: String(o.id),
      gpu_name: String(o.gpu_name ?? '?'),
      num_gpus: Number(o.num_gpus ?? 1),
      gpu_ram_gb: o.gpu_ram ? Math.round(Number(o.gpu_ram) / 100) / 10 : null,
      cpu_ram_gb: o.cpu_ram ? Math.round(Number(o.cpu_ram) / 100) / 10 : null,
      cpu_cores: o.cpu_cores_effective ?? o.cpu_cores ?? null,
      location: o.geolocation ?? null,
      reliability: o.reliability2 ?? null,
      inet_down_mbps: o.inet_down ?? null,
      cost_usd_per_hour: Number(o.dph_total),
    }))
    .filter(
      (o) =>
        o.offer_id &&
        Number.isFinite(o.cost_usd_per_hour) &&
        o.cost_usd_per_hour > 0 &&
        o.cost_usd_per_hour <= cap,
    )
    .sort((a, b) => a.cost_usd_per_hour - b.cost_usd_per_hour);
}

/** running | starting | stopped | gone, plus how to reach it. */
export function instanceState(v) {
  const i =
    v && typeof v === 'object'
      ? v.instances && typeof v.instances === 'object'
        ? v.instances
        : v
      : null;
  if (!i || !Object.keys(i).length) return { state: 'gone' };
  const actual = String(i.actual_status ?? '').toLowerCase();
  const intended = String(i.intended_status ?? '').toLowerCase();
  let state = 'starting';
  if (actual === 'running' && intended !== 'stopped') state = 'running';
  else if (['exited', 'offline', 'stopped'].includes(actual) && intended !== 'running')
    state = 'stopped';
  else if (['exited', 'unknown', 'offline'].includes(actual)) state = 'failed';
  return {
    state,
    detail:
      `${actual || '?'}/${intended || '?'} ${String(i.status_msg ?? '').slice(0, 120)}`.trim(),
    ssh_host: i.ssh_host ?? null,
    ssh_port: i.ssh_port ? Number(i.ssh_port) : null,
    public_ip: i.public_ipaddr ? String(i.public_ipaddr).trim() : null,
    cost_usd_per_hour: Number.isFinite(Number(i.dph_total)) ? Number(i.dph_total) : null,
  };
}

/** The boot script: only the account's validated SSH key is added. */
export function onstartFor(sshKey) {
  if (!validSshKey(sshKey)) throw new VastError('ssh_key must be one OpenSSH public key line', 400);
  return `#!/bin/sh\nmkdir -p /root/.ssh && chmod 700 /root/.ssh\nprintf '%s\\n' '${sshKey.trim()}' >> /root/.ssh/authorized_keys\nchmod 600 /root/.ssh/authorized_keys\n`;
}

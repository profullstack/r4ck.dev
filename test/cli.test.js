import { describe, expect, test } from 'bun:test';
import { COMMANDS, makeClient, parseArgs, queryFrom, run, table } from '@profullstack/r4ck';

describe('cli parsing', () => {
  test('flags and positionals', () => {
    const { flags, positional } = parseArgs([
      'search',
      'h100',
      'gpu',
      '--min-ram',
      '64',
      '--json',
      '--kind=gpu,vps',
      '--no-gpu',
    ]);
    expect(positional).toEqual(['search', 'h100', 'gpu']);
    expect(flags).toEqual({ minRam: '64', json: true, kind: 'gpu,vps', gpu: false });
  });
  test('flags become the same parameters the API takes', () => {
    const q = queryFrom(
      { minRam: '64', kind: 'gpu, vps', sort: 'price', json: true, facets: true },
      'h100 gpu',
    );
    expect(q.toString()).toBe('q=h100+gpu&min_ram=64&kind=gpu%2Cvps&sort=price');
  });
  test('every command has usage and help', () => {
    for (const c of COMMANDS) expect(c.usage.startsWith(c.name)).toBe(true);
    expect(COMMANDS.map((c) => c.name)).toContain('mcp');
  });
  test('table pads columns', () => {
    const out = table(
      [{ a: 'x', b: 12 }],
      [
        { label: 'a', get: (r) => r.a },
        { label: 'bb', get: (r) => r.b, right: true },
      ],
    );
    expect(out.split('\n')[0]).toBe('a  bb');
    expect(out.split('\n')[2]).toBe('x  12');
  });
});

describe('cli run', () => {
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    expect(init.headers.accept).toBe('application/json');
    if (u.pathname === '/api/v1/search')
      return new Response(
        JSON.stringify({
          total: 1,
          offset: 0,
          limit: 25,
          understood: ['h100'],
          chips: [{ label: 'GPU h100' }],
          servers: [
            {
              id: 7,
              name: 'gpu-1',
              kind: 'gpu',
              provider: { name: 'X' },
              compute: { vcpu: 8, ram_gb: 32, gpu: { model: 'H100' } },
              storage: { disk_gb: 500 },
              location: { countries: [{ code: 'US' }] },
              price: { monthly_usd: 1200, amount: 1200, currency: 'USD', interval: 'month' },
            },
          ],
          agent: { url: 'http://x/api/v1/search?q=h100' },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    if (u.pathname === '/api/v1/stats') return new Response(JSON.stringify({ servers: 5 }));
    return new Response(JSON.stringify({ error: 'nope' }), { status: 404 });
  };
  const capture = () => {
    let text = '';
    return {
      stream: {
        write: (s) => {
          text += s;
          return true;
        },
      },
      text: () => text,
    };
  };
  test('search prints a table, --json prints the reply', async () => {
    const out = capture();
    const code = await run(['search', 'h100', '--api', 'http://x'], {
      stdout: out.stream,
      stderr: out.stream,
      fetchImpl,
    });
    expect(code ?? 0).toBe(0);
    expect(out.text()).toContain('gpu-1');
    expect(out.text()).toContain('$1,200');
    const j = capture();
    await run(['stats', '--json', '--api', 'http://x'], {
      stdout: j.stream,
      stderr: j.stream,
      fetchImpl,
    });
    expect(JSON.parse(j.text())).toEqual({ servers: 5 });
  });
  test('errors carry the API message', async () => {
    const out = capture();
    await expect(
      run(['get', '999', '--api', 'http://x'], {
        stdout: out.stream,
        stderr: out.stream,
        fetchImpl,
      }),
    ).rejects.toThrow('nope');
  });
  test('client sends the key', async () => {
    let auth = null;
    const c = makeClient({
      api: 'http://x',
      key: 'r4k_abc',
      fetchImpl: async (_u, init) => {
        auth = init.headers.authorization;
        return new Response('{}');
      },
    });
    await c.get('/api/v1/me');
    expect(auth).toBe('Bearer r4k_abc');
  });
});

describe('cli webhooks', () => {
  test('add posts url + events, list and update speak /api/v1/webhooks', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const u = new URL(url);
      calls.push({
        method: init.method,
        path: u.pathname,
        body: init.body ? JSON.parse(init.body) : null,
      });
      if (init.method === 'POST' && u.pathname === '/api/v1/webhooks')
        return new Response(
          JSON.stringify({
            endpoint: { id: 'wh_1', url: 'https://h.example/x' },
            secret: 'whsec_s',
          }),
          { status: 201 },
        );
      if (init.method === 'GET' && u.pathname === '/api/v1/webhooks')
        return new Response(
          JSON.stringify({
            endpoints: [
              { id: 'wh_1', enabled: true, url: 'https://h.example/x', events: ['*'], failures: 0 },
            ],
            event_types: ['server.listed'],
          }),
        );
      return new Response(JSON.stringify({ id: 'wh_1' }));
    };
    let text = '';
    const io = {
      stdout: { write: (s) => (text += s) },
      stderr: { write: (s) => (text += s) },
      fetchImpl,
    };
    await run(
      [
        'webhooks',
        'add',
        'https://h.example/x',
        '--events',
        'server.listed, pass.granted',
        '--key',
        'r4k_1',
        '--api',
        'http://x',
      ],
      io,
    );
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/api/v1/webhooks',
      body: {
        url: 'https://h.example/x',
        events: ['server.listed', 'pass.granted'],
        description: '',
      },
    });
    expect(text).toContain('whsec_s');
    await run(['webhooks', '--key', 'r4k_1', '--api', 'http://x'], io);
    expect(text).toContain('wh_1  on   https://h.example/x');
    await run(['webhooks', 'update', 'wh_1', '--off', '--key', 'r4k_1', '--api', 'http://x'], io);
    expect(calls.at(-1)).toEqual({
      method: 'PATCH',
      path: '/api/v1/webhooks/wh_1',
      body: { enabled: false },
    });
    await run(['webhooks', 'test', 'wh_1', '--key', 'r4k_1', '--api', 'http://x'], io);
    expect(calls.at(-1).path).toBe('/api/v1/webhooks/wh_1/test');
  });
});

describe('cli paging and per_provider', () => {
  const row = (id) => ({
    id,
    name: `gpu-${id}`,
    kind: 'gpu',
    provider: { name: id % 2 ? 'A' : 'B' },
    compute: { vcpu: 8, ram_gb: 32, gpu: { model: 'H100' } },
    storage: { disk_gb: 500 },
    location: { countries: [{ code: 'US' }] },
    price: { monthly_usd: 100 + id, amount: 100 + id, currency: 'USD', interval: 'month' },
  });
  const seen = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    seen.push(u);
    const limit = Number(u.searchParams.get('limit') ?? (u.pathname.endsWith('search') ? 25 : 10));
    const offset = Number(u.searchParams.get('offset') ?? 0);
    const pp = u.searchParams.get('per_provider');
    const total = pp === '0' ? 40 : 24;
    const n = Math.max(0, Math.min(limit, total - offset));
    return new Response(
      JSON.stringify({
        total,
        matched: 40,
        per_provider: pp === '0' ? null : 2,
        offset,
        limit,
        servers: Array.from({ length: n }, (_, i) => row(offset + i + 1)),
        agent: { url: `http://x/api/v1/search?q=gpus&offset=${offset}&per_provider=${pp ?? 2}` },
      }),
    );
  };
  const go = async (argv) => {
    let text = '';
    const stream = {
      write: (s) => {
        text += s;
        return true;
      },
    };
    await run([...argv, '--api', 'http://x'], { stdout: stream, stderr: stream, fetchImpl });
    return { text, url: seen.at(-1) };
  };

  test('--page N becomes offset (N-1)*limit and next names page N+1', async () => {
    const { text, url } = await go(['cheapest', 'gpus', '--page', '2']);
    expect(url.pathname).toBe('/api/v1/cheapest');
    expect(url.searchParams.get('offset')).toBe('10');
    expect(url.searchParams.has('page')).toBe(false);
    expect(text).toContain('showing 11-20');
    expect(text).toContain('at most 2 per provider: 24 of 40');
    expect(text).toContain('api: http://x/api/v1/search?q=gpus&offset=10&per_provider=2');
    expect(text).toContain('next: r4ck cheapest gpus --api http://x --page 3');
  });

  test('no next line on the last page', async () => {
    const { text } = await go(['cheapest', 'gpus', '--page', '3']);
    expect(text).toContain('showing 21-24');
    expect(text).not.toContain('next:');
  });

  test('--all sends per_provider=0 and pages the whole list', async () => {
    const { text, url } = await go(['cheapest', 'gpus', '--all', '--page', '3']);
    expect(url.searchParams.get('per_provider')).toBe('0');
    expect(url.searchParams.has('all')).toBe(false);
    expect(text).toContain('showing 21-30');
    expect(text).toContain('next: r4ck cheapest gpus --all --api http://x --page 4');
  });

  test('--per-provider, --limit and --offset pass through; search pages by 25', async () => {
    const a = await go(['search', 'gpus', '--per-provider', '3', '--limit', '5', '--offset', '7']);
    expect(a.url.searchParams.get('per_provider')).toBe('3');
    expect(a.url.searchParams.get('limit')).toBe('5');
    expect(a.url.searchParams.get('offset')).toBe('7');
    expect(a.text).toContain('--offset 12');
    const b = await go(['search', 'two words', '--page', '2']);
    expect(b.url.searchParams.get('offset')).toBe('25');
    expect(b.url.searchParams.get('q')).toBe('two words');
    expect(b.text).not.toContain('next:');
  });

  test('a sentence with spaces is quoted in the next command', async () => {
    const { text } = await go(['cheapest', 'cheap', 'gpus']);
    expect(text).toContain('next: r4ck cheapest "cheap gpus" --api http://x --page 2');
  });
});

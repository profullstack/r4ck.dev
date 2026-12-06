import { createEmailer } from '@profullstack/emailer';
import { config } from '@r4ck/config';

let emailer = null;
const mailer = () => {
  if (!emailer)
    emailer = createEmailer({ resendApiKey: config.mail.resendKey, defaultFrom: config.mail.from });
  return emailer;
};

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

export async function sendLoginLink({ email, url }) {
  if (!config.mail.enabled) throw new Error('RESEND_API_KEY is not set');
  const r = await mailer().send({
    from: config.mail.from,
    to: email,
    subject: `Sign in to ${config.siteName}`,
    text: `Open this link to sign in to ${config.siteName}:\n\n${url}\n\nIt works once and expires in 20 minutes. If you did not ask for it, ignore this message.`,
    html: `<p>Open this link to sign in to <strong>${esc(config.siteName)}</strong>:</p><p><a href="${esc(url)}">${esc(url)}</a></p><p>It works once and expires in 20 minutes. If you did not ask for it, ignore this message.</p>`,
  });
  if (!r.sent) throw new Error(`mail not sent: ${r.error ?? 'unknown'}`);
  return true;
}

/** The house cross-promo footer (every transactional mail); never blocks a send. */
async function promo(email) {
  try {
    const { promoBlock } = await import('@profullstack/cross-promo');
    return await promoBlock({ site: 'r4ck.dev', audience: 'developers', seed: email });
  } catch {
    return { text: '', html: '' };
  }
}

async function sendPlain({ email, subject, lines }) {
  if (!config.mail.enabled) throw new Error('RESEND_API_KEY is not set');
  const p = await promo(email);
  const r = await mailer().send({
    from: config.mail.from,
    to: email,
    subject,
    text: `${lines.join('\n\n')}${p.text ? `\n\n${p.text}` : ''}`,
    html: `${lines.map((l) => `<p>${esc(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`).join('')}${p.html ?? ''}`,
  });
  if (!r.sent) throw new Error(`mail not sent: ${r.error ?? 'unknown'}`);
  return true;
}

export function sendLowBalance({ email, balanceUsd, hoursLeft, topupUrl }) {
  const left =
    hoursLeft === null
      ? ''
      : ` That is about ${hoursLeft < 1 ? `${Math.max(1, Math.round(hoursLeft * 60))} minutes` : `${hoursLeft.toFixed(1)} hours`} of your running GPUs.`;
  return sendPlain({
    email,
    subject: `${config.siteName}: GPU balance is low ($${balanceUsd.toFixed(2)})`,
    lines: [
      `Your ${config.siteName} balance is $${balanceUsd.toFixed(2)}.${left}`,
      'Rentals keep running while the balance pays for them and are destroyed when it reaches zero (disks included).',
      `Add funds with any CoinPay wallet: ${topupUrl}`,
      'To top up automatically, run `r4ck autopay` with your own CoinPay agent wallet key. r4ck never holds your key.',
    ],
  });
}

export function sendTopupReceipt({ email, amountUsd, balanceUsd, method }) {
  return sendPlain({
    email,
    subject: `${config.siteName}: $${amountUsd.toFixed(2)} added to your balance`,
    lines: [
      `$${amountUsd.toFixed(2)} was added to your ${config.siteName} balance (${method}). Balance now: $${balanceUsd.toFixed(2)}.`,
      'Rent a GPU by the hour on c0mpute.com: https://c0mpute.com/rent/gpu',
    ],
  });
}

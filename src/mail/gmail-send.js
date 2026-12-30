// The one place that calls Gmail's users.messages.send. So this module builds and sends ONE kind of message, an
// application: to the posting's application address, the subject naming the role, the checked letter as the body and
// his approved CV attached. It is imported by src/forms/email-channel.js alone, which the application sender calls
// only after reserveSlot granted the slot; test/unit/autosend.test.js enforces that no other module imports this file
// or names the send endpoint.
import { isEmailAddress } from '../forms/email-preview.js';

export const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
export { isEmailAddress };
// A header value never carries a line break (header injection) and non-ASCII text is RFC 2047 encoded.
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const wrap = (b64) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
const safeName = (n) => oneLine(n).replace(/["\\/]/g, '_') || 'CV.pdf';

// The raw RFC 5322 message, base64url as the API takes it. `attachment` is { name, data: Buffer, mime }.
export function buildApplicationMime({ from = null, to, subject, body, attachment, boundary = `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }) {
  if (!isEmailAddress(to)) throw new Error('INVALID_RECIPIENT');
  if (from && !isEmailAddress(from)) throw new Error('INVALID_SENDER');
  if (!oneLine(subject)) throw new Error('NO_SUBJECT');
  if (!String(body || '').trim()) throw new Error('NO_BODY');
  if (!attachment?.data?.length) throw new Error('NO_CV');
  const name = safeName(attachment.name);
  const lines = [
    ...(from ? [`From: ${from}`] : []),
    `To: ${to}`,
    `Subject: ${word(oneLine(subject))}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(Buffer.from(String(body).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64')),
    `--${boundary}`,
    `Content-Type: ${attachment.mime || 'application/pdf'}; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`,
    'Content-Transfer-Encoding: base64',
    '',
    wrap(Buffer.from(attachment.data).toString('base64')),
    `--${boundary}--`,
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

// Sends one built message. Returns { kind: 'confirmed', reference } when Gmail accepted it (an id), { kind: 'failed' }
// when Gmail refused it before sending (4xx: nothing left), and { kind: 'uncertain' } for anything else: a 5xx, a
// network error or an answer without an id may have sent it, so it is never retried.
export async function gmailSend({ fetchImpl = fetch, accessToken, raw }) {
  let r;
  try {
    r = await fetchImpl(SEND_URL, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw }) });
  } catch (e) {
    return { kind: 'uncertain', message: `gmail send: ${String(e?.message || e).slice(0, 160)}` };
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok && typeof j?.id === 'string' && j.id.trim()) return { kind: 'confirmed', reference: String(j.id), text: `Gmail accepted message ${j.id}` };
  if (r.status >= 400 && r.status < 500) return { kind: 'failed', message: `gmail refused (${r.status})` };
  return { kind: 'uncertain', message: `gmail answered ${r.status} without a message id` };
}

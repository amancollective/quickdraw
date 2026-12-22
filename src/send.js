// Sending texts through Twilio, and checking that a text Twilio forwards really came from
// Twilio.
import crypto from 'node:crypto';
import { request } from './http.js';

/** Sends a text with Twilio. to and from are phone numbers like +14165550100. */
export async function text({ sid, token, from }, { to, body }, f = globalThis.fetch) {
  const form = new URLSearchParams({ To: to, Body: body });
  if (/^MG/.test(from)) form.set('MessagingServiceSid', from); else form.set('From', from);
  return request(f, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST', headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), label: 'Twilio', tries: 2,
    explain: (status, data) => (data?.code === 21610 ? 'This person has replied STOP to your number, so Twilio won\'t send them texts.' : data?.code === 21211 ? 'Twilio says that phone number isn\'t valid.' : data?.message ? `Twilio said: ${data.message}` : ''),
  });
}

/**
 * Twilio signs each webhook: HMAC-SHA1 with your auth token, over the full URL and then each
 * form field's name and value, sorted by name. See Twilio's "Webhooks security".
 */
export function validTwilio(token, url, params, signature) {
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const want = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
  const a = Buffer.from(want), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

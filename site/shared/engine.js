// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods["crypto"] = (function () {
// Random ids, hashes, and sealing the Meta access tokens, with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (the Twilio token) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`quickdraw-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Quickdraw doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Quickdraw couldn\'t open a saved token. Was QUICKDRAW_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods["http"] = (function () {
// JSON (or text) over HTTP for Twilio and your calendar: waits and tries again when a platform
// says to slow down, and turns errors into plain words.

class SourceError extends Error {
  constructor(message, { status = 502, code = 'SOURCE', retryable = false } = {}) { super(message); this.status = status; this.code = code; this.retryable = retryable; }
}

async function request(f, url, { method = 'GET', headers = {}, body, label = 'The platform', tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), explain = () => '', raw = false } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new SourceError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60) * 1000);
      continue;
    }
    const text = await res.text();
    if (raw && res.ok) return text;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data;
    const err = Array.isArray(data) ? data[0]?.error : data?.error;
    const msg = (typeof err === 'string' ? err : err?.message) ?? data?.error_description ?? '';
    const own = explain(res.status, data, msg);
    if (own) throw new SourceError(own, { status: res.status === 401 ? 401 : 502, code: res.status === 401 ? 'AUTH' : 'SOURCE' });
    if (res.status === 401) throw new SourceError(`${label} didn't accept the sign-in. Connect it again under Connections.`, { status: 401, code: 'AUTH' });
    throw new SourceError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { retryable: res.status >= 500 });
  }
}

return { SourceError, request };
})();
mods["slots"] = (function () {
// Free times for appointments: your opening hours, minus appointments already booked and
// anything busy in your own calendar (read from its private iCal address), and an iCal feed
// of the appointments Quickdraw books, to add to the calendar you already use.

const pad = (n) => String(n).padStart(2, '0');
const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }));
  return fmts.get(tz);
}
function validZone(tz) { try { fmt(tz); return true; } catch { return false; } }

/** The wall clock in a time zone. */
function local(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    guess += want - Date.UTC(ly, lm - 1, ld, l.hour, l.minute);
  }
  return guess;
}
const addDay = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

const DEFAULT_HOURS = { tz: 'UTC', days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', length: 15, buffer: 0, noticeHours: 2, horizonDays: 10 };

function checkHours(h = {}) {
  const out = { ...DEFAULT_HOURS, ...h };
  if (!validZone(out.tz)) throw new Error(`"${out.tz}" isn't a time zone. Use one like America/Toronto or Europe/London.`);
  for (const k of ['from', 'to']) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(out[k])) throw new Error('Write times as HH:MM, such as 09:00.');
  if (mins(out.to) <= mins(out.from)) throw new Error('The day has to end after it starts.');
  out.days = [...new Set((out.days ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
  if (!out.days.length) throw new Error('Choose at least one day you take bookings.');
  for (const [k, lo, hi] of [['length', 5, 240], ['buffer', 0, 120], ['noticeHours', 0, 168], ['horizonDays', 1, 60]]) {
    const n = Number(out[k]);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`Choose ${k} from ${lo} to ${hi}.`);
    out[k] = n;
  }
  return out;
}

/** Every free start time, as ms, from now. busy is a list of { start, end } in ms. */
function freeSlots(hours, busy, now, { max = 200 } = {}) {
  const h = checkHours(hours);
  const step = h.step ?? Math.max(h.length, 15);
  const earliest = now + h.noticeHours * 3600e3;
  const out = [];
  const today = local(now, h.tz).date;
  for (let i = 0; i <= h.horizonDays && out.length < max; i++) {
    const date = addDay(today, i);
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (!h.days.includes(wd)) continue;
    for (let m = mins(h.from); m + h.length <= mins(h.to); m += step) {
      const start = at(date, `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, h.tz);
      const end = start + h.length * 60e3;
      if (start < earliest) continue;
      const pad0 = h.buffer * 60e3;
      if (busy.some((b) => start < b.end + pad0 && end > b.start - pad0)) continue;
      out.push(start);
    }
  }
  return out;
}

/** A few times to offer: the first free one, then the first that's at least 3 hours later, and so on. */
function pickOffer(free, count = 2, { after = 0 } = {}) {
  const list = free.filter((t) => t > after);
  const out = [];
  for (const t of list) {
    if (out.length >= count) break;
    if (!out.length || t - out[out.length - 1] >= 3 * 3600e3) out.push(t);
  }
  for (const t of list) { if (out.length >= count) break; if (!out.includes(t)) out.push(t); }
  return out.sort((a, b) => a - b);
}

/** "Thu 2:30 PM" in the business's time zone. */
function label(ms, tz, { long = false } = {}) {
  const o = long ? { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz } : { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz };
  return new Intl.DateTimeFormat('en-US', o).format(new Date(ms)).replace(/:00(?= [AP]M)/, '').replace(',', '');
}

/* ------------------------------------------------------------ iCal */

const unfold = (t) => String(t).replace(/\r?\n[ \t]/g, '');
function icsTime(v, params, defaultTz) {
  const tz = (params.match(/TZID=([^;:]+)/) ?? [])[1];
  if (/VALUE=DATE(?!-)/.test(params) || /^\d{8}$/.test(v)) {
    const d = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
    return { ms: at(d, '00:00', tz && validZone(tz) ? tz : defaultTz), allDay: true, date: d };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  if (m[7] === 'Z') return { ms: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) };
  return { ms: at(`${m[1]}-${m[2]}-${m[3]}`, `${m[4]}:${m[5]}`, tz && validZone(tz) ? tz : defaultTz) };
}

/** Busy times from an iCal file. Repeating events aren't expanded; free and cancelled events are skipped. */
function parseBusy(text, { tz = 'UTC', from = 0, to = Infinity } = {}) {
  const out = [];
  for (const block of unfold(text).split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const line = (name) => body.split(/\r?\n/).find((l) => l.toUpperCase().startsWith(name + ':') || l.toUpperCase().startsWith(name + ';'));
    const get = (name) => { const l = line(name); if (!l) return null; const i = l.indexOf(':'); return { params: l.slice(0, i), value: l.slice(i + 1).trim() }; };
    if (/^TRANSPARENT$/i.test(get('TRANSP')?.value ?? '') || /^CANCELLED$/i.test(get('STATUS')?.value ?? '')) continue;
    const s = get('DTSTART'), e = get('DTEND');
    if (!s) continue;
    const start = icsTime(s.value, s.params, tz);
    if (!start) continue;
    let end = e ? icsTime(e.value, e.params, tz) : null;
    if (!end) end = { ms: start.allDay ? start.ms + 86400e3 : start.ms + 3600e3 };
    if (end.ms <= from || start.ms >= to) continue;
    out.push({ start: start.ms, end: end.ms });
  }
  return out;
}

const icsStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (l) => { const out = []; let s = l; while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); } out.push(s); return out.join('\r\n'); };

/** An iCal feed of bookings. */
function feed(name, bookings, now = Date.now()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Quickdraw//Bookings//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(name)}`];
  for (const b of bookings) {
    lines.push('BEGIN:VEVENT', `UID:${b.id}@quickdraw`, `DTSTAMP:${icsStamp(now)}`, `DTSTART:${icsStamp(b.start)}`, `DTEND:${icsStamp(b.end)}`, `SUMMARY:${icsText(b.title)}`, `DESCRIPTION:${icsText(b.notes)}`, b.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

return { validZone, local, at, DEFAULT_HOURS, checkHours, freeSlots, pickOffer, label, parseBusy, feed };
})();
mods["chat"] = (function () {
// How Quickdraw texts a new lead: it answers from your own information (your services and
// your saved answers), offers real free times, and books. It never makes anything up: a
// question your answers don't cover goes to you. It reads replies with plain rules (a number,
// a service's name, a saved answer's keywords, a day, a time), not with a guessing model.

const DEFAULT_SCRIPT = {
  intro: 'Hi {first_name}, thanks for getting in touch with {business}.',
  askService: 'What would you like to book?',
  offer: 'We have {times} for {a_service}, about {length}. Which works?',
  booked: 'Booked: {service}, {when}. See you then! Reply here if anything changes.',
  missed: 'Hi, this is {business}. Sorry we missed your call. You can book or ask us anything here by text.',
  nudge: 'Hi {first_name}, just checking you saw this. Reply with a number and we\'ll get you booked.',
  confused: 'Sorry, I didn\'t catch that. Reply with the number:',
  handoff: 'Good question. I\'ll ask the team and someone will reply here shortly.',
  bot: 'This is {business}\'s automated assistant. A person reads every conversation. Ask anything, or reply with a number to book.',
  noTimes: 'Thanks, {first_name}. Someone from {business} will text you shortly to find a time.',
  remind: 'Reminder: {service} at {business}, {when}. Reply here if you need to change it.',
  handoffWords: ['complaint', 'refund', 'allergic', 'allergy', 'reaction', 'emergency', 'urgent', 'manager', 'reschedule', 'cancel my'],
};

const clean = (s, max = 600) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const words = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((w) => clean(w, 40).toLowerCase()).filter(Boolean).slice(0, 30);

function checkScript(input = {}) {
  const s = { ...DEFAULT_SCRIPT, ...input };
  const out = {};
  for (const k of Object.keys(DEFAULT_SCRIPT)) if (k !== 'handoffWords') out[k] = clean(s[k], 480) || DEFAULT_SCRIPT[k];
  if (!out.booked.includes('{when}')) throw new Error('The booked text needs {when} in it, so they know the time.');
  if (!out.offer.includes('{times}')) throw new Error('The text that offers times needs {times} in it.');
  out.handoffWords = words(s.handoffWords);
  return out;
}
/** Your services: what can be booked, how long it takes and what you say it costs. */
function checkServices(list = []) {
  const out = list.slice(0, 30).map((x, i) => {
    const name = clean(x.name, 60);
    if (!name) throw new Error(`Service ${i + 1} needs a name.`);
    const minutes = Number(x.minutes);
    if (!(Number.isInteger(minutes) && minutes >= 5 && minutes <= 480)) throw new Error(`Give ${name} a length from 5 to 480 minutes.`);
    return { id: String(x.id || `sv${i + 1}`).replace(/[^\w-]/g, '').slice(0, 30) || `sv${i + 1}`, name, minutes, price: clean(x.price, 60), keywords: words(x.keywords) };
  });
  if (!out.length) throw new Error('Add at least one service people can book.');
  return out;
}
/** Your saved answers to common questions. */
function checkAnswers(list = []) {
  return list.slice(0, 60).map((x, i) => {
    const title = clean(x.title, 60), text = clean(x.text, 480), kw = words(x.keywords);
    if (!title || !text || !kw.length) throw new Error(`Answer ${i + 1} needs a name, keywords and the answer.`);
    return { id: String(x.id || `an${i + 1}`).replace(/[^\w-]/g, '').slice(0, 30) || `an${i + 1}`, title, keywords: kw, text };
  });
}

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}:'$ ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const has = (t, w) => ` ${t} `.includes(` ${w} `);
const STOP = /^(stop|stopall|unsubscribe|cancel|end|quit)$/;
const BOT = /\b(are you|is this|am i talking to) (a |an )?(bot|robot|ai|automated|real person|human|person|computer)\b|\b(bot|ai)\?/;
const THANKS = /^(thanks|thank you|thx|ty|great|perfect|awesome|cool|ok|okay|see you|lovely|amazing|👍|🙏)\b/;
const thanks = (t, raw) => THANKS.test(t) && t.split(' ').length <= 8 && !String(raw).includes('?');
const PRICE = /\b(how much|cost|costs|price|prices|pricing|rate|rates)\b/;
const OTHER = /\b(none|neither|other|another|different|later|next week|doesn't work|doesnt work|can't make|cant make|busy)\b/;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const length = (m) => (m < 60 ? `${m} minutes` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${(m / 60).toFixed(1).replace(/\.0$/, '')} hours`);

/** Which service a message means, by its name, its keywords or a number from the list. */
function matchService(text, services, { byNumber = false } = {}) {
  const t = norm(text);
  if (byNumber) { const n = t.match(/^(\d{1,2})\b(?!:| ?(am|pm))/); if (n && +n[1] >= 1 && +n[1] <= services.length) return services[+n[1] - 1]; }
  // The longest name that appears wins, so "cut and colour" beats "cut".
  const named = services.filter((s) => has(t, norm(s.name))).sort((a, b) => b.name.length - a.name.length);
  if (named.length) return named[0];
  const kw = services.filter((s) => s.keywords.some((k) => has(t, k) || (k.includes(' ') && t.includes(k))));
  return kw.length === 1 ? kw[0] : null;
}
/** The saved answer a question means: the one with the most matching keywords, if just one. */
function matchAnswer(text, answers) {
  const t = norm(text);
  const scored = answers.map((a) => ({ a, n: a.keywords.filter((k) => has(t, k) || (k.includes(' ') && t.includes(k))).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
  if (!scored.length || (scored[1] && scored[1].n === scored[0].n)) return null;
  return scored[0].a;
}
/** A day the message asks for: "saturday", "sat", "today", "tomorrow". Returns 0 to 6, or null. */
function dayAsked(text, todayWeekday) {
  const t = norm(text);
  if (/\btoday\b|\btonight\b/.test(t)) return todayWeekday;
  if (/\btomorrow\b/.test(t)) return (todayWeekday + 1) % 7;
  const d = DAYS.findIndex((x) => new RegExp(`\\b${x}(day|days|s|urday|urdays|nesday|nesdays|sday|sdays|rsday|rsdays|iday|idays|t|ts)?\\b`).test(t));
  return d >= 0 ? d : null;
}
function matchTime(text, times, labelOf) {
  const t = norm(text);
  const n = t.match(/^(\d)\b(?![:.]?\d| ?(am|pm))/);
  if (n && +n[1] >= 1 && +n[1] <= times.length + 1) return +n[1] === times.length + 1 ? 'other' : times[+n[1] - 1];
  const m = t.match(/\b(\d{1,2})(?::|\.)?(\d{2})?\s*(am|pm)?\b/);
  if (!m) return null;
  const hits = times.filter((x) => {
    const l = norm(labelOf(x));
    const lm = l.match(/(\d{1,2})(?::(\d{2}))? (am|pm)/);
    return lm && +lm[1] === +m[1] && (m[2] ?? '00') === (lm[2] ?? '00') && (!m[3] || m[3] === lm[3]);
  });
  return hits.length === 1 ? hits[0] : null;
}
const list = (labels) => labels.map((l, i) => `${i + 1}) ${l}`).join('\n');
const servicesList = (services) => list(services.map((s) => s.name));
const joinOr = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`);
/** A price question about one service, answered from your own price. */
function priceOf(s) { return s.price ? `${s.name} is ${s.price}, about ${length(s.minutes)}.` : null; }

/**
 * One step of a conversation.
 * conv: { stage, service, offered, rounds, retries }
 * ctx: { vars, services, answers, today (weekday), offerTimes(service, { after, day }) => [ms], label(ms), longLabel(ms) }
 * Returns { replies: [text], patch, book?, needsYou?, event? }.
 */
function step(script, conv, text, ctx) {
  const vars = { ...ctx.vars };
  const say = (t) => fill(t, vars);
  const t = norm(text);
  const stage = conv.stage ?? 'service';
  const out = { replies: [], patch: {} };
  if (['stopped', 'handoff', 'paused'].includes(stage)) return out;
  if (STOP.test(t)) return { replies: [], patch: { stage: 'stopped' }, event: 'stopped' }; // the carrier or Twilio sends the opt-out confirmation
  const giveUp = (why) => ({ replies: [say(script.handoff)], patch: { stage: 'handoff' }, needsYou: why, event: 'handoff' });
  const word = script.handoffWords.find((w) => has(t, w) || (w.includes(' ') && t.includes(w)));
  if (word) return giveUp(`They wrote "${word}".`);
  if (BOT.test(t)) return { replies: [say(script.bot)], patch: {} };

  const service = matchService(text, ctx.services, { byNumber: stage === 'service' });
  const answer = matchAnswer(text, ctx.answers);
  const day = dayAsked(text, ctx.today);
  const offer = (s, { after = 0, d = null } = {}) => {
    let times = ctx.offerTimes(s, { after, day: d });
    if (!times.length && d !== null) times = ctx.offerTimes(s, { after });
    if (!times.length) return { replies: [say(script.noTimes)], patch: { stage: 'handoff', service: s.id }, needsYou: `There were no free times for ${s.name}.`, event: 'handoff' };
    const v = { ...vars, service: s.name.toLowerCase(), a_service: `${/^[aeiou]/i.test(s.name) ? 'an' : 'a'} ${s.name.toLowerCase()}`, length: length(s.minutes), times: joinOr(times.map(ctx.label)) };
    return { replies: [`${fill(script.offer, v)}\n${list([...times.map(ctx.label), 'Another time'])}`], patch: { stage: 'pick', service: s.id, offered: times, retries: 0 } };
  };

  // A price question about a service gets your price for it.
  if (PRICE.test(t) && service && priceOf(service) && stage !== 'pick') {
    if (stage === 'booked') return { replies: [priceOf(service)], patch: {} };
    const r = offer(service, { d: day });
    r.replies.unshift(priceOf(service));
    return r;
  }

  if (stage === 'service') {
    if (service) return offer(service, { d: day });
    if (answer) return { replies: [answer.text, `${say(script.askService)}\n${servicesList(ctx.services)}`], patch: {} };
    if (thanks(t, text)) return out;
    if ((conv.retries ?? 0) >= 1 || t.split(' ').length > 6) return giveUp('Quickdraw\'s answers don\'t cover what they asked.');
    return { replies: [`${say(script.confused)}\n${servicesList(ctx.services)}`], patch: { retries: (conv.retries ?? 0) + 1 } };
  }

  if (stage === 'pick') {
    const current = ctx.services.find((s) => s.id === conv.service);
    const times = conv.offered ?? [];
    const chosen = matchTime(text, times, ctx.label);
    if (chosen && chosen !== 'other') {
      vars.when = ctx.longLabel(chosen);
      vars.service = current.name.toLowerCase();
      return { replies: [say(script.booked)], patch: { stage: 'booked', retries: 0 }, book: chosen, event: 'booked' };
    }
    if (service && service.id !== conv.service) return offer(service, { d: day });
    if (day !== null && !chosen) return offer(current, { d: day });
    if (chosen === 'other' || OTHER.test(t)) {
      if ((conv.rounds ?? 0) >= 2) return giveUp('None of the offered times worked.');
      const r = offer(current, { after: Math.max(...times) + 1 });
      r.patch.rounds = (conv.rounds ?? 0) + 1;
      return r;
    }
    if (PRICE.test(t) && priceOf(current)) return { replies: [priceOf(current), `Which time works?\n${list([...times.map(ctx.label), 'Another time'])}`], patch: {} };
    if (answer) return { replies: [answer.text, `Which time works?\n${list([...times.map(ctx.label), 'Another time'])}`], patch: {} };
    if ((conv.retries ?? 0) >= 1) return giveUp('Quickdraw couldn\'t tell which time they meant.');
    return { replies: [`${say(script.confused)}\n${list([...times.map(ctx.label), 'Another time'])}`], patch: { retries: (conv.retries ?? 0) + 1 } };
  }

  // After booking: a saved answer, or nothing for thanks. Anything else goes to a person.
  if (answer) return { replies: [answer.text], patch: {} };
  if (thanks(t, text)) return out;
  return giveUp('They wrote again after booking.');
}

/** The first text: a greeting, then times if their message named a service, your answer if it asked something you've answered, or your list of services. */
function opening(script, message, ctx, { missed = false } = {}) {
  const vars = ctx.vars;
  const hello = missed ? fill(script.missed, vars) : fill(script.intro, vars);
  const t = norm(message);
  if (t) {
    const r = step(script, { stage: 'service' }, message, ctx);
    if (r.event === 'stopped' || !r.replies.length) return { replies: [hello], patch: {} };
    if (r.patch.stage === 'handoff') return { replies: [`${hello} ${r.replies[0]}`], patch: r.patch, needsYou: r.needsYou };
    if (r.patch.stage === 'pick') return { replies: [`${hello} ${r.replies[0]}`, ...r.replies.slice(1)], patch: r.patch };
    if (r.replies.length === 2) return { replies: [`${hello} ${r.replies[0]}`, r.replies[1]], patch: { stage: 'service' } };
  }
  return { replies: [`${hello} ${fill(script.askService, vars)}\n${servicesList(ctx.services)}`], patch: { stage: 'service' } };
}

return { DEFAULT_SCRIPT, checkScript, checkServices, checkAnswers, fill, STOP, length, matchService, matchAnswer, dayAsked, step, opening };
})();
mods["store"] = (function () {
// Your business, services, answers and leads with their texts, kept in one JSON file (or in
// memory, for the demo).
const { checkScript } = mods["chat"];
const { DEFAULT_HOURS } = mods["slots"];

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const defaultSettings = () => ({
  business: 'Your business',
  hours: { ...DEFAULT_HOURS, from: '09:00', to: '18:00', days: [2, 3, 4, 5, 6], length: 30, buffer: 0, noticeHours: 2, horizonDays: 14, tz: 'America/Toronto' },
  services: [{ id: 'sv1', name: 'Appointment', minutes: 30, price: '', keywords: ['appointment', 'book', 'booking'] }],
  answers: [],
  script: checkScript({}),
  quiet: { on: true, from: '21:00', to: '08:00', answerNew: true },
  reminders: { dayBefore: true, hoursBefore: 2 },
  owner: { phone: '', alerts: true, summary: true, summaryAt: '19:00' },
  missed: { on: false, forwardTo: '', ringSeconds: 20, message: 'Sorry we missed your call. We\'ll text you right away.' },
  busyUrl: null,
  twilio: { sid: '', token: null, from: '' },
});

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: defaultSettings(), leads: [], logs: [], summaries: {}, hookKey: null, feedKey: null, ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso() { return new Date(this.now()).toISOString(); }
  get settings() { return this.data.settings; }
  lead(id) { const x = this.data.leads.find((y) => y.id === id); if (!x) throw new InputError('That lead isn\'t here any more.', 404); return x; }
  log(level, text) {
    this.data.logs.unshift({ at: this.iso(), level, text: String(text).slice(0, 500) });
    if (this.data.logs.length > 500) this.data.logs.length = 500;
    this.save();
  }
}

/** Keeps the store in quickdraw.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'quickdraw.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, defaultSettings, Store, fileStore };
})();
mods["core"] = (function () {
// Quickdraw: new leads from your form, webhooks and missed calls, the first text, answers from
// your own information, booking, reminders, alerts and the daily summary to you, reports and the
// dashboard's routes (shared by the server and the in-browser demo).
const { newId, newSecret, sealer } = mods["crypto"];
const { InputError } = mods["store"];
const { request } = mods["http"];
const { checkHours, freeSlots, pickOffer, label, local, at, feed, parseBusy } = mods["slots"];
const { checkScript, checkServices, checkAnswers, step, opening, fill, STOP } = mods["chat"];

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max = 2000) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const NUDGE_HOURS = 3, GIVE_UP_HOURS = 72;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const STAGES = { queued: 'Waiting to text', service: 'Choosing', pick: 'Picking a time', booked: 'Booked', handoff: 'Needs you', no_reply: 'No reply', stopped: 'Replied STOP', paused: 'You took over', no_text: 'Call them', closed: 'Closed' };

/** Phone numbers as +15551234567. A number without a country code gets +1. */
function cleanPhone(s) {
  const raw = String(s ?? '').trim();
  if (!raw) return '';
  const d = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return null;
}
const first = (name) => { const f = String(name ?? '').trim().split(/\s+/)[0]; return f && !/^\+?\d/.test(f) ? f : 'there'; };

class Quickdraw {
  constructor({ store, now = () => Date.now(), log = () => {}, publicUrl = '', send = null, demo = false, fetch: f = globalThis.fetch }) {
    Object.assign(this, { store, now, logger: log, publicUrl: publicUrl.replace(/\/$/, ''), sender: send, demo, fetch: f });
    this.busyCache = null;
  }
  static async create(opts) {
    const n = new Quickdraw(opts);
    n.box = await sealer(opts.secret);
    if (!n.data.hookKey) n.data.hookKey = newSecret(18);
    if (!n.data.feedKey) n.data.feedKey = newSecret(18);
    n.store.save();
    return n;
  }
  get settings() { return this.store.settings; }
  get data() { return this.store.data; }
  get tz() { return this.settings.hours.tz; }
  log(level, text) { this.store.log(level, text); this.logger(level, text); }
  textReady() { const t = this.settings.twilio; return this.demo || Boolean(t.sid && t.token && t.from); }

  /* ------------------------------------------------------------ settings */
  async saveSettings(b) {
    const s = this.settings;
    const wrap = (fn) => { try { return fn(); } catch (e) { throw new InputError(e.message); } };
    if ('business' in b) s.business = clean(b.business, 80) || 'Your business';
    if (b.hours) s.hours = wrap(() => checkHours({ ...s.hours, ...b.hours }));
    if (b.services) s.services = wrap(() => checkServices(b.services));
    if (b.answers) s.answers = wrap(() => checkAnswers(b.answers));
    if (b.script) s.script = wrap(() => checkScript({ ...s.script, ...b.script }));
    if (b.quiet) {
      const q = { on: Boolean(b.quiet.on), from: String(b.quiet.from ?? s.quiet.from), to: String(b.quiet.to ?? s.quiet.to), answerNew: b.quiet.answerNew !== false };
      if (![q.from, q.to].every((x) => TIME.test(x))) throw new InputError('Write quiet hours as HH:MM, such as 21:00.');
      s.quiet = q;
    }
    if (b.reminders) {
      const h = Number(b.reminders.hoursBefore);
      if (!(Number.isInteger(h) && h >= 0 && h <= 12)) throw new InputError('Choose 0 to 12 hours for the reminder on the day (0 turns it off).');
      s.reminders = { dayBefore: Boolean(b.reminders.dayBefore), hoursBefore: h };
    }
    if (b.owner) {
      const phone = cleanPhone(b.owner.phone ?? s.owner.phone);
      if (phone === null) throw new InputError('Write your mobile number with its area code, such as +14165550100.');
      const summaryAt = String(b.owner.summaryAt ?? s.owner.summaryAt);
      if (!TIME.test(summaryAt)) throw new InputError('Write the summary time as HH:MM, such as 19:00.');
      s.owner = { phone, alerts: b.owner.alerts !== false, summary: b.owner.summary !== false, summaryAt };
    }
    if (b.missed) {
      const fwd = cleanPhone(b.missed.forwardTo ?? s.missed.forwardTo);
      if (fwd === null) throw new InputError('Write the number calls should ring, with its area code.');
      const ring = Number(b.missed.ringSeconds ?? s.missed.ringSeconds);
      if (!(ring >= 5 && ring <= 60)) throw new InputError('Ring your phone for 5 to 60 seconds.');
      s.missed = { on: Boolean(b.missed.on), forwardTo: fwd, ringSeconds: Math.round(ring), message: clean(b.missed.message ?? s.missed.message, 300) || 'Sorry we missed your call. We\'ll text you right away.' };
    }
    if ('busyUrl' in b) {
      const u = clean(b.busyUrl, 600);
      if (u && !/^https:\/\//i.test(u.replace(/^webcal:/i, 'https:'))) throw new InputError('Paste your calendar\'s secret iCal address. It starts with https:// or webcal://.');
      s.busyUrl = u ? await this.box.seal({ v: u.replace(/^webcal:/i, 'https:') }) : null;
      this.busyCache = null;
    }
    if (b.twilio) {
      const t = b.twilio;
      const sid = clean(t.sid ?? s.twilio.sid, 64);
      if (sid && !/^AC[0-9a-f]{32}$/i.test(sid)) throw new InputError('Your Twilio account SID starts with AC and has 34 characters.');
      const from = clean(t.from ?? s.twilio.from, 40);
      if (from && !/^(\+\d{8,15}|MG[0-9a-f]{32})$/i.test(from)) throw new InputError('Write the from number like +14165550100, or paste a messaging service SID (it starts with MG).');
      s.twilio = { ...s.twilio, sid, from };
      if (t.token) s.twilio.token = await this.box.seal({ v: String(t.token).trim() });
    }
    this.store.save();
  }
  async twilioToken() { return this.settings.twilio.token ? (await this.box.open(this.settings.twilio.token)).v : null; }

  /* ------------------------------------------------------------ times */
  longLabel(ms) { return label(ms, this.tz, { long: true }); }
  quietNow() {
    const q = this.settings.quiet;
    if (!q.on) return false;
    const l = local(this.now(), this.tz);
    const m = l.hour * 60 + l.minute;
    const [f, t] = [q.from, q.to].map((x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3)));
    return f > t ? m >= f || m < t : m >= f && m < t;
  }
  quietEnds() {
    const q = this.settings.quiet;
    const l = local(this.now(), this.tz);
    let ms = at(l.date, q.to, this.tz);
    if (ms <= this.now()) ms = at(new Date(Date.parse(`${l.date}T12:00:00Z`) + 86400e3).toISOString().slice(0, 10), q.to, this.tz);
    return ms;
  }
  /** Booked appointments, plus busy times from your own calendar if you added its address. */
  async busy() {
    const own = this.data.leads.filter((x) => x.booking?.status === 'booked').map((x) => ({ start: x.booking.start, end: x.booking.end }));
    if (!this.settings.busyUrl || this.demo) return own;
    if (!this.busyCache || this.now() - this.busyCache.at > 10 * 60e3) {
      try {
        const url = (await this.box.open(this.settings.busyUrl)).v;
        const text = await request(this.fetch, url, { label: 'Your calendar', tries: 1, raw: true });
        this.busyCache = { at: this.now(), list: parseBusy(String(text), { tz: this.tz, from: this.now() - 86400e3 }) };
      } catch (e) { this.log('warn', `Couldn't read your calendar's busy times, so only Quickdraw's own bookings are blocked: ${e.message}`); this.busyCache = { at: this.now(), list: [] }; }
    }
    return own.concat(this.busyCache.list);
  }
  async free(service) { return freeSlots({ ...this.settings.hours, length: service.minutes, step: 30 }, await this.busy(), this.now(), { max: 200 }); }
  async ctx(l) {
    const s = this.settings;
    const frees = {};
    for (const sv of s.services) frees[sv.id] = await this.free(sv);
    return {
      vars: this.vars(l), services: s.services, answers: s.answers, today: local(this.now(), this.tz).weekday,
      label: (ms) => label(ms, this.tz), longLabel: (ms) => this.longLabel(ms),
      offerTimes: (sv, { after = 0, day = null } = {}) => pickOffer(frees[sv.id].filter((t) => day === null || local(t, this.tz).weekday === day), 2, { after }),
    };
  }
  vars(l) {
    const sv = l.booking && this.settings.services.find((x) => x.id === l.booking.service);
    return { first_name: first(l.name), name: l.name, business: this.settings.business, when: l.booking ? this.longLabel(l.booking.start) : '', service: sv ? sv.name.toLowerCase() : '' };
  }

  /* ------------------------------------------------------------ leads */
  /** A new lead, from your enquiry page, a webhook, a missed call or typed in by you. */
  async addLead(b, { source = 'Added by hand', missed = false } = {}) {
    const phone = cleanPhone(b.phone);
    if (phone === null || !phone) throw new InputError('Please give a mobile number we can text, with its area code.');
    const name = clean(b.name, 100) || (missed ? phone : '');
    if (!name) throw new InputError('Please give your name.');
    const smsOk = b.texts === true || b.texts === 'yes';
    const message = cleanBlock(b.message, 1000);
    const dup = this.data.leads.find((x) => x.phone === phone && !['stopped', 'closed'].includes(x.stage) && (this.now() - Date.parse(x.createdAt)) < 30 * 86400e3);
    if (dup) {
      if (message) dup.notes = cleanBlock(`${dup.notes ? `${dup.notes}\n` : ''}${message}`, 4000);
      if (missed) dup.messages.push({ at: this.store.iso(), dir: 'note', text: 'Called and didn\'t get through.' });
      if (!dup.needsYou && ['booked', 'handoff', 'paused'].includes(dup.stage)) dup.needsYou = missed ? 'They called again and didn\'t get through.' : 'They sent another enquiry.';
      this.store.save();
      return { lead: dup, duplicate: true };
    }
    const l = { id: newId('ld_'), name, phone, email: clean(b.email, 200), message, source: clean(b.source, 60) || source, missed, createdAt: this.store.iso(), smsOk, consentAt: smsOk ? this.store.iso() : null, stage: smsOk ? 'queued' : 'no_text', messages: [], needsYou: smsOk ? null : 'They didn\'t agree to texts. Call them.', booking: null, reminded: {}, notes: '' };
    if (message) l.messages.push({ at: l.createdAt, dir: 'form', text: message });
    this.data.leads.unshift(l);
    this.store.save();
    this.log('ok', `New lead: ${name} (${l.source}).`);
    if (l.stage === 'queued') await this.firstText(l);
    if (l.stage === 'no_text') await this.alert(l);
    return { lead: l };
  }
  async firstText(l) {
    // Someone who just got in touch is waiting, so the first text goes at any hour unless you
    // turned that off. Nudges and reminders always wait for quiet hours to end.
    const fresh = this.now() - Date.parse(l.createdAt) < 30 * 60e3 && this.settings.quiet.answerNew !== false;
    if (this.quietNow() && !fresh) { l.sendAt = this.quietEnds(); this.store.save(); return false; }
    if (!this.textReady()) return false;
    const r = opening(this.settings.script, l.message, await this.ctx(l), { missed: l.missed });
    l.stage = 'service';
    Object.assign(l, r.patch);
    l.textedAt = this.store.iso();
    l.sendAt = null;
    if (r.needsYou) l.needsYou = r.needsYou;
    for (const t of r.replies) await this.text(l, t);
    if (r.needsYou) await this.alert(l);
    return true;
  }
  async text(l, body, { by = 'Quickdraw' } = {}) {
    if (!l.smsOk || l.stage === 'stopped') return null;
    const msg = { at: this.store.iso(), dir: 'out', text: body, by, status: this.demo ? 'demo' : 'sent' };
    l.messages.push(msg);
    if (!this.demo) {
      try { await this.sendRaw(l.phone, body); } catch (e) {
        msg.status = 'failed';
        msg.error = e.message;
        if (/STOP/.test(e.message)) l.stage = 'stopped';
        this.log('warn', `Couldn't text ${l.name}: ${e.message}`);
      }
    }
    this.store.save();
    return msg;
  }
  async sendRaw(to, body) { const t = this.settings.twilio; return this.sender.text({ sid: t.sid, token: await this.twilioToken(), from: t.from }, { to, body }); }
  /** A text to you, the owner: an alert when a lead needs you, or the daily summary. */
  async toOwner(body) {
    const o = this.settings.owner;
    if (!o.phone || !this.textReady()) return false;
    if (this.demo) { this.data.ownerTexts = [{ at: this.store.iso(), text: body }, ...(this.data.ownerTexts ?? [])].slice(0, 20); return true; }
    try { await this.sendRaw(o.phone, body); return true; } catch (e) { this.log('warn', `Couldn't text you: ${e.message}`); return false; }
  }
  async alert(l) {
    if (!this.settings.owner.alerts || !l.needsYou) return;
    await this.toOwner(`Quickdraw: ${l.name} needs you. ${l.needsYou}${this.publicUrl ? ` ${this.publicUrl}/app/#/leads/${l.id}` : ''}`);
  }
  /** A text from a lead. */
  async receive(from, body) {
    const phone = cleanPhone(from);
    const mine = this.data.leads.filter((x) => x.phone === phone);
    const l = mine.find((x) => !['stopped', 'no_text', 'closed'].includes(x.stage)) ?? mine[0];
    if (!l) { this.log('warn', 'A text came from a number that isn\'t a lead. Nothing was sent back.'); return null; }
    const text = String(body ?? '').slice(0, 1600);
    l.messages.push({ at: this.store.iso(), dir: 'in', text });
    l.lastIn = this.store.iso();
    if (STOP.test(text.trim().toLowerCase())) { l.stage = 'stopped'; l.needsYou = null; this.log('ok', `${l.name} replied STOP. No more texts go to them.`); this.store.save(); return l; }
    if (l.stage === 'closed') { l.needsYou = 'They texted. Read it and reply.'; this.store.save(); await this.alert(l); return l; }
    if (l.stage === 'queued') { l.stage = 'service'; l.textedAt = this.store.iso(); l.sendAt = null; }
    if (l.stage === 'no_reply') { l.stage = l.offered ? 'pick' : 'service'; l.needsYou = null; }
    const before = l.needsYou;
    const ctx = await this.ctx(l);
    const r = step(this.settings.script, { stage: l.stage, service: l.service, offered: l.offered, rounds: l.rounds, retries: l.retries }, text, ctx);
    Object.assign(l, r.patch);
    if (r.book) {
      const sv = this.settings.services.find((x) => x.id === l.service);
      if (!(await this.free(sv)).includes(r.book)) { l.stage = 'handoff'; r.replies = ['Sorry, that time was just taken. We\'ll text you another.']; r.needsYou = 'The time they picked was taken a moment before.'; }
      else this.book(l, sv, r.book);
    }
    if (r.needsYou) l.needsYou = r.needsYou;
    else if (!r.replies.length && ['paused', 'handoff'].includes(l.stage)) l.needsYou = 'They texted. Read it and reply.';
    for (const t of r.replies) await this.text(l, t);
    if (r.event && r.event !== 'started') this.log('ok', `${l.name}: ${STAGES[l.stage] ?? l.stage}${r.needsYou ? ` (${r.needsYou})` : ''}.`);
    if (l.needsYou && !before) await this.alert(l); // once, not for every text while it waits for you
    this.store.save();
    return l;
  }
  book(l, sv, start) {
    l.booking = { service: sv.id, serviceName: sv.name, start, end: start + sv.minutes * 60e3, status: 'booked', at: this.store.iso() };
    l.reminded = {};
    l.stage = 'booked';
    l.needsYou = null;
    this.store.save();
  }
  takeOver(id, on) {
    const l = this.store.lead(id);
    if (on) { if (l.stage !== 'paused') l.resume = l.stage; l.stage = 'paused'; } else { l.stage = ['service', 'pick', 'booked'].includes(l.resume) ? l.resume : l.booking?.status === 'booked' ? 'booked' : 'service'; }
    l.needsYou = null;
    this.store.save();
  }
  async sendByHand(id, body) {
    const l = this.store.lead(id);
    const text = cleanBlock(body, 480);
    if (!text) throw new InputError('Write the text.');
    if (!l.smsOk) throw new InputError(`${l.name} didn't agree to texts. Call them.`);
    if (l.stage === 'stopped') throw new InputError(`${l.name} replied STOP, so Quickdraw won't text them.`);
    if (!this.textReady()) throw new InputError('Set up Twilio in Settings first.');
    if (!['paused', 'closed'].includes(l.stage)) { l.resume = l.stage; l.stage = 'paused'; }
    l.needsYou = null;
    const m = await this.text(l, text, { by: 'You' });
    if (m?.status === 'failed') throw new InputError(`It didn't send: ${m.error}`, 502);
  }
  async bookByHand(id, b) {
    const l = this.store.lead(id);
    const sv = this.settings.services.find((x) => x.id === b.service);
    if (!sv) throw new InputError('Choose a service.');
    const start = Number(b.start);
    if (!(await this.free(sv)).includes(start)) throw new InputError('That time isn\'t free any more. Pick another.');
    this.book(l, sv, start);
    if (l.smsOk && l.stage !== 'stopped') await this.text(l, fill(this.settings.script.booked, this.vars(l)), { by: 'You' });
  }
  cancelBooking(id) {
    const l = this.store.lead(id);
    if (!l.booking || l.booking.status !== 'booked') throw new InputError('There\'s nothing booked.');
    l.booking.status = 'cancelled';
    l.stage = 'handoff';
    l.needsYou = 'Booking cancelled. Let them know and find another time.';
    this.store.save();
  }
  close(id) { const l = this.store.lead(id); l.stage = 'closed'; l.needsYou = null; this.store.save(); }
  saveNotes(id, b) { const l = this.store.lead(id); l.notes = cleanBlock(b.notes, 4000); this.store.save(); }
  remove(id) {
    const l = this.store.lead(id);
    this.data.leads = this.data.leads.filter((x) => x !== l);
    this.log('ok', 'A lead and their texts were deleted.');
    this.store.save();
  }

  /** Every minute: first texts held for quiet hours, one nudge, reminders and your daily summary. */
  async tick() {
    const r = { texted: 0, nudged: 0, reminded: 0, summary: false };
    const now = this.now();
    const s = this.settings;
    for (const l of this.data.leads) {
      if (l.stage === 'queued' && (!l.sendAt || l.sendAt <= now) && !this.quietNow()) { if (await this.firstText(l)) r.texted++; continue; }
      if (['service', 'pick'].includes(l.stage) && !l.lastIn && l.textedAt) {
        const h = (now - Date.parse(l.textedAt)) / 3600e3;
        if (h >= GIVE_UP_HOURS) { l.stage = 'no_reply'; continue; }
        if (h >= NUDGE_HOURS && !l.nudgedAt && !this.quietNow()) { l.nudgedAt = this.store.iso(); await this.text(l, fill(s.script.nudge, this.vars(l))); r.nudged++; }
      }
      if (l.booking?.status === 'booked' && l.stage === 'booked' && l.booking.start > now) {
        const due = [];
        if (s.reminders.dayBefore) { const d = local(l.booking.start, this.tz).date; const prev = new Date(Date.parse(`${d}T12:00:00Z`) - 86400e3).toISOString().slice(0, 10); due.push(['day', at(prev, '18:00', this.tz)]); }
        if (s.reminders.hoursBefore) due.push(['hours', l.booking.start - s.reminders.hoursBefore * 3600e3]);
        for (const [k, when] of due) {
          if (l.reminded[k] || when > now || when < Date.parse(l.booking.at)) continue;
          if (now - when > 3 * 3600e3) { l.reminded[k] = 'skipped'; continue; } // too late to be useful
          if (this.quietNow()) continue;
          l.reminded[k] = this.store.iso();
          await this.text(l, fill(s.script.remind, this.vars(l)));
          r.reminded++;
        }
      }
    }
    // The daily summary, once, at the time you chose, if there was anything today.
    const today = local(now, this.tz).date;
    if (s.owner.summary && s.owner.phone && !this.data.summaries[today] && now >= at(today, s.owner.summaryAt, this.tz)) {
      const d = this.day(today);
      this.data.summaries[today] = this.store.iso();
      if (d.leads) r.summary = await this.toOwner(d.text);
    }
    this.store.save();
    return r;
  }
  /** What happened on a day, for the daily summary. */
  day(date) {
    const on = (iso) => iso && local(Date.parse(iso), this.tz).date === date;
    const leads = this.data.leads.filter((l) => on(l.createdAt));
    const booked = this.data.leads.filter((l) => l.booking && on(l.booking.at));
    const needs = this.data.leads.filter((l) => l.needsYou && !['stopped', 'closed'].includes(l.stage));
    const text = `${this.settings.business} today: ${leads.length} new lead${leads.length === 1 ? '' : 's'}, ${booked.length} booked${needs.length ? `, ${needs.length} for you: ${needs.slice(0, 4).map((l) => l.name.replace(/\.$/, '')).join(', ')}${needs.length > 4 ? ' and more' : ''}` : ''}.`;
    return { leads: leads.length, booked: booked.length, needs: needs.length, text };
  }

  /* ------------------------------------------------------------ reports and state */
  report() {
    const leads = this.data.leads;
    const firsts = leads.map((l) => { const o = l.messages.find((m) => m.dir === 'out' && m.by === 'Quickdraw'); return o ? (Date.parse(o.at) - Date.parse(l.createdAt)) / 1000 : null; }).filter((x) => x !== null).sort((x, y) => x - y);
    const after = leads.filter((l) => { const t = local(Date.parse(l.createdAt), this.tz); const h = this.settings.hours; const m = t.hour * 60 + t.minute; const [f, e] = [h.from, h.to].map((x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3))); return !h.days.includes(t.weekday) || m < f || m >= e; }).length;
    const sources = {};
    for (const l of leads) {
      const x = (sources[l.source] ??= { source: l.source, leads: 0, booked: 0 });
      x.leads++;
      if (l.booking) x.booked++;
    }
    return { leads: leads.length, booked: leads.filter((l) => l.booking).length, missed: leads.filter((l) => l.missed).length, needs: leads.filter((l) => l.needsYou && !['stopped', 'closed'].includes(l.stage)).length, medianFirst: firsts.length ? Math.round(firsts[Math.floor(firsts.length / 2)]) : null, afterHours: leads.length ? Math.round((after / leads.length) * 100) : 0, sources: Object.values(sources).sort((a, b) => b.leads - a.leads) };
  }
  calendar(key) {
    if (!key || key !== this.data.feedKey) throw new InputError('Not found.', 404);
    const list = this.data.leads.filter((l) => l.booking).map((l) => ({ id: l.id, start: l.booking.start, end: l.booking.end, status: l.booking.status, title: `${l.booking.serviceName}: ${l.name}`, notes: `${l.phone}${l.notes ? `\n${l.notes}` : ''}` }));
    return feed(`${this.settings.business} bookings`, list, this.now());
  }
  state() {
    const s = this.settings;
    return {
      demo: this.demo,
      settings: { business: s.business, hours: s.hours, services: s.services, answers: s.answers, script: s.script, quiet: s.quiet, reminders: s.reminders, owner: s.owner, missed: s.missed, busySet: Boolean(s.busyUrl), twilio: { sid: s.twilio.sid, from: s.twilio.from, tokenSet: Boolean(s.twilio.token) } },
      textReady: this.textReady(), publicUrl: this.publicUrl, stages: STAGES,
      hookUrl: `${this.publicUrl}/hooks/lead/${this.data.hookKey}`, smsUrl: `${this.publicUrl}/twilio/sms`, voiceUrl: `${this.publicUrl}/twilio/voice`, feedUrl: `${this.publicUrl}/calendar/${this.data.feedKey}.ics`, pageUrl: `${this.publicUrl}/enquire`,
      leads: this.data.leads.map((l) => ({ ...l, bookingLabel: l.booking ? this.longLabel(l.booking.start) : null })),
      today: this.day(local(this.now(), this.tz).date), ownerTexts: this.data.ownerTexts ?? [],
      report: this.report(), logs: this.data.logs.slice(0, 200),
    };
  }
}

/** The dashboard's routes. */
async function dashboard(n, method, path, body = {}) {
  let m;
  const ok = (data, status = 200) => ({ status, data });
  const st = (extra = {}) => ok({ ...n.state(), ...extra });
  try {
    if (path === '/api/state' && method === 'GET') return st();
    if (path === '/api/settings' && method === 'POST') { await n.saveSettings(body); return st({ message: 'Saved.' }); }
    if (path === '/api/leads' && method === 'POST') { const r = await n.addLead(body, { source: 'Phone call' }); return st({ lead: r.lead.id, message: r.duplicate ? 'They\'re already a lead, so the message was added to their notes.' : r.lead.stage === 'queued' ? 'Added. The first text goes when quiet hours end.' : r.lead.smsOk ? 'Added and texted.' : 'Added.' }); }
    if ((m = path.match(/^\/api\/leads\/(ld_[a-z0-9]+)$/)) && method === 'DELETE') { n.remove(m[1]); return st({ message: 'Deleted, with their texts.' }); }
    if ((m = path.match(/^\/api\/leads\/(ld_[a-z0-9]+)\/(takeover|resume|text|book|cancel|close|notes)$/)) && method === 'POST') {
      if (m[2] === 'takeover' || m[2] === 'resume') { n.takeOver(m[1], m[2] === 'takeover'); return st({ message: m[2] === 'takeover' ? 'Quickdraw won\'t text them until you hand back.' : 'Quickdraw is back on.' }); }
      if (m[2] === 'text') { await n.sendByHand(m[1], body.text); return st({ message: n.demo ? 'In the demo nothing is sent.' : 'Sent.' }); }
      if (m[2] === 'book') { await n.bookByHand(m[1], body); return st({ message: 'Booked, and they were texted the time.' }); }
      if (m[2] === 'cancel') { n.cancelBooking(m[1]); return st({ message: 'Cancelled. Quickdraw didn\'t text them, so let them know.' }); }
      if (m[2] === 'close') { n.close(m[1]); return st({ message: 'Closed. Quickdraw won\'t text them again unless they write.' }); }
      n.saveNotes(m[1], body); return st({ message: 'Saved.' });
    }
    if ((m = path.match(/^\/api\/slots\/([\w-]+)$/)) && method === 'GET') { const sv = n.settings.services.find((x) => x.id === m[1]); if (!sv) throw new InputError('Choose a service.'); return ok({ slots: (await n.free(sv)).slice(0, 40).map((ms) => ({ start: ms, label: label(ms, n.tz, { long: true }) })) }); }
    if (path === '/api/demo/reply' && method === 'POST' && n.demo) { const l = n.store.lead(body.lead); await n.receive(l.phone, body.text); return st(); }
    if (path === '/api/demo/lead' && method === 'POST' && n.demo) { const r = await n.addLead({ ...body, texts: 'yes' }, { source: body.missed ? 'Missed call' : 'Website form', missed: Boolean(body.missed) }); return st({ lead: r.lead.id, message: 'A new lead, texted in seconds. Answer as them on the right.' }); }
    if (path === '/api/tick' && method === 'POST') { const r = await n.tick(); return st({ message: `${r.texted} first texts, ${r.nudged} nudges, ${r.reminded} reminders.` }); }
    return null;
  } catch (e) {
    if (e instanceof InputError) return { status: e.status ?? 400, data: { error: e.message } };
    throw e;
  }
}

return { STAGES, cleanPhone, Quickdraw, dashboard };
})();
mods["sim"] = (function () {
// The demo: a hair studio with enquiries in the evening, a missed call during an appointment
// and a question nobody wrote an answer for. Used by the in-browser demo on GitHub Pages, the
// tests and the screenshots. All made up, and nothing is sent.

const DEMO_NOW = Date.parse('2026-12-16T15:05:00Z'); // a Wednesday, 10:05 in Toronto
const T = (iso) => Date.parse(iso);

const SERVICES = [
  { name: 'Cut', minutes: 45, price: '$65', keywords: 'haircut, hair cut, trim' },
  { name: 'Cut and colour', minutes: 120, price: 'from $160', keywords: 'colour, color, dye, highlights' },
  { name: 'Blow-dry', minutes: 30, price: '$45', keywords: 'blow dry, blowdry, blowout, blow out' },
  { name: 'Balayage', minutes: 180, price: 'from $240', keywords: 'balayage, ombre' },
];
const ANSWERS = [
  { title: 'Gift cards', keywords: 'gift card, gift cards, voucher, gift certificate', text: 'Yes. Gift cards come in any amount, in the studio or by text.' },
  { title: 'Parking', keywords: 'parking, park, car', text: 'There\'s free parking behind the studio, off Lippincott St.' },
  { title: 'Opening hours', keywords: 'open, hours, close, closing', text: 'We\'re open Tuesday to Saturday, 9 to 6.' },
  { title: 'Cancelling', keywords: 'cancellation, cancel policy, late, deposit', text: 'Please give us 24 hours\' notice to move or cancel. There\'s no deposit.' },
  { title: 'Kids', keywords: 'kids, kid, child, children, son, daughter', text: 'We cut kids\' hair too. A kids cut is $35, about 30 minutes.' },
];

/** clock is { t }, the same clock the Quickdraw instance reads. */
async function demoSetup(n, clock) {
  const start = clock.t;
  clock.t = T('2026-12-07T15:00:00Z');
  await n.saveSettings({
    business: 'Lumen Hair Studio',
    hours: { tz: 'America/Toronto', days: [2, 3, 4, 5, 6], from: '09:00', to: '18:00', length: 30, buffer: 0, noticeHours: 2, horizonDays: 14 },
    services: SERVICES, answers: ANSWERS,
    owner: { phone: '+14165550100', alerts: true, summary: true, summaryAt: '19:00' },
    missed: { on: true, forwardTo: '+14165550100', ringSeconds: 20 },
  });
  const runTo = async (ms) => { while (clock.t < ms) { clock.t = Math.min(ms, clock.t + 3600e3); await n.tick(); } };
  const story = async (when, who, replies, opts = {}) => {
    await runTo(T(when));
    clock.t = T(when);
    const { lead: l } = await n.addLead({ texts: 'yes', ...who }, opts);
    if (l.stage === 'queued') { clock.t = l.sendAt; await n.tick(); }
    for (const [mins, text] of replies) { clock.t += mins * 60e3; await n.receive(l.phone, text); }
    return l;
  };
  await story('2026-12-10T19:20:00Z', { name: 'Jordan Tan', phone: '+16475550123', source: 'Instagram', message: 'Need a cut this week' }, [[3, '1'], [30, 'Thanks!']]);
  await story('2026-12-12T23:30:00Z', { name: 'Chris Lam', phone: '+14375550172', source: 'Website form', message: 'Do you do gift cards?' }, [[4, 'great, thanks']]);
  await story('2026-12-15T02:15:00Z', { name: 'Maria Gomez', phone: '+16475550156', source: 'Google', message: 'How much for a balayage? Any Saturdays?' }, [[3, '2']]);
  await story('2026-12-15T17:41:00Z', { name: '', phone: '+16475550147', source: 'Missed call' }, [[2, 'Do you have parking?'], [1, 'Blow dry tomorrow?'], [2, '1'], [1, 'Perfect, I\'m Priya by the way']], { source: 'Missed call', missed: true });
  await story('2026-12-16T01:04:00Z', { name: 'Dana Reid', phone: '+14165550131', source: 'Website form', message: 'Do you have anything Saturday for a cut and colour?' }, [[2, '2 please!']]);
  await story('2026-12-16T12:30:00Z', { name: 'Alex Park', phone: '+14375550164', source: 'Instagram', message: 'Hi, looking for a trim' }, []);
  await story('2026-12-16T13:40:00Z', { name: 'Sam Kim', phone: '+14165550177', source: 'Website form', message: 'Can I bring my dog? She\'s very calm.' }, []);
  await runTo(T('2026-12-16T14:10:00Z'));
  await n.addLead({ name: 'Nora Haddad', phone: '416-555-0109', source: 'Phone call', message: 'Called for a cut and colour, call back after 3.' });
  const priya = n.data.leads.find((l) => l.phone === '+16475550147');
  priya.name = 'Priya N.';
  await runTo(start);
  clock.t = start;
  await n.tick();
  n.log('ok', 'Demo set up: Lumen Hair Studio, with 8 leads.');
}

return { DEMO_NOW, SERVICES, ANSWERS, demoSetup };
})();
window.QuickdrawEngine = mods;
})();

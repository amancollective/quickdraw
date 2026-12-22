// Quickdraw: new leads from your form, webhooks and missed calls, the first text, answers from
// your own information, booking, reminders, alerts and the daily summary to you, reports and the
// dashboard's routes (shared by the server and the in-browser demo).
import { newId, newSecret, sealer } from './crypto.js';
import { InputError } from './store.js';
import { request } from './http.js';
import { checkHours, freeSlots, pickOffer, label, local, at, feed, parseBusy } from './slots.js';
import { checkScript, checkServices, checkAnswers, step, opening, fill, STOP } from './chat.js';

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max = 2000) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const NUDGE_HOURS = 3, GIVE_UP_HOURS = 72;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const STAGES = { queued: 'Waiting to text', service: 'Choosing', pick: 'Picking a time', booked: 'Booked', handoff: 'Needs you', no_reply: 'No reply', stopped: 'Replied STOP', paused: 'You took over', no_text: 'Call them', closed: 'Closed' };

/** Phone numbers as +15551234567. A number without a country code gets +1. */
export function cleanPhone(s) {
  const raw = String(s ?? '').trim();
  if (!raw) return '';
  const d = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return null;
}
const first = (name) => { const f = String(name ?? '').trim().split(/\s+/)[0]; return f && !/^\+?\d/.test(f) ? f : 'there'; };

export class Quickdraw {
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
export async function dashboard(n, method, path, body = {}) {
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

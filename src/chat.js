// How Quickdraw texts a new lead: it answers from your own information (your services and
// your saved answers), offers real free times, and books. It never makes anything up: a
// question your answers don't cover goes to you. It reads replies with plain rules (a number,
// a service's name, a saved answer's keywords, a day, a time), not with a guessing model.

export const DEFAULT_SCRIPT = {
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

export function checkScript(input = {}) {
  const s = { ...DEFAULT_SCRIPT, ...input };
  const out = {};
  for (const k of Object.keys(DEFAULT_SCRIPT)) if (k !== 'handoffWords') out[k] = clean(s[k], 480) || DEFAULT_SCRIPT[k];
  if (!out.booked.includes('{when}')) throw new Error('The booked text needs {when} in it, so they know the time.');
  if (!out.offer.includes('{times}')) throw new Error('The text that offers times needs {times} in it.');
  out.handoffWords = words(s.handoffWords);
  return out;
}
/** Your services: what can be booked, how long it takes and what you say it costs. */
export function checkServices(list = []) {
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
export function checkAnswers(list = []) {
  return list.slice(0, 60).map((x, i) => {
    const title = clean(x.title, 60), text = clean(x.text, 480), kw = words(x.keywords);
    if (!title || !text || !kw.length) throw new Error(`Answer ${i + 1} needs a name, keywords and the answer.`);
    return { id: String(x.id || `an${i + 1}`).replace(/[^\w-]/g, '').slice(0, 30) || `an${i + 1}`, title, keywords: kw, text };
  });
}

export const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}:'$ ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const has = (t, w) => ` ${t} `.includes(` ${w} `);
export const STOP = /^(stop|stopall|unsubscribe|cancel|end|quit)$/;
const BOT = /\b(are you|is this|am i talking to) (a |an )?(bot|robot|ai|automated|real person|human|person|computer)\b|\b(bot|ai)\?/;
const THANKS = /^(thanks|thank you|thx|ty|great|perfect|awesome|cool|ok|okay|see you|lovely|amazing|👍|🙏)\b/;
const thanks = (t, raw) => THANKS.test(t) && t.split(' ').length <= 8 && !String(raw).includes('?');
const PRICE = /\b(how much|cost|costs|price|prices|pricing|rate|rates)\b/;
const OTHER = /\b(none|neither|other|another|different|later|next week|doesn't work|doesnt work|can't make|cant make|busy)\b/;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const length = (m) => (m < 60 ? `${m} minutes` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${(m / 60).toFixed(1).replace(/\.0$/, '')} hours`);

/** Which service a message means, by its name, its keywords or a number from the list. */
export function matchService(text, services, { byNumber = false } = {}) {
  const t = norm(text);
  if (byNumber) { const n = t.match(/^(\d{1,2})\b(?!:| ?(am|pm))/); if (n && +n[1] >= 1 && +n[1] <= services.length) return services[+n[1] - 1]; }
  // The longest name that appears wins, so "cut and colour" beats "cut".
  const named = services.filter((s) => has(t, norm(s.name))).sort((a, b) => b.name.length - a.name.length);
  if (named.length) return named[0];
  const kw = services.filter((s) => s.keywords.some((k) => has(t, k) || (k.includes(' ') && t.includes(k))));
  return kw.length === 1 ? kw[0] : null;
}
/** The saved answer a question means: the one with the most matching keywords, if just one. */
export function matchAnswer(text, answers) {
  const t = norm(text);
  const scored = answers.map((a) => ({ a, n: a.keywords.filter((k) => has(t, k) || (k.includes(' ') && t.includes(k))).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
  if (!scored.length || (scored[1] && scored[1].n === scored[0].n)) return null;
  return scored[0].a;
}
/** A day the message asks for: "saturday", "sat", "today", "tomorrow". Returns 0 to 6, or null. */
export function dayAsked(text, todayWeekday) {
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
export function step(script, conv, text, ctx) {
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
export function opening(script, message, ctx, { missed = false } = {}) {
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

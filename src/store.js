// Your business, services, answers and leads with their texts, kept in one JSON file (or in
// memory, for the demo).
import { checkScript } from './chat.js';
import { DEFAULT_HOURS } from './slots.js';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const defaultSettings = () => ({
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

export class Store {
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
export async function fileStore(dir, opts = {}) {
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

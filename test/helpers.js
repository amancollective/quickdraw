import { Store } from '../src/store.js';
import { Quickdraw } from '../src/core.js';
import * as sim from '../src/sim.js';

export const NOW = sim.DEMO_NOW;
export async function demo(opts = {}) {
  const clock = { t: opts.now ?? NOW };
  const outbox = [];
  const send = { text: async (cfg, m) => { if (opts.fail?.(m)) throw new Error(opts.fail(m)); outbox.push({ cfg, ...m }); } };
  const n = await Quickdraw.create({ store: new Store({ now: () => clock.t }), now: () => clock.t, secret: 'test', publicUrl: 'https://qd.example', send, demo: opts.demo ?? false });
  if (!opts.empty) {
    n.demo = true; // the story is played without sending
    await sim.demoSetup(n, clock);
    n.demo = opts.demo ?? false;
  }
  if (!opts.demo) await n.saveSettings({ twilio: { sid: 'AC' + 'a'.repeat(32), token: 'tok', from: '+14165550100' } });
  return { n, clock, outbox };
}
export const who = (n, name) => n.data.leads.find((a) => a.name === name);

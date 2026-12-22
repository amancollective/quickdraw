// The demo: a hair studio with enquiries in the evening, a missed call during an appointment
// and a question nobody wrote an answer for. Used by the in-browser demo on GitHub Pages, the
// tests and the screenshots. All made up, and nothing is sent.

export const DEMO_NOW = Date.parse('2026-12-16T15:05:00Z'); // a Wednesday, 10:05 in Toronto
const T = (iso) => Date.parse(iso);

export const SERVICES = [
  { name: 'Cut', minutes: 45, price: '$65', keywords: 'haircut, hair cut, trim' },
  { name: 'Cut and colour', minutes: 120, price: 'from $160', keywords: 'colour, color, dye, highlights' },
  { name: 'Blow-dry', minutes: 30, price: '$45', keywords: 'blow dry, blowdry, blowout, blow out' },
  { name: 'Balayage', minutes: 180, price: 'from $240', keywords: 'balayage, ombre' },
];
export const ANSWERS = [
  { title: 'Gift cards', keywords: 'gift card, gift cards, voucher, gift certificate', text: 'Yes. Gift cards come in any amount, in the studio or by text.' },
  { title: 'Parking', keywords: 'parking, park, car', text: 'There\'s free parking behind the studio, off Lippincott St.' },
  { title: 'Opening hours', keywords: 'open, hours, close, closing', text: 'We\'re open Tuesday to Saturday, 9 to 6.' },
  { title: 'Cancelling', keywords: 'cancellation, cancel policy, late, deposit', text: 'Please give us 24 hours\' notice to move or cancel. There\'s no deposit.' },
  { title: 'Kids', keywords: 'kids, kid, child, children, son, daughter', text: 'We cut kids\' hair too. A kids cut is $35, about 30 minutes.' },
];

/** clock is { t }, the same clock the Quickdraw instance reads. */
export async function demoSetup(n, clock) {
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

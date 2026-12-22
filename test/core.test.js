import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, who } from './helpers.js';
import { checkScript, checkServices, checkAnswers, matchService, matchAnswer, dayAsked, step } from '../src/chat.js';
import { dashboard, cleanPhone } from '../src/core.js';

const say = async (n, clock, phone, ...texts) => { for (const t of texts) { clock.t += 60e3; await n.receive(phone, t); } };
const to = (outbox, phone) => outbox.filter((m) => m.to === phone);

test('an evening enquiry gets times for the day and service it asked about, and books', async () => {
  const { n, clock, outbox } = await demo();
  clock.t = Date.parse('2026-12-17T01:30:00Z'); // Wednesday 8:30 PM in Toronto
  const { lead: l } = await n.addLead({ name: 'Ivy Chen', phone: '(416) 555-0199', texts: 'yes', message: 'Any chance of a blowout this Friday?' }, { source: 'Website form' });
  assert.equal(l.phone, '+14165550199');
  const first = to(outbox, l.phone)[0].body;
  assert.match(first, /^Hi Ivy, thanks for getting in touch with Lumen Hair Studio\. We have Fri \S+ (AM|PM) or Fri \S+ (AM|PM) for a blow-dry, about 30 minutes\. Which works\?\n1\) Fri/);
  assert.equal(to(outbox, l.phone)[0].cfg.token, 'tok', 'the sealed token is opened to send');
  assert.equal(l.stage, 'pick');
  await say(n, clock, l.phone, 'Do you have parking?');
  assert.match(to(outbox, l.phone).at(-2).body, /free parking behind the studio/);
  assert.match(to(outbox, l.phone).at(-1).body, /^Which time works\?/);
  await say(n, clock, l.phone, '2');
  assert.equal(l.stage, 'booked');
  assert.equal(l.booking.serviceName, 'Blow-dry');
  assert.match(to(outbox, l.phone).at(-1).body, /^Booked: blow-dry, Friday December 18 at/);
  assert.equal((await n.free(n.settings.services[2])).includes(l.booking.start), false, 'the time is taken');
  const busyFor = await n.free(n.settings.services[1]);
  assert.equal(busyFor.some((t) => t < l.booking.end && t + 120 * 60e3 > l.booking.start), false, 'a longer service can\'t overlap it either');
});

test('a question your answers don\'t cover goes to you, with a text to you', async () => {
  const { n, clock, outbox } = await demo();
  clock.t = Date.parse('2026-12-16T16:00:00Z');
  const { lead: l } = await n.addLead({ name: 'Max', phone: '4165550170', texts: 'yes', message: 'Can I bring my cat? He is very calm and sleeps a lot.' });
  assert.equal(l.stage, 'handoff');
  assert.match(to(outbox, l.phone)[0].body, /I'll ask the team/);
  const mine = to(outbox, '+14165550100');
  assert.match(mine.at(-1).body, /^Quickdraw: Max needs you\. Quickdraw's answers don't cover what they asked\. https:\/\/qd\.example\/app\/#\/leads\/ld_/);
  const before = outbox.length;
  await say(n, clock, l.phone, 'hello?');
  assert.equal(outbox.length, before, 'Quickdraw stays quiet once a person has it');
  await n.sendByHand(l.id, 'Sorry, no pets, except guide dogs.');
  assert.equal(l.stage, 'paused');
  await dashboard(n, 'POST', `/api/leads/${l.id}/resume`, {});
  assert.equal(l.stage, 'service');
});

test('missed calls: the caller gets a text, but only when you turned it on', async () => {
  const { n, clock, outbox } = await demo();
  clock.t = Date.parse('2026-12-16T17:41:00Z');
  const { lead: l } = await n.addLead({ phone: '+14375550111', texts: true }, { source: 'Missed call', missed: true });
  assert.equal(l.name, '+14375550111');
  assert.match(to(outbox, l.phone)[0].body, /^Hi, this is Lumen Hair Studio\. Sorry we missed your call\. You can book or ask us anything here by text\. What would you like to book\?\n1\) Cut\n2\) Cut and colour\n3\) Blow-dry\n4\) Balayage$/);
  const again = await n.addLead({ phone: '+14375550111', texts: true }, { source: 'Missed call', missed: true });
  assert.equal(again.duplicate, true, 'a second call doesn\'t text twice');
  assert.equal(to(outbox, l.phone).length, 1);
});

test('prices come from your services; times on a day they name', () => {
  const sv = checkServices([{ name: 'Cut', minutes: 45, price: '$65', keywords: 'trim' }, { name: 'Cut and colour', minutes: 120, price: 'from $160', keywords: 'colour' }]);
  const an = checkAnswers([{ title: 'Parking', keywords: 'parking', text: 'Free parking.' }, { title: 'Gift cards', keywords: 'gift card, voucher', text: 'Yes.' }]);
  assert.equal(matchService('a cut and colour on sat', sv).name, 'Cut and colour', 'the longest name wins');
  assert.equal(matchService('just a trim', sv).name, 'Cut');
  assert.equal(matchService('2', sv, { byNumber: true }).name, 'Cut and colour');
  assert.equal(matchService('2 pm', sv, { byNumber: true }), null);
  assert.equal(matchAnswer('is there parking', an).title, 'Parking');
  assert.equal(matchAnswer('do you do nails', an), null);
  assert.equal(dayAsked('any saturdays?', 3), 6);
  assert.equal(dayAsked('tomorrow', 6), 0);
  assert.equal(dayAsked('a month from now', 3), null, 'mon in month isn\'t Monday');
  const s = checkScript({});
  const ctx = { vars: { business: 'X', first_name: 'A' }, services: sv, answers: an, today: 3, label: (t) => ({ 1: 'Sat 11 AM', 2: 'Sat 2:30 PM', 3: 'Thu 1 PM', 4: 'Fri 9 AM' })[t], longLabel: String, offerTimes: (x, { day }) => (day === 6 ? [1, 2] : [3, 4]) };
  const r = step(s, { stage: 'service' }, 'how much is a cut and colour on saturday?', ctx);
  assert.equal(r.replies[0], 'Cut and colour is from $160, about 2 hours.');
  assert.match(r.replies[1], /We have Sat 11 AM or Sat 2:30 PM for a cut and colour/);
  const handoff = step(s, { stage: 'booked' }, 'I need to reschedule', ctx);
  assert.equal(handoff.patch.stage, 'handoff');
  assert.equal(step(s, { stage: 'booked' }, 'Perfect, see you Saturday', ctx).replies.length, 0, 'thanks needs no reply');
  assert.throws(() => checkServices([]), /at least one service/);
  assert.throws(() => checkScript({ offer: 'Pick one' }), /\{times\}/);
});

test('reminders, quiet hours, a nudge and the daily summary to you', async () => {
  const { n, clock, outbox } = await demo();
  clock.t = Date.parse('2026-12-18T15:00:00Z'); // Friday 10 AM
  const { lead: l } = await n.addLead({ name: 'Zoe', phone: '4165550181', texts: 'yes', message: 'cut on saturday' });
  await say(n, clock, l.phone, '1');
  assert.equal(l.stage, 'booked');
  const { lead: q } = await n.addLead({ name: 'Quinn', phone: '4165550182', texts: 'yes' });
  clock.t = Date.parse('2026-12-18T18:30:00Z');
  await n.tick();
  assert.match(to(outbox, q.phone).at(-1).body, /just checking you saw this/, 'one nudge after 3 hours');
  clock.t = Date.parse('2026-12-18T23:05:00Z'); // 6:05 PM the day before
  await n.tick();
  assert.match(to(outbox, l.phone).at(-1).body, /^Reminder: cut at Lumen Hair Studio, Saturday December 19 at/);
  clock.t = Date.parse('2026-12-19T00:01:00Z'); // 7:01 PM
  await n.tick(); await n.tick();
  const summaries = to(outbox, '+14165550100').filter((m) => /today:/.test(m.body));
  assert.equal(summaries.length, 1, 'one summary a day');
  assert.match(summaries[0].body, /^Lumen Hair Studio today: 2 new leads, 1 booked/);
  clock.t = Date.parse('2026-12-19T03:00:00Z'); // 10 PM, quiet hours
  const { lead: late } = await n.addLead({ name: 'Late', phone: '4165550183', texts: 'yes' });
  assert.equal(to(outbox, late.phone).length, 1, 'a new lead is still answered at once');
  const sent = outbox.length;
  clock.t = Date.parse('2026-12-19T05:00:00Z');
  await n.tick();
  assert.equal(outbox.length, sent, 'no nudge in quiet hours');
});

test('STOP, consent and the demo', async () => {
  const { n, clock } = await demo({ demo: true });
  assert.equal(n.data.leads.length, 8);
  assert.equal(who(n, 'Dana Reid').stage, 'booked');
  assert.equal(who(n, 'Sam Kim').stage, 'handoff');
  assert.equal(who(n, 'Nora Haddad').stage, 'no_text');
  assert.equal(who(n, 'Priya N.').missed, true);
  const st = await dashboard(n, 'GET', '/api/state');
  assert.ok(st.data.ownerTexts.length >= 2);
  const alex = who(n, 'Alex Park');
  await say(n, clock, alex.phone, 'STOP');
  assert.equal(alex.stage, 'stopped');
  await assert.rejects(n.sendByHand(alex.id, 'hi'), /replied STOP/);
  await assert.rejects(n.sendByHand(who(n, 'Nora Haddad').id, 'hi'), /didn't agree/);
  assert.equal(cleanPhone('12'), null);
  await assert.rejects(n.saveSettings({ owner: { phone: '12' } }), /mobile number/);
  await assert.rejects(n.saveSettings({ busyUrl: 'ftp://x' }), /secret iCal address/);
});

test('busy times from your own calendar are blocked', async () => {
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART:20261218T140000Z', 'DTEND:20261218T220000Z', 'SUMMARY:Off', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const { n, clock } = await demo({ empty: true });
  n.fetch = async () => new Response(ics, { status: 200 });
  await n.saveSettings({ business: 'B', hours: { tz: 'America/Toronto', days: [5], from: '09:00', to: '18:00' }, services: [{ name: 'Cut', minutes: 30 }], busyUrl: 'webcal://cal.example/private.ics' });
  clock.t = Date.parse('2026-12-17T12:00:00Z');
  const free = await n.free(n.settings.services[0]);
  const friday = free.filter((t) => t < Date.parse('2026-12-19T00:00:00Z'));
  assert.ok(friday.length > 0);
  assert.equal(friday.some((t) => t >= Date.parse('2026-12-18T14:00:00Z') && t < Date.parse('2026-12-18T22:00:00Z')), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { validTwilio } from '../src/send.js';
import { NOW } from './helpers.js';

const sign = (token, url, params) => crypto.createHmac('sha1', token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');

test('a Twilio signature covers the address and every field', () => {
  const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
  assert.equal(validTwilio('12345', 'https://example.com/myapp', params, sign('12345', 'https://example.com/myapp', params)), true);
  assert.equal(validTwilio('12345', 'https://example.com/myapp', { ...params, Digits: '9' }, sign('12345', 'https://example.com/myapp', params)), false);
});

test('the enquiry page, a lead webhook, Twilio texts and calls, the calendar feed and the dashboard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quickdraw-'));
  const outbox = [];
  const server = await createServer({ env: { QUICKDRAW_PASSWORD: 'correct horse', QUICKDRAW_PUBLIC_URL: 'https://qd.example' }, dataDir: dir, log: () => {}, now: () => NOW, sender: { text: async (c, m) => { outbox.push(m); } } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const form = typeof body === 'string';
    const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'X-Quickdraw': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}), ...headers }, body: body ? (form ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, data, headers: res.headers };
  };
  try {
    assert.equal((await call('GET', '/api/state')).status, 401);
    assert.equal((await call('POST', '/api/login', { password: 'correct horse' })).status, 200);
    await call('POST', '/api/settings', { twilio: { sid: 'AC' + 'b'.repeat(32), token: 'twilio-token', from: '+14165550100' } });
    await call('POST', '/api/settings', { business: 'Fern Clinic', hours: { tz: 'America/Toronto' }, services: [{ name: 'Massage', minutes: 60, price: '$110', keywords: 'massage' }], owner: { phone: '+14165550100' } });
    const page = await call('GET', '/enquire?utm_source=flyer');
    assert.match(page.data, /Book or ask a question/);
    assert.match(page.data, /name="source" value="flyer"/);
    assert.match(page.headers.get('content-security-policy'), /form-action 'self'/);
    assert.equal((await call('POST', '/enquire', 'name=Ann&phone=12&texts=yes')).status, 400);
    const ok = await call('POST', '/enquire', 'name=Ann%20Lee&phone=416-555-0111&texts=yes&message=massage%20please&source=flyer');
    assert.match(ok.data, /texting you now/);
    assert.match(outbox[0].body, /^Hi Ann, thanks for getting in touch with Fern Clinic\. We have .+ for a massage, about 1 hour\./);
    const noConsent = await call('POST', '/enquire', 'name=Cy%20Wu&phone=416-555-0119');
    assert.match(noConsent.data, /will call you soon/);
    assert.ok(outbox.every((m) => m.to !== '+14165550119'), 'no text without the box ticked');
    const st2 = await call('GET', '/api/state');
    assert.equal(st2.data.leads.find((l) => l.name === 'Ann Lee').source, 'flyer');
    assert.equal((await call('POST', new URL(st2.data.hookUrl).pathname.replace(/.$/, 'x'), { name: 'X', phone: '4165550112' })).status, 404);
    const h = await call('POST', new URL(st2.data.hookUrl).pathname, { name: 'Bo Diaz', phone: '4165550112', source: 'Facebook ads', sms_consent: true });
    assert.equal(h.data.texted, true);
    const h2 = await call('POST', new URL(st2.data.hookUrl).pathname, { name: 'Di Lam', phone: '4165550113', source: 'Facebook ads' });
    assert.equal(h2.data.texted, false, 'no consent field, no text');
    const post = (p, params) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sign('twilio-token', 'https://qd.example' + p, params) }, body: new URLSearchParams(params).toString() });
    const params = { From: '+14165550111', To: '+14165550100', Body: '1' };
    const unsigned = await fetch(`${base}/twilio/sms`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    assert.equal(unsigned.status, 403);
    const signed = await post('/twilio/sms', params);
    assert.equal(signed.status, 200);
    assert.match(await signed.text(), /<Response><\/Response>/);
    assert.match(outbox.filter((m) => m.to === '+14165550111').at(-1).body, /^Booked: massage, /);
    // A call: rings your phone first; with missed-call texts off, a missed caller isn't texted.
    await call('POST', '/api/settings', { missed: { on: false, forwardTo: '+14165550100', ringSeconds: 15 } });
    const ring = await (await post('/twilio/voice', { From: '+14375550190', To: '+14165550199', CallSid: 'CA1' })).text();
    assert.match(ring, /<Dial timeout="15" action="https:\/\/qd\.example\/twilio\/voice\/after" method="POST">\+14165550100<\/Dial>/);
    const off = await (await post('/twilio/voice/after', { From: '+14375550190', DialCallStatus: 'no-answer' })).text();
    assert.match(off, /<Say>Sorry, nobody at Fern Clinic can take your call right now/);
    assert.ok(outbox.every((m) => m.to !== '+14375550190'), 'no text with missed calls off');
    await call('POST', '/api/settings', { missed: { on: true } });
    const answered = await (await post('/twilio/voice/after', { From: '+14375550190', DialCallStatus: 'completed' })).text();
    assert.match(answered, /<Hangup\/>/);
    assert.ok(outbox.every((m) => m.to !== '+14375550190'), 'an answered call isn\'t texted');
    const miss = await (await post('/twilio/voice/after', { From: '+14375550190', DialCallStatus: 'no-answer' })).text();
    assert.match(miss, /<Say>Sorry we missed your call\. We&apos;ll text you right away\.<\/Say><Hangup\/>/);
    assert.match(outbox.filter((m) => m.to === '+14375550190')[0].body, /Sorry we missed your call\. You can book or ask us anything here by text\./);
    assert.equal((await post('/twilio/voice', { From: '+1' }).then((r) => r.status)), 200);
    const forged = await fetch(`${base}/twilio/voice/after`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'nope' }, body: 'From=%2B14375550191&DialCallStatus=no-answer' });
    assert.equal(forged.status, 403);
    const cal = await fetch(base + new URL(st2.data.feedUrl).pathname);
    assert.equal(cal.status, 200);
    assert.match(await cal.text(), /SUMMARY:Massage: Ann Lee/);
    server.store.flush();
    assert.equal(fs.readFileSync(path.join(dir, 'quickdraw.json'), 'utf8').includes('twilio-token'), false, 'the token is sealed');
    assert.equal((await call('GET', '/app/../server.mjs')).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

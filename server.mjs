// Runs Quickdraw.
//   /app/                        the dashboard: leads and their texts, services and answers, reports
//   /enquire                     your enquiry page
//   /hooks/lead/<key>            where a form tool, ad platform or Zapier can send new leads (JSON)
//   /twilio/sms                  where Twilio sends the texts people reply with
//   /twilio/voice                where Twilio sends calls to your number, to ring you and catch missed calls
//   /calendar/<key>.ics          bookings, for your calendar app to subscribe to
// Settings:
//   PORT, HOST                   where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   QUICKDRAW_PASSWORD             the dashboard password (needed when not on your own computer)
//   QUICKDRAW_SECRET               seals the Twilio token, and signs sign-ins. Keep it safe.
//   QUICKDRAW_PUBLIC_URL           the https address of this server, exactly as Twilio calls it
//   QUICKDRAW_DATA_DIR             where everything is kept (default ./data)
//   QUICKDRAW_TRUST_PROXY          set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Quickdraw, dashboard } from './src/core.js';
import * as pages from './src/pages.js';
import * as send from './src/send.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PUBLIC_CSP = "default-src 'none'; img-src 'self' data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'enquire.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch, sender } = {}) {
  const dir = dataDir ?? env.QUICKDRAW_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.QUICKDRAW_PASSWORD || '';
  const trustProxy = env.QUICKDRAW_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const formLimit = limiter({ max: 20, windowMs: 60 * 60e3, now });
  const hookLimit = limiter({ max: 600, windowMs: 60 * 60e3, now });
  const publicUrl = String(env.QUICKDRAW_PUBLIC_URL || '').replace(/\/$/, '');
  const quickdraw = await Quickdraw.create({
    store, secret: secret.toString('base64'), now, publicUrl,
    log: (level, text) => { if (level !== 'ok') log(text); },
    send: sender ?? { text: (cfg, m) => send.text(cfg, m, f) }, fetch: f,
  });

  const json = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const html = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': PUBLIC_CSP }); res.end(body); };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 3e6) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };
  const readForm = async (req) => Object.fromEntries(new URLSearchParams((await readRaw(req, 20000)).toString('utf8')));

  async function enquirePage(req, res, url) {
    const v = { business: quickdraw.settings.business, services: quickdraw.settings.services };
    if (req.method === 'GET' || req.method === 'HEAD') return html(res, 200, pages.enquirePage(v, { source: url.searchParams.get('source') || url.searchParams.get('utm_source') || '' }));
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
    if (!formLimit.take(remoteOf(req))) return html(res, 429, pages.enquirePage(v, { error: 'Too many tries from here. Wait an hour and try again.' }));
    const form = await readForm(req);
    if (String(form.website ?? '').trim()) return html(res, 200, pages.thanks(v, { name: String(form.name ?? 'there'), smsOk: false }));
    try {
      const r = await quickdraw.addLead({ ...form, source: form.source || 'Website form' }, { source: 'Website form' });
      return html(res, 200, pages.thanks(v, r.lead));
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      return html(res, 400, pages.enquirePage(v, { values: form, error: e.message }));
    }
  }

  async function hook(req, res, key) {
    if (!sameText(key, quickdraw.data.hookKey)) return json(res, 404, { error: 'Not found.' });
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    if (!hookLimit.take('hook')) return json(res, 429, { error: 'Too many leads this hour.' });
    const b = await readJson(req, 20000);
    const consent = b.sms_consent === true || b.sms_consent === 'true' || b.sms_consent === 'yes';
    const r = await quickdraw.addLead({ name: b.name, phone: b.phone, email: b.email, message: b.message, source: b.source, texts: consent }, { source: 'Webhook' });
    return json(res, 200, { ok: true, id: r.lead.id, duplicate: Boolean(r.duplicate), texted: r.lead.messages.some((x) => x.dir === 'out') });
  }

  const twiml = (res, inner) => { res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' }); res.end(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`); };
  const xml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
  async function signedForm(req, res, route) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return null; }
    const params = await readForm(req);
    const token = await quickdraw.twilioToken();
    if (!publicUrl || !send.validTwilio(token, `${publicUrl}${route}`, params, req.headers['x-twilio-signature'])) { log('Turned away a request that wasn\'t signed by your Twilio account. Check QUICKDRAW_PUBLIC_URL matches the address in Twilio.'); res.writeHead(403); res.end(); return null; }
    return params;
  }
  async function twilio(req, res) {
    const params = await signedForm(req, res, '/twilio/sms');
    if (!params) return;
    await quickdraw.receive(params.From, params.Body);
    return twiml(res, '');
  }
  // A call to your Twilio number rings your own phone. If nobody answers, the caller hears your
  // short message and gets a text, when you've turned missed-call texts on.
  async function voice(req, res) {
    const params = await signedForm(req, res, '/twilio/voice');
    if (!params) return;
    const m = quickdraw.settings.missed;
    if (!m.forwardTo) return await missed(res, params);
    return twiml(res, `<Dial timeout="${m.ringSeconds}" action="${xml(`${publicUrl}/twilio/voice/after`)}" method="POST">${xml(m.forwardTo)}</Dial>`);
  }
  async function voiceAfter(req, res) {
    const params = await signedForm(req, res, '/twilio/voice/after');
    if (!params) return;
    if (params.DialCallStatus === 'completed') return twiml(res, '<Hangup/>');
    return await missed(res, params);
  }
  async function missed(res, params) {
    const m = quickdraw.settings.missed;
    if (m.on && params.From && !/^(anonymous|restricted|unknown)$/i.test(params.From)) {
      try { await quickdraw.addLead({ name: params.CallerName || '', phone: params.From, texts: true }, { source: 'Missed call', missed: true }); } catch (e) { if (!(e instanceof InputError)) throw e; }
    }
    return twiml(res, `<Say>${xml(m.on ? m.message : `Sorry, nobody at ${quickdraw.settings.business} can take your call right now. Please try again later.`)}</Say><Hangup/>`);
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-quickdraw'] !== '1') return json(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return json(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return json(res, 401, { error: password ? 'That password isn\'t right.' : 'Set QUICKDRAW_PASSWORD to sign in from another device.' });
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return json(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-quickdraw'] !== '1') return json(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req);
    const r = await dashboard(quickdraw, method, route, body);
    if (r) return json(res, r.status, { passwordSet: Boolean(password), ...r.data });
    return json(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let m;
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (url.pathname === '/enquire' || url.pathname === '/enquire/') return await enquirePage(req, res, url);
      if ((m = url.pathname.match(/^\/hooks\/lead\/([A-Za-z0-9_-]{10,60})$/))) return await hook(req, res, m[1]);
      if (url.pathname === '/twilio/sms') return await twilio(req, res);
      if (url.pathname === '/twilio/voice') return await voice(req, res);
      if (url.pathname === '/twilio/voice/after') return await voiceAfter(req, res);
      if ((m = url.pathname.match(/^\/calendar\/([A-Za-z0-9_-]{10,60})\.ics$/)) && req.method === 'GET') {
        let body;
        try { body = quickdraw.calendar(m[1]); } catch { res.writeHead(404); return res.end('Not found.'); }
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      json(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, quickdraw, password });
  const timer = setInterval(() => quickdraw.tick().catch((e) => log(e)), 60e3);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Quickdraw is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No QUICKDRAW_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.QUICKDRAW_PUBLIC_URL) console.log('  No QUICKDRAW_PUBLIC_URL set, so replies from Twilio can\'t be checked and are turned away.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

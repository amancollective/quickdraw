/* Quickdraw's dashboard: leads and their texts, your services and saved answers, the texts it
   sends, reports and settings. On GitHub Pages (or with #demo) it runs a demo: the same code,
   with a made-up hair studio. You can send an enquiry or miss a call and answer as the customer,
   and nothing is sent. */
(function () {
  'use strict';
  var E = window.QuickdrawEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('quickdraw-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('quickdraw-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, clock = null;
  var ui = { busy: false, slots: null, svc: null };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function sel(options, value) { return el('select', {}, options.map(function (o) { return el('option', { value: o[0], selected: o[0] === value, text: o[1] }); })); }
  function nowMs() { return DEMO ? clock.t : Date.now(); }
  function when(iso) {
    var d = new Date(iso), s = Math.round((nowMs() - d.getTime()) / 1000);
    var t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Toronto' });
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Toronto' }) + ' ' + t;
  }
  function stageBadge(a) { return el('span', { class: 'stage ' + a.stage, text: S.stages[a.stage] || a.stage }); }

  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Quickdraw': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.data.leads) S = r.data;
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); var msg = typeof done === 'function' ? done(r) : done || r.message; if (msg) toast(msg); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }
  async function demoSetup() {
    clock = { t: E.sim.DEMO_NOW };
    var store = new E.store.Store({ now: function () { return clock.t; } });
    D = await E.core.Quickdraw.create({ store: store, now: function () { return clock.t; }, secret: 'demo-secret', publicUrl: '', demo: true });
    await E.sim.demoSetup(D, clock);
    S = D.state();
    setInterval(function () { clock.t += 1000; }, 1000);
  }

  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var v = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'leads').split('/');
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === v[0]); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    main.appendChild(v[0] === 'leads' && v[1] ? leadPage(v[1]) : v[0] === 'info' ? infoPage() : v[0] === 'texts' ? textsPage() : v[0] === 'reports' ? reportsPage() : v[0] === 'settings' ? settingsPage() : v[0] === 'logs' ? logsPage() : leadsPage());
    if (keep && $(keep)) $(keep).focus();
  }

  function row(l) {
    var last = l.messages.filter(function (m) { return m.dir !== 'form'; }).slice(-1)[0];
    var line = l.needsYou ? l.needsYou : l.stage === 'booked' && l.bookingLabel ? l.booking.serviceName + ', ' + l.bookingLabel : last ? (last.dir === 'in' ? '“' + last.text + '”' : 'Sent: ' + last.text.split('\n')[0]) : l.message ? '“' + l.message + '”' : '';
    return el('a', { class: 'app-row' + (l.needsYou ? ' needs' : ''), href: '#/leads/' + l.id }, [
      el('div', { class: 'who' }, [el('b', { text: l.name }), el('span', { class: 'meta', text: l.source + ' · ' + when(l.createdAt) })]),
      el('div', { class: 'last meta', text: line }),
      stageBadge(l),
    ]);
  }
  function leadsPage() {
    var live = function (l) { return ['stopped', 'closed'].indexOf(l.stage) < 0; };
    var needs = S.leads.filter(function (l) { return l.needsYou && live(l); });
    var coming = S.leads.filter(function (l) { return l.stage === 'booked' && l.booking && l.booking.start > nowMs() && needs.indexOf(l) < 0; }).sort(function (a, b) { return a.booking.start - b.booking.start; });
    var rest = S.leads.filter(function (l) { return needs.indexOf(l) < 0 && coming.indexOf(l) < 0; });
    var r = S.report, t = S.today;
    var section = function (title, items, empty) { return el('div', { class: 'card list' }, [el('h2', { text: title + ' (' + items.length + ')' })].concat(items.length ? items.map(row) : [el('p', { class: 'meta', text: empty })])); };
    return el('div', {}, [
      head('Leads', !DEMO ? [el('a', { class: 'btn', href: '#/leads/new', text: 'Add a phone lead' })] : []),
      !S.textReady ? el('div', { class: 'card warn' }, ['Texts can\'t go out yet. ', el('a', { href: '#/settings', text: 'Connect Twilio' }), ' first.']) : null,
      el('div', { class: 'figures card' }, [
        el('div', {}, [el('b', { text: r.medianFirst === null ? '–' : r.medianFirst < 10 ? 'Under 10s' : r.medianFirst < 60 ? r.medianFirst + 's' : Math.round(r.medianFirst / 60) + ' min' }), el('span', { text: 'From enquiry to first text' })]),
        el('div', {}, [el('b', { text: String(t.leads) }), el('span', { text: 'New leads today' })]),
        el('div', {}, [el('b', { text: String(t.booked) }), el('span', { text: 'Booked today' })]),
        el('div', {}, [el('b', { text: String(needs.length) }), el('span', { text: 'For you' })]),
      ]),
      DEMO ? tryCard() : null,
      section('Needs you', needs, 'Nothing needs you. Quickdraw is handling the rest.'),
      section('Coming up', coming, 'Nothing booked yet.'),
      section('Everyone else', rest, 'No one yet.'),
    ]);
  }
  function tryCard() {
    var name = el('input', { placeholder: 'Your name', value: 'Riley Demo' }), msg = el('input', { placeholder: 'Your message', value: 'Anything Friday for a cut?' });
    var phone = function () { return '+1416555' + String(1000 + Math.floor(Math.random() * 8999)); };
    var go = function (r) { if (r) location.hash = '#/leads/' + r.lead; };
    return el('form', { class: 'card try', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/demo/lead', { name: name.value, message: msg.value, phone: phone() }).then(go); } }, [
      el('h2', { text: 'Try it as a customer' }), el('p', { class: 'meta', text: 'Send the enquiry form, or miss a call, then answer the texts yourself on the next screen. Nothing is sent anywhere.' }),
      el('div', { class: 'inline' }, [name, msg, el('button', { class: 'btn primary', type: 'submit', text: 'Send the form' }), el('button', { class: 'btn', type: 'button', text: 'Miss a call', onclick: function () { act('POST', '/api/demo/lead', { missed: true, phone: phone() }).then(go); } })]),
    ]);
  }
  function newLeadPage() {
    var f = { name: el('input', { placeholder: 'Name' }), phone: el('input', { placeholder: 'Mobile number' }), message: el('textarea', { rows: 2, placeholder: 'What they asked for' }), ok: el('input', { type: 'checkbox' }) };
    return el('div', {}, [head('Add a phone lead', [el('a', { class: 'btn', href: '#/leads', text: 'All leads' })]),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/leads', { name: f.name.value, phone: f.phone.value, message: f.message.value, texts: f.ok.checked }).then(function (r) { if (r) location.hash = '#/leads/' + r.lead; }); } }, [
        el('div', { class: 'two-col' }, [f.name, f.phone]), f.message,
        el('label', { class: 'check' }, [f.ok, 'They agreed on the call to get texts from us']),
        el('p', { class: 'meta', text: 'With the box ticked, Quickdraw texts them now. Without it, they stay on your list to call.' }),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Add' })]),
      ])]);
  }

  function leadPage(id) {
    if (id === 'new') return newLeadPage();
    var l = S.leads.filter(function (x) { return x.id === id; })[0];
    if (!l) return el('div', {}, [head('Lead'), el('div', { class: 'card', text: 'This lead isn\'t here any more.' })]);
    var box = el('textarea', { id: 'reply', rows: 2, placeholder: 'Text ' + l.name.split(' ')[0] + ' yourself' });
    var as = el('input', { id: 'as-them', placeholder: 'Type their reply, such as 1 or a question' });
    var service = sel(S.settings.services.map(function (s) { return [s.id, s.name]; }), ui.svc || (l.service || S.settings.services[0].id));
    service.addEventListener('change', function () { ui.svc = service.value; ui.slots = null; render(); });
    var slot = el('select', {}, (ui.slots || []).map(function (s) { return el('option', { value: String(s.start), text: s.label }); }));
    var notes = el('textarea', { rows: 3, value: l.notes, placeholder: 'Notes for your team' });
    var live = ['stopped', 'closed'].indexOf(l.stage) < 0;
    var chat = el('div', { class: 'chat' }, l.messages.map(function (m) { return m.dir === 'form' ? el('div', { class: 'bubble in form' }, [el('span', { class: 'by', text: l.source + ' · ' + when(m.at) }), m.text]) : m.dir === 'note' ? el('p', { class: 'meta center', text: m.text + ' ' + when(m.at) }) : el('div', { class: 'bubble ' + m.dir + (m.status === 'failed' ? ' failed' : '') }, [el('span', { class: 'by', text: (m.dir === 'in' ? l.name.split(' ')[0] : m.by) + ' · ' + when(m.at) + (m.status === 'failed' ? ' · not sent: ' + m.error : '') }), m.text]); }));
    setTimeout(function () { chat.scrollTop = chat.scrollHeight; }, 0);
    return el('div', {}, [
      head(l.name, [el('a', { class: 'btn', href: '#/leads', text: 'All leads' })]),
      l.needsYou ? el('div', { class: 'card needs-box' }, [el('b', { text: 'Needs you: ' }), l.needsYou]) : null,
      el('div', { class: 'two-col top' }, [
        el('div', { class: 'stack' }, [
          el('div', { class: 'card' }, [
            el('div', { class: 'row' }, [el('div', {}, [el('b', { class: 'big', text: l.booking ? l.booking.serviceName : l.missed ? 'Missed call' : 'Enquiry' }), el('div', { class: 'meta', text: l.source + ' · ' + when(l.createdAt) })]), stageBadge(l)]),
            el('p', { class: 'meta', text: l.phone + (l.email ? ' · ' + l.email : '') + ' · ' + (l.smsOk ? (l.missed ? 'called you ' : 'agreed to texts ') + when(l.consentAt) : 'didn\'t agree to texts') }),
            l.booking ? el('p', {}, [el('b', { text: (l.booking.status === 'booked' ? 'Booked: ' : 'Cancelled: ') + l.booking.serviceName + ', ' + l.bookingLabel })]) : null,
          ]),
          el('div', { class: 'card stack' }, [
            el('div', { class: 'acts' }, [
              l.stage === 'paused' ? el('button', { class: 'btn small', type: 'button', text: 'Hand back to Quickdraw', onclick: function () { act('POST', '/api/leads/' + l.id + '/resume', {}); } }) : live && l.smsOk ? el('button', { class: 'btn small', type: 'button', text: 'Take over', onclick: function () { act('POST', '/api/leads/' + l.id + '/takeover', {}); } }) : null,
              l.booking && l.booking.status === 'booked' ? el('button', { class: 'btn small danger', type: 'button', text: 'Cancel the booking', onclick: function () { if (window.confirm('Cancel this booking? Quickdraw won\'t text them, so let them know.')) act('POST', '/api/leads/' + l.id + '/cancel', {}); } }) : null,
              live ? el('button', { class: 'btn small', type: 'button', text: 'Close', onclick: function () { act('POST', '/api/leads/' + l.id + '/close', {}); } }) : null,
              el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: function () { if (window.confirm('Delete ' + l.name + ' and their texts? This can\'t be undone.')) act('DELETE', '/api/leads/' + l.id).then(function (r) { if (r) location.hash = '#/leads'; }); } }),
            ]),
            live && !(l.booking && l.booking.status === 'booked') ? el('div', { class: 'stack' }, [el('h3', { text: 'Book them yourself' }), el('div', { class: 'inline' }, [service, ui.slots ? slot : null, ui.slots ? el('button', { class: 'btn primary', type: 'button', text: l.smsOk ? 'Book and text them' : 'Book', onclick: function () { act('POST', '/api/leads/' + l.id + '/book', { service: service.value, start: Number(slot.value) }, function (r) { ui.slots = null; return r.message; }); } }) : el('button', { class: 'btn', type: 'button', text: 'Show free times', onclick: async function () { try { ui.slots = (await call('GET', '/api/slots/' + service.value)).slots; ui.svc = service.value; render(); } catch (e) { toast(e.message); } } })])]) : null,
            el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/leads/' + l.id + '/notes', { notes: notes.value }); } }, [notes, el('div', {}, [el('button', { class: 'btn small', type: 'submit', text: 'Save notes' })])]),
          ]),
        ]),
        el('div', { class: 'card phone' }, [
          el('h3', { text: 'Texts' }), chat,
          l.smsOk && l.stage !== 'stopped' ? el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/leads/' + l.id + '/text', { text: box.value }); } }, [box, el('p', { class: 'meta', text: 'Sending a text yourself takes over: Quickdraw stops texting them until you hand back.' }), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: DEMO ? 'Send (demo, nothing goes)' : 'Send' })])]) : el('p', { class: 'meta', text: l.stage === 'stopped' ? 'They replied STOP, so no more texts go to them.' : 'They didn\'t agree to texts. Call them.' }),
          DEMO && l.smsOk && l.stage !== 'stopped' ? el('form', { class: 'as', onsubmit: function (e) { e.preventDefault(); if (!as.value.trim()) return; clock.t += 60e3; act('POST', '/api/demo/reply', { lead: l.id, text: as.value }, ''); } }, [el('span', { class: 'meta', text: 'Demo: reply as ' + l.name.split(' ')[0] }), el('div', { class: 'inline' }, [as, el('button', { class: 'btn', type: 'submit', text: 'Reply' })])]) : null,
        ]),
      ]),
    ]);
  }

  function infoPage() {
    var s = S.settings;
    var svRows = s.services.map(svRow), anRows = s.answers.map(anRow);
    var svBox = el('div', { class: 'stack wide' }, svRows.map(function (r) { return r.node; }));
    var anBox = el('div', { class: 'stack wide' }, anRows.map(function (r) { return r.node; }));
    var save = function () { act('POST', '/api/settings', { services: svRows.filter(function (r) { return r.alive(); }).map(function (r) { return r.value(); }), answers: anRows.filter(function (r) { return r.alive(); }).map(function (r) { return r.value(); }) }); };
    return el('div', {}, [head('Services and answers'),
      el('p', { class: 'meta wide', text: 'Quickdraw answers only from what\'s here. A question these don\'t cover goes to you instead of a guess.' }),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Services' }), el('p', { class: 'meta', text: 'What people can book, how long it takes and the price Quickdraw may give. Keywords are other words people use for it, such as trim for a cut.' }), svBox,
        el('div', { class: 'acts' }, [el('button', { class: 'btn small', type: 'button', text: 'Add a service', onclick: function () { var r = svRow({ name: '', minutes: 30, price: '', keywords: [] }); svRows.push(r); svBox.appendChild(r.node); } }), el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: save })])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Answers to common questions' }), el('p', { class: 'meta', text: 'When a message has these keywords, Quickdraw sends the answer. Write it the way you\'d text it.' }), anBox,
        el('div', { class: 'acts' }, [el('button', { class: 'btn small', type: 'button', text: 'Add an answer', onclick: function () { var r = anRow({ title: '', keywords: [], text: '' }); anRows.push(r); anBox.appendChild(r.node); } }), el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: save })])]),
    ]);
  }
  function svRow(x) {
    var name = el('input', { value: x.name, placeholder: 'Name, such as Cut' }), minutes = el('input', { value: String(x.minutes), class: 'w90' }), price = el('input', { value: x.price, placeholder: 'Price, such as $65 or from $160', class: 'w180' }), kw = el('input', { value: x.keywords.join(', '), placeholder: 'Keywords, such as haircut, trim' });
    var dead = false;
    var node = el('div', { class: 'qrow' }, [el('div', { class: 'inline' }, [name, minutes, 'minutes', price, el('button', { class: 'btn small danger', type: 'button', text: 'Remove', onclick: function () { dead = true; node.remove(); } })]), kw]);
    return { node: node, alive: function () { return !dead; }, value: function () { return { id: x.id, name: name.value, minutes: Number(minutes.value), price: price.value, keywords: kw.value }; } };
  }
  function anRow(x) {
    var title = el('input', { value: x.title, placeholder: 'Name, such as Parking' }), kw = el('input', { value: x.keywords.join(', '), placeholder: 'Keywords, such as parking, park' }), text = el('textarea', { rows: 2, value: x.text, placeholder: 'The answer' });
    var dead = false;
    var node = el('div', { class: 'qrow' }, [el('div', { class: 'inline' }, [title, kw, el('button', { class: 'btn small danger', type: 'button', text: 'Remove', onclick: function () { dead = true; node.remove(); } })]), text]);
    return { node: node, alive: function () { return !dead; }, value: function () { return { id: x.id, title: title.value, keywords: kw.value, text: text.value }; } };
  }

  function textsPage() {
    var sc = S.settings.script;
    var texts = {};
    [['intro', 'First text, before anything else', 'Use {first_name} and {business}.'], ['missed', 'First text after a missed call', 'Their name isn\'t known yet, so don\'t use {first_name}.'], ['askService', 'Asking what they\'d like to book'], ['offer', 'Offering times', 'Needs {times}. {a_service} is "a cut", {length} is "45 minutes".'], ['booked', 'Booked', 'Needs {when}. {service} is "cut".'], ['nudge', 'Nudge, 3 hours after the first text if there\'s no reply'], ['remind', 'Reminder before the appointment'], ['handoff', 'When a person needs to answer'], ['noTimes', 'When there are no free times'], ['bot', 'If they ask if it\'s a bot']].forEach(function (x) { texts[x[0]] = { label: x[1], hint: x[2], input: el('textarea', { rows: 2, value: sc[x[0]] }) }; });
    var words = el('input', { value: sc.handoffWords.join(', ') });
    return el('div', {}, [head('Texts'),
      el('form', { class: 'card stack wide', onsubmit: function (e) { e.preventDefault(); var s = { handoffWords: words.value }; Object.keys(texts).forEach(function (k) { s[k] = texts[k].input.value; }); act('POST', '/api/settings', { script: s }); } }, [
        field('Words that go straight to a person', words, 'Comma-separated, such as refund, allergy, complaint'),
      ].concat(Object.keys(texts).map(function (k) { return field(texts[k].label, texts[k].input, texts[k].hint); })).concat([el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })])])),
    ]);
  }

  function reportsPage() {
    var r = S.report;
    return el('div', {}, [head('Reports'),
      el('div', { class: 'figures card' }, [
        el('div', {}, [el('b', { text: String(r.leads) }), el('span', { text: 'Leads' })]),
        el('div', {}, [el('b', { text: r.afterHours + '%' }), el('span', { text: 'Came in while you were closed' })]),
        el('div', {}, [el('b', { text: r.leads ? Math.round((r.booked / r.leads) * 100) + '%' : '–' }), el('span', { text: 'Booked' })]),
        el('div', {}, [el('b', { text: String(r.missed) }), el('span', { text: 'Missed calls texted back' })]),
      ]),
      el('div', { class: 'card table-wrap' }, [el('table', {}, [
        el('thead', {}, [el('tr', {}, ['Source', 'Leads', 'Booked'].map(function (h, i) { return el('th', { class: i ? 'num' : '', text: h }); }))]),
        el('tbody', {}, r.sources.map(function (x) { return el('tr', {}, [el('td', { text: x.source }), el('td', { class: 'num', text: String(x.leads) }), el('td', { class: 'num', text: String(x.booked) })]); })),
      ])]),
      S.ownerTexts.length ? el('div', { class: 'card' }, [el('h2', { text: 'Texts to you (demo)' }), el('ul', { class: 'plain' }, S.ownerTexts.map(function (m) { return el('li', {}, [el('span', { class: 'meta', text: when(m.at) + ' · ' }), m.text.replace(/ https?:\/\/\S+$/, '')]); }))]) : null,
    ]);
  }

  function settingsPage() {
    var s = S.settings, h = s.hours;
    var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    var business = el('input', { value: s.business });
    var f = { tz: el('input', { value: h.tz }), from: el('input', { value: h.from, class: 'w90' }), to: el('input', { value: h.to, class: 'w90' }), buffer: el('input', { value: String(h.buffer), class: 'w90' }), notice: el('input', { value: String(h.noticeHours), class: 'w90' }), ahead: el('input', { value: String(h.horizonDays), class: 'w90' }), days: DAYS.map(function (d, i) { return el('input', { type: 'checkbox', checked: h.days.indexOf(i) >= 0 }); }) };
    var busy = el('input', { type: 'password', autocomplete: 'off', placeholder: s.busySet ? 'Saved. Paste a new one to change it, or a space to remove it.' : 'https://calendar.google.com/calendar/ical/…/private-…/basic.ics' });
    var q = { on: el('input', { type: 'checkbox', checked: s.quiet.on }), from: el('input', { value: s.quiet.from, class: 'w90' }), to: el('input', { value: s.quiet.to, class: 'w90' }), fresh: el('input', { type: 'checkbox', checked: s.quiet.answerNew !== false }) };
    var r = { day: el('input', { type: 'checkbox', checked: s.reminders.dayBefore }), hours: el('input', { value: String(s.reminders.hoursBefore), class: 'w90' }) };
    var o = { phone: el('input', { value: s.owner.phone, placeholder: '+14165550100' }), alerts: el('input', { type: 'checkbox', checked: s.owner.alerts }), summary: el('input', { type: 'checkbox', checked: s.owner.summary }), at: el('input', { value: s.owner.summaryAt, class: 'w90' }) };
    var m = { on: el('input', { type: 'checkbox', checked: s.missed.on }), fwd: el('input', { value: s.missed.forwardTo, placeholder: 'The phone that should ring' }), ring: el('input', { value: String(s.missed.ringSeconds), class: 'w90' }), msg: el('input', { value: s.missed.message }) };
    var t = { sid: el('input', { value: s.twilio.sid, placeholder: 'AC…' }), token: el('input', { type: 'password', autocomplete: 'off', placeholder: s.twilio.tokenSet ? 'Saved. Paste a new one to change it.' : 'Auth token' }), from: el('input', { value: s.twilio.from, placeholder: '+14165550100' }) };
    var dummy = function (p) { return DEMO ? 'https://<your Quickdraw>' + p : null; };
    return el('div', {}, [head('Settings'),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); var days = []; f.days.forEach(function (x, i) { if (x.checked) days.push(i); }); var b = { business: business.value, hours: { tz: f.tz.value, from: f.from.value, to: f.to.value, buffer: Number(f.buffer.value), noticeHours: Number(f.notice.value), horizonDays: Number(f.ahead.value), days: days }, quiet: { on: q.on.checked, from: q.from.value, to: q.to.value, answerNew: q.fresh.checked }, reminders: { dayBefore: r.day.checked, hoursBefore: Number(r.hours.value) } }; if (busy.value) b.busyUrl = busy.value.trim(); act('POST', '/api/settings', b, function (x) { busy.value = ''; return x.message; }); } }, [
        el('h2', { text: 'Your business and bookings' }), field('Business name', business, 'Used in every text'),
        el('div', { class: 'inline days' }, DAYS.map(function (d, i) { return el('label', { class: 'check' }, [f.days[i], d]); })),
        el('div', { class: 'inline' }, [field('Open from', f.from), field('To', f.to), field('Gap between', f.buffer), field('Notice, hours', f.notice), field('Days ahead', f.ahead), field('Time zone', f.tz)]),
        field('Your calendar\'s secret iCal address', busy, 'Optional. Busy times in it are never offered. In Google Calendar it\'s under Settings, your calendar, "Secret address in iCal format". In Outlook, publish your calendar and copy the ICS link.'),
        el('label', { class: 'check' }, [q.on, 'Quiet hours: no nudges or reminders between']), el('div', { class: 'inline' }, [q.from, 'and', q.to]),
        el('label', { class: 'check' }, [q.fresh, 'Still text a new lead at once, even in quiet hours, because they\'re waiting for it']),
        el('label', { class: 'check' }, [r.day, 'Remind them at 6 PM the day before']), el('div', { class: 'inline' }, ['And', r.hours, 'hours before (0 for none)']),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ]),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { owner: { phone: o.phone.value, alerts: o.alerts.checked, summary: o.summary.checked, summaryAt: o.at.value } }); } }, [
        el('h2', { text: 'Texts to you' }), field('Your mobile', o.phone),
        el('label', { class: 'check' }, [o.alerts, 'Text me when a lead needs me']),
        el('label', { class: 'check' }, [o.summary, 'Send me a summary each evening at']), o.at,
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ]),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { missed: { on: m.on.checked, forwardTo: m.fwd.value, ringSeconds: Number(m.ring.value), message: m.msg.value } }); } }, [
        el('h2', { text: 'Missed calls' }),
        el('p', { class: 'meta' }, ['Give out your Twilio number, or forward your business line to it, and set its "A call comes in" webhook to ', el('code', { text: dummy('/twilio/voice') || S.voiceUrl }), '. Calls ring the phone below. If nobody answers, the caller hears your message.']),
        el('div', { class: 'inline' }, [field('Ring this phone', m.fwd), field('For, seconds', m.ring)]),
        el('label', { class: 'check' }, [m.on, 'Text missed callers back, and play this message:']), m.msg,
        el('p', { class: 'meta', text: 'Off by default. Check that texting back someone who called you is allowed where you are.' }),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ]),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { twilio: { sid: t.sid.value, token: t.token.value || undefined, from: t.from.value } }); } }, [
        el('div', { class: 'row' }, [el('h2', { text: 'Twilio' }), el('span', { class: 'stage ' + (S.textReady ? 'booked' : 'stopped'), text: S.textReady ? 'Ready' : 'Not set up' })]),
        el('p', { class: 'meta', text: 'Texts go through your own Twilio number. In the US and Canada, register it for business texting (A2P 10DLC, or verify a toll-free number) first, or carriers may block your texts.' }),
        el('div', { class: 'inline' }, [field('Account SID', t.sid), field('Auth token', t.token), field('From', t.from, 'A number, or a messaging service SID')]),
        el('p', { class: 'meta' }, ['Set the number\'s "A message comes in" webhook to ', el('code', { text: dummy('/twilio/sms') || S.smsUrl }), ' (HTTP POST).']),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      ]),
      el('div', { class: 'card stack' }, [el('h2', { text: 'Lead sources' }),
        el('p', {}, ['Your enquiry page: ', el('code', { text: dummy('/enquire') || S.pageUrl }), '. Link to it from your site, Instagram and Google profile. Add ?source=instagram (or any name) to see where leads come from.']),
        el('p', {}, ['Your own forms, booking widgets and ad lead forms can send leads as JSON to ', el('code', { text: dummy('/hooks/lead/<key>') || S.hookUrl }), ', directly or through Zapier or Make. Send name, phone, and optionally message and source. Send sms_consent: true only when the form asked them to agree to texts.']),
        el('p', {}, ['Subscribe to your bookings in Google Calendar or Outlook: ', el('code', { text: dummy('/calendar/<key>.ics') || S.feedUrl })]),
      ]),
    ]);
  }
  function logsPage() {
    return el('div', {}, [head('Logs'), el('div', { class: 'card table-wrap' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { return el('tr', {}, [el('td', { class: 'meta', text: when(l.at) }), el('td', { text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function showLogin() { $('shell').hidden = true; $('login').hidden = false; $('login-password').focus(); }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Quickdraw': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { ui.slots = null; ui.svc = null; render(); $('main').focus(); });
  async function start() {
    try {
      if (DEMO) await demoSetup(); else { await call('GET', '/api/state'); setInterval(function () { if (!ui.busy && document.visibilityState === 'visible' && !document.activeElement.matches('input, textarea, select')) call('GET', '/api/state').then(render).catch(function () {}); }, 20000); }
      render();
    } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();

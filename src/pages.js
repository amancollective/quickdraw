// Your enquiry page: a plain HTML form that works without JavaScript.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function shell(title, inner, business = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/enquire.css"></head><body><main class="ap">${inner}</main><footer class="ap-foot">${esc(business)}</footer></body></html>`;
}

export function enquirePage(v, { values = {}, error = '', source = '' } = {}) {
  const val = (k) => esc(values[k] ?? '');
  return shell(`Get in touch with ${v.business}`, `
<header><p class="co">${esc(v.business)}</p><h1>Book or ask a question</h1><p class="where">${esc(v.services.map((s) => s.name).join(' · '))}</p></header>
<form method="post" action="/enquire" class="card">
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<label for="f-name">Your name<input id="f-name" name="name" autocomplete="name" required maxlength="100" value="${val('name')}"></label>
<label for="f-phone">Mobile number<input id="f-phone" name="phone" type="tel" autocomplete="tel" required maxlength="30" value="${val('phone')}"></label>
<label for="f-message">What would you like? <span class="hint">Such as a day and a service, or a question</span><textarea id="f-message" name="message" rows="3" maxlength="1000">${val('message')}</textarea></label>
<label class="check"><input type="checkbox" name="texts" value="yes"${values.texts === 'yes' ? ' checked' : ''}> Text me back about this, with free times to book. Message and data rates may apply. Reply STOP to stop.</label>
<label class="hp" aria-hidden="true">Leave this empty <input name="website" tabindex="-1" autocomplete="off"></label>
${source ? `<input type="hidden" name="source" value="${esc(source.slice(0, 60))}">` : ''}
<button type="submit">Send</button>
<p class="fine">Without the box ticked, ${esc(v.business)} will call you instead.</p>
</form>`, v.business);
}

export function thanks(v, l) {
  return shell('Thanks', `<header><p class="co">${esc(v.business)}</p><h1>Thanks, ${esc(String(l.name).split(' ')[0])}</h1></header><div class="card"><p>${l.smsOk ? 'We\'re texting you now.' : `${esc(v.business)} will call you soon.`}</p></div>`, v.business);
}

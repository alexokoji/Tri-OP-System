/* Tri-OP form embed. Paste this on any web page:
     <div data-triop-form="FORM_CODE"></div>
     <script src="https://ops.triconna.com/embed/triop-form.js" async></script>
   The form is drawn inside the page, takes the page's font, and sends its answers straight to Tri-OP (a lead, a ticket or just a response, as set in the form builder).
   Colours can be changed from the page's own CSS: --triop-accent, --triop-text, --triop-border, --triop-bg, --triop-radius. */
(function () {
  'use strict';
  if (window.TriOpForms && window.TriOpForms.loaded) { window.TriOpForms.mount(); return; }
  var me = document.currentScript || document.querySelector('script[src*="triop-form.js"]');
  var BASE = '';
  try { BASE = new URL(me.src, location.href).origin; } catch (e) { BASE = ''; }
  var uid = 0;

  var CSS = ':host{display:block;font-family:inherit;color:var(--triop-text,inherit);--a:var(--triop-accent,#008C38);--b:var(--triop-border,#c8d3cb);--r:var(--triop-radius,10px)}' +
    '*{box-sizing:border-box}.wrap{max-width:640px}h3{font-size:1.25em;margin:0 0 6px}p{margin:0 0 12px}.desc{opacity:.75}' +
    '.f{margin:0 0 14px}label,.lab{display:block;font-weight:600;margin:0 0 5px}.req{color:#b3261e}.help{font-size:.85em;opacity:.7;margin-top:4px}' +
    'input[type=text],input[type=email],input[type=tel],input[type=number],input[type=date],select,textarea{width:100%;font:inherit;color:inherit;background:var(--triop-bg,#fff);border:1px solid var(--b);border-radius:var(--r);padding:10px 12px;min-height:44px}' +
    'textarea{min-height:96px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid var(--a);outline-offset:1px;border-color:var(--a)}' +
    '.opt{display:flex;gap:8px;align-items:flex-start;margin:6px 0;font-weight:400}.opt input{margin-top:4px;accent-color:var(--a);width:18px;height:18px;flex:none}' +
    'button{font:inherit;font-weight:600;background:var(--a);color:#fff;border:0;border-radius:var(--r);padding:12px 22px;min-height:46px;cursor:pointer}button[disabled]{opacity:.6;cursor:default}' +
    '.err{background:#fdecea;color:#7a1710;border-radius:var(--r);padding:10px 12px;margin:0 0 12px}.ok{border:1px solid var(--a);border-radius:var(--r);padding:16px}' +
    '.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}.off{display:none}a{color:var(--a)}';

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in (attrs || {})) { if (k === 'text') n.textContent = attrs[k]; else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k] === true ? '' : attrs[k]); }
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  var norm = function (x) { return typeof x === 'boolean' ? (x ? 'yes' : 'no') : String(x == null ? '' : x).trim().toLowerCase(); };
  var empty = function (v) { return v == null || v === '' || (Array.isArray(v) && !v.length); };
  function holds(r, v) {
    switch (r.op) {
      case 'is_empty': return empty(v);
      case 'not_empty': return !empty(v);
      case 'is': return Array.isArray(v) ? v.some(function (x) { return norm(x) === norm(r.value); }) : !empty(v) && norm(v) === norm(r.value);
      case 'is_not': return Array.isArray(v) ? !v.some(function (x) { return norm(x) === norm(r.value); }) : norm(v) !== norm(r.value);
      case 'contains': return Array.isArray(v) ? v.some(function (x) { return norm(x) === norm(r.value); }) : norm(v).indexOf(norm(r.value)) >= 0;
      case 'gt': { var a = Number(v), b = Number(r.value); return !empty(v) && isFinite(a) && isFinite(b) && a > b; }
      case 'lt': { var c = Number(v), d = Number(r.value); return !empty(v) && isFinite(c) && isFinite(d) && c < d; }
    }
    return false;
  }
  function shown(si, ans) {
    if (!si || !si.rules || !si.rules.length) return true;
    return si.match === 'any' ? si.rules.some(function (r) { return holds(r, ans[r.field]); }) : si.rules.every(function (r) { return holds(r, ans[r.field]); });
  }
  function pixel(id, ev) {
    try {
      if (!/^\d{5,20}$/.test(String(id))) return;
      if (!window.fbq) { !function (f, b, e, v, n, t, s) { n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); }; if (!f._fbq) f._fbq = n; n.push = n; n.loaded = true; n.version = '2.0'; n.queue = []; t = b.createElement(e); t.async = true; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s); }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js'); }
      if (!window.__triopPx || window.__triopPx !== String(id)) { window.__triopPx = String(id); window.fbq('init', String(id)); window.fbq('track', 'PageView'); }
      if (ev) window.fbq('track', ev);
    } catch (e) { }
  }

  function mount(host) {
    if (host.__triop) return; host.__triop = true;
    var slug = (host.getAttribute('data-triop-form') || '').trim();
    var api = (host.getAttribute('data-api') || BASE).replace(/\/$/, '');
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = el('style'); style.textContent = CSS; root.appendChild(style);
    var box = el('div', { 'class': 'wrap' }); root.appendChild(box);
    var say = function (msg, cls) { box.textContent = ''; box.appendChild(el('p', { 'class': cls || '', text: msg })); };
    if (!slug) return say('This form has no code. Paste the code Tri-OP gave you.', 'err');
    say('Loading…');
    fetch(api + '/public/forms/' + encodeURIComponent(slug)).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        if (!x.ok) return say('This form is not available.', 'err');
        if (x.d.closed) return say(x.d.message || 'This form is no longer accepting responses.');
        draw(x.d);
      }).catch(function () { say('The form could not be loaded. Check your connection and refresh the page.', 'err'); });

    function draw(info) {
      var n = ++uid, fields = info.fields || [], wraps = {}, inputs = {};
      box.textContent = '';
      var form = el('form', { novalidate: true });
      if (info.title) box.appendChild(el('h3', { text: info.title }));
      if (info.description) box.appendChild(el('p', { 'class': 'desc', text: info.description }));
      var errBox = el('div', { 'class': 'err off', role: 'alert' });
      fields.forEach(function (f) {
        var id = 'f' + n + '_' + f.id, w = el('div', { 'class': 'f' }); wraps[f.id] = w;
        if (f.type === 'heading') { w.appendChild(el('h3', { text: f.label })); form.appendChild(w); return; }
        if (f.type === 'paragraph') { w.appendChild(el('p', { text: f.label })); form.appendChild(w); return; }
        var lab = el('label', { 'for': id, text: f.label }); if (f.required && f.type !== 'checkbox') lab.appendChild(el('span', { 'class': 'req', text: ' *' }));
        var ctl;
        if (f.type === 'textarea') ctl = el('textarea', { id: id, name: f.id, placeholder: f.placeholder || false });
        else if (f.type === 'select') { ctl = el('select', { id: id, name: f.id }, [el('option', { value: '', text: f.placeholder || 'Choose…' })].concat((f.options || []).map(function (o) { return el('option', { value: o, text: o }); }))); }
        else if (f.type === 'radio' || f.type === 'checkboxes') {
          lab = el('div', { 'class': 'lab', text: f.label }); if (f.required) lab.appendChild(el('span', { 'class': 'req', text: ' *' }));
          ctl = el('div', { id: id }, (f.options || []).map(function (o, i) { var oid = id + '_' + i; return el('label', { 'class': 'opt', 'for': oid }, [el('input', { type: f.type === 'radio' ? 'radio' : 'checkbox', id: oid, name: f.id, value: o }), el('span', { text: o })]); }));
        } else if (f.type === 'checkbox') {
          ctl = el('label', { 'class': 'opt', 'for': id }, [el('input', { type: 'checkbox', id: id, name: f.id }), el('span', { text: f.label + (f.required ? ' *' : '') })]); lab = null;
        } else {
          var t = { email: 'email', phone: 'tel', number: 'number', date: 'date' }[f.type] || 'text';
          ctl = el('input', { type: t, id: id, name: f.id, placeholder: f.placeholder || false, inputmode: f.type === 'phone' ? 'tel' : (f.type === 'number' ? 'decimal' : false), autocomplete: f.type === 'email' ? 'email' : (f.type === 'phone' ? 'tel' : false), step: f.type === 'number' ? 'any' : false });
        }
        if (lab) w.appendChild(lab); w.appendChild(ctl);
        if (f.help) w.appendChild(el('div', { 'class': 'help', text: f.help }));
        inputs[f.id] = { f: f, root: ctl }; form.appendChild(w);
      });
      var hp = el('div', { 'class': 'hp', 'aria-hidden': 'true' }, [el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' })]);
      var btn = el('button', { type: 'submit', text: info.submit_label || 'Submit' });
      form.appendChild(hp); form.appendChild(errBox); form.appendChild(btn); box.appendChild(form);

      function read(f) {
        var c = inputs[f.id].root;
        if (f.type === 'checkbox') return c.querySelector('input').checked;
        if (f.type === 'checkboxes') return [].map.call(c.querySelectorAll('input:checked'), function (i) { return i.value; });
        if (f.type === 'radio') { var r = c.querySelector('input:checked'); return r ? r.value : ''; }
        return (c.value || '').trim();
      }
      function refresh() {
        var ans = {};
        fields.forEach(function (f) {
          if (!inputs[f.id]) return;
          var show = shown(f.show_if, ans); wraps[f.id].className = show ? 'f' : 'f off';
          if (show) ans[f.id] = read(f);
        });
        return ans;
      }
      form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
      if (info.meta_pixel) pixel(info.meta_pixel.pixel_id);

      form.addEventListener('submit', function (e) {
        e.preventDefault(); errBox.className = 'err off';
        var ans = refresh(), out = {};
        for (var i = 0; i < fields.length; i++) {
          var f = fields[i]; if (!inputs[f.id] || wraps[f.id].className.indexOf('off') >= 0) continue;
          var v = ans[f.id], none = f.type === 'checkbox' ? v !== true : empty(v);
          if (none) { if (f.required) { return fail(f.label + (f.type === 'checkbox' ? ': must be ticked' : ': is required'), f); } continue; }
          out[f.id] = f.type === 'number' ? Number(v) : v;
        }
        btn.disabled = true; var was = btn.textContent; btn.textContent = 'Sending…';
        fetch(api + '/public/forms/' + encodeURIComponent(slug) + '/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: out, website: hp.querySelector('input').value || undefined }) })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (x) {
            if (!x.ok) { btn.disabled = false; btn.textContent = was; return fail(x.d && x.d.message ? [].concat(x.d.message).join(' ') : 'Something went wrong. Please try again.'); }
            done(x.d, info);
          }).catch(function () { btn.disabled = false; btn.textContent = was; fail('We could not reach the server. Check your connection and try again.'); });
      });
      function fail(msg, f) { errBox.textContent = msg; errBox.className = 'err'; if (f && inputs[f.id]) { var c = inputs[f.id].root.querySelector ? (inputs[f.id].root.querySelector('input,select,textarea') || inputs[f.id].root) : inputs[f.id].root; try { c.focus(); } catch (e) { } } }
    }

    function done(d, info) {
      box.textContent = '';
      var ok = el('div', { 'class': 'ok', role: 'status' }, [el('p', { text: d.message || 'Thank you. We have received your response.' })]);
      var go = d.redirect && d.redirect.url ? (/^https?:\/\//i.test(d.redirect.url) ? d.redirect.url : (/^\/public\/forms\//.test(d.redirect.url) ? api + d.redirect.url : '')) : '';
      box.appendChild(ok);
      if (info.meta_pixel) pixel(info.meta_pixel.pixel_id, info.meta_pixel.event || 'Lead');
      try { host.dispatchEvent(new CustomEvent('triop-form-submitted', { bubbles: true, composed: true, detail: { form: slug } })); } catch (e) { }
      if (go) {
        var wait = Math.max(Number(d.redirect.delay) || 0, info.meta_pixel ? 2 : 0);
        ok.appendChild(el('p', {}, [el('a', { href: go, target: '_top', text: 'Continue' })]));
        var open = function () { try { (window.top || window).location.assign(go); } catch (e) { location.assign(go); } };
        if (wait <= 0) open(); else setTimeout(open, wait * 1000);
      }
    }
  }

  function mountAll() { [].forEach.call(document.querySelectorAll('[data-triop-form]'), mount); }
  window.TriOpForms = { loaded: true, mount: mountAll };
  // Tell a page that holds the form in a frame how tall it is, so the frame can grow with the form.
  try { if (window.parent !== window && window.ResizeObserver) new ResizeObserver(function () { window.parent.postMessage({ triopFormHeight: document.documentElement.scrollHeight }, '*'); }).observe(document.documentElement); } catch (e) { }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll); else mountAll();
})();

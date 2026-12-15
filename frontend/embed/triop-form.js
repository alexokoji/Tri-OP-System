/* Tri-OP form embed. Paste this on any web page:
     <div data-triop-form="FORM_CODE"></div>
     <script src="https://ops.triconna.com/embed/triop-form.js" async></script>
   The form is drawn inside the page, and sends its answers straight to Tri-OP (a lead, a ticket or just a response, as set in the form builder).
   The same file draws the full-page form at https://ops.triconna.com/form/<link> (the page adds data-page="1").
   The look is set in the form builder (Branding). A form with no branding takes the page's own font and these CSS variables:
   --triop-accent, --triop-text, --triop-border, --triop-bg, --triop-radius. */
(function () {
  'use strict';
  if (window.TriOpForms && window.TriOpForms.loaded) { window.TriOpForms.mount(); return; }
  var me = document.currentScript || document.querySelector('script[src*="triop-form.js"]');
  var BASE = '';
  try { BASE = new URL(me.src, location.href).origin; } catch (e) { BASE = ''; }
  var uid = 0;

  var CSS = ':host{display:block;font-family:inherit;color:var(--tx,var(--triop-text,inherit));--a:var(--triop-accent,#008C38);--b:var(--triop-border,#c8d3cb);--r:var(--triop-radius,10px);--fs:1em}' +
    '*{box-sizing:border-box}.wrap{max-width:640px;margin:0 auto;font-size:var(--fs)}.card{border-radius:var(--r);overflow:hidden}.body{padding:0}' +
    '.themed .card{background:var(--card,transparent);box-shadow:0 1px 3px rgba(0,0,0,.12),0 1px 2px rgba(0,0,0,.08)}.themed .body{padding:20px 22px 24px}.themed .top{padding:18px 22px 6px}' +
    '.hdr{position:relative;width:100%;overflow:hidden;background:var(--hbg,transparent)}.hdr img.ban{display:block;width:100%;height:100%}.hdr .lg{position:absolute;left:0;right:0;top:0;bottom:0;display:flex;align-items:center;padding:0 22px}' +
    '.top{background:var(--hbg,transparent)}.lgrow{padding:6px 0 4px}.lgrow img,.hdr .lg img{display:block;max-width:100%;object-fit:contain}.themed .top .lgrow{margin-bottom:4px}' +
    'h1.t{font-size:var(--ts,1.5em);line-height:1.2;margin:4px 0 6px;color:var(--tc,inherit)}h3{font-size:1.15em;margin:0 0 6px;color:var(--sc,inherit)}p{margin:0 0 12px}.desc{opacity:.8;white-space:pre-wrap}' +
    '.sec{margin:6px 0 16px;padding:10px 0 4px;border-top:2px solid var(--a)}.sec h2{font-size:var(--ss,1.2em);margin:0 0 4px;color:var(--sc,inherit)}.sec p{opacity:.8;white-space:pre-wrap;margin:0 0 4px}' +
    '.f{margin:0 0 16px}label,.lab{display:block;font-weight:600;margin:0 0 5px;font-size:var(--qs,1em);color:var(--qc,inherit)}.req{color:#b3261e}.help{font-size:.85em;opacity:.7;margin-top:4px}.pts{font-weight:400;font-size:.8em;opacity:.65;margin-left:6px}' +
    'input[type=text],input[type=email],input[type=tel],input[type=number],input[type=date],select,textarea{width:100%;font:inherit;color:inherit;background:var(--triop-bg,#fff);border:1px solid var(--b);border-radius:var(--r);padding:10px 12px;min-height:44px}' +
    'textarea{min-height:96px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid var(--a);outline-offset:1px;border-color:var(--a)}' +
    '.opt{display:flex;gap:8px;align-items:flex-start;margin:6px 0;font-weight:400;font-size:1em;color:inherit}.opt input{margin-top:4px;accent-color:var(--a);width:18px;height:18px;flex:none}' +
    '.scale{display:flex;align-items:flex-end;gap:6px;flex-wrap:wrap}.scale .end{font-size:.85em;opacity:.75;max-width:30%;padding-bottom:6px}.scale .pt{display:flex;flex-direction:column;align-items:center;gap:6px;margin:0;font-weight:400;min-width:34px;cursor:pointer}.scale .pt input{accent-color:var(--a);width:20px;height:20px;margin:0}' +
    '.file{border:1px dashed var(--b);border-radius:var(--r);padding:12px}.file .st{font-size:.9em;margin-top:6px;opacity:.85}.file .st.ok{color:#1b6e36;opacity:1}.file .st.bad{color:#b3261e;opacity:1}' +
    '.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;align-items:center}.btns.center{justify-content:center}.btns.right{justify-content:flex-end}.btns.full button{flex:1}' +
    'button,a.btn{font:inherit;font-weight:600;background:var(--a);color:var(--bt,#fff);border:2px solid var(--a);border-radius:var(--br,var(--r));padding:12px 22px;min-height:46px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:8px}' +
    'button.out,a.btn.out{background:transparent;color:var(--a)}button.sec2{background:transparent;color:var(--tx,inherit);border-color:var(--b)}button[disabled]{opacity:.6;cursor:default}' +
    'a.btn.wa{background:#25D366;border-color:#25D366;color:#0b3d1d}' +
    '.prog{font-size:.85em;opacity:.75;margin:0 0 12px}.bar{height:5px;border-radius:5px;background:var(--b);margin:4px 0 14px;overflow:hidden}.bar i{display:block;height:100%;background:var(--a)}' +
    '.err{background:#fdecea;color:#7a1710;border-radius:var(--r);padding:10px 12px;margin:0 0 12px}.ok{border:1px solid var(--a);border-radius:var(--r);padding:16px}.note{background:#fff8e1;color:#5b4500;border-radius:var(--r);padding:8px 12px;margin:0 0 12px;font-size:.9em}' +
    '.score{font-size:2em;font-weight:700;margin:4px 0}.pass{display:inline-block;font-size:.85em;font-weight:600;border-radius:99px;padding:3px 10px;margin-left:8px;vertical-align:middle}.pass.y{background:#e3f4e8;color:#1b6e36}.pass.n{background:#fdecea;color:#7a1710}' +
    '.rv{border-top:1px solid var(--b);padding:8px 0;font-size:.95em}.rv b{display:block}.rv .y{color:#1b6e36}.rv .n{color:#b3261e}' +
    '.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}.off{display:none}a{color:var(--a)}@media(max-width:480px){.themed .body{padding:16px 14px 20px}.themed .top{padding:14px 14px 4px}.scale .end{max-width:100%;width:100%}}';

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
  var ACCEPT = { image: 'image/png,image/jpeg,image/gif,image/webp', document: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt' };

  /* The look: the saved branding becomes CSS variables on the form's outer box. */
  function applyTheme(wrap, t, api, pageMode) {
    if (!t) return false;
    var st = [], px = function (v) { return typeof v === 'number' ? v + 'px' : null; }, add = function (k, v) { if (v) st.push(k + ':' + v); };
    add('--a', t.button_bg); add('--bt', t.button_color); add('--tx', t.text_color); add('--qc', t.question_color); add('--tc', t.title_color); add('--sc', t.section_color);
    add('--card', t.card_bg); add('--hbg', t.header_bg); add('--fs', px(t.font_size)); add('--ts', px(t.title_size)); add('--ss', px(t.section_size)); add('--qs', px(t.question_size));
    add('--r', px(t.radius)); add('--br', px(t.button_radius)); add('font-family', t.font_family); if (t.width) add('max-width', t.width + 'px');
    wrap.setAttribute('style', st.join(';'));
    if (pageMode && t.page_bg) { try { document.documentElement.style.background = t.page_bg; document.body.style.background = t.page_bg; } catch (e) { } }
    return true;
  }
  var absUrl = function (api, u) { return u ? (/^(https?:|data:image\/)/i.test(u) ? u : api + u) : ''; };

  /* Mounts every [data-triop-form] on the page. */
  function mount(host) {
    if (host.__triop) return; host.__triop = true;
    var slug = (host.getAttribute('data-triop-form') || '').trim();
    var api = (host.getAttribute('data-api') || BASE).replace(/\/$/, '');
    var ctx = { api: api, slug: slug, page: host.hasAttribute('data-page'), preview: false, host: host };
    var box = shell(host, ctx);
    var say = function (msg, cls) { box.textContent = ''; box.appendChild(el('p', { 'class': cls || '', text: msg })); };
    if (!slug) return say('This form has no code. Paste the code Tri-OP gave you.', 'err');
    say('Loading…');
    fetch(api + '/public/forms/' + encodeURIComponent(slug)).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        if (!x.ok) return say('This form is not available.', 'err');
        if (x.d.closed) { box.textContent = ''; var w = el('div', { 'class': 'wrap' }, [el('p', { text: x.d.message || 'This form is no longer accepting responses.' })]); applyTheme(w, x.d.theme, api, ctx.page); box.appendChild(w); return; }
        draw(box, x.d, ctx);
      }).catch(function () { say('The form could not be loaded. Check your connection and refresh the page.', 'err'); });
  }
  function shell(host, ctx) {
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = el('style'); style.textContent = CSS + (ctx.page ? ':host{padding:24px 12px}' : ''); root.appendChild(style);
    var box = el('div', { 'class': 'root' }); root.appendChild(box); return box;
  }
  /* Draws a form from its saved description without sending anything: used by the form builder to preview branding and pages. */
  function preview(host, info) {
    host.textContent = ''; var h = document.createElement('div'); h.__triop = true; host.appendChild(h);
    var ctx = { api: location.origin, slug: info.slug || '', page: false, preview: true, host: h };
    var box = shell(h, ctx); draw(box, info, ctx);
  }

  function draw(outer, info, ctx) {
    var api = ctx.api, slug = ctx.slug, n = ++uid, fields = info.fields || [], wraps = {}, inputs = {}, theme = info.theme || null;
    outer.textContent = '';
    var wrap = el('div', { 'class': 'wrap' + (theme ? ' themed' : '') }); outer.appendChild(wrap);
    applyTheme(wrap, theme, api, ctx.page);
    var card = el('div', { 'class': 'card' }); wrap.appendChild(card);
    if (ctx.preview) card.appendChild(el('div', { 'class': 'note', text: 'Preview: this is how the form looks. Nothing is sent from here.' }));

    /* banner and logo */
    var logoImg = theme && theme.logo ? el('img', { src: absUrl(api, theme.logo), alt: info.company || '', style: 'height:' + (theme.logo_size || 56) + 'px' }) : null;
    var align = theme && theme.logo_align || 'left', jc = { left: 'flex-start', center: 'center', right: 'flex-end' }[align];
    if (theme && theme.header_image) {
      var hdr = el('div', { 'class': 'hdr', style: 'height:' + (theme.header_height || 160) + 'px' }, [el('img', { 'class': 'ban', src: absUrl(api, theme.header_image), alt: '', style: 'object-fit:' + (theme.header_fit || 'cover') + ';object-position:' + (theme.header_position || 'center') })]);
      if (logoImg && theme.logo_over_header) { hdr.appendChild(el('div', { 'class': 'lg', style: 'justify-content:' + jc }, [logoImg])); logoImg = null; }
      card.appendChild(hdr);
    }
    var top = el('div', { 'class': 'top' });
    if (logoImg) top.appendChild(el('div', { 'class': 'lgrow', style: 'display:flex;justify-content:' + jc }, [logoImg]));
    if (info.title) top.appendChild(el('h1', { 'class': 't', text: info.title }));
    if (info.description) top.appendChild(el('p', { 'class': 'desc', text: info.description }));
    card.appendChild(top);
    var body = el('div', { 'class': 'body' }); card.appendChild(body);

    /* split into pages at each page break; a break's own title and note head the page that follows it */
    var pages = [{ title: '', help: '', items: [] }];
    fields.forEach(function (f) {
      if (f.type === 'page_break') { if (pages[pages.length - 1].items.length || pages.length > 1) pages.push({ title: f.label, help: f.help || '', items: [] }); else { pages[0].title = f.label; pages[0].help = f.help || ''; } return; }
      pages[pages.length - 1].items.push(f);
    });
    var multi = pages.length > 1, cur = 0;
    var form = el('form', { novalidate: true }); body.appendChild(form);
    var errBox = el('div', { 'class': 'err off', role: 'alert' });
    var prog = el('div', {}), pageEls = [];

    pages.forEach(function (pg, pi) {
      var pe = el('div', { 'class': 'pg' }); pageEls.push(pe);
      if (pg.title && (multi || pg.help)) { pe.appendChild(el('div', { 'class': 'sec', style: 'margin-top:0;border-top:0;padding-top:0' }, [el('h2', { text: pg.title }), pg.help ? el('p', { text: pg.help }) : null])); }
      pg.items.forEach(function (f) {
        var id = 'f' + n + '_' + f.id, w = el('div', { 'class': 'f' }); wraps[f.id] = w;
        if (f.type === 'heading') { w.appendChild(el('h3', { text: f.label })); pe.appendChild(w); return; }
        if (f.type === 'paragraph') { w.appendChild(el('p', { text: f.label, style: 'white-space:pre-wrap' })); pe.appendChild(w); return; }
        if (f.type === 'section') { w.className = 'f'; w.appendChild(el('div', { 'class': 'sec' }, [el('h2', { text: f.label }), f.help ? el('p', { text: f.help }) : null])); pe.appendChild(w); return; }
        var lab = el('label', { 'for': id, text: f.label }); if (f.required && f.type !== 'checkbox') lab.appendChild(el('span', { 'class': 'req', text: ' *' }));
        if (f.points) lab.appendChild(el('span', { 'class': 'pts', text: '(' + f.points + (f.points === 1 ? ' point)' : ' points)') }));
        var ctl;
        if (f.type === 'textarea') ctl = el('textarea', { id: id, name: f.id, placeholder: f.placeholder || false });
        else if (f.type === 'select') { ctl = el('select', { id: id, name: f.id }, [el('option', { value: '', text: f.placeholder || 'Choose…' })].concat((f.options || []).map(function (o) { return el('option', { value: o, text: o }); }))); }
        else if (f.type === 'radio' || f.type === 'checkboxes') {
          lab = el('div', { 'class': 'lab', text: f.label }); if (f.required) lab.appendChild(el('span', { 'class': 'req', text: ' *' })); if (f.points) lab.appendChild(el('span', { 'class': 'pts', text: '(' + f.points + (f.points === 1 ? ' point)' : ' points)') }));
          ctl = el('div', { id: id }, (f.options || []).map(function (o, i) { var oid = id + '_' + i; return el('label', { 'class': 'opt', 'for': oid }, [el('input', { type: f.type === 'radio' ? 'radio' : 'checkbox', id: oid, name: f.id, value: o }), el('span', { text: o })]); }));
        } else if (f.type === 'checkbox') {
          ctl = el('label', { 'class': 'opt', 'for': id }, [el('input', { type: 'checkbox', id: id, name: f.id }), el('span', { text: f.label + (f.required ? ' *' : '') })]); lab = null;
        } else if (f.type === 'linear_scale') {
          lab = el('div', { 'class': 'lab', text: f.label }); if (f.required) lab.appendChild(el('span', { 'class': 'req', text: ' *' })); if (f.points) lab.appendChild(el('span', { 'class': 'pts', text: '(' + f.points + (f.points === 1 ? ' point)' : ' points)') }));
          var sc = f.scale || { min: 1, max: 5 }, pts = [];
          for (var v = sc.min; v <= sc.max; v++) pts.push(el('label', { 'class': 'pt', 'for': id + '_' + v }, [el('span', { text: String(v) }), el('input', { type: 'radio', id: id + '_' + v, name: f.id, value: String(v) })]));
          ctl = el('div', { id: id, 'class': 'scale', role: 'radiogroup', 'aria-label': f.label }, [sc.min_label ? el('span', { 'class': 'end', text: sc.min_label }) : null].concat(pts).concat([sc.max_label ? el('span', { 'class': 'end', text: sc.max_label }) : null]));
        } else if (f.type === 'file_upload') {
          var kinds = f.file && f.file.kinds || 'any', mb = f.file && f.file.max_mb || 10;
          var inp = el('input', { type: 'file', id: id, name: f.id, accept: ACCEPT[kinds] || false }), st = el('div', { 'class': 'st', text: (kinds === 'image' ? 'A picture' : kinds === 'document' ? 'A document' : 'A file') + ', up to ' + mb + ' MB.' });
          ctl = el('div', { 'class': 'file' }, [inp, st]); var rec = { f: f, root: ctl, file: inp, st: st, upload: '', busy: false };
          inputs[f.id] = rec; inp.addEventListener('change', function () { doUpload(rec); });
        } else {
          var t = { email: 'email', phone: 'tel', number: 'number', date: 'date' }[f.type] || 'text';
          ctl = el('input', { type: t, id: id, name: f.id, placeholder: f.placeholder || false, inputmode: f.type === 'phone' ? 'tel' : (f.type === 'number' ? 'decimal' : false), autocomplete: f.type === 'email' ? 'email' : (f.type === 'phone' ? 'tel' : false), step: f.type === 'number' ? 'any' : false });
        }
        if (lab) w.appendChild(lab); w.appendChild(ctl);
        if (f.help) w.appendChild(el('div', { 'class': 'help', text: f.help }));
        if (!inputs[f.id]) inputs[f.id] = { f: f, root: ctl }; pe.appendChild(w);
      });
      form.appendChild(pe);
    });

    function doUpload(rec) {
      var file = rec.file.files && rec.file.files[0]; rec.upload = ''; rec.st.className = 'st';
      if (!file) return;
      var mb = rec.f.file && rec.f.file.max_mb || 10;
      if (file.size > mb * 1048576) { rec.st.className = 'st bad'; rec.st.textContent = 'That file is too large. The most allowed is ' + mb + ' MB.'; rec.file.value = ''; return; }
      if (ctx.preview) { rec.st.className = 'st ok'; rec.st.textContent = 'Preview only: "' + file.name + '" is not uploaded.'; return; }
      rec.busy = true; rec.st.textContent = 'Uploading…'; var fd = new FormData(); fd.append('file', file);
      fetch(api + '/public/forms/' + encodeURIComponent(slug) + '/upload/' + encodeURIComponent(rec.f.id), { method: 'POST', body: fd })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) { rec.busy = false; if (!x.ok) { rec.file.value = ''; rec.st.className = 'st bad'; rec.st.textContent = x.d && x.d.message ? [].concat(x.d.message).join(' ') : 'The file could not be uploaded.'; return; } rec.upload = x.d.upload_id; rec.st.className = 'st ok'; rec.st.textContent = '✓ ' + x.d.name + ' uploaded'; })
        .catch(function () { rec.busy = false; rec.file.value = ''; rec.st.className = 'st bad'; rec.st.textContent = 'The file could not be uploaded. Check your connection and try again.'; });
    }

    var hp = el('div', { 'class': 'hp', 'aria-hidden': 'true' }, [el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' })]);
    form.appendChild(hp); form.appendChild(errBox);
    var align2 = theme && theme.button_align || 'left', outline = theme && theme.button_style === 'outline';
    var prev = el('button', { type: 'button', 'class': 'sec2', text: 'Previous' }), next = el('button', { type: 'button', 'class': outline ? 'out' : '', text: 'Next' });
    var btn = el('button', { type: 'submit', 'class': outline ? 'out' : '', text: info.submit_label || 'Submit' });
    var nav = el('div', { 'class': 'btns ' + (align2 === 'full' ? 'full' : align2 === 'center' ? 'center' : align2 === 'right' ? 'right' : '') }, [prev, next, btn]);
    form.appendChild(nav);
    if (info.whatsapp && info.whatsapp.url) body.appendChild(el('div', { 'class': 'btns ' + (align2 === 'center' ? 'center' : align2 === 'right' ? 'right' : ''), style: 'margin-top:14px' }, [el('a', { 'class': 'btn wa', href: info.whatsapp.url, target: '_blank', rel: 'noopener', text: '💬 ' + info.whatsapp.label })]));
    body.insertBefore(prog, form);

    function read(f) {
      var rec = inputs[f.id], c = rec.root;
      if (f.type === 'file_upload') return rec.upload;
      if (f.type === 'checkbox') return c.querySelector('input').checked;
      if (f.type === 'checkboxes') return [].map.call(c.querySelectorAll('input:checked'), function (i) { return i.value; });
      if (f.type === 'radio' || f.type === 'linear_scale') { var r = c.querySelector('input:checked'); return r ? r.value : ''; }
      return (c.value || '').trim();
    }
    function refresh() {
      var ans = {};
      fields.forEach(function (f) {
        if (!inputs[f.id]) return;
        var show = shown(f.show_if, ans); wraps[f.id].className = show ? 'f' : 'f off';
        if (show) ans[f.id] = read(f);
      });
      /* display-only items follow the conditions too */
      fields.forEach(function (f) { if (!inputs[f.id] && wraps[f.id] && f.show_if) wraps[f.id].className = shown(f.show_if, ans) ? 'f' : 'f off'; });
      return ans;
    }
    var hasQ = function (pg) { return pg.items.some(function (f) { return inputs[f.id]; }); };
    var pageOpen = function (i) { var pg = pages[i]; return !hasQ(pg) || pg.items.some(function (f) { return inputs[f.id] && wraps[f.id].className.indexOf('off') < 0; }); };
    function step(dir) { var i = cur + dir; while (i >= 0 && i < pages.length && !pageOpen(i)) i += dir; return i >= 0 && i < pages.length ? i : -1; }
    function show() {
      pageEls.forEach(function (p, i) { p.className = i === cur ? 'pg' : 'pg off'; });
      var nx = step(1), pv = step(-1);
      prev.className = 'sec2' + (pv < 0 || !multi ? ' off' : ''); next.className = (outline ? 'out' : '') + (nx < 0 ? ' off' : ''); btn.className = (outline ? 'out' : '') + (nx >= 0 ? ' off' : '');
      prog.textContent = '';
      if (multi) { var open = pages.map(function (_, i) { return i; }).filter(pageOpen); var at = Math.max(0, open.indexOf(cur)); prog.appendChild(el('div', { 'class': 'prog', text: 'Page ' + (at + 1) + ' of ' + open.length })); prog.appendChild(el('div', { 'class': 'bar' }, [el('i', { style: 'width:' + Math.round(((at + 1) / open.length) * 100) + '%' })])); }
    }
    function checkPage(i) {
      var ans = refresh();
      for (var k = 0; k < pages[i].items.length; k++) {
        var f = pages[i].items[k]; if (!inputs[f.id] || wraps[f.id].className.indexOf('off') >= 0) continue;
        if (f.type === 'file_upload' && inputs[f.id].busy) return fail('Please wait for the file to finish uploading.', f);
        var v = ans[f.id], none = f.type === 'checkbox' ? v !== true : empty(v);
        if (none && f.required) return fail(f.label + (f.type === 'checkbox' ? ': must be ticked' : ': is required'), f);
      }
      return true;
    }
    function toTop() { try { (ctx.host.scrollIntoView || function () { }).call(ctx.host, { block: 'start', behavior: 'smooth' }); } catch (e) { } }
    next.addEventListener('click', function () { errBox.className = 'err off'; if (!checkPage(cur)) return; var i = step(1); if (i >= 0) { cur = i; show(); toTop(); } });
    prev.addEventListener('click', function () { errBox.className = 'err off'; var i = step(-1); if (i >= 0) { cur = i; show(); toTop(); } });
    form.addEventListener('input', function () { refresh(); show(); }); form.addEventListener('change', function () { refresh(); show(); });
    refresh(); show();
    if (info.meta_pixel && !ctx.preview) pixel(info.meta_pixel.pixel_id);

    form.addEventListener('submit', function (e) {
      e.preventDefault(); errBox.className = 'err off';
      if (ctx.preview) { errBox.textContent = 'This is a preview. Nothing is sent.'; errBox.className = 'note'; return; }
      var ans = refresh(), out = {};
      for (var p = 0; p < pages.length; p++) { if (!pageOpen(p)) continue; if (!checkPage(p)) { cur = p; show(); checkPage(p); return; } }
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i]; if (!inputs[f.id] || wraps[f.id].className.indexOf('off') >= 0) continue;
        var v = ans[f.id], none = f.type === 'checkbox' ? v !== true : empty(v);
        if (none) continue;
        out[f.id] = (f.type === 'number' || f.type === 'linear_scale') ? Number(v) : v;
      }
      btn.disabled = true; var was = btn.textContent; btn.textContent = 'Sending…';
      fetch(api + '/public/forms/' + encodeURIComponent(slug) + '/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: out, website: hp.querySelector('input').value || undefined }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok) { btn.disabled = false; btn.textContent = was; return failServer(x.d && x.d.message ? [].concat(x.d.message).join(' ') : 'Something went wrong. Please try again.'); }
          done(wrap, x.d, info, ctx);
        }).catch(function () { btn.disabled = false; btn.textContent = was; fail('We could not reach the server. Check your connection and try again.'); });
    });
    function fail(msg, f) {
      errBox.textContent = msg; errBox.className = 'err';
      if (f && inputs[f.id]) { var c = inputs[f.id].root.querySelector ? (inputs[f.id].root.querySelector('input,select,textarea') || inputs[f.id].root) : inputs[f.id].root; try { c.focus(); } catch (e) { } }
      return false;
    }
    /* A message from the server starts with the question's name: go to the page that holds it. */
    function failServer(msg) {
      for (var p = 0; p < pages.length; p++) for (var k = 0; k < pages[p].items.length; k++) { var f = pages[p].items[k]; if (inputs[f.id] && msg.indexOf(f.label + ':') === 0) { cur = p; show(); return fail(msg, f); } }
      return fail(msg);
    }
  }

  function done(wrap, d, info, ctx) {
    var api = ctx.api, slug = ctx.slug, host = ctx.host;
    var card = wrap.querySelector('.card'), body = wrap.querySelector('.body');
    body.textContent = '';
    var ok = el('div', { 'class': 'ok', role: 'status' }, [el('p', { text: d.message || 'Thank you. We have received your response.' })]);
    if (d.quiz) {
      var q = d.quiz, head = el('div', { 'class': 'score', text: q.score + ' / ' + q.max + ' (' + q.percent + '%)' });
      if (q.passed !== null && q.passed !== undefined) head.appendChild(el('span', { 'class': 'pass ' + (q.passed ? 'y' : 'n'), text: q.passed ? 'Passed' : 'Not passed' }));
      ok.appendChild(head);
      (q.review || []).forEach(function (r) {
        var yours = Array.isArray(r.your_answer) ? r.your_answer.join(', ') : String(r.your_answer == null ? '' : r.your_answer);
        ok.appendChild(el('div', { 'class': 'rv' }, [el('b', { text: r.label }), el('span', { 'class': r.correct ? 'y' : 'n', text: (r.correct ? '✓ ' : '✗ ') + (yours || 'No answer') + ' · ' + r.awarded + '/' + r.points }),
          r.correct ? null : el('div', { text: 'Right answer: ' + (r.right_answer || []).join(', ') })]));
      });
    }
    body.appendChild(ok);
    var go = d.redirect && d.redirect.url ? (/^https?:\/\//i.test(d.redirect.url) ? d.redirect.url : (/^\/public\/forms\//.test(d.redirect.url) ? api + d.redirect.url : '')) : '';
    if (info.meta_pixel) pixel(info.meta_pixel.pixel_id, info.meta_pixel.event || 'Lead');
    try { host.dispatchEvent(new CustomEvent('triop-form-submitted', { bubbles: true, composed: true, detail: { form: slug } })); } catch (e) { }
    if (d.whatsapp_url && /^https:\/\/wa\.me\//.test(d.whatsapp_url) && !(go && go === d.whatsapp_url)) ok.appendChild(el('p', {}, [el('a', { 'class': 'btn wa', href: d.whatsapp_url, target: '_blank', rel: 'noopener', text: '💬 Continue on WhatsApp' })]));
    if (go) {
      var wait = Math.max(Number(d.redirect.delay) || 0, info.meta_pixel ? 2 : 0), wa = /^https:\/\/wa\.me\//.test(go);
      ok.appendChild(el('p', {}, [el('a', { 'class': wa ? 'btn wa' : '', href: go, target: wa ? '_blank' : '_top', rel: 'noopener', text: wa ? '💬 Continue on WhatsApp' : 'Continue' })]));
      var open = function () { try { (window.top || window).location.assign(go); } catch (e) { location.assign(go); } };
      if (wait <= 0) open(); else setTimeout(open, wait * 1000);
    }
    void card;
  }

  function mountAll() { [].forEach.call(document.querySelectorAll('[data-triop-form]'), mount); }
  window.TriOpForms = { loaded: true, mount: mountAll, preview: preview };
  // Tell a page that holds the form in a frame how tall it is, so the frame can grow with the form.
  try { if (window.parent !== window && window.ResizeObserver) new ResizeObserver(function () { window.parent.postMessage({ triopFormHeight: document.documentElement.scrollHeight }, '*'); }).observe(document.documentElement); } catch (e) { }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll); else mountAll();
})();

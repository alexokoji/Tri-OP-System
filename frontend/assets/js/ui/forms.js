'use strict';
/* ---------- forms ---------- */
const AUTOF = {}; const AUTOPRE = {};
function fieldHtml(f, vals, idp) {
  if (f.show && !f.show(vals)) return '';
  const v = vals[f.n] ?? f.v ?? ''; const id = idp + '-' + f.n; const req = f.req ? '<span class="req"> *</span>' : '';
  const ro = f.ro ? 'readonly' : ''; const ph = f.ph ? `placeholder="${esc(f.ph)}"` : '';
  const hint = f.hint ? `<div class="hint">${f.hint}</div>` : '';
  const o = typeof f.o === 'function' ? f.o(vals) : f.o;
  switch (f.t) {
    case 'sep': return `<div class="fsep">${esc(f.l)}</div>`;
    case 'html': return `<div>${typeof f.html === 'function' ? f.html(vals) : f.html}</div>`;
    case 'hidden': return `<input type="hidden" name="${f.n}" value="${esc(v)}">`;
    case 'radio': return `<div class="fld"><label>${esc(f.l)}${req}</label><div class="msel">${(o || []).map(x => { const [ov, ol] = Array.isArray(x) ? x : [x, x]; return `<label><input type="radio" name="${f.n}" value="${esc(ov)}" ${String(v) === String(ov) ? 'checked' : ''}> ${esc(ol)}</label>`; }).join('')}</div>${hint}</div>`;
    case 'check': return `<div class="fld chkr"><input type="checkbox" id="${id}" name="${f.n}" ${v ? 'checked' : ''} ${f.ro ? 'disabled' : ''}><label for="${id}">${esc(f.l)}</label></div>`;
    case 'textarea': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><textarea id="${id}" name="${f.n}" ${ph} ${ro}>${esc(v)}</textarea>${hint}</div>`;
    case 'select': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><select id="${id}" name="${f.n}" ${f.ro ? 'disabled' : ''} ${f.reform ? `data-reform="1"` : ''}>${opts(o || [], v, f.blank === false ? null : (f.blank ?? 'Select…'))}</select>${hint}</div>`;
    case 'multi': { const cur = Array.isArray(v) ? v : []; return `<div class="fld"><label>${esc(f.l)}${req}</label><div class="msel" data-multi="${f.n}">${(o || []).map(x => { const [ov, ol] = Array.isArray(x) ? x : [x, x]; return `<label><input type="checkbox" value="${esc(ov)}" ${f.reform ? 'data-reform="1"' : ''} ${cur.includes(ov) ? 'checked' : ''}>${esc(ol)}</label>`; }).join('')}</div>${hint}</div>`; }
    case 'file': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input type="file" id="${id}" name="${f.n}" data-file="1" ${f.max ? `data-max="${f.max}"` : ''} ${f.accept ? `accept="${f.accept}"` : ''}>${v ? `<div class="hint">Current: ${esc(vals[f.n + '_name'] || 'uploaded file')}</div>` : ''}${hint}</div>`;
    case 'money': case 'number': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input id="${id}" name="${f.n}" type="number" inputmode="decimal" step="${f.step || (f.t === 'money' ? '1' : 'any')}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} value="${esc(v)}" ${ph} ${ro}>${hint}</div>`;
    case 'date': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input id="${id}" name="${f.n}" type="date" value="${esc(v)}" ${f.min ? `min="${f.min}"` : ''} ${ro}>${hint}</div>`;
    case 'datetime': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input id="${id}" name="${f.n}" type="datetime-local" value="${esc(v)}" ${ro}>${hint}</div>`;
    case 'time': return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input id="${id}" name="${f.n}" type="time" value="${esc(v)}" ${ro}>${hint}</div>`;
    default: return `<div class="fld"><label for="${id}">${esc(f.l)}${req}</label><input id="${id}" name="${f.n}" type="${f.t || 'text'}" value="${esc(v)}" ${ph} ${ro} ${f.t === 'password' ? 'autocomplete="new-password"' : ''}>${hint}</div>`;
  }
}
function formHtml(fields, vals = {}, idp = 'f') {
  let out = '', buf = [];
  const flush = () => { if (buf.length) { out += `<div class="fgrid">${buf.join('')}</div>`; buf = []; } };
  for (const f of fields) { const h = fieldHtml(f, vals, idp); if (!h) continue; if (f.half) buf.push(h); else { flush(); out += h; } }
  flush(); return `<div class="f">${out}</div>`;
}
function readForm(root, fields, silent) {
  const vals = {}; let ok = true; $$('.fld.bad', root).forEach(e => { e.classList.remove('bad'); $('.err', e)?.remove(); });
  for (const f of fields) {
    if (['sep', 'html'].includes(f.t)) continue;
    let v;
    if (f.t === 'multi') v = $$(`[data-multi="${f.n}"] input:checked`, root).map(i => i.value);
    else if (f.t === 'radio') v = (root.querySelector(`[name="${f.n}"]:checked`) || {}).value || '';
    else { const el = root.querySelector(`[name="${f.n}"]`); if (!el) continue; v = f.t === 'check' ? el.checked : f.t === 'file' ? (el.dataset.url || undefined) : el.value; if (f.t === 'file' && el.dataset.fname) vals[f.n + '_name'] = el.dataset.fname; if (f.t === 'number' || f.t === 'money') v = v === '' ? '' : Number(v); }
    vals[f.n] = v;
    if (f.req && !silent && (v === '' || v == null || (Array.isArray(v) && !v.length))) { ok = false; const el = root.querySelector(`[name="${f.n}"],[data-multi="${f.n}"]`); const w = el?.closest('.fld'); if (w) { w.classList.add('bad'); w.insertAdjacentHTML('beforeend', `<div class="err">${esc(f.l)} is required.</div>`); } }
    if (f.vf && !silent && ok) { const m = f.vf(v, vals); if (m) { ok = false; const w = root.querySelector(`[name="${f.n}"]`)?.closest('.fld'); if (w) { w.classList.add('bad'); w.insertAdjacentHTML('beforeend', `<div class="err">${esc(m)}</div>`); } } }
  }
  return ok ? vals : null;
}
function openForm({ title, fields, vals = {}, submit = 'Save', wide, onSubmit, draft, extra = '', cancel = true }) {
  let cur = clone(vals); const dk = draft ? 'triop.draft.' + draft : null;
  if (dk) { try { const d = JSON.parse(sessionStorage.getItem(dk) || 'null'); if (d) cur = { ...cur, ...d }; } catch (e) { } }
  const id = openModal({ title, wide, body: `<form id="ovform" novalidate>${formHtml(fields, cur, 'of')}</form>`, foot: `${extra}${cancel ? '<button class="btn" data-act="ov.close" type="button">Cancel</button>' : ''}<button class="btn primary" data-act="ov.submit">${esc(submit)}</button>`, live: false });
  const e = OV.stack.find(x => x.id === id); e.fields = fields; e.onSubmit = onSubmit; e.dk = dk; e.cur = cur;
  const form = () => e.root.querySelector('form');
  e.root.addEventListener('input', () => { if (dk) { const v = readForm(form(), fields, true); sessionStorage.setItem(dk, JSON.stringify(v)); } });
  e.root.addEventListener('change', ev => {
    if (ev.target.matches('[data-file]')) { const file = ev.target.files[0]; if (!file) return; const lim = +ev.target.dataset.max || 900000; if (file.size > lim) { toast('File is larger than ' + (lim >= 1e6 ? Math.round(lim / 1e6) + ' MB' : '900 KB') + '. Choose a smaller file.', 'bad'); ev.target.value = ''; return; } const rd = new FileReader(); rd.onload = () => { ev.target.dataset.url = rd.result; ev.target.dataset.fname = file.name; }; rd.readAsDataURL(file); }
    const lookF = ev.target.matches('input[type=text],input:not([type])') && fields.find(f => f.n === ev.target.name && f.onFill);
    if (lookF) { const v = readForm(form(), fields, true); Promise.resolve(lookF.onFill(v[lookF.n], v)).then(patch => { if (!patch || !e.root.isConnected) return; Object.assign(e.cur, readForm(form(), fields, true), patch); const st = e.root.querySelector('.mb').scrollTop; e.root.querySelector('form').innerHTML = formHtml(fields, e.cur, 'of'); e.root.querySelector('.mb').scrollTop = st; }).catch(() => {}); return; }
    const fillF = ev.target.matches('select') && fields.find(f => f.n === ev.target.name && f.fill);
    if (fillF) { const v = readForm(form(), fields, true); Object.assign(e.cur, v, fillF.fill[v[fillF.n]] || {}); const st = e.root.querySelector('.mb').scrollTop; e.root.querySelector('form').innerHTML = formHtml(fields, e.cur, 'of'); e.root.querySelector('.mb').scrollTop = st; return; }
    if (ev.target.matches('select') || ev.target.matches('[type=checkbox]')) { if (ev.target.dataset.reform || fields.some(f => f.show)) { const v = readForm(form(), fields, true); const st = e.root.querySelector('.mb').scrollTop; Object.assign(e.cur, v); e.root.querySelector('form').innerHTML = formHtml(fields, e.cur, 'of'); e.root.querySelector('.mb').scrollTop = st; } }
  });
  e.root.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.tagName === 'INPUT') { ev.preventDefault(); ACT['ov.submit'](); } });
  return id;
}
ACT['ov.submit'] = () => {
  const e = OV.stack[OV.stack.length - 1]; if (!e || !e.onSubmit) return;
  const vals = readForm(e.root.querySelector('form'), e.fields); if (!vals) { toast('Check the highlighted fields.', 'warn'); return; }
  const r = e.onSubmit(vals); if (r === false) return; if (e.dk) sessionStorage.removeItem(e.dk); closeOverlay(e.id);
};
function askText(title, label, cb, { submit = 'Confirm', req = true, t = 'textarea', vals = {} } = {}) { openForm({ title, fields: [{ n: 'v', l: label, t, req }], submit, vals, onSubmit: v => cb(v.v) }); }
function autoForm(coll, id, fields, rec) {
  const key = coll + '|' + id; AUTOF[key] = fields;
  return `<div data-autosave="${key}">${formHtml(fields, rec, 'af')}<div class="saved" data-saved style="min-height:18px;margin-top:6px"></div></div>`;
}
function autosaveChange(el) {
  const box = el.closest('[data-autosave]'); if (!box) return false; const [coll, id] = box.dataset.autosave.split('|'); const fields = AUTOF[box.dataset.autosave];
  const vals = readForm(box, fields, true); const rec = DB.get(coll, id); if (!rec) return true;
  const patch = {}; for (const f of fields) if (vals[f.n] !== undefined && !['sep', 'html'].includes(f.t)) patch[f.n] = vals[f.n];
  if (AUTOPRE[coll]) AUTOPRE[coll](id, patch, rec); if (Object.keys(patch).length) DB.set(coll, id, patch); const s = $('[data-saved]', box); if (s) { s.textContent = '✓ Saved ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
  return true;
}

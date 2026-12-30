'use strict';
/* ----- Workspace (Zoho WorkDrive): what is loaded, and where the person is in the folders ----- */

const WS = { stack: [], busy: false, level: null };                      // stack: the folders opened so far [{ id, name }]
const wsCan = a => perm('workspace', a);
const wsStatus = () => DB.q('wsStatus')[0] || null;
const wsSize = n => n == null ? '' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
/* the files Tri-OP can show on the page itself */
const WS_VIEWABLE = /\.(pdf|png|jpe?g|gif|webp|svg|txt|csv|tsv|json|docx|xlsx|pptx|mp3|mp4|wav)$/i;

COLL.wsStatus = async () => { const s = await API.maybe('/zoho/status'); return s ? [{ ...s, id: 's' }] : []; };
/* The top of Workspace lists the team folders; inside a folder it lists what is in it. */
COLL.wsItems = async () => {
  const s = await API.maybe('/zoho/status'); if (!s || !s.connected) return [];            // the loaders run side by side, so this asks for itself
  try {
    if (!WS.stack.length) { const r = await API.get('/zoho/roots'); WS.note = r.note || ''; WS.level = null; return r.roots.map(x => ({ id: x.id, name: x.name, folder: true, root: true, kind: x.kind, level: x.level })); }
    WS.note = ''; const rows = []; let off = 0;
    for (let i = 0; i < 10; i++) { const r = await API.get('/zoho/folders/' + WS.stack[WS.stack.length - 1].id, { offset: off }); rows.push(...r.items); WS.level = r.level; if (r.next_offset == null) break; off = r.next_offset; }
    return rows;
  } catch (e) { WS.note = e.message || 'Zoho did not answer'; return []; }
};
NEEDS.workspace = () => ['wsStatus', 'wsItems'];

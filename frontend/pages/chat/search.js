'use strict';
/* search (CHAT-05) */
document.addEventListener('input', e => {
  if (e.target.id !== 'chsearch') return; const q = e.target.value.trim().toLowerCase(); const box = $('#msgs'); if (!box) return; if (q.length < 2) { chatRefresh(); return; }
  const vis = DB.q('channels').filter(canSeeCh).map(c => c.id); const hits = DB.q('messages').filter(m => vis.includes(m.ch) && (m.text.toLowerCase().includes(q) || (m.files || []).some(f => f.name.toLowerCase().includes(q)))).sort(by(m => m.ts, -1)).slice(0, 30);
  box.innerHTML = `<div class="small muted">${hits.length} result${hits.length === 1 ? '' : 's'} across channels and files you can see</div>` + hits.map(m => { const c = DB.get('channels', m.ch); return `<div class="msg"><div class="bd"><div class="nm"><a href="#/chat?c=${m.ch}" data-act="chat.jump" data-id="${m.ch}"><b style="font-weight:500">${esc(chName(c))}</b></a><span>${esc(userName(m.by))} · ${fmtDT(m.ts)}</span></div><div class="tx">${esc(m.text)}</div>${(m.files || []).map(f => `<span class="attach">${icon('file', 'sm')} ${esc(f.name)}</span>`).join('')}</div></div>`; }).join('');
});
ACT['chat.jump'] = el => { UI.chCur = el.dataset.id; render(); };

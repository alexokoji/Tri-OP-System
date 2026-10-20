'use strict';
/* search (CHAT-05): the server searches every channel and conversation the person can see */
let CHSEARCH = null;
document.addEventListener('input', e => {
  if (e.target.id !== 'chsearch') return; const q = e.target.value.trim(); const box = $('#msgs'); if (!box) return; clearTimeout(CHSEARCH); if (q.length < 2) { chatRefresh(); return; }
  CHSEARCH = setTimeout(async () => {
    let hits; try { hits = await API.list('/chat/search', { q }); } catch (err) { return toast(err.message, 'bad'); }
    if (($('#chsearch')?.value || '').trim() !== q || !$('#msgs')) return;
    $('#msgs').innerHTML = `<div class="small muted">${hits.length} result${hits.length === 1 ? '' : 's'} across channels and files you can see</div>` + hits.map(m => `<div class="msg"><div class="bd"><div class="nm"><a href="#/chat?c=${m.channel_id}" data-act="chat.jump" data-id="${m.channel_id}"><b style="font-weight:500">${esc(m.channel || '')}</b></a><span>${esc(m.author)} · ${fmtDT(ms(m.created_at))}</span></div><div class="tx">${esc(m.snippet || m.body)}</div></div></div>`).join('');
  }, 250);
});
ACT['chat.jump'] = el => { UI.chCur = el.dataset.id; UI.thread = null; if (ROUTE.parts[1] || ROUTE.q.c) location.hash = '#/chat'; else render(); };

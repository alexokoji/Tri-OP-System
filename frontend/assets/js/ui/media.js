'use strict';
/* ---------- pictures from the file store ----------
   Pictures (a client's passport photo, an employee's photograph) live in the private file store, so a plain <img src> cannot fetch them: the browser would
   not send the person's sign-in. Markup carries data-auth-src instead, and this file loads each picture with the sign-in and puts it in place. */
const IMG_CACHE = new Map();
const imgBlobUrl = path => { if (!IMG_CACHE.has(path)) IMG_CACHE.set(path, apiRequest('GET', path, { raw: true, query: { inline: '1' } }).then(r => r.blob()).then(b => URL.createObjectURL(b)).catch(e => { IMG_CACHE.delete(path); throw e; })); return IMG_CACHE.get(path); };
const forgetImg = fileId => { for (const k of [...IMG_CACHE.keys()]) if (k.includes(fileId)) IMG_CACHE.delete(k); };
function hydrateImgs(root) {
  (root && root.querySelectorAll ? root : document).querySelectorAll('img[data-auth-src]').forEach(img => {
    const p = img.dataset.authSrc; img.removeAttribute('data-auth-src');
    imgBlobUrl(p).then(u => { img.src = u; img.closest('.av,.profpic')?.classList.add('has-img'); }).catch(() => img.remove());
  });
}
new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches?.('img[data-auth-src]') || n.querySelector?.('img[data-auth-src]'))) { hydrateImgs(n.parentNode || document); return; } }).observe(document.documentElement, { childList: true, subtree: true });
/* A round picture of a person; the initials show until (and if) the picture arrives. */
const photoAvatar = (name, fileId, cls = '') => fileId
  ? avatar(name, 'photo ' + cls).replace(/<\/span>$/, `<img data-auth-src="/files/${esc(fileId)}/download" alt="${esc(name)}"></span>`)
  : avatar(name, cls);
/* The large photograph on a profile page. */
const profilePic = (name, fileId) => `<div class="profpic ${fileId ? 'clk' : ''}" ${fileId ? `data-act="file.view" data-url="/files/${esc(fileId)}/download" data-name="${esc(name)}.png" title="View the photograph"` : ''}><span>${esc(initials(name))}</span>${fileId ? `<img data-auth-src="/files/${esc(fileId)}/download" alt="${esc(name)}">` : ''}</div>`;
/* Opens the device's file chooser and gives back the chosen file (null if cancelled). */
function pickFile(accept) {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; if (accept) i.accept = accept; i.style.display = 'none'; document.body.appendChild(i); let done = false; const fin = f => { if (!done) { done = true; i.remove(); res(f); } }; i.addEventListener('change', () => fin(i.files[0] || null)); i.addEventListener('cancel', () => fin(null)); i.click(); });
}
/* Uploads a chosen file to the file store and returns its reference, ready to be handed to a record. */
async function uploadPicked(file) { if (!file) return null; if (file.size > 10 * 1024 * 1024) { toast('That file is larger than 10 MB. Choose a smaller one.', 'bad'); return null; } try { return await API.upload(file); } catch (e) { toast(e.message || 'The upload failed', 'bad'); return null; } }

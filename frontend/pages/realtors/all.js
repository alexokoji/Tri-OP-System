'use strict';
/* ----- all realtors: everyone in the system with their level, stage and source, filterable, plus CSV import of existing records ----- */
const RLT_LEVELS = ['Associate', 'Maverick', 'Not Yet Inducted'];
const rltLevelOf = r => r.level || 'Not Yet Inducted';
function rltAll() {
  const all = DB.q('realtors'); const n = l => all.filter(r => rltLevelOf(r) === l).length;
  const tiles = sgTiles([
    { ic: 'users', title: 'Realtors', value: all.length, sub: 'Everyone in the system' },
    { cls: 'lime', ic: 'check', title: 'Associates', value: n('Associate'), sub: 'Inducted through TARP' },
    { ic: 'star', title: 'Mavericks', value: n('Maverick'), sub: 'Promoted in Tri-Pay' },
    { cls: 'dark', ic: 'clock', title: 'Not yet inducted', value: n('Not Yet Inducted'), sub: 'Still in entry or onboarding' }
  ]);
  const seg = sgFilter('realtors-all', 'lvl', RLT_LEVELS.map(l => [l, l + (l === 'Associate' || l === 'Maverick' ? 's' : ''), n(l)]), 'All Levels');
  const rows = () => all.map(r => ({ ...r, lvl: rltLevelOf(r), uplineName: DB.get('realtors', r.upline)?.name || '' }));
  const imp = isTarpAdmin() ? `<button class="btn" data-act="rlt.import">${icon('upload', 'sm')} Import From CSV</button>` : '';
  return tiles + sgBar(seg, imp) + table({ id: 'realtors-all', title: 'Realtors', rows, ph: 'Search by name, phone, email or referral code', sort: { k: 'name', dir: 1 }, onRow: r => openRealtor(r.id),
    filters: [{ k: 'lvl', l: 'Level', o: RLT_LEVELS, get: r => r.lvl }, { k: 'stage', l: 'Stage', o: RLT_STAGES, get: r => r.stage }, { k: 'src', l: 'Source', o: RLT_SOURCES, get: r => r.source }],
    empty: 'No realtors match. Register one, or import existing realtors from a CSV file.',
    cols: [{ k: 'name', l: 'Realtor', r: r => `<div class="cellmain"><b>${esc(r.name)}</b><span>${esc(r.phone)}${r.email ? ' · ' + esc(r.email) : ''}</span></div>`, x: r => r.name },
      { k: 'lvl', l: 'Level', r: r => r.lvl === 'Maverick' ? spill('Maverick', 'dark') : r.lvl === 'Associate' ? spill('Associate', 'ok') : '<span class="pill mute nodot">Not yet</span>', x: r => r.lvl },
      { k: 'stage', l: 'Stage', r: r => stagePill(r.stage), x: r => r.stage }, { k: 'code', l: 'Referral code', r: r => r.code ? `<code>${esc(r.code)}</code>` : '—', x: r => r.code },
      { k: 'uplineName', l: 'Upline', r: r => esc(r.uplineName || '—') }, { k: 'batch', l: 'Batch', r: r => esc(r.batch || '—') }, { k: 'created', l: 'Added', sv: r => r.created, r: r => fmtDate(isoDate(r.created)), x: r => fmtDate(isoDate(r.created)) }] });
}
ACT['rlt.import'] = () => importDialog({
  title: 'Import realtors from CSV', cols: ['name', 'phone', 'email', 'level', 'stage', 'onboarding_batch', 'address', 'referral_code', 'tripay_realtor_ref', 'upline_phone', 'joined_on'],
  example: 'Ada Obi,08031234567,ada@mail.example,Associate,,Batch 3,12 Allen Ave Ikeja,ADA123,TP-001,,2024-05-20',
  validate: r => {
    if (!r.name || !r.phone) return { err: 'Name and phone are required' };
    const lv = String(r.level || '').trim().toLowerCase(); if (lv && !['associate', 'maverick'].includes(lv)) return { err: 'Level must be Associate or Maverick (or empty)' };
    if (DB.q('realtors').some(x => phoneNorm(x.phone) === phoneNorm(r.phone))) return { err: 'Already registered (same phone)' };
    return { rec: { name: r.name, phone: r.phone, email: r.email || '', level: r.level || '', stage: r.stage || '', onboarding_batch: r.onboarding_batch || '', address: r.address || '', referral_code: r.referral_code || '', tripay_realtor_ref: r.tripay_realtor_ref || '', upline_phone: r.upline_phone || '', joined_on: r.joined_on || '' } };
  },
  commit: async recs => {
    const q = x => '"' + String(x ?? '').replace(/"/g, '""') + '"'; const cols = ['name', 'phone', 'email', 'level', 'stage', 'onboarding_batch', 'address', 'referral_code', 'tripay_realtor_ref', 'upline_phone', 'joined_on'];
    const csv = cols.join(',') + '\n' + recs.map(r => cols.map(c => q(r[c])).join(',')).join('\n');
    const s = await apiAct(() => API.post('/realtors/import', { csv }), { reload: ['realtors'], render: false }); if (!s) return false;
    return `${s.created} realtors imported` + (s.duplicates ? `, ${s.duplicates} skipped as duplicates` : '') + (s.failed.length ? `, ${s.failed.length} rejected: ${s.failed.slice(0, 3).map(f => 'row ' + f.row + ' (' + f.error + ')').join('; ')}` : '');
  } });

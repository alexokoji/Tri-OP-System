'use strict';
/* ----- Marketing: ad creatives and their tracking links ----- */

const MKT_CTYPE = { video: 'Video', reel: 'Reel', graphic: 'Graphic', carousel: 'Carousel', story: 'Story', text: 'Text ad', audio: 'Audio / radio', other: 'Other' };
const MKT_VERDICT = { good: ['Performing', 'ok'], ok: ['Average', 'mute'], weak: ['Weak: consider stopping', 'bad'], early: ['Too early to say', 'info'], off: ['Switched off', 'mute'] };
const mkVerdict = v => spill((MKT_VERDICT[v] || MKT_VERDICT.early)[0], (MKT_VERDICT[v] || MKT_VERDICT.early)[1]);

/* The table that answers "which of my ads is working": clicks on each creative's links and what came of them. */
function mkCreativeTable(rows, { id = 'mkcreat', showCampaign = true, recruit = false } = {}) {
  return table({ id, title: 'Ad creatives', rows: () => rows, ph: 'Search creatives', sort: { k: 'clicks', dir: -1 }, empty: 'No ad creatives yet. Make tracking links for the first one.',
    cols: [{ k: 'name', l: 'Ad creative', r: c => `<div class="cellmain"><b>${esc(c.name)}</b><span>${esc(MKT_CTYPE[c.type] || c.type)} · ${c.links} link${c.links === 1 ? '' : 's'}${showCampaign ? ' · ' + esc(c.campaign_code || c.recruit_campaign_name || '') : ''}</span></div>`, x: c => c.name + ' ' + (c.campaign_name || c.recruit_campaign_name || '') },
      { k: 'clicks', l: 'Clicks', r: c => mkN(c.clicks), sv: c => c.clicks },
      { k: 'results', l: recruit ? 'Recruits' : 'Leads', r: c => mkN(c.results), sv: c => c.results },
      { k: 'conversion_pct', l: 'Conversion', r: c => c.conversion_pct != null ? c.conversion_pct + '%' : '<span class="muted">—</span>', sv: c => c.conversion_pct ?? -1 },
      ...(recruit ? [] : [{ k: 'sales', l: 'Sales', r: c => c.sales, sv: c => c.sales }]),
      { k: 'verdict', l: 'Verdict', r: c => mkVerdict(c.verdict), sv: c => c.verdict },
      { k: 'a', l: '', r: c => mktCan('edit') ? `<button class="btn sm" data-act="mk.creative.toggle" data-id="${c.id}" data-on="${c.active ? 1 : 0}">${c.active ? 'Switch off' : 'Switch on'}</button>` : '', x: () => '' }] });
}
/* A plain warning about the creatives that are using up clicks without bringing leads. */
function mkWeakNote(rows) {
  const weak = rows.filter(c => c.verdict === 'weak'); if (!weak.length) return '';
  return sgBanner('warn', `<b>${weak.length === 1 ? 'This ad creative is' : 'These ad creatives are'} getting clicks but few ${weak.some(c => c.recruit_campaign_id) ? 'recruits' : 'leads'} compared with the rest of the campaign:</b> ${weak.map(c => esc(c.name)).join(', ')}. Consider stopping ${weak.length === 1 ? 'it' : 'them'} so the money goes to the ones that work.`);
}

function mktLinks() {
  const creatives = DB.q('mktCreatives'); const rows = DB.q('mktLinks').map(k => ({ ...k, url: mktOrigin() + k.code, results: k.recruit_campaign_id ? k.recruits : k.leads }));
  const clicks = sum(rows, r => r.clicks), leads = sum(rows, r => r.results);
  const tiles = sgTiles([{ ic: 'link', title: 'Active links', value: rows.filter(r => r.active).length, sub: rows.length + ' made · ' + creatives.length + ' ad creative' + (creatives.length === 1 ? '' : 's') }, { cls: 'lime', ic: 'eye', title: 'Clicks', value: mkN(clicks), sub: 'People who opened a link' }, { cls: 'dark', ic: 'users', title: 'Leads and recruits', value: leads, sub: clicks ? mktPct(leads, clicks) + '% of clicks turned into one' : 'No clicks yet' }]);
  return sgBanner('link', 'Name each ad creative (a reel, a graphic, a carousel) once and make a tracking link for every place you post it. Each link counts its clicks and the leads that came through it, so you can see which creative is working and stop the ones that are not.') + tiles + `<div style="height:16px"></div>` + mkWeakNote(creatives) + mkCreativeTable(creatives) + `<div style="height:16px"></div>` +
    fxTable({ id: 'mktlinks', title: 'Tracking links', rows: () => rows, ph: 'Search links', sort: { k: 'clicks', dir: -1 }, empty: 'No tracking links yet.', onRow: k => ACT['mk.link.view']({ dataset: { id: k.id } }),
      filters: [{ k: 'camp', l: 'Campaign', o: uniq(rows.map(r => r.campaign_name || r.recruit_campaign_name).filter(Boolean)), get: r => r.campaign_name || r.recruit_campaign_name }, { k: 'channel', l: 'Channel', o: uniq(rows.map(r => r.channel)), get: r => r.channel }],
      cols: [{ k: 'name', l: 'Link', r: k => `<div class="row" style="gap:10px;flex-wrap:nowrap">${rltQr(k.url, 44)}<div class="cellmain"><b>${esc(k.name)}</b><span>${esc(k.creative_name ? k.creative_name + ' · ' : '')}${esc(k.channel)} · ${esc(k.campaign_code || k.recruit_campaign_name || '')}</span></div></div>`, x: k => k.name + ' ' + k.channel + ' ' + (k.creative_name || '') + ' ' + (k.campaign_name || k.recruit_campaign_name || '') },
        { k: 'url', l: 'Short link', r: k => `<code class="small">/m/${esc(k.code)}</code>`, x: k => k.url }, { k: 'clicks', l: 'Clicks', r: k => k.clicks, sv: k => k.clicks }, { k: 'results', l: 'Leads', r: k => k.recruit_campaign_id ? k.recruits + '<small class="muted"> recruits</small>' : k.leads, sv: k => k.results },
        { k: 'active', l: 'Status', r: k => spill(k.active ? 'On' : 'Off', k.active ? 'ok' : 'mute'), sv: k => k.active ? 1 : 0 },
        { k: 'a', l: '', r: k => `<button class="btn sm" data-act="copy" data-t="${esc(k.url)}">${icon('copy', 'sm')} Copy</button>`, x: () => '' }] });
}

/* ---- making links: name the creative once, get a link for every place it will be posted ---- */
const MKT_PLACES = ['Instagram', 'Facebook', 'TikTok', 'YouTube', 'X (Twitter)', 'LinkedIn', 'WhatsApp', 'Google Ads', 'Email', 'SMS', 'Website', 'Radio', 'Other'];
/* the registration form a recruitment link sends people to */
const mkRecruitUrl = rc => location.origin + '/#/f/form-a' + (typeof rltFormKey === 'function' && rltFormKey() ? '?k=' + rltFormKey() + '&camp=' + rc.code : '?camp=' + rc.code);
ACT['mk.link'] = el => {
  const pre = el && el.dataset && el.dataset.c ? 'm:' + el.dataset.c : el && el.dataset && el.dataset.r ? 'r:' + el.dataset.r : '';
  const camps = mktPick().map(([id, l]) => ['m:' + id, l]).concat(DB.q('campaigns').filter(c => c.active !== false).map(c => ['r:' + c.id, 'Realtor recruitment: ' + c.name]));
  const existing = target => DB.q('mktCreatives').filter(c => target && (target[0] === 'm' ? c.campaign_id === target.slice(2) : c.recruit_campaign_id === target.slice(2)));
  openForm({ title: 'New tracking links', wide: true, submit: 'Make the links', vals: { target: pre, mode: 'new', channels: [] }, fields: [
    { n: 'target', l: 'Campaign', t: 'select', req: true, o: camps, reform: true, blank: 'Choose the campaign' },
    { n: 'mode', l: 'Ad creative', t: 'select', blank: false, o: v => (existing(v.target).length ? [['new', 'A new ad creative'], ['old', 'One I already named']] : [['new', 'A new ad creative']]), reform: true },
    { n: 'creative_id', l: 'Which one', t: 'select', req: true, o: v => existing(v.target).map(c => [c.id, c.name + ' (' + (MKT_CTYPE[c.type] || c.type) + ')']), show: v => v.mode === 'old' },
    { n: 'cname', l: 'Name it', req: true, ph: 'e.g. Reel 1: walkthrough of Heritage Residence', show: v => v.mode !== 'old', half: true }, { n: 'ctype', l: 'What kind is it', t: 'select', blank: false, o: Object.entries(MKT_CTYPE), show: v => v.mode !== 'old', half: true },
    { n: 'channels', l: 'Where will it be posted?', t: 'multi', req: true, o: MKT_PLACES, hint: 'You get one tracking link for each place, so you can tell where its clicks came from.' },
    { n: 'destination_url', l: 'Send people to', ph: 'Leave blank to use the campaign\'s landing page', hint: 'A full address starting with https://' }],
  onSubmit: v => { const rec = v.target.startsWith('r:'); const id = v.target.slice(2); const rc = rec ? DB.get('campaigns', id) : null;
    const body = { [rec ? 'recruit_campaign_id' : 'campaign_id']: id, channels: v.channels, destination_url: v.destination_url || (rec && rc ? mkRecruitUrl(rc) : undefined) };
    if (v.mode === 'old') body.creative_id = v.creative_id; else body.creative = { name: v.cname, type: v.ctype || 'video' };
    return apiAct(() => API.post('/marketing/links/generate', body), { reload: ['mktLinks', 'mktCreatives', 'mktCampaigns', 'mktDetail'], ok: r => r.links.length + ' tracking link' + (r.links.length === 1 ? '' : 's') + ' made for ' + (r.creative ? r.creative.name : 'the campaign') }); } });
};
ACT['mk.creative.toggle'] = el => apiAct(() => API.patch('/marketing/creatives/' + el.dataset.id, { active: el.dataset.on !== '1' }), { reload: ['mktCreatives', 'mktLinks', 'mktDetail'], ok: el.dataset.on === '1' ? 'Switched off. Its links stop working.' : 'Switched on' });

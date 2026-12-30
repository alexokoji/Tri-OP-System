'use strict';
/* ----- Marketing: loaders (COLL), what each route needs (NEEDS) and shared helpers ----- */

const MKT_OBJ = { leads: 'Generate leads', sales: 'Drive sales', awareness: 'Brand awareness', events: 'Event', retention: 'Client retention', recruitment: 'Recruit realtors' };
const MKT_STATUS = { draft: ['Draft', 'mute'], planned: ['Planned', 'info'], active: ['Active', 'ok'], paused: ['Paused', 'warn'], completed: ['Completed', 'dark'], cancelled: ['Cancelled', 'bad'] };
const MKT_CTYPES = { post: 'Social post', reel: 'Reel', video: 'Video', email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', flyer: 'Flyer', billboard: 'Billboard', radio: 'Radio', blog: 'Blog', event: 'Event', other: 'Other' };
const MKT_CSTATUS = { idea: ['Idea', 'mute'], drafting: ['Drafting', 'info'], review: ['In review', 'warn'], approved: ['Approved', 'ok'], scheduled: ['Scheduled', 'ok'], published: ['Published', 'dark'], cancelled: ['Cancelled', 'bad'] };
const MKT_CHANNELS = ['Instagram', 'Facebook', 'TikTok', 'YouTube', 'X (Twitter)', 'LinkedIn', 'WhatsApp', 'Google Ads', 'Radio', 'Television', 'Billboard', 'Flyers & print', 'Influencer', 'Events', 'SMS', 'Email', 'Website', 'Referral', 'Other'];
const mktW = () => perm('marketing', 'create');
const mktCan = a => perm('marketing', a);
const mktStatus = s => spill((MKT_STATUS[s] || [s, 'mute'])[0], (MKT_STATUS[s] || [s, 'mute'])[1]);
const mktPct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
const mktX = v => v == null ? '<span class="muted">—</span>' : v;
/* kobo to a plain amount string for the screens */
const mkMoney = k => k == null ? '—' : money(naira(k));
const mkShort = k => k == null ? '—' : moneyShort(naira(k));

COLL.mktOverview = async () => { const o = await API.maybe('/marketing/overview'); return o ? [{ ...o, id: 'o' }] : []; };
COLL.mktCampaigns = async () => (await API.list('/marketing/campaigns')).map(c => ({ ...c, id: c.id }));
COLL.mktArchived = async () => (await API.list('/marketing/campaigns', { archived: 'true' })).map(c => ({ ...c, id: c.id }));
COLL.mktSpend = async () => API.list('/marketing/spend');
COLL.mktLinks = async () => API.list('/marketing/links');
COLL.mktContent = async () => API.list('/marketing/content');
COLL.mktPlatforms = async () => { const r = await API.maybe('/marketing/platforms'); return r ? [{ ...r, id: 'p' }] : []; };
COLL.mktCreatives = async () => API.list('/marketing/creatives');
COLL.mktCapture = async () => { const r = await API.maybe('/marketing/capture'); return r ? [{ ...r, id: 'c' }] : []; };
COLL.mktAudiences = async () => API.list('/marketing/audiences');
COLL.mktBroadcasts = async () => API.list('/marketing/broadcasts');
let MKT_ID = '';
COLL.mktDetail = async () => { const id = ROUTE.parts[1] === 'campaign' ? ROUTE.parts[2] : MKT_ID; MKT_ID = id || ''; if (!id) return []; try { const d = await API.get('/marketing/campaigns/' + id); const t = await API.list('/tasks', { linked_type: 'marketing_campaign', linked_id: id, page_size: 50 }); return [{ ...d, tasks: t, id }]; } catch (e) { return []; } };
const mktDetail = id => DB.q('mktDetail').find(d => d.id === id) || null;
const mktCampaign = id => DB.get('mktCampaigns', id) || DB.get('mktArchived', id) || null;
/* the ones a person can pick from (not finished or cancelled) first */
const mktPick = () => DB.q('mktCampaigns').filter(c => !['completed', 'cancelled'].includes(c.status)).map(c => [c.id, c.code + ' · ' + c.name]);

NEEDS.marketing = (parts) => {
  const tab = parts[0] || 'overview';
  if (tab === 'campaign') { if (MKT_ID !== parts[1]) DB.invalidate('mktDetail'); return ['mktCampaigns', 'mktDetail', 'estates', 'users', 'mktCapture', 'mktPlatforms', 'mktCreatives', 'campaigns', 'rltFormKey']; }
  const base = ['mktCampaigns', 'users'];
  return base.concat({ overview: ['mktOverview'], campaigns: ['estates', 'mktArchived'], spend: ['mktSpend'], links: ['mktLinks', 'mktCreatives', 'campaigns', 'rltFormKey'], content: ['mktContent'], audiences: ['mktAudiences', 'mktBroadcasts', 'estates'], capture: ['mktCapture'], platforms: ['mktPlatforms'] }[tab] || ['mktOverview']);
};

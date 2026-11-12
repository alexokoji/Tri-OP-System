import { BadRequestException } from '@nestjs/common';
import { ccfg } from './channels.config';
import { parseMeetUrl } from './google';

export type MeetingProvider = 'zoho' | 'google';

/**
 * A meeting address that can be shared in chat: Zoho Meeting (meeting.zoho.com and its regional addresses) or Google Meet.
 * Only the shape is checked. Links with a user name or password, or on any other site, are refused.
 */
export function parseMeetingUrl(raw: string): { url: string; provider: MeetingProvider } {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch { throw new BadRequestException('Paste the meeting link, for example https://meeting.zoho.com/meeting/join?key=...'); }
  if (u.protocol !== 'https:') throw new BadRequestException('The link must start with https://');
  if (u.username || u.password) throw new BadRequestException('The link must not contain a user name or password');
  const host = u.hostname.toLowerCase();
  if (/^meeting\.zoho\.(com|eu|in|com\.au|jp|ca|sa|uk|com\.cn)$/.test(host)) {
    if (u.href.length > 600) throw new BadRequestException('That link is too long');
    u.hash = '';
    return { url: u.toString(), provider: 'zoho' };
  }
  if (host === 'meet.google.com') return { url: parseMeetUrl(raw).url, provider: 'google' };
  throw new BadRequestException('That is not a Zoho Meeting link. Open Zoho Meeting, start or copy your meeting room link, and paste it here.');
}

export const meetingName = (url: string) => (/meet\.google\.com/.test(url) ? 'Google Meet' : 'Zoho Meeting');

// ───────── Zoho Meeting API ─────────

let cache: { key: string; token: string; exp: number } | null = null;
let who: { key: string; zsoid: string; presenter: string } | null = null;

const fmtStart = (d: Date, tz: string) => {
  /** Zoho wants "MMM dd, yyyy hh:mm a" in the time zone sent with it. */
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${g('month')} ${g('day')}, ${g('year')} ${g('hour')}:${g('minute')} ${g('dayPeriod')}`;
};

export const ZohoMeeting = {
  configured: () => { const z = ccfg.zoho; return !!(z.clientId && z.clientSecret && z.refreshToken); },
  missing(): string[] { const z = ccfg.zoho; return [!z.clientId && 'ZOHO_CLIENT_ID', !z.clientSecret && 'ZOHO_CLIENT_SECRET', !z.refreshToken && 'ZOHO_REFRESH_TOKEN'].filter(Boolean) as string[]; },

  async token(): Promise<string> {
    const z = ccfg.zoho; const key = `${z.clientId}|${z.refreshToken}|${z.accountsUrl}`;
    if (cache && cache.key === key && cache.exp > Date.now() + 60_000) return cache.token;
    const res = await fetch(`${z.accountsUrl}/oauth/v2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: z.refreshToken, client_id: z.clientId, client_secret: z.clientSecret, grant_type: 'refresh_token' }) });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error(`Zoho refused the sign-in (${res.status}${j.error ? ': ' + j.error : ''})`);
    cache = { key, token: j.access_token, exp: Date.now() + Number(j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  },

  /** The organisation id and the presenter. Taken from the settings when given, otherwise asked from Zoho once. */
  async identity(token: string): Promise<{ zsoid: string; presenter: string }> {
    const z = ccfg.zoho;
    if (z.zsoid && z.presenter) return { zsoid: z.zsoid, presenter: z.presenter };
    const key = `${z.apiUrl}|${z.refreshToken}`;
    if (who && who.key === key) return who;
    const res = await fetch(`${z.apiUrl}/api/v2/user.json`, { headers: { authorization: `Zoho-oauthtoken ${token}` } });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Zoho Meeting answered ${res.status} when asked who this account is`);
    const d = j.userDetails ?? j;
    const zsoid = z.zsoid || String(d.zsoid ?? d.zoid ?? ''); const presenter = z.presenter || String(d.zuid ?? d.userId ?? d.presenterId ?? '');
    if (!zsoid || !presenter) throw new Error('Zoho Meeting did not say which organisation this account belongs to. Set ZOHO_MEETING_ZSOID and ZOHO_MEETING_PRESENTER.');
    who = { key, zsoid, presenter };
    return who;
  },

  /** Makes a one-hour meeting that starts now and returns the link everyone joins with. */
  async create(topic: string): Promise<{ url: string; meetingKey: string }> {
    const z = ccfg.zoho; const token = await ZohoMeeting.token(); const id = await ZohoMeeting.identity(token);
    const res = await fetch(`${z.apiUrl}/api/v2/${encodeURIComponent(id.zsoid)}/sessions.json`, {
      method: 'POST', headers: { authorization: `Zoho-oauthtoken ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session: { topic: topic.slice(0, 100), agenda: 'Started from Tri-Connect', presenter: id.presenter, startTime: fmtStart(new Date(Date.now() + 60_000), z.timezone), duration: 3_600_000, timezone: z.timezone } }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Zoho Meeting answered ${res.status}${j?.error?.message ? ': ' + j.error.message : j?.message ? ': ' + j.message : ''}`);
    const s = j.session ?? j;
    const url = s.joinLink ?? s.joinUrl ?? s.join_link;
    if (!url) throw new Error('Zoho Meeting did not return a link');
    return { url: String(url), meetingKey: String(s.meetingKey ?? s.sessionKey ?? '') };
  },

  /** Cancels the meeting once the call is over. A failure here is not worth failing the call over. */
  async remove(meetingKey: string): Promise<void> {
    if (!meetingKey) return;
    try {
      const z = ccfg.zoho; const token = await ZohoMeeting.token(); const id = await ZohoMeeting.identity(token);
      await fetch(`${z.apiUrl}/api/v2/${encodeURIComponent(id.zsoid)}/sessions/${encodeURIComponent(meetingKey)}.json`, { method: 'DELETE', headers: { authorization: `Zoho-oauthtoken ${token}` } });
    } catch { /* leave it */ }
  },
};

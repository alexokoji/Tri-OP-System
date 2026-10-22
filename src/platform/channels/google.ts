import { BadRequestException } from '@nestjs/common';
import { createSign, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ccfg } from './channels.config';

// ───────── Drive links: what a valid link looks like ─────────

export type DriveKind = 'file' | 'folder' | 'document' | 'spreadsheet' | 'presentation' | 'form';
export interface DriveRef { url: string; drive_id: string; kind: DriveKind }

const ID = /^[A-Za-z0-9_-]{10,200}$/;
const HOSTS = new Set(['drive.google.com', 'docs.google.com']);

/**
 * Checks that a link points at a Google Drive file or folder (drive.google.com or docs.google.com) and picks out the id and kind.
 * Only the shape is checked here; whether the file exists is a separate question (see GoogleDrive.check).
 */
export function parseDriveUrl(raw: string): DriveRef {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch { throw new BadRequestException('That is not a web address. Paste the link from Google Drive (Share, then Copy link).'); }
  if (u.protocol !== 'https:') throw new BadRequestException('The link must start with https://');
  if (u.username || u.password) throw new BadRequestException('The link must not contain a user name or password');
  if (!HOSTS.has(u.hostname.toLowerCase())) throw new BadRequestException('Only Google Drive links are accepted: the address must be on drive.google.com or docs.google.com');
  if (u.href.length > 2000) throw new BadRequestException('That link is too long');
  const parts = u.pathname.split('/').filter(Boolean);
  const after = (word: string) => { const i = parts.indexOf(word); return i >= 0 ? parts[i + 1] : undefined; };
  let id: string | undefined, kind: DriveKind | undefined;
  if (u.hostname.toLowerCase() === 'docs.google.com') {
    const type = parts[0];
    const map: Record<string, DriveKind> = { document: 'document', spreadsheets: 'spreadsheet', presentation: 'presentation', forms: 'form', file: 'file' };
    if (map[type] && parts[1] === 'd') { id = parts[2] === 'e' ? parts[3] : parts[2]; kind = map[type]; }
    else if (type === 'open') { id = u.searchParams.get('id') ?? undefined; kind = 'file'; }
  } else {
    if (parts.includes('folders')) { id = after('folders'); kind = 'folder'; }
    else if (parts[0] === 'file' && parts[1] === 'd') { id = parts[2]; kind = 'file'; }
    else if (parts[0] === 'file' && parts[1] === 'u' && parts[3] === 'd') { id = parts[4]; kind = 'file'; }
    else if (['open', 'uc', 'viewer'].includes(parts[0])) { id = u.searchParams.get('id') ?? undefined; kind = 'file'; }
    else if (parts[0] === 'drive' && parts[1] === 'folders') { id = parts[2]; kind = 'folder'; }
  }
  if (!id || !kind || !ID.test(id)) throw new BadRequestException('That link does not point to a Drive file or folder. Open the file in Drive, choose Share, then Copy link.');
  u.hash = '';
  return { url: u.toString(), drive_id: id, kind };
}

/** A Google Meet address such as https://meet.google.com/abc-defg-hij. */
export function parseMeetUrl(raw: string): { url: string; code: string } {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch { throw new BadRequestException('Paste the Meet link, for example https://meet.google.com/abc-defg-hij'); }
  const m = /^\/(?:lookup\/)?([a-z]{3}-[a-z]{4}-[a-z]{3}|[a-z0-9]{10})$/i.exec(u.pathname);
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'meet.google.com' || !m) throw new BadRequestException('That is not a Google Meet link. It looks like https://meet.google.com/abc-defg-hij');
  return { url: `https://meet.google.com/${u.pathname.includes('/lookup/') ? 'lookup/' : ''}${m[1].toLowerCase()}`, code: m[1].toLowerCase() };
}

// ───────── Service account ─────────

interface Credentials { client_email: string; private_key: string; token_uri?: string }

export class GoogleAuth {
  private static cache = new Map<string, { token: string; exp: number }>();

  /** The service account key from GOOGLE_SERVICE_ACCOUNT_JSON (plain or base64) or GOOGLE_SERVICE_ACCOUNT_FILE. Null when not set. */
  static credentials(): Credentials | null {
    const c = ccfg.google;
    let text = c.credentials.trim();
    if (!text && c.credentialsFile) { try { text = readFileSync(c.credentialsFile, 'utf8'); } catch { return null; } }
    if (!text) return null;
    try {
      if (!text.startsWith('{')) text = Buffer.from(text, 'base64').toString('utf8');
      const j = JSON.parse(text);
      return j.client_email && j.private_key ? { client_email: j.client_email, private_key: String(j.private_key).replace(/\\n/g, '\n'), token_uri: j.token_uri } : null;
    } catch { return null; }
  }
  static configured() { return !!GoogleAuth.credentials(); }
  static email() { return GoogleAuth.credentials()?.client_email ?? null; }

  /** An access token for these scopes (acting as `subject` when the account has domain-wide delegation). */
  static async token(scopes: string[], subject?: string): Promise<string> {
    const cr = GoogleAuth.credentials();
    if (!cr) throw new Error('Google is not set up (GOOGLE_SERVICE_ACCOUNT_JSON)');
    const key = `${cr.client_email}|${scopes.join(' ')}|${subject ?? ''}`;
    const hit = GoogleAuth.cache.get(key);
    if (hit && hit.exp > Date.now() + 60_000) return hit.token;
    const now = Math.floor(Date.now() / 1000);
    const aud = ccfg.google.tokenUrl || cr.token_uri || 'https://oauth2.googleapis.com/token';
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: cr.client_email, scope: scopes.join(' '), aud, iat: now, exp: now + 3600, ...(subject ? { sub: subject } : {}) })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(cr.private_key).toString('base64url');
    const res = await fetch(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }) });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error(`Google refused the service account (${res.status}${j.error_description ? ': ' + j.error_description : j.error ? ': ' + j.error : ''})`);
    GoogleAuth.cache.set(key, { token: j.access_token, exp: Date.now() + Number(j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }
}

// ───────── Drive: does the file exist? ─────────

export interface DriveCheck { checked: boolean; ok: boolean; name?: string; mime_type?: string; kind?: DriveKind; error?: string; transient?: boolean }

export const GoogleDrive = {
  configured: () => GoogleAuth.configured(),
  /** Asks Drive for the file's name and type. `checked: false` means no credentials, so nothing was asked. */
  async check(driveId: string): Promise<DriveCheck> {
    if (!GoogleAuth.configured()) return { checked: false, ok: true };
    const sa = GoogleAuth.email();
    try {
      const token = await GoogleAuth.token(['https://www.googleapis.com/auth/drive.readonly']);
      const res = await fetch(`${ccfg.google.driveUrl}/files/${encodeURIComponent(driveId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`, { headers: { authorization: `Bearer ${token}` } });
      if (res.status === 404 || res.status === 403) return { checked: true, ok: false, error: `Google Drive cannot find this file, or it is not shared with ${sa}. Share it with that address (Viewer is enough) and try again.` };
      if (!res.ok) return { checked: true, ok: false, transient: true, error: `Google Drive answered ${res.status}` };
      const j: any = await res.json();
      if (j.trashed) return { checked: true, ok: false, error: 'That file is in the Drive trash' };
      const mime = String(j.mimeType ?? '');
      const kind: DriveKind | undefined = mime === 'application/vnd.google-apps.folder' ? 'folder' : mime === 'application/vnd.google-apps.document' ? 'document' : mime === 'application/vnd.google-apps.spreadsheet' ? 'spreadsheet' : mime === 'application/vnd.google-apps.presentation' ? 'presentation' : mime === 'application/vnd.google-apps.form' ? 'form' : 'file';
      return { checked: true, ok: true, name: String(j.name ?? ''), mime_type: mime, kind };
    } catch (e: any) {
      return { checked: true, ok: false, transient: true, error: String(e?.message ?? e).slice(0, 300) };
    }
  },
};

// ───────── Calendar: a Meet link ─────────

export const GoogleMeet = {
  /** Meet links are made through Calendar events, which needs a user to act as (domain-wide delegation) and a service account. */
  configured: () => GoogleAuth.configured() && !!ccfg.google.delegatedUser,
  missing(): string[] { return [!GoogleAuth.configured() && 'GOOGLE_SERVICE_ACCOUNT_JSON', !ccfg.google.delegatedUser && 'GOOGLE_DELEGATED_USER'].filter(Boolean) as string[]; },

  async create(summary: string): Promise<{ url: string; eventId: string }> {
    const c = ccfg.google;
    const token = await GoogleAuth.token(['https://www.googleapis.com/auth/calendar.events'], c.delegatedUser);
    const start = new Date(), end = new Date(start.getTime() + 60 * 60_000);
    const res = await fetch(`${c.calendarUrl}/calendars/${encodeURIComponent(c.calendarId)}/events?conferenceDataVersion=1&sendUpdates=none`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ summary, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google Calendar answered ${res.status}${j?.error?.message ? ': ' + j.error.message : ''}`);
    const url = j.hangoutLink ?? j.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === 'video')?.uri;
    if (!url) throw new Error('Google Calendar did not return a Meet link');
    return { url: String(url), eventId: String(j.id) };
  },

  /** Removes the placeholder event once the call has ended. A failure here is not worth failing the call over. */
  async remove(eventId: string): Promise<void> {
    const c = ccfg.google;
    try {
      const token = await GoogleAuth.token(['https://www.googleapis.com/auth/calendar.events'], c.delegatedUser);
      await fetch(`${c.calendarUrl}/calendars/${encodeURIComponent(c.calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
    } catch { /* leave it */ }
  },
};

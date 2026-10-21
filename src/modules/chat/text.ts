/** Two people have one direct conversation, however it is opened. */
export const dmKey = (a: string, b: string) => [a, b].sort().join(':');

/** Channel names are lowercase words joined by hyphens: "Site Visits!" becomes "site-visits". */
export function channelName(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** @handles in a message: the part of a colleague's email before the @, matching how task comments name people. */
export function handlesIn(body: string): string[] {
  return [...new Set([...body.matchAll(/(?:^|\s)@([a-z0-9._-]{2,40})/gi)].map((m) => m[1].toLowerCase()))];
}

/** The message as it appears in a notification: one line, trimmed. */
export function preview(body: string, max = 140): string {
  const one = body.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/** Makes user text safe inside a LIKE pattern. */
export const likePattern = (q: string) => `%${q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;

export type Presence = 'online' | 'away' | 'offline';
/**
 * Presence follows clock-in for people on the attendance register: not clocked in means offline, clocked in and recently active means online,
 * clocked in but quiet means away. People outside the register (executives, for example) are online while they are active.
 */
export function presenceOf(o: { tracked: boolean; clockedIn: boolean; lastSeen: Date | null; now?: Date; onlineWithinSeconds?: number }): Presence {
  const now = (o.now ?? new Date()).getTime(), within = (o.onlineWithinSeconds ?? 180) * 1000;
  if (o.tracked && !o.clockedIn) return 'offline';
  if (!o.lastSeen) return o.tracked ? 'away' : 'offline';
  return now - o.lastSeen.getTime() <= within ? 'online' : o.tracked ? 'away' : 'offline';
}

/** CSV with every field quoted, safe against formulas being run when opened in a spreadsheet. */
export function csvLine(fields: unknown[]): string {
  return fields.map((f) => {
    let s = f === null || f === undefined ? '' : f instanceof Date ? f.toISOString() : String(f);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }).join(',');
}

export interface DndRow { enabled: boolean; until: Date | string | null; quiet_from: string | null; quiet_to: string | null }
const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/**
 * Whether a person's do-not-disturb is in force. It is on when they switched it on (until a time they chose, or until they switch it off),
 * or when the company-local time is inside their daily quiet window (22:00 to 07:00 crosses midnight).
 */
export function dndActive(r: DndRow | null | undefined, now = new Date(), offsetMinutes = 60): boolean {
  if (!r) return false;
  if (r.enabled && (!r.until || new Date(r.until).getTime() > now.getTime())) return true;
  if (r.quiet_from && r.quiet_to) {
    const local = new Date(now.getTime() + offsetMinutes * 60000);
    const mins = local.getUTCHours() * 60 + local.getUTCMinutes(), from = hm(r.quiet_from), to = hm(r.quiet_to);
    if (from === to) return false;
    return from < to ? mins >= from && mins < to : mins >= from || mins < to;
  }
  return false;
}

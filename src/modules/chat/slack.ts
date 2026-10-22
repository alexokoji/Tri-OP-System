import { ZipEntry } from './zip';

/** Reading a Slack workspace export (the .zip from Slack's Export data) into channels, people and messages. Pure: no database. */

export interface SlackUser { id: string; name: string; email: string | null; bot: boolean }
export interface SlackChannel { id: string; name: string; topic: string; purpose: string; private: boolean; archived: boolean; created: Date | null; messages: number; first: Date | null; last: Date | null; files: string[] }
export interface SlackMessage { ts: string; thread_ts: string | null; user: string | null; author: string; text: string; at: Date; reactions: { name: string; users: string[] }[] }

const SKIP_SUBTYPES = new Set(['channel_join', 'channel_leave', 'channel_archive', 'channel_unarchive', 'channel_name', 'channel_purpose', 'channel_topic', 'group_join', 'group_leave', 'group_archive', 'group_unarchive', 'group_name', 'group_purpose', 'group_topic', 'pinned_item', 'unpinned_item', 'message_deleted', 'message_changed', 'reminder_add']);
const EMOJI: Record<string, string> = { '+1': '👍', thumbsup: '👍', white_check_mark: '✅', heavy_check_mark: '✅', tada: '🎉', heart: '❤️', eyes: '👀', raised_hands: '🙌', fire: '🔥', clap: '👏', pray: '🙏', joy: '😂', smile: '🙂', '100': '💯' };

const num = (ts: unknown) => Number(String(ts ?? '').split('.')[0]);
const json = (e: ZipEntry): any => JSON.parse(e.read().toString('utf8').replace(/^﻿/, ''));

export interface SlackExport {
  users: SlackUser[];
  channels: SlackChannel[];
  messagesOf: (channel: SlackChannel) => SlackMessage[];
}

/** Opens the export. Folders may sit under a single top-level folder; channels.json marks where the export starts. */
export function openSlackExport(entries: ZipEntry[]): SlackExport {
  const marker = entries.find((e) => /(^|\/)(channels|groups|users)\.json$/.test(e.name));
  if (!marker) throw new Error('This does not look like a Slack export: there is no channels.json or users.json in it');
  const root = marker.name.includes('/') ? marker.name.slice(0, marker.name.lastIndexOf('/') + 1) : '';
  const index = new Map(entries.map((e) => [e.name, e]));
  const at = (name: string) => index.get(root + name);

  const users: SlackUser[] = [];
  const u = at('users.json');
  if (u) for (const x of json(u) as any[]) users.push({ id: x.id, name: x.profile?.real_name || x.real_name || x.profile?.display_name || x.name || x.id, email: x.profile?.email ? String(x.profile.email).toLowerCase() : null, bot: !!x.is_bot });

  const channels: SlackChannel[] = [];
  for (const [file, priv] of [['channels.json', false], ['groups.json', true]] as const) {
    const c = at(file); if (!c) continue;
    for (const x of json(c) as any[]) {
      if (!x?.name) continue;
      const files = entries.filter((e) => e.name.startsWith(`${root}${x.name}/`) && /\/\d{4}-\d{2}-\d{2}\.json$/.test(e.name)).map((e) => e.name).sort();
      channels.push({ id: x.id ?? x.name, name: x.name, topic: x.topic?.value ?? '', purpose: x.purpose?.value ?? '', private: priv, archived: !!x.is_archived, created: x.created ? new Date(Number(x.created) * 1000) : null, messages: 0, first: null, last: null, files });
    }
  }
  const byName = new Map(users.map((x) => [x.id, x]));

  const messagesOf = (ch: SlackChannel): SlackMessage[] => {
    const out: SlackMessage[] = [];
    for (const f of ch.files) {
      const e = index.get(f); if (!e) continue;
      let day: any[]; try { day = json(e); } catch { continue; }
      for (const m of day) {
        if (!m || m.type !== 'message' || !m.ts || SKIP_SUBTYPES.has(m.subtype)) continue;
        const files = ((m.files ?? []) as any[]).map((x) => `[file: ${x.title || x.name || 'attachment'}]`);
        const text = [slackText(String(m.text ?? ''), byName), ...files].filter(Boolean).join('\n').trim();
        if (!text) continue;
        const who = m.user ? byName.get(m.user) : undefined;
        out.push({ ts: String(m.ts), thread_ts: m.thread_ts && m.thread_ts !== m.ts ? String(m.thread_ts) : null, user: m.user ?? null, author: who?.name ?? m.user_profile?.real_name ?? m.username ?? m.user ?? 'Unknown', text, at: new Date(num(m.ts) * 1000), reactions: ((m.reactions ?? []) as any[]).map((r) => ({ name: String(r.name).replace(/::.*$/, ''), users: r.users ?? [] })) });
      }
    }
    return out.sort((a, b) => Number(a.ts) - Number(b.ts));
  };
  // Counts for the preview
  for (const ch of channels) {
    const ms = messagesOf(ch);
    ch.messages = ms.length; ch.first = ms[0]?.at ?? null; ch.last = ms[ms.length - 1]?.at ?? null;
  }
  return { users, channels, messagesOf };
}

/** Slack's markup to plain text: mentions, channel links and web links lose their <> wrapping; entities are decoded. */
export function slackText(raw: string, users: Map<string, SlackUser>): string {
  return raw
    .replace(/<@([A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id, name) => `@${users.get(id)?.name ?? name ?? id}`)
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, (_m, name) => `#${name}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (_m, w) => `@${w}`)
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]*)>/g, '$1')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, (_m, url, label) => (label === url ? url : `${label} (${url})`))
    .replace(/<mailto:([^|>]+)\|[^>]*>/g, '$1')
    .replace(/<((?:https?|mailto):[^>]+)>/g, (_m, url) => url.replace(/^mailto:/, ''))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export const emojiOf = (name: string): string | null => EMOJI[name] ?? null;

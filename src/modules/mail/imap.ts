import { randomUUID } from 'node:crypto';

export interface ImapConfig { host: string; port: number; secure: boolean; user: string; pass: string }
export interface RawMail { uid: number; source: Buffer; seen: boolean }
export interface FetchResult { uidValidity: number; mails: RawMail[] }

/** Reads the inbox of one mailbox over IMAP. Real in production, in memory under test, and idle in the demo. */
export interface ImapDriver {
  readonly name: string;
  /** Mail newer than `lastUid`. The first time (lastUid 0) only the most recent `limit` messages. */
  fetchNew(c: ImapConfig, state: { lastUid: number; uidValidity: number | null }, limit: number, folder?: 'inbox' | 'sent'): Promise<FetchResult>;
  /** Signs in and opens the inbox, or throws with a plain reason. */
  test(c: ImapConfig): Promise<void>;
}

/** A sign-in, address or network problem put into words a person can act on. */
export function plainMailError(e: any): string {
  const m = String(e?.response ?? e?.message ?? e);
  if (e?.authenticationFailed || /AUTHENTICATIONFAILED|application.?specific/i.test(m) || /auth|login|credential|invalid/i.test(m) && /fail|denied|invalid|incorrect|rejected/i.test(m)) return 'The mail server refused the sign-in. Check the password and the sign-in name (the full email address). If two-step verification is on (Zoho, Gmail), use an app password instead, and make sure IMAP access is switched on in that mail account\'s settings.';
  if (/ENOTFOUND|getaddrinfo/i.test(m)) return 'The mail server name was not found. Check it for typing mistakes.';
  if (/ECONNREFUSED/i.test(m)) return 'The mail server refused the connection. Check the port and the secure (SSL) setting.';
  if (/ETIMEDOUT|timed? ?out|ECONNRESET/i.test(m)) return 'The mail server did not answer in time. Check the server name, the port and the secure (SSL) setting.';
  if (/certificate|self.signed|TLS|SSL/i.test(m)) return 'The mail server\'s security certificate was not accepted. Check the server name matches the certificate (use the host name your provider gives).';
  return m.slice(0, 300);
}

export class RealImap implements ImapDriver {
  readonly name = 'imap';
  private client(c: ImapConfig) {
    const { ImapFlow } = require('imapflow');
    return new ImapFlow({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass }, logger: false, greetingTimeout: 15000, socketTimeout: 45000 });
  }
  async test(c: ImapConfig) {
    const cl = this.client(c);
    cl.on('error', () => { /* reported through the rejected promise */ });
    try { await cl.connect(); const lock = await cl.getMailboxLock('INBOX'); lock.release(); } finally { await cl.logout().catch(() => cl.close()); }
  }
  /** The server's own name for the Sent folder (Zoho: "Sent", Gmail: "[Gmail]/Sent Mail"): the one marked as Sent, else a folder called Sent. */
  private async sentPath(cl: any): Promise<string | null> {
    const list: any[] = await cl.list();
    return (list.find((b) => b.specialUse === '\\Sent') ?? list.find((b) => /^sent([ _-]?(items|mail|messages))?$/i.test(String(b.name))) ?? list.find((b) => /sent/i.test(String(b.path)) && !b.flags?.has?.('\\Noselect')))?.path ?? null;
  }
  async fetchNew(c: ImapConfig, state: { lastUid: number; uidValidity: number | null }, limit: number, folder: 'inbox' | 'sent' = 'inbox'): Promise<FetchResult> {
    const cl = this.client(c);
    cl.on('error', () => { /* reported through the rejected promise */ });
    const mails: RawMail[] = [];
    try {
      await cl.connect();
      let path = 'INBOX';
      if (folder === 'sent') { const sp = await this.sentPath(cl); if (!sp) return { uidValidity: 0, mails }; path = sp; }
      const lock = await cl.getMailboxLock(path);
      try {
        const uidValidity = Number(cl.mailbox.uidValidity);
        let after = state.lastUid;
        if (state.uidValidity && state.uidValidity !== uidValidity) after = 0;               // the server renumbered: start again
        const exists = Number(cl.mailbox.exists || 0);
        if (!exists) return { uidValidity, mails };
        const first = after === 0;
        const range = first ? `${Math.max(1, exists - limit + 1)}:*` : `${after + 1}:*`;
        for await (const m of cl.fetch(range, { uid: true, source: true, flags: true }, { uid: !first })) {
          if (!first && m.uid <= after) continue;                                              // "n:*" always returns the last message
          mails.push({ uid: Number(m.uid), source: m.source, seen: !!m.flags?.has('\\Seen') });
        }
        mails.sort((a, b) => a.uid - b.uid);
        return { uidValidity, mails: mails.slice(0, limit) };
      } finally { lock.release(); }
    } finally { await cl.logout().catch(() => cl.close()); }
  }
}

/** Keeps inboxes in memory. For tests. */
export class MemoryImap implements ImapDriver {
  readonly name = 'memory';
  readonly boxes = new Map<string, { uidValidity: number; next: number; mails: RawMail[] }>();
  failWith: Error | null = null;
  private box(user: string, folder = 'inbox') { const k = `${user}|${folder}`; if (!this.boxes.has(k)) this.boxes.set(k, { uidValidity: 1, next: 1, mails: [] }); return this.boxes.get(k)!; }
  /** Puts a raw message (RFC 822 text) in the inbox (or Sent folder) of the account that signs in as `user`. */
  deliver(user: string, source: string | Buffer, seen = false, folder: 'inbox' | 'sent' = 'inbox') { const b = this.box(user, folder); const uid = b.next++; b.mails.push({ uid, source: Buffer.from(source), seen }); return uid; }
  async test(c: ImapConfig) { if (this.failWith) throw this.failWith; if (c.pass === 'wrong') throw new Error('Invalid credentials: login failed'); }
  async fetchNew(c: ImapConfig, state: { lastUid: number; uidValidity: number | null }, limit: number, folder: 'inbox' | 'sent' = 'inbox') {
    await this.test(c);
    const b = this.box(c.user, folder);
    const after = state.uidValidity && state.uidValidity !== b.uidValidity ? 0 : state.lastUid;
    const pool = b.mails.filter((m) => m.uid > after);
    return { uidValidity: b.uidValidity, mails: (after === 0 ? pool.slice(-limit) : pool.slice(0, limit)) };
  }
}

/** Demo and development: there is no mail server to read from. */
export class IdleImap implements ImapDriver {
  readonly name = 'idle';
  async test(): Promise<void> { throw new Error('Mail is in demo mode: no mail server is connected on this installation'); }
  async fetchNew(_c: ImapConfig, state: { lastUid: number }): Promise<FetchResult> { return { uidValidity: 1, mails: [] }; }
}

export const newMessageId = (domain: string) => `<${randomUUID()}@${domain}>`;

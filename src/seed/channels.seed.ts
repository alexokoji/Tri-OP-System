import { Injectable } from '@nestjs/common';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { templateFields } from '../platform/channels/whatsapp.providers';

const SEEDED = 'channels_demo_seeded';
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const drive = (kind: 'folders' | 'file', id: string) => (kind === 'folders' ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`);

const TEMPLATES: { name: string; title: string; category: 'utility' | 'marketing' | 'authentication'; body: string; status: string; reason?: string }[] = [
  { name: 'welcome_client', title: 'Welcome a new client', category: 'utility', status: 'approved', body: 'Welcome to {{company}}, {{name}}! Your sales officer is {{officer}}. Reply to this message at any time if you need help.' },
  { name: 'payment_reminder', title: 'Payment reminder', category: 'utility', status: 'approved', body: 'Hello {{name}}, this is a friendly reminder from {{company}} that your instalment of {{amount}} for {{plot}} is due on {{due_date}}. Thank you.' },
  { name: 'site_inspection_reminder', title: 'Site inspection reminder', category: 'utility', status: 'approved', body: 'Hello {{name}}, your site inspection with {{company}} is booked for {{date}} at {{place}}. Please reply YES to confirm.' },
  { name: 'document_ready', title: 'Document ready for collection', category: 'utility', status: 'approved', body: 'Hello {{name}}, your {{document}} is ready. Please contact your sales officer to arrange collection.' },
  { name: 'tarp_onboarding_reminder', title: 'TARP onboarding reminder', category: 'utility', status: 'approved', body: 'Hello {{name}}, a reminder about your TARP onboarding session on {{date}}. Please reply to confirm that you will attend.' },
  { name: 'tarp_welcome', title: 'TARP welcome', category: 'utility', status: 'approved', body: 'Welcome to TARP, {{name}}! Your referral code and portal login are ready in Tri-Pay. Reply here if you need a hand getting started.' },
  { name: 'notification_alert', title: 'Staff alert', category: 'utility', status: 'approved', body: 'Tri-OP alert: {{title}}. Details: {{detail}}. Open Tri-OP for more.' },
  { name: 'estate_launch_invite', title: 'Estate launch invitation', category: 'marketing', status: 'pending', body: 'Hello {{name}}, you are invited to the launch of our newest estate on {{date}}. Reply YES to reserve your place.' },
  { name: 'festive_greeting', title: 'Festive greeting', category: 'marketing', status: 'rejected', reason: 'The template text promotes a discount without terms. Add the terms or the offer period and submit again.', body: 'Season\'s greetings, {{name}}! Enjoy our festive offer on selected plots this month.' },
  { name: 'referral_thanks', title: 'Referral thank-you (draft)', category: 'utility', status: 'draft', body: 'Thank you, {{name}}, for referring {{friend}} to {{company}}. We will keep you updated on their progress.' },
];

/**
 * Demo content for the channels area: approved WhatsApp templates in each state, a couple of conversations with a client and a realtor,
 * and Drive links on a client, a plot, a sale, a ticket and a project. Synthetic, idempotent (flagged in the company settings). Runs by itself,
 * once, the first time a screen of this area asks for its data in demo mode.
 */
@Injectable()
export class ChannelsSeed {
  constructor(private db: DbService) {}

  async ensure(): Promise<boolean> {
    if (!cfg.demoMode) return false;
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    if (!co || (co.settings as any)?.[SEEDED]) return false;
    const sales1 = await this.db.one<{ id: string }>(`SELECT id FROM users WHERE lower(email) = 'sales1@triconna.demo'`);
    if (!sales1) return false;                                   // not the demo company
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ [SEEDED]: true })]);
    const cid = this.db.companyId;
    const admin = await this.db.one<{ id: string }>(`SELECT id FROM users WHERE lower(email) = 'admin@triconna.demo'`);

    // ── Templates ──
    const ids: Record<string, string> = {};
    for (const t of TEMPLATES) {
      const fields = templateFields(t.body);
      const examples = Object.fromEntries(fields.map((f) => [f, ({ name: 'Amaka', company: 'Triconna', officer: 'Tunde', amount: 'N500,000', plot: 'Plot 14', due_date: '30 Nov', date: '5 Dec', place: 'the estate gate', document: 'Deed of assignment', title: 'Payment held', detail: 'Check the queue', friend: 'Ife' } as Record<string, string>)[f] ?? 'sample']));
      const r = await this.db.one<{ id: string }>(
        `INSERT INTO whatsapp_templates (company_id, name, title, category, body, params, examples, status, provider, provider_template_id, rejection_reason, submitted_at, decided_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (company_id, name, language) DO NOTHING RETURNING id`,
        [cid, t.name, t.title, t.category, t.body, JSON.stringify(fields), JSON.stringify(examples), t.status, t.status === 'draft' ? null : 'memory', t.status === 'draft' ? null : `mem-tpl-${t.name}`, t.reason ?? null,
          t.status === 'draft' ? null : hoursAgo(72), t.status === 'approved' || t.status === 'rejected' ? hoursAgo(70) : null, admin?.id ?? null]);
      if (r) ids[t.name] = r.id;
    }

    // ── A conversation with two clients and one realtor ──
    const clients = await this.db.rows<any>(`SELECT id, name, phone_norm, assigned_officer_id FROM clients WHERE phone_norm IS NOT NULL AND deleted_at IS NULL ORDER BY created_at LIMIT 2`);
    const first = (n: string) => String(n).split(' ')[0];
    const out = async (to: string, body: string, h: number, extra: { client?: string; realtor?: string; tpl?: string; by?: string | null; status?: string; read?: boolean }) =>
      this.db.query(
        `INSERT INTO outbound_messages (company_id, channel, to_address, body, status, sent_at, delivered_at, read_at, provider, provider_message_id, client_id, realtor_id, template_id, created_by, created_at, related_type)
         VALUES ($1,'whatsapp',$2,$3,$4,$5,$6,$7,'memory',$8,$9,$10,$11,$12,$13,$14)`,
        [cid, to, body, extra.status ?? 'delivered', hoursAgo(h), extra.status === 'failed' ? null : hoursAgo(h - 0.01), extra.read ? hoursAgo(h - 0.2) : null, `wamid.demo-${Math.random().toString(36).slice(2, 10)}`, extra.client ?? null, extra.realtor ?? null, extra.tpl ?? null, extra.by ?? null, hoursAgo(h), extra.client ? 'client' : 'realtor']);
    const inn = async (from: string, body: string, h: number, subject: { type: 'client' | 'realtor'; id: string; name: string }) => {
      const i = await this.db.one<{ id: string }>(`INSERT INTO whatsapp_inbound (company_id, from_address, profile_name, body, provider, provider_message_id, subject_type, subject_id, handled, received_at) VALUES ($1,$2,$3,$4,'memory',$5,$6,$7,'logged',$8) RETURNING id`,
        [cid, from, subject.name, body, `demo-in-${Math.random().toString(36).slice(2, 10)}`, subject.type, subject.id, hoursAgo(h)]);
      if (subject.type === 'client') {
        const it = await this.db.one<{ id: string }>(`INSERT INTO interactions (company_id, client_id, type, summary, direction, at) VALUES ($1,$2,'whatsapp',$3,'inbound',$4) RETURNING id`, [cid, subject.id, body, hoursAgo(h)]);
        await this.db.query(`UPDATE whatsapp_inbound SET interaction_id = $2 WHERE id = $1`, [i!.id, it!.id]);
      }
    };
    const log = (client: string, summary: string, h: number, by: string | null) =>
      this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, direction, at) VALUES ($1,$2,'whatsapp',$3,$4,'outbound',$5)`, [cid, client, summary, by, hoursAgo(h)]);
    if (clients[0]) {
      const c = clients[0], officer = c.assigned_officer_id ?? sales1.id;
      const w = `Welcome to Triconna, ${first(c.name)}! Your sales officer is Tunde. Reply to this message at any time if you need help.`;
      await out(c.phone_norm, w, 30, { client: c.id, tpl: ids.welcome_client, by: officer, read: true }); await log(c.id, w, 30, officer);
      await inn(c.phone_norm, 'Thank you! Please can you send me the payment schedule for my plot?', 29, { type: 'client', id: c.id, name: c.name });
      const r = 'Of course. I will send the schedule to your email today and we can walk through it on a call tomorrow if you like.';
      await out(c.phone_norm, r, 28, { client: c.id, by: officer, read: true }); await log(c.id, r, 28, officer);
      await inn(c.phone_norm, 'Tomorrow afternoon works for me.', 27, { type: 'client', id: c.id, name: c.name });
    }
    if (clients[1]) {
      const c = clients[1], officer = c.assigned_officer_id ?? sales1.id;
      const w = `Hello ${first(c.name)}, your site inspection with Triconna is booked for 5 December at the estate gate. Please reply YES to confirm.`;
      await out(c.phone_norm, w, 6, { client: c.id, tpl: ids.site_inspection_reminder, by: officer }); await log(c.id, w, 6, officer);
    }
    const rl = await this.db.one<any>(`SELECT id, name, phone_norm FROM realtors ORDER BY created_at LIMIT 1`);
    if (rl) {
      await out(rl.phone_norm, `Hello ${first(rl.name)}, a reminder about your TARP onboarding session on 5 December. Please reply to confirm that you will attend.`, 20, { realtor: rl.id, tpl: ids.tarp_onboarding_reminder, by: admin?.id ?? null, read: true });
      await inn(rl.phone_norm, 'Confirmed, I will be there.', 19, { type: 'realtor', id: rl.id, name: rl.name });
    }

    // ── Drive links ──
    const user = sales1.id;
    const link = (type: string, id: string | undefined, url: string, driveId: string, kind: string, category: string, title: string, note: string | null, by: string | null) =>
      id ? this.db.query(`INSERT INTO linked_documents (company_id, entity_type, entity_id, url, drive_id, kind, category, title, note, added_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`, [cid, type, id, url, driveId, kind, category, title, note, by]) : undefined;
    if (clients[0]) {
      await link('client', clients[0].id, drive('folders', '1DemoOldReceiptsFolder0001'), '1DemoOldReceiptsFolder0001', 'folder', 'receipt', 'Old receipts (before Tri-OP)', 'Scanned receipts from the old payment tracker.', admin?.id ?? user);
      await link('client', clients[0].id, drive('file', '1DemoArchivedSheetRow000002'), '1DemoArchivedSheetRow000002', 'file', 'archive', 'Archived payment tracker sheet (read-only)', null, admin?.id ?? user);
    }
    if (clients[1]) await link('client', clients[1].id, drive('folders', '1DemoClientKycFolder000003'), '1DemoClientKycFolder000003', 'folder', 'other', 'KYC scans', 'ID and proof of address.', user);
    const plot = await this.db.one<any>(`SELECT id FROM plots ORDER BY created_at LIMIT 1`);
    await link('plot', plot?.id, drive('file', '1DemoSurveyPlanPdf0000004'), '1DemoSurveyPlanPdf0000004', 'file', 'survey', 'Survey plan (scanned)', 'Surveyed 2023, signed copy.', user);
    const sale = await this.db.one<any>(`SELECT id FROM sales ORDER BY created_at LIMIT 1`);
    await link('sale', sale?.id, drive('file', '1DemoSignedAgreement000005'), '1DemoSignedAgreement000005', 'file', 'contract', 'Signed sale agreement', null, user);
    const ticket = await this.db.one<any>(`SELECT id FROM tickets ORDER BY created_at LIMIT 1`);
    await link('ticket', ticket?.id, drive('folders', '1DemoTicketEvidence0000006'), '1DemoTicketEvidence0000006', 'folder', 'other', 'Photos from the site visit', null, user);
    const project = await this.db.one<any>(`SELECT id FROM projects ORDER BY created_at LIMIT 1`);
    await link('project', project?.id, drive('folders', '1DemoProjectFolder0000007'), '1DemoProjectFolder0000007', 'folder', 'other', 'Project working folder', 'Drawings, quotes and site photos.', admin?.id ?? user);
    const doc = await this.db.one<any>(`SELECT id FROM employee_documents ORDER BY created_at LIMIT 1`);
    await link('employee_document', doc?.id, drive('file', '1DemoScannedContract0000008'), '1DemoScannedContract0000008', 'file', 'contract', 'Scanned original (older version)', null, admin?.id ?? user);
    return true;
  }
}

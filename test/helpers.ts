import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { DbService } from '../src/db/db.service';
import { DEMO_PASSWORD } from '../src/seed/demo.seed';
import { signTriPay } from '../src/integrations/tripay/tripay.controller';

export interface Ctx {
  app: INestApplication;
  db: DbService;
  http: ReturnType<typeof request>;
  tokens: Record<string, string>;
  as: (email: string) => Promise<string>;
  get: (email: string, path: string) => Promise<request.Response>;
  post: (email: string, path: string, body?: object) => Promise<request.Response>;
  patch: (email: string, path: string, body?: object) => Promise<request.Response>;
  put: (email: string, path: string, body?: object) => Promise<request.Response>;
  delete: (email: string, path: string, body?: object) => Promise<request.Response>;
  webhook: (type: string, data: object, eventId?: string) => Promise<request.Response>;
  companyId: () => Promise<string>;
}

export async function boot(): Promise<Ctx> {
  process.env.DEMO_MODE = 'true';
  process.env.MFA_ENFORCE = 'false';
  process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123456';
  delete process.env.DATABASE_URL;
  process.env.STORAGE_DRIVER = 'memory'; process.env.EMAIL_DRIVER = 'memory'; process.env.SMS_DRIVER = 'memory';
  const app = await createApp({ logger: false, seed: true });
  await app.listen(0, '127.0.0.1');
  const db = app.get(DbService);
  const http = request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const as = async (email: string) => {
    if (!tokens[email]) {
      const r = await http.post('/auth/login').send({ email, password: DEMO_PASSWORD });
      if (r.status !== 200 || !r.body.access_token) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.body)}`);
      tokens[email] = r.body.access_token;
    }
    return tokens[email];
  };
  const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete') => async (email: string, path: string, body?: object) => {
    const req = (http as any)[method](path).set('authorization', `Bearer ${await as(email)}`);
    return body ? req.send(body) : req;
  };
  return {
    app, db, http, tokens, as,
    get: call('get'), post: call('post'), patch: call('patch'), put: call('put'), delete: call('delete'),
    webhook: async (type, data, eventId = `evt-${Math.random().toString(36).slice(2)}`) => {
      const body = JSON.stringify({ event_id: eventId, type, company_code: 'TRC', data });
      const ts = String(Math.floor(Date.now() / 1000));
      return http.post('/integrations/tripay/webhooks').set('content-type', 'application/json')
        .set('x-tripay-timestamp', ts).set('x-tripay-signature', signTriPay(ts, body)).send(body);
    },
    companyId: async () => (await db.system(`SELECT id FROM companies WHERE code = 'TRC'`)).rows[0].id,
  };
}

/** Finds a fresh available plot and an unassigned-to-anyone open lead for a given executive. */
export async function freshPlot(c: Ctx, n = 0): Promise<{ id: string; price_kobo: number; plot_number: string }> {
  const r = await c.get('property@triconna.demo', '/plots?status=available&page_size=200');
  return r.body.data[n];
}

/**
 * Most tests only need an approved requisition, not the specification's three-band chain (Head of Department, Accountant, then Head of Operations or the MD).
 * This puts back the one-step chain so those tests stay about what they test; accounting-spec-details.spec.ts checks the real bands.
 */
export async function simpleRequisitionChain(c: Ctx) {
  const id = await c.companyId();
  await c.db.system(`DELETE FROM approval_chains WHERE company_id = $1 AND doc_type = 'expense_requisition'`, [id]);
  await c.db.system(`INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES
    ($1,'expense_requisition',0,100000000,'[{"name":"Finance review","role":"finance_officer"}]'),
    ($1,'expense_requisition',100000000,NULL,'[{"name":"Finance review","role":"finance_officer"},{"name":"Executive approval","role":"company_executive"}]')`, [id]);
}

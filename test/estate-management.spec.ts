import { boot, Ctx } from './helpers';

const PM = 'property@triconna.demo', S1 = 'sales1@triconna.demo', CX = 'cx@triconna.demo', VIEWER = 'pm@triconna.demo';

/** Estates, blocks and plots can be added, changed and removed from the screen. */
describe('Inventory: managing estates, blocks and plots', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('adds, changes and removes an unused estate with its blocks and plots', async () => {
    const e = (await c.post(PM, '/estates', { code: 'mgt1', name: 'Managed Gardens', location: 'Ikeja' })).body;
    expect(e.code).toBe('MGT1');
    const a = (await c.post(PM, `/estates/${e.id}/blocks`, { name: 'Block A' })).body;
    expect((await c.post(PM, `/estates/${e.id}/blocks`, { name: 'Block A' })).status).toBe(409);
    const b = (await c.post(PM, `/estates/${e.id}/blocks`, { name: 'Block B' })).body;
    expect((await c.patch(PM, `/estates/${e.id}/blocks/${b.id}`, { name: 'Block A' })).status).toBe(409);
    expect((await c.patch(PM, `/estates/${e.id}/blocks/${b.id}`, { name: 'Block C' })).body.name).toBe('Block C');

    expect((await c.post(PM, `/estates/${e.id}/plots/bulk`, { plots: ['1', '2', '3'].map((n) => ({ plot_number: 'P' + n, block_id: a.id, size_sqm: 500, price_kobo: 500_000_000 })) })).body.created).toBe(3);
    expect((await c.post(PM, `/estates/${e.id}/plots`, { plot_number: 'P1', size_sqm: 450, price_kobo: 1 })).status).toBe(409);        // same number twice
    const plots = (await c.get(PM, `/plots?estate_id=${e.id}`)).body.data as any[];
    expect(plots).toHaveLength(3);

    // change the estate
    const patched = await c.patch(PM, `/estates/${e.id}`, { name: 'Managed Gardens II', code: 'MGT2', location: 'Ikeja GRA', tripay_estate_ref: 'TP-9' });
    expect(patched.body).toMatchObject({ name: 'Managed Gardens II', code: 'MGT2', location: 'Ikeja GRA', tripay_estate_ref: 'TP-9' });
    expect((await c.patch(PM, `/estates/${e.id}`, { code: 'LISBON' })).status).toBeLessThan(500);     // a code another estate may use is refused with 409, not an error
    expect((await c.patch(PM, `/estates/${e.id}`, { tripay_estate_ref: null })).body.tripay_estate_ref).toBeNull();

    // change a plot: number, size, price, block and survey number
    const p1 = plots.find((p) => p.plot_number === 'P1');
    const edited = await c.patch(PM, `/plots/${p1.id}`, { plot_number: 'P10', size_sqm: 600, price_kobo: 650_000_000, block_id: null, survey_number: 'S/12' });
    expect(edited.body).toMatchObject({ plot_number: 'P10', block_id: null, survey_number: 'S/12' });
    expect((await c.patch(PM, `/plots/${p1.id}`, { plot_number: 'P2' })).status).toBe(409);
    expect((await c.patch(PM, `/plots/${p1.id}`, { block_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);

    // removing a block keeps its plots, without a block
    const del = await c.delete(PM, `/estates/${e.id}/blocks/${a.id}`);
    expect(del.body).toMatchObject({ deleted: true, plots_unassigned: 2 });
    expect(((await c.get(PM, `/plots?estate_id=${e.id}`)).body.data as any[]).every((p) => p.block_id === null)).toBe(true);

    // a plot that was never used can be removed; people who cannot delete are refused
    const p3 = plots.find((p) => p.plot_number === 'P3');
    expect((await c.delete(S1, `/plots/${p3.id}`)).status).toBe(403);
    expect((await c.delete(PM, `/plots/${p3.id}`)).body.deleted).toBe(true);
    expect((await c.get(PM, `/plots/${p3.id}`)).status).toBe(404);

    // the whole unused estate can go
    expect((await c.delete(S1, `/estates/${e.id}`)).status).toBe(403);
    expect((await c.delete(PM, `/estates/${e.id}`)).body.deleted).toBe(true);
    expect((await c.get(PM, `/estates/${e.id}`)).status).toBe(404);
  });

  it('keeps plots and estates that have a history: sold plots keep price and size, used plots and estates cannot be deleted', async () => {
    const e = (await c.post(PM, '/estates', { code: 'MGT3', name: 'Used Estate' })).body;
    await c.post(PM, `/estates/${e.id}/plots/bulk`, { plots: ['1', '2'].map((n) => ({ plot_number: 'U' + n, size_sqm: 500, price_kobo: 400_000_000 })) });
    const [u1, u2] = (await c.get(PM, `/plots?estate_id=${e.id}`)).body.data as any[];
    // a status change leaves a history entry, so the plot is kept for the record
    expect((await c.post(PM, `/plots/${u1.id}/status`, { status: 'withheld', reason: 'Boundary dispute' })).status).toBeLessThan(300);
    const refused = await c.delete(PM, `/plots/${u1.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/withhold or revoke/i);
    expect((await c.delete(PM, `/estates/${e.id}`)).status).toBe(409);
    expect((await c.get(PM, `/plots/${u1.id}`)).status).toBe(200);
    // the estate can still be closed, and the untouched plot is still free to remove
    expect((await c.patch(PM, `/estates/${e.id}`, { status: 'closed' })).body.status).toBe('closed');
    expect((await c.delete(PM, `/plots/${u2.id}`)).status).toBe(200);
    // a sold plot: price and size are fixed
    const client = (await c.post(S1, '/clients', { name: 'Estate Buyer', phone: '08035559911' })).body;
    const sold = (await c.get(PM, '/plots?status=available&page_size=5')).body.data[3];
    expect((await c.post(S1, '/sales', { client_id: client.id, plot_id: sold.id, plan_name: 'Outright' })).status).toBe(201);
    expect((await c.patch(PM, `/plots/${sold.id}`, { price_kobo: Number(sold.price_kobo) + 1 })).status).toBe(409);
    expect((await c.patch(PM, `/plots/${sold.id}`, { survey_number: 'Updated survey' })).body.survey_number).toBe('Updated survey');
    expect((await c.delete(PM, `/plots/${sold.id}`)).status).toBe(409);
    expect((await c.delete(PM, `/estates/${sold.estate_id}`)).status).toBe(409);
  });

  it('only people who may edit or delete inventory can change it', async () => {
    const e = (await c.post(PM, '/estates', { code: 'MGT4', name: 'Rights Estate' })).body;
    for (const who of [S1, CX, VIEWER]) {
      expect((await c.post(who, `/estates/${e.id}/blocks`, { name: 'X' })).status).toBe(403);
      expect((await c.patch(who, `/estates/${e.id}`, { name: 'Nope' })).status).toBe(403);
      expect((await c.delete(who, `/estates/${e.id}`)).status).toBe(403);
    }
    expect((await c.delete(PM, `/estates/${e.id}`)).status).toBe(200);
  });
});

describe('CRM: the fuller client record (personal details, identification and next of kin)', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const raw = async (sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as any[];

  it('saves the profile, keeps the NIN encrypted, masks it everywhere and shows it in full only to people who may edit clients', async () => {
    const made = await c.post(CX, '/clients', {
      name: 'Ngozi Profile', phone: '0803 777 0001', email: 'ngozi.profile@example.invalid', address: '4 Admiralty Way, Lekki',
      profile: { title: 'Mrs', gender: 'female', date_of_birth: '1988-04-12', marital_status: 'Married', nationality: 'Nigerian', state_of_origin: 'Anambra', occupation: 'Pharmacist', employer: 'Medplus',
        alternate_phone: '08031112222', nin: '12345678901', id_type: "Driver's licence", id_number: 'ABC123456', notes: 'Prefers calls after 5pm',
        next_of_kin: { name: 'Chidi Profile', relationship: 'Husband', phone: '08034445555', email: 'chidi@example.invalid', address: '4 Admiralty Way, Lekki' } },
    });
    expect(made.status).toBe(201);
    expect(made.body.profile).toMatchObject({ gender: 'female', occupation: 'Pharmacist', has_nin: true, nin_masked: '*******8901', id_number_masked: '*****3456', next_of_kin: { name: 'Chidi Profile', relationship: 'Husband', phone: '08034445555' } });
    expect(JSON.stringify(made.body)).not.toContain('12345678901');
    expect(JSON.stringify(made.body)).not.toContain('nin_enc');
    // stored encrypted
    const stored = (await raw(`SELECT profile FROM clients WHERE id = $1`, [made.body.id]))[0].profile;
    expect(stored.nin_enc).toMatch(/^v1\./);
    expect(JSON.stringify(stored)).not.toContain('12345678901');
    // masked in the list and in the client view too
    const list = (await c.get(CX, '/clients')).body.data.find((x: any) => x.id === made.body.id);
    expect(list.profile.nin_masked).toBe('*******8901');
    expect((await c.get(CX, `/clients/${made.body.id}`)).body.profile.next_of_kin.name).toBe('Chidi Profile');
    // full NIN: people who can edit clients only, and it is written to the audit trail
    const id = await c.get(CX, `/clients/${made.body.id}/identity`);
    expect(id.body).toMatchObject({ nin: '12345678901', id_number: 'ABC123456', id_type: "Driver's licence" });
    expect((await c.get('pm@triconna.demo', `/clients/${made.body.id}/identity`)).status).toBe(403);
    expect((await c.get('pm@triconna.demo', `/clients/${made.body.id}`)).body.profile.nin_masked).toBe('*******8901');
    expect(await raw(`SELECT 1 FROM audit_log WHERE action = 'client.identity_viewed' AND entity_id = $1`, [made.body.id])).toHaveLength(1);
    expect(JSON.stringify(await raw(`SELECT before, after FROM audit_log WHERE entity_id = $1`, [made.body.id]))).not.toContain('nin_enc');
  });

  it('edits parts of the profile without losing the rest, and clears fields', async () => {
    const made = (await c.post(CX, '/clients', { name: 'Edit Profile', phone: '0803 777 0002', profile: { occupation: 'Teacher', nin: '10987654321', next_of_kin: { name: 'Old Kin', phone: '08030000000' } } })).body;
    const p = await c.patch(CX, `/clients/${made.id}`, { profile: { occupation: 'Headmaster', next_of_kin: { name: 'New Kin' } } });
    expect(p.status).toBe(200);
    expect(p.body.profile).toMatchObject({ occupation: 'Headmaster', has_nin: true, nin_masked: '*******4321', next_of_kin: { name: 'New Kin', phone: '08030000000' } });
    const changedNin = await c.patch(CX, `/clients/${made.id}`, { profile: { nin: '11122233344' } });
    expect(changedNin.body.profile.nin_masked).toBe('*******3344');
    expect((await c.get(CX, `/clients/${made.id}/identity`)).body.nin).toBe('11122233344');
    const cleared = await c.patch(CX, `/clients/${made.id}`, { profile: { nin: '', occupation: '', next_of_kin: { phone: '' } } });
    expect(cleared.body.profile.has_nin).toBe(false);
    expect(cleared.body.profile.occupation).toBeUndefined();
    expect(cleared.body.profile.next_of_kin).toEqual({ name: 'New Kin' });
  });

  it('rejects a NIN that is not 11 digits, a bad date, and a bad next-of-kin email', async () => {
    for (const profile of [{ nin: '123' }, { nin: '1234567890a' }, { date_of_birth: '12/04/1988' }, { next_of_kin: { email: 'nope' } }, { gender: 'x' }])
      expect((await c.post(CX, '/clients', { name: 'Bad Profile', phone: '0803 777 0099', profile })).status).toBe(400);
  });
});

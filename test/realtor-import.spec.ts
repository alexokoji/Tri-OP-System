import { boot, Ctx } from './helpers';

const TARP = 'tarp.admin@triconna.demo', RD = 'rd.manager@triconna.demo';

describe('Importing existing realtors from CSV', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('brings people in at their real stage and level, skips duplicates, and reports bad rows', async () => {
    const csv = [
      'name,phone,email,level,stage,onboarding_batch,address,referral_code,tripay_realtor_ref,upline_phone,joined_on',
      'Old Associate,08031230001,old.assoc@mail.example,Associate,,Batch 1,"1 Allen Ave, Ikeja",OLDA1,TP-100,,2024-05-20',
      'Old Maverick,08031230002,,Maverick,,Batch 1,,OLDM1,TP-101,08031230001,2023-01-10',
      'Fresh Entry,08031230003,,,,,,,,,',
      'Lapsed One,08031230004,,Associate,inactive,,,,,,2022-02-02',
      'Duplicate Person,08031230001,,,,,,,,,',
      'Bad Level,08031230005,,Gold,,,,,,,',
      'No Phone,,,,,,,,,,',
    ].join('\n');
    const r = await c.post(TARP, '/realtors/import', { csv });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ total: 7, created: 4, duplicates: 1 });
    expect(r.body.failed.map((f: any) => f.row)).toEqual([7, 8]);
    const list = (await c.get(TARP, '/realtors?q=Old')).body.data;
    const assoc = list.find((x: any) => x.name === 'Old Associate'), mav = list.find((x: any) => x.name === 'Old Maverick');
    expect(assoc).toMatchObject({ stage: 'inducted', referral_code: 'OLDA1', tripay_realtor_ref: 'TP-100', onboarding_batch: 'Batch 1', home_address: '1 Allen Ave, Ikeja' });
    expect(mav).toMatchObject({ stage: 'maverick', upline_id: assoc.id });
    expect(assoc.items_done).toBeGreaterThan(0);
    const lapsed = (await c.get(TARP, '/realtors?q=Lapsed')).body.data[0];
    expect(lapsed).toMatchObject({ stage: 'inactive', stage_before_inactive: 'inducted' });
    const fresh = (await c.get(TARP, '/realtors?q=Fresh')).body.data[0];
    expect(fresh.stage).toBe('entry_registered');
    // importing the same file again creates nothing
    expect((await c.post(TARP, '/realtors/import', { csv })).body).toMatchObject({ created: 0, duplicates: 5 });
    // only the TARP admin may import
    expect((await c.post('sales1@triconna.demo', '/realtors/import', { csv })).status).toBe(403);
  });
});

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

  it('brings pipeline people in with the onboarding steps already done, and puts them in the stage those steps imply', async () => {
    const head = 'name,phone,email,level,stage,onboarding_batch,address,referral_code,tripay_realtor_ref,upline_phone,joined_on,physical_onboarding,form_b,cbt_1,cbt_2,cbt_3,site_tour,documents_verification,form_c';
    const csv = [head,
      'Pipe None,08031240001,,,,Batch 7,,,,,2026-10-01,,,,,,,,',
      'Pipe Some,08031240002,,,,Batch 7,,,,,2026-10-01,yes,yes,2026-10-20,,,,,',
      'Pipe All,08031240003,,,,Batch 7,,,,,2026-10-01,yes,yes,yes,yes,yes,yes,yes,yes',
      'Pipe Told,08031240004,,,Entry,Batch 7,,,,,,yes,,,,,,,',
    ].join('\n');
    const r = await c.post(TARP, '/realtors/import', { csv });
    expect(r.body).toMatchObject({ created: 4, failed: [] });
    const get = async (n: string) => (await c.get(TARP, `/realtors?q=${encodeURIComponent(n)}`)).body.data.find((x: any) => x.name === n);
    expect((await get('Pipe None')).stage).toBe('entry_registered');
    const some = await get('Pipe Some'); expect(some.stage).toBe('onboarding');
    expect((await get('Pipe All')).stage).toBe('ready_for_induction');
    expect((await get('Pipe Told')).stage).toBe('entry_registered');                      // a stage in the file wins over what the steps imply
    const list = (await c.get(TARP, `/realtors/${some.id}`)).body.checklist as any[];
    expect(list.map((i) => i.key)).toEqual(['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c']);
    expect(list.filter((i) => i.done).map((i) => i.key)).toEqual(['physical_onboarding', 'form_b', 'cbt_1']);
    expect(list.find((i) => i.key === 'cbt_1').done_on).toBe('2026-10-20');                // a date in the file is kept
    expect(list.find((i) => i.key === 'form_b').done_on).toBe('2026-10-01');               // "yes" means done on the joined date
  });
});

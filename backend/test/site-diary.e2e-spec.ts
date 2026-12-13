import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TenantFactory, type TestTenant } from './helpers/tenants.js';

const PREFIX_A = '90000073'; // each e2e file has its own prefixes; the files run in parallel
const PREFIX_B = '90000074';

describe('Site diary: multi-day site across visits (e2e, D-047)', () => {
  let app: INestApplication<App>;
  let factory: TenantFactory;
  let a: TestTenant;
  let b: TestTenant;
  const http = () => request(app.getHttpServer());
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  let team: string;
  let first: string;
  let second: string;
  let ac: string;
  let bAc: string;
  const newUnit = randomUUID();
  const op = (operation: string, entityId: string, payload: object = {}) => ({
    id: randomUUID(),
    operation,
    entityType: 'ServiceJob',
    entityId,
    payload,
    createdAt: new Date().toISOString(),
  });
  const send = (token: string, ...ops: object[]) =>
    http()
      .post('/api/v1/sync/operations')
      .set(as(token))
      .send({ operations: ops })
      .expect(200);
  const myJob = async (token: string, id: string) =>
    (
      await http().get('/api/v1/my/jobs').set(as(token)).expect(200)
    ).body.data.find((j: { id: string }) => j.id === id);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = configureApp(
      moduleRef.createNestApplication(),
    ) as INestApplication<App>;
    await app.init();
    factory = new TenantFactory(app);
    await factory.removeLeftovers([PREFIX_A, PREFIX_B]);
    a = await factory.create('Site A', PREFIX_A);
    b = await factory.create('Site B', PREFIX_B);
    const owner = as(a.tokens.OWNER);
    const c = (
      await http()
        .post('/api/v1/customers')
        .set(owner)
        .send({
          name: 'Orion Mall',
          phone: '9822033333',
          site: { addressLine1: 'Plot 4', locality: 'Baner' },
        })
        .expect(201)
    ).body.data;
    ac = (
      await http()
        .post('/api/v1/equipment')
        .set(owner)
        .send({
          customerId: c.id,
          siteId: c.sites[0].id,
          type: 'CASSETTE',
          brand: 'Daikin',
        })
        .expect(201)
    ).body.data.id;
    team = (
      await http()
        .post('/api/v1/teams')
        .set(owner)
        .send({
          name: 'Team A',
          seniorMemberId: a.memberIds.SENIOR_TECHNICIAN,
          helperMemberIds: [a.memberIds.HELPER],
        })
        .expect(201)
    ).body.data.id;
    first = (
      await http()
        .post('/api/v1/jobs')
        .set(owner)
        .send({
          customerId: c.id,
          siteId: c.sites[0].id,
          teamId: team,
          type: 'INSTALLATION',
          equipmentIds: [ac],
          amountToCollect: 5_000_000,
        })
        .expect(201)
    ).body.data.id;
    await http()
      .post('/api/v1/rate-items')
      .set(owner)
      .send({ name: 'Brazing rod', unitPrice: 6000 })
      .expect(201);

    const bOwner = as(b.tokens.OWNER);
    const bc = (
      await http()
        .post('/api/v1/customers')
        .set(bOwner)
        .send({
          name: 'Other',
          phone: '9822044444',
          site: { addressLine1: 'Shop 9', locality: 'Aundh' },
        })
        .expect(201)
    ).body.data;
    bAc = (
      await http()
        .post('/api/v1/equipment')
        .set(bOwner)
        .send({ customerId: bc.id, siteId: bc.sites[0].id, type: 'SPLIT' })
        .expect(201)
    ).body.data.id;
  });

  afterAll(async () => {
    await factory.cleanUp();
    await app.close();
  });

  it('an installation visit carries the site and the built-in VRF checklist to the senior’s phone', async () => {
    const job = await myJob(a.tokens.SENIOR_TECHNICIAN, first);
    expect(job.site.visits).toHaveLength(1);
    expect(job.site.stoppedAt).toBeNull();
    expect(job.site.checklist).toHaveLength(25);
    expect(job.site.checklist[0]).toMatchObject({
      id: 'vrf-01',
      section: 'Before starting',
      blanks: 0,
      done: null,
    });
    expect(
      job.site.checklist.find((s: { id: string }) => s.id === 'vrf-15'),
    ).toMatchObject({ section: 'Pressure test', blanks: 2 });
  });

  it('a senior records unit numbers and serials, and adds a unit found on site', async () => {
    const r = await send(
      a.tokens.SENIOR_TECHNICIAN,
      op('job.unit', first, {
        equipmentId: ac,
        unitNumber: 'IDU-01',
        serialNumber: 'IN-111',
        outdoorSerialNumber: 'OUT-900',
      }),
      op('job.unit', first, {
        equipmentId: newUnit,
        type: 'DUCTABLE',
        unitNumber: 'IDU-02',
        serialNumber: 'IN-222',
      }),
    );
    expect(
      r.body.data.results.map((x: { status: string }) => x.status),
    ).toEqual(['applied', 'applied']);
    const job = await myJob(a.tokens.SENIOR_TECHNICIAN, first);
    expect(job.equipment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: ac,
          unitNumber: 'IDU-01',
          serialNumber: 'IN-111',
          outdoorSerialNumber: 'OUT-900',
        }),
        expect.objectContaining({
          id: newUnit,
          type: 'DUCTABLE',
          unitNumber: 'IDU-02',
        }),
      ]),
    );
  });

  it('a site visit cannot finish without saying where it stopped', async () => {
    const r = await send(
      a.tokens.SENIOR_TECHNICIAN,
      op('job.start', first),
      op('job.complete', first, { outcome: 'NEEDS_FOLLOW_UP' }),
    );
    expect(r.body.data.results[1]).toMatchObject({
      status: 'rejected',
      code: 'STOPPED_AT_NEEDED',
    });
  });

  it('visit 1 finishes with stopped-at, material with price paid and checklist ticks', async () => {
    const r = await send(
      a.tokens.SENIOR_TECHNICIAN,
      op('job.complete', first, {
        outcome: 'NEEDS_FOLLOW_UP',
        stoppedAt: 'Piping done to IDU-02; insulation pending on 2nd floor',
        materials: [
          { name: 'Copper pipe 3/8', qty: 12.5, unit: 'm', rate: 45000 },
          { name: 'Brazing rod', qty: 4, unit: 'pcs', rate: 5000 },
        ],
        checks: [
          { itemId: 'vrf-01' },
          { itemId: 'vrf-15', values: ['450 psi', '24'] },
          { itemId: 'not-a-step' },
        ],
      }),
    );
    expect(r.body.data.results[0]).toMatchObject({ status: 'applied' });
  });

  it('the next visit shows where the last team stopped and what is done; helpers see it without prices', async () => {
    const owner = as(a.tokens.OWNER);
    second = (
      await http()
        .post(`/api/v1/jobs/${first}/follow-up`)
        .set(owner)
        .expect(201)
    ).body.data.id;
    await http()
      .post(`/api/v1/jobs/${second}/assign-team`)
      .set(owner)
      .send({ teamId: team })
      .expect(200);

    const job = await myJob(a.tokens.SENIOR_TECHNICIAN, second);
    expect(job.site.stoppedAt).toBe(
      'Piping done to IDU-02; insulation pending on 2nd floor',
    );
    expect(job.site.visits[0]).toMatchObject({
      jobId: first,
      team: 'Team A',
      outcome: 'NEEDS_FOLLOW_UP',
    });
    expect(
      job.site.checklist.find((s: { id: string }) => s.id === 'vrf-15').done,
    ).toMatchObject({ team: 'Team A', values: ['450 psi', '24'] });
    expect(job.site.materials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Copper pipe 3/8',
          qty: 12.5,
          amount: 562500,
        }),
      ]),
    );
    expect(job.site.units).toHaveLength(2);

    const helper = await myJob(a.tokens.HELPER, second);
    expect(helper.site.stoppedAt).toBe(
      'Piping done to IDU-02; insulation pending on 2nd floor',
    );
    expect(helper.site).not.toHaveProperty('materials');
    expect(helper.site.visits[0]).not.toHaveProperty('materials');
    expect(helper.site.units).toEqual([]);
    // Helpers read only (D-022).
    const r = await send(
      a.tokens.HELPER,
      op('job.unit', second, { equipmentId: ac, serialNumber: 'X' }),
    );
    expect(r.body.data.results[0]).toMatchObject({
      status: 'rejected',
      code: 'FORBIDDEN_ROLE',
    });
  });

  it('the owner sees one site view adding up every visit, and bills the site total', async () => {
    const owner = as(a.tokens.OWNER);
    const done = await send(
      a.tokens.SENIOR_TECHNICIAN,
      op('job.start', second),
      op('job.complete', second, {
        stoppedAt: 'Handed over; all units cooling',
        materials: [
          { name: 'Copper pipe 3/8', qty: 5, unit: 'm', rate: 45000 },
        ],
        checks: [{ itemId: 'vrf-25' }],
      }),
    );
    expect(
      done.body.data.results.map((x: { status: string }) => x.status),
    ).toEqual(['applied', 'applied']);

    const site = (
      await http().get(`/api/v1/jobs/${second}/site`).set(owner).expect(200)
    ).body.data;
    expect(site.rootJobId).toBe(first);
    expect(site.visits.map((v: { jobId: string }) => v.jobId)).toEqual([
      first,
      second,
    ]);
    expect(site.stoppedAt).toBe('Handed over; all units cooling');
    expect(site.materials).toEqual(
      expect.arrayContaining([
        {
          name: 'Copper pipe 3/8',
          unit: 'm',
          rate: 45000,
          qty: 17.5,
          amount: 787500,
        },
        { name: 'Brazing rod', unit: 'pcs', rate: 5000, qty: 4, amount: 20000 },
      ]),
    );
    expect(
      site.checklist
        .filter((s: { done: unknown }) => s.done)
        .map((s: { id: string }) => s.id),
    ).toEqual(['vrf-01', 'vrf-15', 'vrf-25']);
    expect(site.units.map((u: { unitNumber: string }) => u.unitNumber)).toEqual(
      ['IDU-01', 'IDU-02'],
    );
    const one = (
      await http().get(`/api/v1/jobs/${first}`).set(owner).expect(200)
    ).body.data;
    expect(one.report).toMatchObject({
      stoppedAt: expect.stringContaining('Piping done'),
      materials: expect.arrayContaining([
        expect.objectContaining({ name: 'Brazing rod', rate: 5000 }),
      ]),
    });

    // Bill from the site: the service amount, material (rate list price when it has one) and parts.
    const pre = (
      await http()
        .get(`/api/v1/bills/prefill?jobId=${second}`)
        .set(owner)
        .expect(200)
    ).body.data;
    expect(pre.visits).toBe(2);
    expect(pre.items).toEqual([
      expect.objectContaining({
        source: 'SERVICE',
        qty: 1,
        unitPrice: 5_000_000,
      }),
      expect.objectContaining({
        description: 'Copper pipe 3/8 17.5 m',
        qty: 1,
        unitPrice: 787500,
      }),
      expect.objectContaining({
        description: 'Brazing rod (pcs)',
        qty: 4,
        unitPrice: 6000,
      }),
    ]);
    await http()
      .post('/api/v1/bills')
      .set(owner)
      .send({ jobId: second })
      .expect(201);
    // One bill per site.
    const again = await http()
      .post('/api/v1/bills')
      .set(owner)
      .send({ jobId: first })
      .expect(409);
    expect(again.body.error.code).toBe('JOB_ALREADY_BILLED');
    expect(
      (await http().get(`/api/v1/jobs/${first}/site`).set(owner).expect(200))
        .body.data.bill,
    ).toMatchObject({ id: expect.any(String) });
  });

  it('the owner edits the checklist; ticks keep the words they had', async () => {
    const owner = as(a.tokens.OWNER);
    const items = [
      {
        id: 'own-1',
        section: 'Before starting',
        text: 'Drawing signed by customer',
      },
      { id: 'own-2', section: 'Gas', text: 'Gas charged ___ kg' },
    ];
    await http()
      .put('/api/v1/checklists/INSTALLATION')
      .set(owner)
      .send({ items })
      .expect(200);
    expect(
      (
        await http()
          .get('/api/v1/checklists/INSTALLATION')
          .set(owner)
          .expect(200)
      ).body.data.items,
    ).toEqual(items);
    const site = (
      await http().get(`/api/v1/jobs/${first}/site`).set(owner).expect(200)
    ).body.data;
    expect(site.checklist.map((s: { id: string }) => s.id)).toEqual([
      'own-1',
      'own-2',
      'vrf-01',
      'vrf-15',
      'vrf-25',
    ]);
    expect(site.checklist[1].blanks).toBe(1);
    expect(site.checklist[3]).toMatchObject({
      text: expect.stringContaining('Nitrogen test'),
      done: expect.any(Object),
    });

    await http()
      .put('/api/v1/checklists/INSTALLATION')
      .set(owner)
      .send({ items: [items[0], items[0]] })
      .expect(400);
    await http()
      .put('/api/v1/checklists/INSTALLATION')
      .set(as(a.tokens.SENIOR_TECHNICIAN))
      .send({ items })
      .expect(403);
    await http()
      .get(`/api/v1/jobs/${first}/site`)
      .set(as(a.tokens.SENIOR_TECHNICIAN))
      .expect(403);
  });

  it('keeps businesses apart', async () => {
    await http()
      .get(`/api/v1/jobs/${first}/site`)
      .set(as(b.tokens.OWNER))
      .expect(404);
    expect(
      (
        await http()
          .get('/api/v1/checklists/INSTALLATION')
          .set(as(b.tokens.OWNER))
          .expect(200)
      ).body.data.items,
    ).toHaveLength(25);
    const other = await send(
      b.tokens.SENIOR_TECHNICIAN,
      op('job.unit', first, { equipmentId: ac, serialNumber: 'HACK' }),
    );
    expect(other.body.data.results[0]).toMatchObject({
      status: 'rejected',
      code: 'JOB_NOT_ACCESSIBLE',
    });
    // Another business's AC cannot be pulled onto this job.
    const theirs = await send(
      a.tokens.SENIOR_TECHNICIAN,
      op('job.unit', second, { equipmentId: bAc, serialNumber: 'HACK' }),
    );
    expect(theirs.body.data.results[0]).toMatchObject({
      status: 'rejected',
      code: 'EQUIPMENT_NOT_ON_JOB',
    });
    const bOwner = as(b.tokens.OWNER);
    const bAcRow = (
      await http()
        .get(`/api/v1/equipment/${bAc}/history`)
        .set(bOwner)
        .expect(200)
    ).body.data;
    expect(JSON.stringify(bAcRow)).not.toContain('HACK');
  });
});

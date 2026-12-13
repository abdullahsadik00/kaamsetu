import { Body, Controller, Get, Injectable, Module, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth } from '../auth/auth.guard.js';
import { Roles } from '../auth/roles.js';
import type { AuthContext } from '../auth/token.service.js';
import { AppError } from '../common/app-error.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { JobType, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireOrg, scoped } from '../tenancy/tenant.js';

// ---------- Site diary (D-047, docs/memos/multi-day-site-memo.md) ----------
// A site = a job plus the follow-up visits linked to it (followUpOfJobId).
// Each visit's finish report carries where it stopped, the material used and
// the checklist steps done; the site view adds them up across visits.

type Db = PrismaService | Prisma.TransactionClient;

export type ChecklistItem = { id: string; section: string; text: string };

/** Built-in Installation checklist, from docs/discovery/site-test/VRF Installation Checklist.pdf. */
const VRF_INSTALLATION: [string, string[]][] = [
  ['Before starting', [
    'Site drawing marked: every indoor unit numbered (IDU-01…), outdoor unit position, pipe route',
    'Materials on site checked against the list; shortages told to owner',
    'Power supply and earthing point confirmed with customer',
  ]],
  ['Indoor units', [
    'Unit hung level, firmly on rods; service access left open',
    'Unit number written on unit and on drawing',
  ]],
  ['Copper piping', [
    'Pipe sizes as per drawing / manual',
    'Nitrogen flowing while brazing (no black scale inside)',
    'Branch joints (refnet) fitted as per manual (direction, level)',
    'Open pipe ends capped / taped at end of day',
    'Full insulation, joints covered, no gaps; pipes supported',
  ]],
  ['Drain', [
    'Drain slope continuous (no dip); trap where needed',
    'Water poured and flow checked from every indoor unit',
  ]],
  ['Wiring', [
    'Power cable size and breaker as per manual; earth connected',
    'Communication wire: correct terminals, no loop, away from power cable',
  ]],
  ['Pressure test', [
    "Nitrogen test at manufacturer's pressure: ___ ; held ___ hours",
    'Start reading ___ , end reading ___ , no drop (leak check on joints)',
  ]],
  ['Vacuum and gas', [
    "Vacuum to manufacturer's level: ___ ; held ___ min",
    'Extra gas worked out from pipe lengths: ___ kg ; charged ___ kg',
  ]],
  ['Outdoor unit', [
    'Stand / base level, anti-vibration pads, clearance around unit',
    'Addresses / settings done as per manual',
  ]],
  ['Test run', [
    'Every indoor unit cooling checked; no error code',
    'Remotes / controller set and working',
  ]],
  ['Handover', [
    'All serial numbers filled in Units & serials',
    'Site cleaned; customer shown how to use',
    'Pending list empty; photos sent; customer OK on WhatsApp',
  ]],
];

let n = 0;
export const DEFAULT_CHECKLISTS: Partial<Record<JobType, ChecklistItem[]>> = {
  INSTALLATION: VRF_INSTALLATION.flatMap(([section, steps]) =>
    steps.map((text) => ({ id: `vrf-${String(++n).padStart(2, '0')}`, section, text })),
  ),
};

/** How many values a step asks for: one per "___". */
export const blanks = (text: string) => (text.match(/_{3,}/g) ?? []).length;

const ItemSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  section: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(200),
});
export const ChecklistSchema = z
  .strictObject({ items: z.array(ItemSchema).max(100) })
  .refine((c) => new Set(c.items.map((i) => i.id)).size === c.items.length, { path: ['items'], message: 'Step ids repeat.' });
const JobTypeParam = new ZodValidationPipe(
  z.enum(['SERVICE', 'REPAIR', 'INSTALLATION', 'UNINSTALLATION', 'GAS_FILLING', 'OTHER']),
);
const Id = new ZodValidationPipe(z.uuid());

/** The business's list for a job type, else the built-in one, else none. */
export async function checklistFor(db: Db, auth: AuthContext, jobType: JobType): Promise<ChecklistItem[] | null> {
  const row = await db.checklistTemplate.findFirst({ where: scoped(auth, { jobType }), select: { items: true } });
  if (row) return Array.isArray(row.items) && row.items.length ? (row.items as ChecklistItem[]) : null;
  return DEFAULT_CHECKLISTS[jobType] ?? null;
}

const reportSelect = {
  id: true,
  outcome: true,
  note: true,
  stoppedAt: true,
  materials: true,
  checks: true,
  parts: true,
  work: true,
  createdAt: true,
} as const;

/**
 * Every visit of the site this job belongs to, oldest first: walk up to the
 * first visit, then down through follow-ups. Capped so a bad chain can't run on.
 */
export async function siteChain(db: Db, auth: AuthContext, jobId: string) {
  let rootId = jobId;
  for (let i = 0; i < 60; i++) {
    const j = await db.serviceJob.findFirst({ where: scoped(auth, { id: rootId }), select: { followUpOfJobId: true } });
    if (!j) {
      if (i === 0) return [];
      break;
    }
    if (!j.followUpOfJobId) break;
    rootId = j.followUpOfJobId;
  }
  const ids: string[] = [rootId];
  let frontier = [rootId];
  while (frontier.length && ids.length < 60) {
    const next = await db.serviceJob.findMany({
      where: scoped(auth, { followUpOfJobId: { in: frontier } }),
      select: { id: true },
    });
    frontier = next.map((x) => x.id).filter((id) => !ids.includes(id));
    ids.push(...frontier);
  }
  return db.serviceJob.findMany({
    where: scoped(auth, { id: { in: ids } }),
    orderBy: [{ createdAt: 'asc' }],
    include: { report: { select: reportSelect }, equipment: { select: { equipmentId: true } } },
  });
}

/** A job that is part of a multi-day site: an installation, or linked to other visits. */
export const isSiteJob = (job: { type: JobType }, chainLength: number) => job.type === 'INSTALLATION' || chainLength > 1;

export type Material = { name: string; qty: number; unit: string; rate: number };
type Check = { itemId: string; section?: string; text?: string; values?: string[] };

const arr = <T>(v: Prisma.JsonValue | undefined): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Same material, unit and price paid = one line; amounts in paise. */
export function materialTotals(lists: Material[][]) {
  const by = new Map<string, Material & { amount: number }>();
  for (const m of lists.flat()) {
    if (!m || typeof m.name !== 'string' || typeof m.qty !== 'number') continue;
    const unit = (m.unit ?? '').trim();
    const rate = typeof m.rate === 'number' ? m.rate : 0;
    const key = `${m.name.trim().toLowerCase()}|${unit.toLowerCase()}|${rate}`;
    const row = by.get(key) ?? { name: m.name.trim(), unit, rate, qty: 0, amount: 0 };
    row.qty = Math.round((row.qty + m.qty) * 100) / 100;
    row.amount = Math.round(row.qty * rate);
    by.set(key, row);
  }
  return [...by.values()];
}

type ChainJob = Awaited<ReturnType<typeof siteChain>>[number];

/**
 * What a site adds up to: every visit (date, team, outcome, stopped at, work,
 * material), material totals, the units with serials, and each checklist step
 * with the visit that ticked it last. `money: false` drops prices (helpers).
 */
export async function summarize(db: Db, auth: AuthContext, chain: ChainJob[], money = true) {
  const teamIds = [...new Set(chain.map((j) => j.assignedTeamId).filter((x): x is string => !!x))];
  const teams = new Map(
    (await db.team.findMany({ where: scoped(auth, { id: { in: teamIds } }), select: { id: true, name: true } })).map((t) => [
      t.id,
      t.name,
    ]),
  );
  const root = chain[0];
  const visits = chain.map((j) => ({
    jobId: j.id,
    jobNumber: j.jobNumber,
    status: j.status,
    date: (j.completedAt ?? j.scheduledDate)?.toISOString().slice(0, 10) ?? null,
    team: j.assignedTeamId ? (teams.get(j.assignedTeamId) ?? null) : null,
    outcome: j.report?.outcome ?? null,
    note: j.report?.note ?? null,
    stoppedAt: j.report?.stoppedAt ?? null,
    ...(money
      ? {
          materials: arr<Material>(j.report?.materials),
          parts: arr<{ name: string; qty: number }>(j.report?.parts),
        }
      : {}),
  }));
  const done = new Map<string, { date: string | null; team: string | null; jobNumber: number; values: string[] }>();
  for (const [i, j] of chain.entries()) {
    for (const c of arr<Check>(j.report?.checks)) {
      if (typeof c?.itemId !== 'string') continue;
      done.set(c.itemId, {
        date: visits[i].date,
        team: visits[i].team,
        jobNumber: j.jobNumber,
        values: Array.isArray(c.values) ? c.values.filter((v) => typeof v === 'string') : [],
      });
    }
  }
  const template = (await checklistFor(db, auth, root.type)) ?? [];
  // Steps ticked against an older version of the list still show, at the end.
  const extra = chain
    .flatMap((j) => arr<Check>(j.report?.checks))
    .filter((c, i, all) => c?.itemId && !template.some((t) => t.id === c.itemId) && all.findIndex((x) => x.itemId === c.itemId) === i)
    .map((c) => ({ id: c.itemId, section: c.section ?? '', text: c.text ?? c.itemId }));
  const checklist = [...template, ...extra].map((t) => ({ ...t, blanks: blanks(t.text), done: done.get(t.id) ?? null }));

  const unitIds = [...new Set(chain.flatMap((j) => j.equipment.map((e) => e.equipmentId)))];
  const units = await db.equipment.findMany({
    where: scoped(auth, { id: { in: unitIds }, status: 'ACTIVE' as const }),
    orderBy: [{ unitNumber: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      type: true,
      brand: true,
      model: true,
      locationLabel: true,
      unitNumber: true,
      serialNumber: true,
      outdoorSerialNumber: true,
    },
  });
  const last = [...chain].reverse().find((j) => j.report?.stoppedAt);
  return {
    rootJobId: root.id,
    jobType: root.type,
    customerId: root.customerId,
    siteId: root.siteId,
    visits,
    stoppedAt: last?.report?.stoppedAt ?? null,
    ...(money ? { materials: materialTotals(chain.map((j) => arr<Material>(j.report?.materials))) } : {}),
    units,
    checklist,
  };
}

@Injectable()
export class SiteDiaryService {
  constructor(private readonly prisma: PrismaService) {}

  async site(auth: AuthContext, jobId: string) {
    const chain = await siteChain(this.prisma, auth, jobId);
    if (!chain.length) throw AppError.notFound('JOB_NOT_FOUND');
    const s = await summarize(this.prisma, auth, chain);
    const [customer, site] = await Promise.all([
      this.prisma.customer.findFirst({ where: scoped(auth, { id: s.customerId }), select: { id: true, name: true, phone: true } }),
      this.prisma.site.findFirst({ where: scoped(auth, { id: s.siteId }) }),
    ]);
    const bill = await this.prisma.invoice.findFirst({
      where: scoped(auth, { billForJobId: { in: chain.map((j) => j.id) }, status: { not: 'CANCELLED' as const } }),
      select: { id: true, number: true },
    });
    return {
      ...s,
      customer,
      address: site ? [site.addressLine1, site.locality, site.city].filter(Boolean).join(', ') : null,
      bill,
    };
  }

  async listChecklists(auth: AuthContext) {
    const rows = await this.prisma.checklistTemplate.findMany({ where: scoped(auth, {}), select: { jobType: true, items: true } });
    const out: Partial<Record<JobType, ChecklistItem[]>> = { ...DEFAULT_CHECKLISTS };
    for (const r of rows) out[r.jobType] = arr<ChecklistItem>(r.items);
    return out;
  }

  async getChecklist(auth: AuthContext, jobType: JobType) {
    return { jobType, items: (await checklistFor(this.prisma, auth, jobType)) ?? [] };
  }

  /** The owner's own list replaces the built-in one; an empty list turns it off. */
  async saveChecklist(auth: AuthContext, jobType: JobType, items: ChecklistItem[]) {
    const organizationId = requireOrg(auth);
    await this.prisma.checklistTemplate.upsert({
      where: { organizationId_jobType: { organizationId, jobType } },
      create: { organizationId, jobType, items },
      update: { items },
    });
    return { jobType, items };
  }
}

/** Owner's site view and checklists (docs/06 §6, D-047). Seniors get the site on their phone with My work. */
@Roles('OWNER')
@Controller()
export class SiteDiaryController {
  constructor(private readonly sites: SiteDiaryService) {}

  @Get('jobs/:id/site')
  site(@CurrentAuth() auth: AuthContext, @Param('id', Id) id: string) {
    return this.sites.site(auth, id);
  }

  @Get('checklists')
  list(@CurrentAuth() auth: AuthContext) {
    return this.sites.listChecklists(auth);
  }

  @Get('checklists/:jobType')
  get(@CurrentAuth() auth: AuthContext, @Param('jobType', JobTypeParam) jobType: JobType) {
    return this.sites.getChecklist(auth, jobType);
  }

  @Put('checklists/:jobType')
  save(
    @CurrentAuth() auth: AuthContext,
    @Param('jobType', JobTypeParam) jobType: JobType,
    @Body(new ZodValidationPipe(ChecklistSchema)) body: { items: ChecklistItem[] },
  ) {
    return this.sites.saveChecklist(auth, jobType, body.items);
  }
}

@Module({ controllers: [SiteDiaryController], providers: [SiteDiaryService], exports: [SiteDiaryService] })
export class SiteDiaryModule {}

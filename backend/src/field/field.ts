import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, HttpStatus, Injectable, Module, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth } from '../auth/auth.guard.js';
import { Roles } from '../auth/roles.js';
import { OpenWhenReadOnly } from '../organization/plans.js';
import type { AuthContext } from '../auth/token.service.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { JobStatus, JobUpdateType, Prisma } from '../generated/prisma/client.js';
import { CustomersModule } from '../customers/customers.module.js';
import { EnquiriesModule } from '../enquiries/enquiries.controller.js';
import { JobsModule } from '../jobs/jobs.controller.js';
import { SLOTS } from '../jobs/jobs.service.js';
import { isOpen, nextStatus, type JobAction } from '../jobs/jobs.state.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireOrg, scoped } from '../tenancy/tenant.js';
import { everTeamIds, fieldScope, myTeamIds, presentJobs, scopeTeamIds, withMyTeam } from './scope.js';
import { ENTITY, isOwnerOp, OWNER_OPS, OwnerOps, type OwnerOp } from './owner-ops.js';
import { SyncController, SyncService } from './sync.js';
import { checklistFor, isSiteJob, siteChain } from '../jobs/site-diary.js';

// ---------- Contracts (docs/09 §5–6) ----------

/** Field updates that are not status changes (T4.7, docs/09 §7: append-only, never conflict). */
export const UPDATE_OPS = ['job.appointment', 'job.part', 'job.note'] as const;
type UpdateOp = (typeof UPDATE_OPS)[number];
const isUpdateOp = (o: string): o is UpdateOp => (UPDATE_OPS as readonly string[]).includes(o);

const OperationSchema = z.strictObject({
  /** Phone-generated UUID; also the idempotency key. */
  id: z.uuid(),
  operation: z.enum(['job.start', 'job.hold', 'job.complete', ...UPDATE_OPS, 'job.unit', ...OWNER_OPS]),
  /** ServiceJob for field work; owner operations name what they create (D-021). */
  entityType: z.enum(['ServiceJob', 'Customer', 'Equipment', 'ServiceRequest']),
  entityId: z.uuid(),
  payload: z.record(z.string(), z.unknown()).nullable().default({}),
  baseVersion: z.number().int().nullable().optional(),
  dependsOn: z.uuid().nullable().optional(),
  createdAt: z.string().max(40),
});
type Operation = z.infer<typeof OperationSchema>;

export const OperationsBatchSchema = z.strictObject({
  operations: z.array(OperationSchema).min(1).max(50),
});
type OperationsBatch = z.infer<typeof OperationsBatchSchema>;

// Payloads drop unknown keys instead of refusing them: a phone on an older
// app version must not get a finished job stuck (docs/SECURITY_REVIEW.md).
const HoldPayload = z.object({
  side: z.enum(['CUSTOMER', 'OURS']).optional(),
  reason: z.string().max(200).optional(),
});
/** What was done to one AC on the finish page (T4.8). */
export const WORK_CODES = ['CLEANED', 'GAS_FILLED', 'REPAIRED', 'PART_CHANGED', 'INSTALLED', 'CHECKED'] as const;
const CompletePayload = z
  .object({
    outcome: z.enum(['COMPLETED', 'NEEDS_FOLLOW_UP', 'NOT_COMPLETED']).default('COMPLETED'),
    note: z.string().trim().max(500).optional(),
    work: z
      .array(
        z.object({
          equipmentId: z.uuid(),
          work: z.array(z.enum(WORK_CODES)).max(WORK_CODES.length),
          note: z.string().trim().max(200).optional(),
        }),
      )
      .max(30)
      .default([]),
    parts: z
      .array(z.object({ name: z.string().trim().min(1).max(60), qty: z.number().int().min(1).max(99) }))
      .max(30)
      .default([]),
    /** Site diary (D-047): where this visit stopped; the next team starts here. */
    stoppedAt: z.string().trim().max(300).optional(),
    /** Material bought or used on site with the price actually paid (paise per unit). */
    materials: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(60),
          qty: z.number().positive().max(99_999).transform((q) => Math.round(q * 100) / 100),
          unit: z.string().trim().max(12).default(''),
          rate: z.number().int().min(0).max(100_000_000).default(0),
        }),
      )
      .max(50)
      .default([]),
    /** Checklist steps done on this visit, with the values a step asks for. */
    checks: z
      .array(z.object({ itemId: z.string().trim().min(1).max(40), values: z.array(z.string().trim().max(40)).max(6).default([]) }))
      .max(100)
      .default([]),
    /** Money taken from the customer, paise (D-008). */
    collected: z
      .object({ amount: z.number().int().min(1).max(100_000_000), mode: z.enum(['CASH', 'UPI']) })
      .optional(),
  })
  // "Couldn't do it" needs a reason (T4.8 validation).
  .refine((p) => p.outcome !== 'NOT_COMPLETED' || !!p.note, { path: ['note'] });

/** Appointment fixed: the day and time slot agreed with the customer; also moves the job's schedule. */
const AppointmentPayload = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.enum(SLOTS),
});
/** Part needed: recorded for the owner to arrange; the job's status does not change. */
const PartPayload = z.strictObject({
  part: z.string().trim().min(1).max(60),
  qty: z.number().int().min(1).max(99).default(1),
  canContinue: z.boolean().default(true),
  note: z.string().trim().max(200).optional(),
});
const NotePayload = z.strictObject({ text: z.string().trim().min(1).max(500) });
/**
 * Units & serials (D-047): a senior records an AC's unit number and serials,
 * or adds a unit found on site (new id from the phone) to the job and its site.
 */
const optSerial = (max: number) => z.string().trim().max(max).optional();
const UnitPayload = z.object({
  equipmentId: z.uuid(),
  type: z.enum(['SPLIT', 'WINDOW', 'CASSETTE', 'DUCTABLE', 'TOWER', 'OTHER']).optional(),
  unitNumber: optSerial(20),
  serialNumber: optSerial(60),
  outdoorSerialNumber: optSerial(60),
  model: optSerial(60),
  locationLabel: optSerial(60),
});

const UPDATE_TYPE: Record<UpdateOp, JobUpdateType> = {
  'job.appointment': 'APPOINTMENT_FIXED',
  'job.part': 'PART_NEEDED',
  'job.note': 'NOTE',
};

type Result = { id: string; status: 'applied' | 'duplicate' | 'conflict' | 'rejected'; code?: string };

const ACTION: Record<Exclude<Operation['operation'], UpdateOp | OwnerOp | 'job.unit'>, JobAction> = {
  'job.start': 'start',
  'job.hold': 'hold',
  'job.complete': 'complete',
};

/** Processed operation ids are kept this long (docs/09 §6: at least 30 days). */
export const OPERATION_RETENTION_DAYS = 30;

const MyJobsQuery = z.strictObject({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

/**
 * Field staff's view of jobs and their offline operations (T4.7, D-031).
 * Access is always "jobs assigned to a team I am in now" (docs/10 §3).
 */
@Injectable()
export class FieldService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ownerOps: OwnerOps,
  ) {}


  /**
   * Open jobs of the team I am with on each job's day (a helper lent for a
   * day sees that team's jobs that day, D-038), slimmer for helpers (Q-01).
   */
  async myJobs(auth: AuthContext, date?: string) {
    const scope = await fieldScope(this.prisma, auth);
    const teamIds = scopeTeamIds(scope);
    const day = date ? new Date(`${date}T00:00:00.000Z`) : undefined;
    const jobs = await this.prisma.serviceJob.findMany({
      where: scoped(auth, {
        assignedTeamId: { in: teamIds },
        ...(day
          ? { scheduledDate: day, status: { not: 'CANCELLED' as JobStatus } }
          : { status: { in: ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD'] as JobStatus[] } }),
      }),
      orderBy: [{ scheduledDate: 'asc' }, { timeSlot: 'asc' }, { jobNumber: 'asc' }],
      take: 100,
      include: { equipment: { select: { equipmentId: true } } },
    });
    const mine = jobs.filter((j) => withMyTeam(j, scope)).slice(0, 50);
    return presentJobs(this.prisma, auth, mine, teamIds);
  }


  /**
   * Applies a batch in order. Each operation answers on its own (partial
   * success is normal): same id + same content = duplicate, same id +
   * different content = rejected, invalid move = conflict.
   */
  async apply(auth: AuthContext, batch: OperationsBatch): Promise<{ results: Result[] }> {
    const results: Result[] = [];
    const sent = new Map<string, Result>();
    for (const op of batch.operations) {
      const r =
        op.dependsOn && sent.get(op.dependsOn) && !['applied', 'duplicate'].includes(sent.get(op.dependsOn)!.status)
          ? { id: op.id, status: 'rejected' as const, code: 'DEPENDENCY_FAILED' }
          : await this.applyOne(auth, op);
      sent.set(op.id, r);
      results.push(r);
    }
    return { results };
  }

  private async applyOne(auth: AuthContext, op: Operation): Promise<Result> {
    const organizationId = requireOrg(auth);
    const hash = createHash('sha256')
      .update(JSON.stringify({ o: op.operation, e: op.entityId, p: op.payload ?? {} }))
      .digest('hex');
    const seen = await this.prisma.syncOperation.findUnique({ where: { id: op.id } });
    if (seen) {
      if (seen.organizationId !== organizationId || seen.payloadHash !== hash) {
        return { id: op.id, status: 'rejected', code: 'OPERATION_ID_REUSED' };
      }
      // A repeat gets the stored verdict: applied → duplicate; a refusal stays a refusal.
      return seen.result === 'applied'
        ? { id: op.id, status: 'duplicate' }
        : { id: op.id, status: seen.result as Result['status'], ...(seen.errorCode ? { code: seen.errorCode } : {}) };
    }

    const result = await this.decide(auth, op);
    const refused = result.status === 'conflict' || result.status === 'rejected';
    await this.prisma.syncOperation.create({
      data: {
        id: op.id,
        organizationId,
        memberId: auth.memberId as string,
        operation: op.operation,
        entityId: op.entityId,
        payloadHash: hash,
        result: result.status,
        errorCode: result.code ?? null,
        // Field work the server could not apply is kept for the owner to see (docs/09 §7).
        ...(refused ? { payload: (op.payload ?? {}) as Prisma.InputJsonValue } : {}),
      },
    });
    return result;
  }

  /**
   * Retention (docs/09 §6): processed operation ids are kept 30 days to spot
   * repeats, then removed. Not scheduled yet; call it from a job or script.
   */
  async purgeOldOperations(now = new Date(), days = OPERATION_RETENTION_DAYS): Promise<number> {
    const before = new Date(now.getTime() - days * 24 * 3600_000);
    const res = await this.prisma.syncOperation.deleteMany({ where: { receivedAt: { lt: before } } });
    return res.count;
  }

  private async decide(auth: AuthContext, op: Operation): Promise<Result> {
    if (isOwnerOp(op.operation)) {
      if (op.entityType !== ENTITY[op.operation]) return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
      return { id: op.id, ...(await this.ownerOps.apply(auth, op.operation, op.entityId, op.payload)) };
    }
    if (op.entityType !== 'ServiceJob') return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
    // An owner in a team works its jobs like its senior (D-043); team membership decides below.
    if (auth.role !== 'SENIOR_TECHNICIAN' && auth.role !== 'OWNER') {
      return { id: op.id, status: 'rejected', code: 'FORBIDDEN_ROLE' };
    }
    const teamIds = await myTeamIds(this.prisma, auth);
    const job = await this.prisma.serviceJob.findFirst({
      where: scoped(auth, { id: op.entityId, assignedTeamId: { in: teamIds } }),
    });
    if (!job) {
      // Given to another team after this phone saw it (docs/09 §7): a conflict the phone can explain.
      const moved = await this.prisma.jobAssignment.findFirst({
        where: { organizationId: requireOrg(auth), jobId: op.entityId, teamId: { in: await everTeamIds(this.prisma, auth) } },
        select: { id: true },
      });
      // Otherwise not found, another business, or never mine: the same answer (docs/10 §3).
      return moved
        ? { id: op.id, status: 'conflict', code: 'JOB_REASSIGNED' }
        : { id: op.id, status: 'rejected', code: 'JOB_NOT_ACCESSIBLE' };
    }

    if (isUpdateOp(op.operation)) return this.addUpdate(auth, job, op, op.operation);
    if (op.operation === 'job.unit') return this.saveUnit(job, op);

    // Already started on another phone of the team (docs/09 §10 #8): nothing to do.
    if (op.operation === 'job.start' && job.status === 'IN_PROGRESS') return { id: op.id, status: 'applied' };
    const to = nextStatus(job.status, ACTION[op.operation]);
    // e.g. the owner cancelled meanwhile (docs/09 §7): the phone shows "Needs attention"
    // with the reason, and the operation body is kept on the server for the owner.
    if (!to) {
      const code =
        job.status === 'CANCELLED' ? 'JOB_CANCELLED' : job.status === 'COMPLETED' ? 'JOB_ALREADY_COMPLETED' : 'INVALID_STATUS_TRANSITION';
      return { id: op.id, status: 'conflict', code };
    }

    let note: string | null = null;
    let report: z.infer<typeof CompletePayload> | null = null;
    let chain: Awaited<ReturnType<typeof siteChain>> = [];
    let checks: { itemId: string; section: string; text: string; values: string[] }[] = [];
    if (op.operation === 'job.hold') {
      const p = HoldPayload.safeParse(op.payload ?? {});
      if (!p.success) return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
      note = [p.data.side === 'CUSTOMER' ? 'Customer side' : p.data.side === 'OURS' ? 'Our side' : null, p.data.reason]
        .filter(Boolean)
        .join(': ') || null;
    }
    if (op.operation === 'job.complete') {
      const p = CompletePayload.safeParse(op.payload ?? {});
      if (!p.success) return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
      const onJob = new Set(
        (await this.prisma.jobEquipment.findMany({ where: { jobId: job.id }, select: { equipmentId: true } })).map(
          (e) => e.equipmentId,
        ),
      );
      if (p.data.work.some((w) => !onJob.has(w.equipmentId))) {
        return { id: op.id, status: 'rejected', code: 'EQUIPMENT_NOT_ON_JOB' };
      }
      // A multi-day site visit says where it stopped, so the next team can start there (D-047).
      chain = await siteChain(this.prisma, auth, job.id);
      if (!p.data.stoppedAt && isSiteJob(job, chain.length)) {
        return { id: op.id, status: 'rejected', code: 'STOPPED_AT_NEEDED' };
      }
      // Ticks keep the step's words as they were, in case the owner edits the list later.
      const steps = new Map(((await checklistFor(this.prisma, auth, chain[0]?.type ?? job.type)) ?? []).map((i) => [i.id, i]));
      checks = p.data.checks
        .filter((c) => steps.has(c.itemId))
        .map((c) => ({ itemId: c.itemId, section: steps.get(c.itemId)!.section, text: steps.get(c.itemId)!.text, values: c.values }));
      report = p.data;
      note = [p.data.outcome, p.data.note].filter(Boolean).join(': ') || null;
    }

    await this.prisma.$transaction([
      this.prisma.serviceJob.update({
        where: { id: job.id },
        data: {
          status: to,
          version: { increment: 1 },
          ...(to === 'COMPLETED' ? { completedAt: new Date() } : {}),
        },
      }),
      this.prisma.jobStatusHistory.create({
        data: {
          organizationId: job.organizationId,
          jobId: job.id,
          fromStatus: job.status,
          toStatus: to,
          byMemberId: auth.memberId as string,
          note,
        },
      }),
      ...(report
        ? [
            this.prisma.serviceReport.create({
              data: {
                id: op.id,
                organizationId: job.organizationId,
                jobId: job.id,
                byMemberId: auth.memberId as string,
                outcome: report.outcome,
                note: report.note || null,
                work: report.work,
                parts: report.parts,
                stoppedAt: report.stoppedAt || null,
                materials: report.materials,
                checks,
              },
            }),
          ]
        : []),
      // The site's other open visits change too (where it stopped, steps done): resend them to phones.
      ...(chain.some((j) => j.id !== job.id && isOpen(j.status))
        ? [
            this.prisma.serviceJob.updateMany({
              where: { organizationId: job.organizationId, id: { in: chain.filter((j) => j.id !== job.id && isOpen(j.status)).map((j) => j.id) } },
              data: { updatedAt: new Date() },
            }),
          ]
        : []),
      ...(report?.collected
        ? [
            this.prisma.cashCollection.create({
              data: {
                id: op.id,
                organizationId: job.organizationId,
                jobId: job.id,
                collectedByMemberId: auth.memberId as string,
                amount: report.collected.amount,
                mode: report.collected.mode,
              },
            }),
          ]
        : []),
    ]);
    return { id: op.id, status: 'applied' };
  }

  /**
   * Units & serials (D-047): updates an AC on this job, links one from the same
   * site, or creates one with the phone's id. Only what was sent changes.
   */
  private async saveUnit(job: { id: string; organizationId: string; status: JobStatus; customerId: string; siteId: string }, op: Operation): Promise<Result> {
    if (job.status === 'CANCELLED') return { id: op.id, status: 'conflict', code: 'JOB_CANCELLED' };
    const p = UnitPayload.safeParse(op.payload ?? {});
    if (!p.success) return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
    const { equipmentId, ...fields } = p.data;
    const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== '')) as typeof fields;
    const existing = await this.prisma.equipment.findUnique({ where: { id: equipmentId } });
    if (existing && (existing.organizationId !== job.organizationId || existing.siteId !== job.siteId)) {
      // Another business's or another site's AC: the same answer either way (docs/10 §3).
      return { id: op.id, status: 'rejected', code: 'EQUIPMENT_NOT_ON_JOB' };
    }
    await this.prisma.$transaction([
      existing
        ? this.prisma.equipment.update({ where: { id: equipmentId }, data })
        : this.prisma.equipment.create({
            data: {
              id: equipmentId,
              organizationId: job.organizationId,
              customerId: job.customerId,
              siteId: job.siteId,
              ...data,
              type: data.type ?? 'OTHER',
            },
          }),
      this.prisma.jobEquipment.upsert({
        where: { jobId_equipmentId: { jobId: job.id, equipmentId } },
        create: { organizationId: job.organizationId, jobId: job.id, equipmentId },
        update: {},
      }),
      // Its job goes back to the phones with the new unit (sync trigger).
      this.prisma.serviceJob.update({ where: { id: job.id }, data: { updatedAt: new Date() } }),
    ]);
    return { id: op.id, status: 'applied' };
  }

  /**
   * Appointment fixed / Part needed / Note (T4.7): appended to the job's
   * update feed. Appointment fixed also sets the job's day and slot while the
   * job is open (the sync trigger then sends the job to the team's phones
   * again); on a closed job it is only recorded.
   */
  private async addUpdate(
    auth: AuthContext,
    job: { id: string; organizationId: string; status: JobStatus },
    op: Operation,
    kind: UpdateOp,
  ): Promise<Result> {
    const schema = kind === 'job.appointment' ? AppointmentPayload : kind === 'job.part' ? PartPayload : NotePayload;
    const p = schema.safeParse(op.payload ?? {});
    if (!p.success) return { id: op.id, status: 'rejected', code: 'VALIDATION_FAILED' };
    const savedAt = new Date(op.createdAt);
    const reschedule = kind === 'job.appointment' && isOpen(job.status);
    const appointment = p.data as z.infer<typeof AppointmentPayload>;
    await this.prisma.$transaction([
      this.prisma.jobUpdate.create({
        data: {
          id: op.id,
          organizationId: job.organizationId,
          jobId: job.id,
          type: UPDATE_TYPE[kind],
          payload: p.data as Prisma.InputJsonValue,
          byMemberId: auth.memberId as string,
          createdAt: Number.isNaN(savedAt.getTime()) ? new Date() : savedAt,
        },
      }),
      ...(reschedule
        ? [
            this.prisma.serviceJob.update({
              where: { id: job.id },
              data: {
                scheduledDate: new Date(`${appointment.date}T00:00:00.000Z`),
                timeSlot: appointment.slot,
                version: { increment: 1 },
              },
            }),
          ]
        : []),
    ]);
    return { id: op.id, status: 'applied' };
  }
}

@Controller()
export class FieldController {
  constructor(private readonly field: FieldService) {}

  @Roles('SENIOR_TECHNICIAN', 'HELPER', 'OWNER')
  @Get('my/jobs')
  myJobs(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(MyJobsQuery)) q: { date?: string },
  ) {
    return this.field.myJobs(auth, q.date);
  }

  /** The phone outbox's endpoint (docs/09 §6). */
  @Roles('SENIOR_TECHNICIAN', 'HELPER', 'OWNER')
  @OpenWhenReadOnly()
  @Post('sync/operations')
  @HttpCode(HttpStatus.OK)
  operations(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(OperationsBatchSchema)) body: OperationsBatch,
  ) {
    return this.field.apply(auth, body);
  }
}

@Module({
  imports: [CustomersModule, EnquiriesModule, JobsModule],
  controllers: [FieldController, SyncController],
  providers: [FieldService, SyncService, OwnerOps],
})
export class FieldModule {}

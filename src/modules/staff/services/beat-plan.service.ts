import moment from 'moment-timezone';
import { Op, Transaction, WhereOptions } from 'sequelize';
import { logger } from '../../../config/database';
import type BeatPlan from '../../../models/schemas/BeatPlan';
import type BeatPlanSchedule from '../../../models/schemas/BeatPlanSchedule';
import type BeatPlanScheduleRevision from '../../../models/schemas/BeatPlanScheduleRevision';
import type { BeatPlanSelectionType, BeatPlanStatus } from '../../../models/schemas/BeatPlan';
import {
  getHostDateTimeSettings,
  HostDateTimeSettings,
} from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import {
  applyUserAccessScope,
  assertUserInAccessScope,
  type UserAccessScope,
} from '../../../shared/utils/user-access-scope.util';
import beatPlanRepository, { BeatPlanRepository } from '../repositories/beat-plan.repository';
import generationService, { BeatPlanGenerationService } from './beat-plan-generation.service';
import reconciliationService, {
  BeatPlanReconciliationService,
} from './beat-plan-reconciliation.service';
import { beatSchedulesOverlap } from './beat-plan-conflicts';
import { buildTenantCacheKey, cache, type CacheServiceContract } from '../../../shared/cache';
import cacheConfig from '../../../config/cache';
import { beatRevisionForDay, isBeatCycle } from './beat-plan-recurrence';
import {
  distanceToPolygonKm,
  haversineDistance,
  pointInPolygon,
  type ValidPoint,
  validCoordinate,
} from './applicable-beat-plan-geo';
import type {
  ApplicableBeatPlanRow,
  CustomerRow,
  CustomerVisitStatusRow,
  LastOrderRow,
  LastVisitRow,
  ScheduleMembershipRow,
  VisitFeedbackRow,
} from '../types/applicable-beat-plan.types';
import type { GeoJSONPolygon } from '../../../shared/types/geojson.types';

interface BeatActorBase {
  id: number;
  hostId: number;
  isAdmin: boolean;
}

export type BeatActor = BeatActorBase & (
  | { scope: 'admin'; userAccess: UserAccessScope }
  | { scope: 'app' }
);

type Body = Record<string, unknown>;
type RadiusArea = ValidPoint & { radiusMeters: number };
type Recurrence = {
  recurrenceType: 'WEEKLY' | 'INTERVAL';
  dayOfWeek: number | null;
  intervalDays: number | null;
  endDate: number | null;
  scheduledTime: string | null;
};

const fail = (message: string, status = 400) =>
  createConfiguredError(
    'BEAT_PLAN_ERROR',
    message,
    status,
    status === 409
      ? 'BEAT_PLAN_CONFLICT'
      : status === 404
        ? 'NOT_FOUND'
        : status === 403
          ? 'FORBIDDEN'
          : 'VALIDATION_ERROR'
  );
const nowSeconds = () => Math.floor(Date.now() / 1000);

function id(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw fail(`${name} must be a positive integer`);
  return value;
}

function object(value: unknown, name: string): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw fail(`${name} must be an object`);
  return value as Body;
}

function customerIds(value: unknown, allowEmpty = false): number[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length) || value.length > 500) {
    throw fail(`customerIds must contain ${allowEmpty ? '0' : '1'} to 500 IDs`);
  }
  const ids = value.map((item) => id(item, 'customerId'));
  if (new Set(ids).size !== ids.length) throw fail('customerIds must be unique');
  return ids;
}

function areaIds(value: unknown, allowEmpty = false): number[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length) || value.length > 500) {
    throw fail(`areaIds must contain ${allowEmpty ? '0' : '1'} to 500 IDs`);
  }
  const ids = value.map((item) => id(item, 'areaId'));
  if (new Set(ids).size !== ids.length) throw fail('areaIds must be unique');
  return ids;
}

function selectionType(value: unknown, hasAreas: boolean): BeatPlanSelectionType {
  if (value === undefined) return hasAreas ? 'AREA' : 'CUSTOMER';
  if (value !== 'CUSTOMER' && value !== 'AREA') throw fail('Invalid selectionType');
  return value;
}

function date(value: unknown, name: string, zone: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw fail(`${name} must be YYYY-MM-DD`);
  const parsed = moment.tz(value, 'YYYY-MM-DD', true, zone);
  if (!parsed.isValid() || parsed.format('YYYY-MM-DD') !== value) throw fail(`Invalid ${name}`);
  return parsed.startOf('day').unix();
}

function pageOptions(body: Body) {
  const page = body.page === undefined ? 1 : id(body.page, 'page');
  const limit = body.limit === undefined ? 20 : id(body.limit, 'limit');
  if (limit > 100) throw fail('limit must not exceed 100');
  return { page, limit };
}

function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

function parseGeoJSONPolygon(value: GeoJSONPolygon | string): GeoJSONPolygon | null {
  let polygon: unknown = value;
  if (typeof value === 'string') {
    try {
      polygon = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (
    !polygon ||
    typeof polygon !== 'object' ||
    Array.isArray(polygon) ||
    (polygon as Record<string, unknown>).type !== 'Polygon' ||
    !Array.isArray((polygon as Record<string, unknown>).coordinates)
  ) {
    return null;
  }
  return polygon as GeoJSONPolygon;
}

function customerCoordinates(customer: CustomerRow): ValidPoint | null {
  if (
    customer.latitude == null ||
    customer.longitude == null ||
    (typeof customer.latitude === 'string' && customer.latitude.trim() === '') ||
    (typeof customer.longitude === 'string' && customer.longitude.trim() === '')
  ) {
    return null;
  }
  const latitude = Number(customer.latitude);
  const longitude = Number(customer.longitude);
  return validCoordinate(latitude, longitude) ? { latitude, longitude } : null;
}

function formatAuditTimestamps(value: unknown, settings: HostDateTimeSettings): unknown {
  if (Array.isArray(value)) return value.map((item) => formatAuditTimestamps(item, settings));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const formatted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (key === 'createdAt' || key === 'updatedAt') {
      formatted[key] = formatDateTimeFieldsBySettings({ [key]: item }, settings)[key];
    } else {
      formatted[key] = formatAuditTimestamps(item, settings);
    }
  }
  return formatted;
}

function formatDetailSchedule(schedule: BeatPlanSchedule, timeZone: string) {
  const formatDate = (value: number | null | undefined) =>
    value == null ? null : moment.unix(Number(value)).tz(timeZone).format('YYYY-MM-DD');
  const revisions = schedule.get('revisions') as BeatPlanScheduleRevision[] | undefined;
  return {
    ...schedule.toJSON(),
    startDate: formatDate(schedule.startDate),
    endDate: formatDate(schedule.endDate),
    ...(revisions
      ? {
          revisions: revisions.map((revision) => ({
            ...revision.toJSON(),
            endDate: formatDate(revision.endDate),
          })),
        }
      : {}),
  };
}

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) {
    throw fail('name must contain 1 to 100 characters');
  }
  return value.trim();
}

function scheduleRemarks(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') throw fail('remarks must be a string or null');
  const trimmed = value.trim();
  if (Buffer.byteLength(trimmed, 'utf8') > 65535)
    throw fail('remarks must not exceed 65535 UTF-8 bytes');
  return trimmed || null;
}

function recurrence(body: Body, zone: string, startDate: number): Recurrence {
  const recurrenceType = body.recurrenceType;
  if (recurrenceType !== 'WEEKLY' && recurrenceType !== 'INTERVAL')
    throw fail('Invalid recurrenceType');
  const weekday = body.dayOfWeek ?? null;
  const interval = body.intervalDays ?? null;
  if (
    recurrenceType === 'WEEKLY' &&
    (typeof weekday !== 'number' ||
      !Number.isInteger(weekday) ||
      weekday < 1 ||
      weekday > 7 ||
      interval !== null)
  ) {
    throw fail('WEEKLY requires dayOfWeek 1 to 7 and no intervalDays');
  }
  if (
    recurrenceType === 'INTERVAL' &&
    (typeof interval !== 'number' ||
      !Number.isSafeInteger(interval) ||
      interval <= 0 ||
      interval > 2147483647 ||
      weekday !== null)
  ) {
    throw fail('INTERVAL requires positive intervalDays and no dayOfWeek');
  }
  const endDate = body.endDate == null ? null : date(body.endDate, 'endDate', zone);
  if (endDate !== null && endDate < startDate) throw fail('endDate must not precede startDate');
  const rawTime = body.scheduledTime ?? null;
  if (
    rawTime !== null &&
    (typeof rawTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime))
  ) {
    throw fail('scheduledTime must be HH:mm or null');
  }
  const scheduledTime = typeof rawTime === 'string' ? rawTime : null;
  return {
    recurrenceType,
    dayOfWeek: weekday as number | null,
    intervalDays: interval as number | null,
    endDate,
    scheduledTime,
  };
}

export class BeatPlanService {
  constructor(
    private readonly repo: BeatPlanRepository = beatPlanRepository,
    private readonly settings = getHostDateTimeSettings,
    private readonly generation: BeatPlanGenerationService = generationService,
    private readonly reconciliation: BeatPlanReconciliationService = reconciliationService,
    private readonly cacheService: CacheServiceContract = cache
  ) {}

  async validateVisitBeatPlan(hostId: number, beatPlanId: unknown, transaction: Transaction) {
    const planId = id(beatPlanId, 'beatPlanId');
    const plan = await this.repo.findPlan(hostId, planId, undefined, transaction);
    if (!plan) throw fail('Beat Plan not found', 404);
  }

  private requireActor(actor: BeatActor, write = false) {
    id(actor.hostId, 'hostId');
    id(actor.id, 'actor id');
    if ((write && actor.scope !== 'admin') || (actor.scope === 'admin' && !actor.isAdmin)) {
      throw fail('Admin access required', 403);
    }
    if (actor.scope === 'admin' && !actor.userAccess) {
      throw createConfiguredError(
        'ADMIN_ACCESS_CONTEXT_REQUIRED',
        'Valid admin access context is required',
        500,
        'ADMIN_ACCESS_CONTEXT_REQUIRED'
      );
    }
  }

  private async plan(actor: BeatActor, beatPlanId: unknown, transaction?: Transaction) {
    const plan = await this.repo.findPlan(
      actor.hostId,
      id(beatPlanId, 'beatPlanId'),
      actor.scope === 'app' ? actor.id : undefined,
      transaction,
      actor.scope === 'admin' ? actor.userAccess : undefined
    );
    if (!plan) throw fail('Beat Plan not found', 404);
    return plan;
  }

  private async presentPlans(actor: BeatActor, plans: BeatPlan[], transaction?: Transaction) {
    if (actor.scope !== 'admin' || !plans.length) return plans.map((plan) => this.serializePlan(plan));
    const ids = [
      ...new Set(plans.flatMap((plan) => [Number(plan.createdByUserId), Number(plan.assignedUserId)])),
    ];
    const users = await this.repo.userNames(actor.hostId, ids, transaction);
    const names = new Map(users.map((user) => [Number(user.id), user.name ?? null]));
    return plans.map((plan) => ({
      ...this.serializePlan(plan),
      createdBy: names.get(Number(plan.createdByUserId)) ?? null,
      assignedUserName: names.get(Number(plan.assignedUserId)) ?? null,
    }));
  }

  private serializePlan(plan: BeatPlan) {
    return { ...plan.toJSON(), createdBy: plan.createdByUserId };
  }

  private async presentSelections(actor: BeatActor, plans: BeatPlan[], transaction?: Transaction) {
    const areaPlanIds = plans
      .filter((plan) => plan.selectionType === 'AREA')
      .map((plan) => Number(plan.id));
    const customerPlanIds = plans
      .filter((plan) => plan.selectionType === 'CUSTOMER')
      .map((plan) => Number(plan.id));
    const [areas, customers] = await Promise.all([
      areaPlanIds.length ? this.repo.planAreas(actor.hostId, areaPlanIds, transaction) : [],
      customerPlanIds.length
        ? this.repo.planCustomers(actor.hostId, customerPlanIds, transaction)
        : [],
    ]);
    const areasByPlan = new Map<
      number,
      { id: number | string; name: string; isEnabled: number }[]
    >();
    const customersByPlan = new Map<
      number,
      { id: number | string; customerName: string | null }[]
    >();
    for (const area of areas) {
      const items = areasByPlan.get(Number(area.beatPlanId)) ?? [];
      items.push({ id: area.id, name: area.name, isEnabled: area.isEnabled });
      areasByPlan.set(Number(area.beatPlanId), items);
    }
    for (const customer of customers) {
      const items = customersByPlan.get(Number(customer.beatPlanId)) ?? [];
      items.push({ id: customer.id, customerName: customer.customerName });
      customersByPlan.set(Number(customer.beatPlanId), items);
    }
    return plans.map((plan) => ({
      areas: areasByPlan.get(Number(plan.id)) ?? [],
      customers: customersByPlan.get(Number(plan.id)) ?? [],
    }));
  }

  private async checkAreas(
    actor: BeatActor,
    plan: BeatPlan,
    schedule: BeatPlanSchedule,
    ids: number[],
    transaction: Transaction,
    enabling = false
  ) {
    if ((await this.repo.findAreas(actor.hostId, ids, transaction)).length !== ids.length) {
      throw fail('One or more areas were not found or are disabled', 404);
    }
    if (plan.status === 'ACTIVE' && (enabling || Number(schedule.isEnabled) === 1)) {
      await this.checkScheduleConflicts(
        actor,
        plan,
        transaction,
        Number(schedule.id),
        ids,
        enabling
      );
    }
  }

  private async schedule(
    actor: BeatActor,
    plan: BeatPlan,
    scheduleId: unknown,
    transaction?: Transaction
  ) {
    const schedule = await this.repo.findSchedule(
      actor.hostId,
      Number(plan.id),
      id(scheduleId, 'scheduleId'),
      transaction
    );
    if (!schedule) throw fail('Beat Plan schedule not found', 404);
    return schedule;
  }

  private async write<T>(
    actor: BeatActor,
    beatPlanId: unknown,
    work: (plan: BeatPlan, transaction: Transaction) => Promise<T>
  ): Promise<T> {
    this.requireActor(actor, true);
    return this.repo.transaction(async (transaction) => {
      if (!(await this.repo.findUser(actor.hostId, actor.id, transaction)))
        throw fail('Actor not found', 403);
      const plan = await this.plan(actor, beatPlanId, transaction);
      if (plan.status === 'CANCELLED') throw fail('Cancelled Beat Plans cannot be changed', 409);
      return work(plan, transaction);
    });
  }

  private async lockReconciliationVisits(
    actor: BeatActor,
    plan: BeatPlan,
    transaction: Transaction,
    scheduleId?: number,
    customerIds?: number[]
  ) {
    const visits = await this.reconciliation.lockVisits(plan, transaction, scheduleId, customerIds);
    if (actor.scope === 'admin') {
      for (const visit of visits) assertUserInAccessScope(actor.userAccess, visit.assignedUserId);
    }
    return visits;
  }

  private async checkCustomers(
    actor: BeatActor,
    plan: BeatPlan,
    schedule: BeatPlanSchedule,
    ids: number[],
    transaction: Transaction,
    enabling = false
  ) {
    if (!ids.length) return;
    if ((await this.repo.findCustomers(actor.hostId, ids, transaction)).length !== ids.length)
      throw fail('One or more customers were not found', 404);
    if (plan.status === 'ACTIVE' && (enabling || Number(schedule.isEnabled) === 1)) {
      await this.checkScheduleConflicts(
        actor,
        plan,
        transaction,
        Number(schedule.id),
        ids,
        enabling
      );
    }
  }

  private async checkScheduleConflicts(
    actor: BeatActor,
    plan: BeatPlan,
    transaction: Transaction,
    targetId?: number,
    addedIds: number[] = [],
    enabling = false,
    from?: number
  ) {
    const schedules = await this.repo.listSchedules(actor.hostId, Number(plan.id), transaction);
    const members =
      plan.selectionType === 'AREA'
        ? (await this.repo.activeAreaMemberships(actor.hostId, Number(plan.id), transaction)).map(
            (member) => ({ scheduleId: member.scheduleId, selectionId: member.areaId })
          )
        : (await this.repo.activeMemberships(actor.hostId, Number(plan.id), transaction)).map(
            (member) => ({ scheduleId: member.scheduleId, selectionId: member.customerId })
          );
    const selections = new Map<number, Set<number>>();
    for (const member of members) {
      const scheduleId = Number(member.scheduleId);
      if (!selections.has(scheduleId)) selections.set(scheduleId, new Set());
      selections.get(scheduleId)!.add(Number(member.selectionId));
    }
    if (targetId !== undefined && addedIds.length) {
      if (!selections.has(targetId)) selections.set(targetId, new Set());
      for (const selectionId of addedIds) selections.get(targetId)!.add(selectionId);
    }
    const active = schedules.filter(
      (schedule) =>
        Number(schedule.isEnabled) === 1 || (enabling && Number(schedule.id) === targetId)
    );
    const today = moment.tz(plan.timeZone).startOf('day').unix();
    const start = from ?? Math.max(today, Number(plan.generationNotBefore ?? today));
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const first = active[i];
        const second = active[j];
        if (
          targetId !== undefined &&
          Number(first.id) !== targetId &&
          Number(second.id) !== targetId
        )
          continue;
        const firstSelections = selections.get(Number(first.id));
        const secondSelections = selections.get(Number(second.id));
        if (
          !firstSelections ||
          !secondSelections ||
          ![...firstSelections].some((id) => secondSelections.has(id))
        )
          continue;
        const firstRevisions = first.get('revisions') as BeatPlanScheduleRevision[] | undefined;
        const secondRevisions = second.get('revisions') as BeatPlanScheduleRevision[] | undefined;
        if (
          beatSchedulesOverlap(
            { startDate: Number(first.startDate), revisions: firstRevisions ?? [] },
            { startDate: Number(second.startDate), revisions: secondRevisions ?? [] },
            plan.timeZone,
            start
          )
        )
          throw fail(
            `${plan.selectionType === 'AREA' ? 'Area' : 'Customer'} has overlapping ${
              plan.selectionType === 'AREA' ? 'coverage' : 'visit'
            } dates in another active schedule in this Beat Plan`,
            409
          );
      }
    }
  }

  private async addSchedule(
    actor: BeatActor,
    plan: BeatPlan,
    input: unknown,
    transaction: Transaction
  ) {
    const body = object(input, 'schedule');
    const startDate = date(body.startDate, 'startDate', plan.timeZone);
    const config = recurrence(body, plan.timeZone, startDate);
    if (plan.selectionType === 'AREA' && 'customerIds' in body)
      throw fail('AREA Beat Plans cannot contain customers');
    if (plan.selectionType === 'CUSTOMER' && 'areaIds' in body)
      throw fail('CUSTOMER Beat Plans cannot contain areas');
    const ids =
      plan.selectionType === 'CUSTOMER' ? customerIds(body.customerIds) : areaIds(body.areaIds);
    const now = nowSeconds();
    const schedule = await this.repo.createSchedule(
      {
        hostId: actor.hostId,
        beatPlanId: Number(plan.id),
        startDate,
        ...config,
        remarks: scheduleRemarks(body.remarks),
        createdAt: now,
        updatedAt: now,
      },
      transaction
    );
    if (plan.selectionType === 'CUSTOMER') {
      await this.checkCustomers(actor, plan, schedule, ids, transaction);
      await this.repo.createMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        ids,
        now,
        transaction
      );
    } else {
      await this.checkAreas(actor, plan, schedule, ids, transaction);
      await this.repo.createAreaMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        ids,
        now,
        transaction
      );
    }
    return schedule;
  }

  async create(actor: BeatActor, body: Body) {
    this.requireActor(actor, true);
    const planName = name(body.name);
    const assignedUserId = id(body.assignedUserId, 'assignedUserId');
    if (actor.scope === 'admin') assertUserInAccessScope(actor.userAccess, assignedUserId);
    if (!Array.isArray(body.schedules) || !body.schedules.length || body.schedules.length > 50)
      throw fail('schedules must contain 1 to 50 schedules');
    const mode = selectionType(
      body.selectionType,
      body.schedules.some((item) => 'areaIds' in object(item, 'schedule'))
    );
    if ('customerIds' in body) throw fail('customerIds must be selected per schedule');
    if ('areaIds' in body) throw fail('areaIds must be selected per schedule');
    const timeZone = (await this.settings(actor.hostId)).timeZone;
    if (!moment.tz.zone(timeZone)) throw fail('Host timezone is invalid');
    return this.repo.transaction(async (transaction) => {
      if (!(await this.repo.findUser(actor.hostId, actor.id, transaction)))
        throw fail('Actor not found', 403);
      if (!(await this.repo.findUser(actor.hostId, assignedUserId, transaction)))
        throw fail('Employee not found', 404);
      const now = nowSeconds();
      const beatPlan = await this.repo.createPlan(
        {
          hostId: actor.hostId,
          name: planName,
          assignedUserId,
          selectionType: mode,
          timeZone,
          createdAt: now,
          createdByUserId: actor.id,
          updatedAt: now,
        },
        transaction
      );
      const schedules = [];
      for (const item of body.schedules as unknown[])
        schedules.push(await this.addSchedule(actor, beatPlan, item, transaction));
      const created = [];
      if (mode === 'CUSTOMER') {
        for (const schedule of schedules) {
          created.push(
            ...(await this.generation.generateSchedule(beatPlan, schedule, now, transaction))
          );
        }
        transaction.afterCommit(() => this.generation.notify(created));
      }
      return {
        beatPlan: {
          ...this.serializePlan(beatPlan),
          schedules: schedules.map((schedule) => schedule.toJSON()),
        },
      };
    });
  }

  async list(actor: BeatActor, body: Body) {
    this.requireActor(actor);
    const { page, limit } = pageOptions(body);
    const filters = body.filters === undefined ? {} : object(body.filters, 'filters');
    const where: WhereOptions<BeatPlan> = {};
    if (filters.status !== undefined) {
      if (!['ACTIVE', 'PAUSED', 'CANCELLED'].includes(String(filters.status)))
        throw fail('Invalid status');
      where.status = filters.status as BeatPlanStatus;
    }
    if (filters.assignedUserId !== undefined)
      where.assignedUserId = id(filters.assignedUserId, 'assignedUserId');
    if (actor.scope === 'app') where.assignedUserId = actor.id;
    if (filters.search !== undefined) {
      if (typeof filters.search !== 'string' || filters.search.length > 100)
        throw fail('Invalid search');
      where.name = { [Op.like]: `%${filters.search.replace(/[\\%_]/g, '\\$&')}%` };
    }
    const scopedWhere = actor.scope === 'admin'
      ? applyUserAccessScope(where, actor.userAccess, 'assignedUserId')
      : where;
    const result = await this.repo.listPlans(actor.hostId, scopedWhere, page, limit);
    let beatPlans = await this.presentPlans(actor, result.rows);
    const selections = await this.presentSelections(actor, result.rows);
    beatPlans = beatPlans.map((plan, index) => ({ ...plan, ...selections[index] }));
    if (actor.scope === 'admin' && result.rows.length) {
      const counts = await this.repo.scheduleCounts(
        actor.hostId,
        result.rows.map((plan) => Number(plan.id))
      );
      const countsByPlan = new Map(
        counts.map((row) => [Number(row.beatPlanId), Number(row.scheduleCount)])
      );
      beatPlans = beatPlans.map((plan) => ({
        ...plan,
        scheduleCount: countsByPlan.get(Number(plan.id)) ?? 0,
      }));
    }
    return {
      beatPlans:
        actor.scope === 'admin' && beatPlans.length
          ? formatAuditTimestamps(beatPlans, await this.settings(actor.hostId))
          : beatPlans,
      pagination: pagination(page, limit, result.count),
    };
  }

  async detail(actor: BeatActor, body: Body) {
    this.requireActor(actor);
    const beatPlan = await this.repo.transaction(async (transaction) => {
      const plan = await this.plan(actor, body.beatPlanId, transaction);
      const schedules = await this.repo.listSchedules(actor.hostId, Number(plan.id), transaction);
      const [presented] = await this.presentPlans(actor, [plan], transaction);
      const [selection] = await this.presentSelections(actor, [plan], transaction);
      const areas =
        plan.selectionType === 'AREA' && schedules.length
          ? await this.repo.scheduleAreas(actor.hostId, Number(plan.id), transaction)
          : [];
      const areasBySchedule = new Map<
        string,
        { id: number | string; name: string; isEnabled: number }[]
      >();
      for (const area of areas) {
        const key = String(area.scheduleId);
        const items = areasBySchedule.get(key) ?? [];
        items.push({ id: area.id, name: area.name, isEnabled: area.isEnabled });
        areasBySchedule.set(key, items);
      }
      if (actor.scope !== 'admin') {
        return {
          ...presented,
          ...selection,
          schedules: schedules.map((schedule) => ({
            ...schedule.toJSON(),
            ...(plan.selectionType === 'AREA'
              ? { areas: areasBySchedule.get(String(schedule.id)) ?? [] }
              : {}),
          })),
        };
      }
      const customers =
        plan.selectionType === 'CUSTOMER' && schedules.length
          ? await this.repo.scheduleCustomers(actor.hostId, Number(plan.id), transaction)
          : [];
      const customersBySchedule = new Map<
        string,
        { id: number | string; customerName: string | null }[]
      >();
      for (const customer of customers) {
        const key = String(customer.scheduleId);
        const items = customersBySchedule.get(key) ?? [];
        items.push({ id: customer.id, customerName: customer.customerName });
        customersBySchedule.set(key, items);
      }
      return {
        ...presented,
        ...selection,
        schedules: schedules.map((schedule) => ({
          ...formatDetailSchedule(schedule, plan.timeZone),
          customers: customersBySchedule.get(String(schedule.id)) ?? [],
          ...(plan.selectionType === 'AREA'
            ? { areas: areasBySchedule.get(String(schedule.id)) ?? [] }
            : {}),
        })),
      };
    });
    return {
      beatPlan:
        actor.scope === 'admin'
          ? formatAuditTimestamps(beatPlan, await this.settings(actor.hostId))
          : beatPlan,
    };
  }

  private async replaceScheduleSelections(
    actor: BeatActor,
    plan: BeatPlan,
    schedule: BeatPlanSchedule,
    body: Body,
    transaction: Transaction,
    checkConflicts = true
  ) {
    const ids =
      plan.selectionType === 'CUSTOMER'
        ? customerIds(body.customerIds, true)
        : areaIds(body.areaIds, true);
    const now = nowSeconds();
    let affectedVisitCount = 0;
    let changed = false;

    if (plan.selectionType === 'CUSTOMER') {
      if (
        ids.length &&
        (await this.repo.findCustomers(actor.hostId, ids, transaction)).length !== ids.length
      ) {
        throw fail('One or more customers were not found', 404);
      }
      const current = await this.repo.memberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      const wanted = new Set(ids);
      const removed = current.filter((member) => !wanted.has(Number(member.customerId)));
      const currentIds = new Set(current.map((member) => Number(member.customerId)));
      const added = ids.filter((customerId) => !currentIds.has(customerId));
      changed = removed.length > 0 || added.length > 0;
      if (removed.length) {
        const removedIds = [...new Set(removed.map((member) => Number(member.customerId)))];
        const visits = await this.lockReconciliationVisits(
          actor,
          plan,
          transaction,
          Number(schedule.id),
          removedIds
        );
        for (const member of removed) {
          await member.update(
            { isEnabled: 0, isDeleted: 1, deletedAt: now, updatedAt: now },
            { transaction }
          );
        }
        affectedVisitCount = await this.reconciliation.cancel(
          plan,
          visits,
          now,
          transaction,
          'Customer removed from Beat Plan',
          false
        );
      }
      if (added.length) {
        await this.repo.createMemberships(
          actor.hostId,
          Number(plan.id),
          Number(schedule.id),
          added,
          now,
          transaction
        );
      }
      if (checkConflicts) await this.checkCustomers(actor, plan, schedule, ids, transaction);
    } else {
      if (
        ids.length &&
        (await this.repo.findAreas(actor.hostId, ids, transaction)).length !== ids.length
      ) {
        throw fail('One or more areas were not found or are disabled', 404);
      }
      const current = await this.repo.areaMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      const wanted = new Set(ids);
      const removed = current.filter((member) => !wanted.has(Number(member.areaId)));
      const currentIds = new Set(current.map((member) => Number(member.areaId)));
      const added = ids.filter((areaId) => !currentIds.has(areaId));
      changed = removed.length > 0 || added.length > 0;
      for (const member of removed) {
        await member.update({ isDeleted: 1, deletedAt: now, updatedAt: now }, { transaction });
      }
      if (added.length) {
        await this.repo.createAreaMemberships(
          actor.hostId,
          Number(plan.id),
          Number(schedule.id),
          added,
          now,
          transaction
        );
      }
      if (checkConflicts) await this.checkAreas(actor, plan, schedule, ids, transaction);
    }

    return { changed, affectedVisitCount };
  }

  private async replaceSchedules(
    actor: BeatActor,
    plan: BeatPlan,
    schedulesInput: unknown,
    transaction: Transaction
  ) {
    if (!Array.isArray(schedulesInput) || schedulesInput.length < 1 || schedulesInput.length > 50) {
      throw fail('schedules must contain 1 to 50 schedules');
    }
    const schedules = schedulesInput.map((item) => object(item, 'schedule'));
    const existing = await this.repo.listSchedules(actor.hostId, Number(plan.id), transaction);
    const existingById = new Map(existing.map((schedule) => [Number(schedule.id), schedule]));
    const requestedIds = new Set<number>();
    for (const item of schedules) {
      if (plan.selectionType === 'CUSTOMER' && 'areaIds' in item) {
        throw fail('CUSTOMER Beat Plans cannot contain areas');
      }
      if (plan.selectionType === 'AREA' && 'customerIds' in item) {
        throw fail('AREA Beat Plans cannot contain customers');
      }
      if (item.id == null) continue;
      const scheduleId = id(item.id, 'schedule id');
      if (requestedIds.has(scheduleId)) throw fail('Schedule IDs must be unique');
      if (!existingById.has(scheduleId)) throw fail('Beat Plan schedule not found', 404);
      requestedIds.add(scheduleId);
    }

    let affectedVisitCount = 0;
    for (const previous of existing) {
      if (requestedIds.has(Number(previous.id))) continue;
      const schedule = await this.schedule(actor, plan, Number(previous.id), transaction);
      const now = nowSeconds();
      if (plan.selectionType === 'CUSTOMER') {
        const visits = await this.lockReconciliationVisits(actor, plan, transaction, Number(schedule.id));
        affectedVisitCount += await this.reconciliation.cancel(
          plan,
          visits,
          now,
          transaction,
          'Beat Plan schedule deleted',
          true
        );
      }
      await schedule.update(
        { isDeleted: 1, isEnabled: 0, deletedAt: now, updatedAt: now },
        { transaction }
      );
    }

    const resultingSchedules: BeatPlanSchedule[] = [];
    for (const item of schedules) {
      if (item.id == null) {
        const schedule = await this.addSchedule(actor, plan, item, transaction);
        resultingSchedules.push(schedule);
        if (plan.selectionType === 'CUSTOMER') {
          const created = await this.generation.generateSchedule(
            plan,
            schedule,
            nowSeconds(),
            transaction
          );
          transaction.afterCommit(() => this.generation.notify(created));
        }
        continue;
      }

      const schedule = await this.schedule(actor, plan, item.id, transaction);
      const startDate = date(item.startDate, 'startDate', plan.timeZone);
      const startDateChanged = startDate !== Number(schedule.startDate);
      if (startDateChanged && plan.selectionType !== 'AREA') {
        throw fail('startDate cannot be changed for an existing schedule');
      }
      if (startDateChanged) {
        await schedule.update({ startDate, updatedAt: nowSeconds() }, { transaction });
      }
      if (item.recurrenceType !== 'WEEKLY' && item.recurrenceType !== 'INTERVAL') {
        throw fail('Invalid recurrenceType');
      }
      const selection = await this.replaceScheduleSelections(
        actor,
        plan,
        schedule,
        item,
        transaction,
        false
      );
      const update = await this.applyScheduleUpdate(
        actor,
        plan,
        schedule,
        {
          ...item,
          dayOfWeek: item.dayOfWeek ?? null,
          intervalDays: item.intervalDays ?? null,
          endDate: item.endDate ?? null,
          scheduledTime: item.scheduledTime ?? null,
          remarks: item.remarks === undefined ? null : item.remarks,
        },
        transaction,
        false,
        true,
        startDateChanged
      );
      if (
        !update.recurrenceChanged &&
        plan.status === 'ACTIVE' &&
        Number(schedule.isEnabled) === 1
      ) {
        await this.checkScheduleConflicts(actor, plan, transaction, Number(schedule.id));
      }
      affectedVisitCount += selection.affectedVisitCount + update.affectedVisitCount;
      if (selection.changed && plan.selectionType === 'CUSTOMER' && !update.recurrenceChanged) {
        const created = await this.generation.generateSchedule(
          plan,
          schedule,
          nowSeconds(),
          transaction
        );
        transaction.afterCommit(() => this.generation.notify(created));
      }
      resultingSchedules.push(schedule);
    }

    return { schedules: resultingSchedules, affectedVisitCount };
  }

  async update(actor: BeatActor, body: Body) {
    if (
      body.name === undefined &&
      body.assignedUserId === undefined &&
      body.schedules === undefined
    ) {
      throw fail('name, assignedUserId, or schedules is required');
    }
    if ('customerIds' in body) throw fail('customerIds must be selected per schedule');
    if ('areaIds' in body) throw fail('areaIds must be selected per schedule');
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (
        body.selectionType !== undefined &&
        selectionType(body.selectionType, false) !== plan.selectionType
      ) {
        throw fail('Beat Plan selectionType cannot be changed', 409);
      }
      const update: { name?: string; assignedUserId?: number; updatedAt: number } = {
        updatedAt: nowSeconds(),
      };
      if (body.name !== undefined) update.name = name(body.name);
      let assignedUserChanged = false;
      if (body.assignedUserId !== undefined) {
        update.assignedUserId = id(body.assignedUserId, 'assignedUserId');
        if (actor.scope === 'admin') assertUserInAccessScope(actor.userAccess, update.assignedUserId);
        if (!(await this.repo.findUser(actor.hostId, update.assignedUserId, transaction)))
          throw fail('Employee not found', 404);
        assignedUserChanged = update.assignedUserId !== Number(plan.assignedUserId);
      }
      await plan.update(update, { transaction });

      let affectedVisitCount = 0;
      let resultingSchedules: BeatPlanSchedule[] | undefined;
      if (body.schedules !== undefined) {
        const result = await this.replaceSchedules(actor, plan, body.schedules, transaction);
        resultingSchedules = result.schedules;
        affectedVisitCount += result.affectedVisitCount;
      }
      if (assignedUserChanged && plan.selectionType === 'CUSTOMER') {
        const visits = await this.lockReconciliationVisits(actor, plan, transaction);
        const result = await this.reconciliation.reassign(
          plan,
          visits,
          Number(update.assignedUserId),
          update.updatedAt,
          transaction
        );
        affectedVisitCount += result.count;
        transaction.afterCommit(() => this.generation.notify(result.notifications));
      }
      const beatPlan = resultingSchedules
        ? { ...this.serializePlan(plan), schedules: resultingSchedules.map((schedule) => schedule.toJSON()) }
        : this.serializePlan(plan);
      return { beatPlan, affectedVisitCount };
    });
  }

  async pause(actor: BeatActor, body: Body) {
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.status !== 'ACTIVE') throw fail('Only active Beat Plans can be paused', 409);
      await plan.update({ status: 'PAUSED', updatedAt: nowSeconds() }, { transaction });
      return { beatPlan: this.serializePlan(plan) };
    });
  }

  async resume(actor: BeatActor, body: Body) {
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.status !== 'PAUSED') throw fail('Only paused Beat Plans can be resumed', 409);
      const effectiveDate = date(body.effectiveDate, 'effectiveDate', plan.timeZone);
      if (effectiveDate < moment.tz(plan.timeZone).startOf('day').unix())
        throw fail('effectiveDate cannot be in the past');
      await this.checkScheduleConflicts(
        actor,
        plan,
        transaction,
        undefined,
        [],
        false,
        effectiveDate
      );
      if (plan.selectionType === 'AREA') {
        await plan.update(
          { status: 'ACTIVE', generationNotBefore: effectiveDate, updatedAt: nowSeconds() },
          { transaction }
        );
        return { beatPlan: this.serializePlan(plan), generationNotBefore: effectiveDate };
      }
      await this.reconciliation.lockVisits(plan, transaction);
      const schedules = await this.repo.listSchedules(actor.hostId, Number(plan.id), transaction);
      await plan.update(
        { status: 'ACTIVE', generationNotBefore: effectiveDate, updatedAt: nowSeconds() },
        { transaction }
      );
      const created = [];
      for (const schedule of schedules) {
        created.push(
          ...(await this.generation.generateSchedule(plan, schedule, nowSeconds(), transaction))
        );
      }
      transaction.afterCommit(() => this.generation.notify(created));
      return { beatPlan: this.serializePlan(plan), generationNotBefore: effectiveDate };
    });
  }

  async cancel(actor: BeatActor, body: Body) {
    if (
      body.remarks !== undefined &&
      (typeof body.remarks !== 'string' || body.remarks.length > 1000)
    )
      throw fail('Invalid remarks');
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      const now = nowSeconds();
      if (plan.selectionType === 'AREA') {
        await plan.update({ status: 'CANCELLED', isEnabled: 0, updatedAt: now }, { transaction });
        return { beatPlan: this.serializePlan(plan), affectedVisitCount: 0 };
      }
      const visits = await this.lockReconciliationVisits(actor, plan, transaction);
      const remarks =
        typeof body.remarks === 'string' && body.remarks.trim()
          ? body.remarks.trim()
          : 'Beat Plan cancelled';
      const affectedVisitCount = await this.reconciliation.cancel(
        plan,
        visits,
        now,
        transaction,
        remarks,
        false
      );
      await plan.update({ status: 'CANCELLED', isEnabled: 0, updatedAt: now }, { transaction });
      return { beatPlan: this.serializePlan(plan), affectedVisitCount };
    });
  }

  async scheduleAdd(actor: BeatActor, body: Body) {
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      const schedule = await this.addSchedule(actor, plan, body.schedule, transaction);
      if (plan.selectionType === 'CUSTOMER') {
        const created = await this.generation.generateSchedule(
          plan,
          schedule,
          nowSeconds(),
          transaction
        );
        transaction.afterCommit(() => this.generation.notify(created));
      }
      return { schedule: schedule.toJSON() };
    });
  }

  private async applyScheduleUpdate(
    actor: BeatActor,
    plan: BeatPlan,
    schedule: BeatPlanSchedule,
    body: Body,
    transaction: Transaction,
    requireEffectiveDate = true,
    skipUnchangedRecurrence = false,
    forceRevision = false
  ) {
    const recurrenceChanged = [
      'recurrenceType',
      'dayOfWeek',
      'intervalDays',
      'endDate',
      'scheduledTime',
    ].some((key) => key in body);
    if (!recurrenceChanged && body.remarks === undefined)
      throw fail('At least one schedule field is required');
    const remarks = body.remarks === undefined ? undefined : scheduleRemarks(body.remarks);
    const now = nowSeconds();
    if (remarks !== undefined) await schedule.update({ remarks, updatedAt: now }, { transaction });
    if (!recurrenceChanged)
      return { revision: null, affectedVisitCount: 0, recurrenceChanged: false };

    if (requireEffectiveDate && body.effectiveDate === undefined) {
      throw fail('effectiveDate must be YYYY-MM-DD');
    }
    const today = moment.tz(plan.timeZone).format('YYYY-MM-DD');
    let effectiveDate = date(body.effectiveDate ?? today, 'effectiveDate', plan.timeZone);
    if (effectiveDate < moment.tz(plan.timeZone).startOf('day').unix())
      throw fail('effectiveDate cannot be in the past');
    effectiveDate = Math.max(effectiveDate, Number(schedule.startDate));
    const revisionAtEffectiveDate = await this.repo.revisionAt(
      actor.hostId,
      Number(plan.id),
      Number(schedule.id),
      effectiveDate,
      transaction
    );
    if (!revisionAtEffectiveDate && plan.selectionType !== 'AREA')
      throw fail('Schedule revision not found', 409);
    const previous = revisionAtEffectiveDate ?? schedule;
    const previousEnd =
      previous.endDate == null
        ? null
        : moment.tz(Number(previous.endDate) * 1000, plan.timeZone).format('YYYY-MM-DD');
    const config = recurrence(
      {
        recurrenceType: body.recurrenceType ?? previous.recurrenceType,
        dayOfWeek: body.dayOfWeek !== undefined ? body.dayOfWeek : previous.dayOfWeek,
        intervalDays: body.intervalDays !== undefined ? body.intervalDays : previous.intervalDays,
        endDate: body.endDate !== undefined ? body.endDate : previousEnd,
        scheduledTime:
          body.scheduledTime !== undefined ? body.scheduledTime : previous.scheduledTime,
      },
      plan.timeZone,
      Number(schedule.startDate)
    );
    const unchanged =
      config.recurrenceType === previous.recurrenceType &&
      config.dayOfWeek === (previous.dayOfWeek == null ? null : Number(previous.dayOfWeek)) &&
      config.intervalDays ===
        (previous.intervalDays == null ? null : Number(previous.intervalDays)) &&
      config.endDate === (previous.endDate == null ? null : Number(previous.endDate)) &&
      config.scheduledTime === (previous.scheduledTime ?? null);
    if (skipUnchangedRecurrence && unchanged && !forceRevision) {
      return { revision: null, affectedVisitCount: 0, recurrenceChanged: false };
    }

    const revision = await this.repo.createRevision(
      {
        hostId: actor.hostId,
        beatPlanId: Number(plan.id),
        scheduleId: Number(schedule.id),
        effectiveDate,
        ...config,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      },
      transaction
    );
    if (plan.status === 'ACTIVE' && Number(schedule.isEnabled) === 1) {
      await this.checkScheduleConflicts(actor, plan, transaction, Number(schedule.id));
    }
    if (plan.selectionType === 'AREA') {
      return { revision, affectedVisitCount: 0, recurrenceChanged: true };
    }
    const visits = await this.lockReconciliationVisits(actor, plan, transaction, Number(schedule.id));
    const reconciled = await this.reconciliation.schedule(
      plan,
      schedule,
      visits,
      effectiveDate,
      now,
      transaction
    );
    const created = await this.generation.generateSchedule(plan, schedule, now, transaction);
    transaction.afterCommit(async () => {
      await this.generation.notify(reconciled.notifications, 'VISIT_RESCHEDULED');
      await this.generation.notify(created);
    });
    return { revision, affectedVisitCount: reconciled.count, recurrenceChanged: true };
  }

  async scheduleUpdate(actor: BeatActor, body: Body) {
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      if ('customerIds' in body || 'areaIds' in body)
        throw fail('Selections cannot be changed through schedule update');
      const result = await this.applyScheduleUpdate(actor, plan, schedule, body, transaction);
      return {
        schedule: schedule.toJSON(),
        revision: result.revision?.toJSON() ?? null,
        affectedVisitCount: result.affectedVisitCount,
      };
    });
  }

  async scheduleEnabled(actor: BeatActor, body: Body) {
    if (typeof body.isEnabled !== 'boolean') throw fail('isEnabled must be a boolean');
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      let affectedVisitCount = 0;
      if (Number(schedule.isEnabled) !== Number(body.isEnabled)) {
        if (plan.selectionType === 'AREA') {
          if (body.isEnabled && plan.status === 'ACTIVE') {
            const members = await this.repo.areaMemberships(
              actor.hostId,
              Number(plan.id),
              Number(schedule.id),
              transaction
            );
            if (members.length)
              await this.checkAreas(
                actor,
                plan,
                schedule,
                members.map((member) => Number(member.areaId)),
                transaction,
                true
              );
          }
          await schedule.update(
            { isEnabled: body.isEnabled ? 1 : 0, updatedAt: nowSeconds() },
            { transaction }
          );
          return { schedule: schedule.toJSON(), affectedVisitCount };
        }
        const visits = body.isEnabled
          ? await this.reconciliation.lockVisits(plan, transaction, Number(schedule.id))
          : await this.lockReconciliationVisits(actor, plan, transaction, Number(schedule.id));
        if (body.isEnabled && plan.status === 'ACTIVE') {
          const members = await this.repo.memberships(
            actor.hostId,
            Number(plan.id),
            Number(schedule.id),
            transaction
          );
          await this.checkCustomers(
            actor,
            plan,
            schedule,
            members.map((m) => Number(m.customerId)),
            transaction,
            true
          );
        }
        const now = nowSeconds();
        if (!body.isEnabled) {
          affectedVisitCount = await this.reconciliation.cancel(
            plan,
            visits,
            now,
            transaction,
            'Beat Plan schedule disabled',
            true
          );
        }
        await schedule.update(
          { isEnabled: body.isEnabled ? 1 : 0, updatedAt: now },
          { transaction }
        );
        if (body.isEnabled) {
          const created = await this.generation.generateSchedule(plan, schedule, now, transaction);
          transaction.afterCommit(() => this.generation.notify(created));
        }
      }
      return { schedule: schedule.toJSON(), affectedVisitCount };
    });
  }

  async scheduleDelete(actor: BeatActor, body: Body) {
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      const now = nowSeconds();
      if (plan.selectionType === 'AREA') {
        await schedule.update(
          { isDeleted: 1, isEnabled: 0, deletedAt: now, updatedAt: now },
          { transaction }
        );
        return { schedule: schedule.toJSON(), affectedVisitCount: 0 };
      }
      const visits = await this.lockReconciliationVisits(actor, plan, transaction, Number(schedule.id));
      const affectedVisitCount = await this.reconciliation.cancel(
        plan,
        visits,
        now,
        transaction,
        'Beat Plan schedule deleted',
        true
      );
      await schedule.update(
        { isDeleted: 1, isEnabled: 0, deletedAt: now, updatedAt: now },
        { transaction }
      );
      return { schedule: schedule.toJSON(), affectedVisitCount };
    });
  }

  async customersAdd(actor: BeatActor, body: Body) {
    const ids = customerIds(body.customerIds);
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.selectionType !== 'CUSTOMER') throw fail('AREA Beat Plans cannot contain customers');
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      await this.reconciliation.lockVisits(plan, transaction, Number(schedule.id));
      await this.checkCustomers(actor, plan, schedule, ids, transaction);
      const existing = await this.repo.memberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      if (existing.some((member) => ids.includes(Number(member.customerId))))
        throw fail('Customer is already in this schedule', 409);
      const customers = await this.repo.createMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        ids,
        nowSeconds(),
        transaction
      );
      const created = await this.generation.generateSchedule(
        plan,
        schedule,
        nowSeconds(),
        transaction
      );
      transaction.afterCommit(() => this.generation.notify(created));
      return { customers: customers.map((customer) => customer.toJSON()) };
    });
  }

  async customersRemove(actor: BeatActor, body: Body) {
    const ids = customerIds(body.customerIds);
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.selectionType !== 'CUSTOMER') throw fail('AREA Beat Plans cannot contain customers');
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      const members = await this.repo.memberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      const selected = members.filter((member) => ids.includes(Number(member.customerId)));
      if (selected.length !== ids.length) throw fail('Customer membership not found', 404);
      const now = nowSeconds();
      const visits = await this.lockReconciliationVisits(
        actor,
        plan,
        transaction,
        Number(schedule.id),
        ids
      );
      for (const member of selected)
        await member.update(
          { isEnabled: 0, isDeleted: 1, deletedAt: now, updatedAt: now },
          { transaction }
        );
      const affectedVisitCount = await this.reconciliation.cancel(
        plan,
        visits,
        now,
        transaction,
        'Customer removed from Beat Plan',
        false
      );
      return { customers: selected.map((customer) => customer.toJSON()), affectedVisitCount };
    });
  }

  async customersList(actor: BeatActor, body: Body) {
    this.requireActor(actor);
    const { page, limit } = pageOptions(body);
    return this.repo.transaction(async (transaction) => {
      const plan = await this.plan(actor, body.beatPlanId, transaction);
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      const result = await this.repo.listCustomers(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        page,
        limit,
        transaction
      );
      return {
        schedule: schedule.toJSON(),
        customers: result.rows.map((customer) => customer.toJSON()),
        pagination: pagination(page, limit, result.count),
      };
    });
  }

  async applicableCustomers(actor: BeatActor, body: Body) {
    const debug = process.env.BEAT_PLAN_CUSTOMERS_DEBUG === 'true';
    const debugLog = (event: string, details: Record<string, unknown> = {}) => {
      if (debug) {
        logger.info('Applicable beat plan customers', {
          hostId: actor.hostId, userId: actor.id, event, ...details,
        });
      }
    };
    this.requireActor(actor);
    const requestBody = object(body, 'Request body');
    const latitude = requestBody.latitude;
    const longitude = requestBody.longitude;
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !validCoordinate(latitude, longitude)
    ) {
      throw fail('latitude and longitude are required valid coordinates');
    }

    let reportDate: string | null = null;
    if (requestBody.reportDate !== undefined) {
      if (
        typeof requestBody.reportDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(requestBody.reportDate)
      ) {
        throw fail('reportDate must be YYYY-MM-DD');
      }
      const suppliedDate = moment.utc(requestBody.reportDate, 'YYYY-MM-DD', true);
      if (!suppliedDate.isValid() || suppliedDate.format('YYYY-MM-DD') !== requestBody.reportDate) {
        throw fail('Invalid reportDate');
      }
      reportDate = requestBody.reportDate;
    }
    let force = false;
    if (requestBody.force !== undefined) {
      if (typeof requestBody.force !== 'boolean') {
        throw fail('force must be a boolean');
      }
      force = requestBody.force;
    }

    const hostSettings = await this.settings(actor.hostId);
    const hostDate = moment.tz(Date.now(), hostSettings.timeZone).format('YYYY-MM-DD');
    const normalizedDate = reportDate ?? hostDate;
    const cacheKey = buildTenantCacheKey({
      version: 'v11',
      module: 'staff',
      resource: 'beat-plan-customers',
      hostId: actor.hostId,
      userId: actor.id,
      date: normalizedDate,
      identifier: `lat-${latitude}-lng-${longitude}`,
    });
    const cached = force
      ? null
      : await this.cacheService.get<{
          reportDate: string;
          beatPlans: unknown[];
          cache?: boolean;
        }>(cacheKey);
    if (cached !== null) {
      if (debug) {
        debugLog('cache_hit', { reportDate: normalizedDate, beatPlanCount: cached.beatPlans.length });
      }
      return { ...cached, cache: true };
    }

    const [plans, planZones] = await Promise.all([
      this.repo.applicablePlans(actor.hostId, actor.id),
      reportDate === null
        ? this.repo.applicablePlanTimeZones(actor.hostId, actor.id)
        : Promise.resolve([]),
    ]);

    const planDateRows =
      reportDate === null
        ? planZones.map((row) => ({
            timeZone: row.timeZone,
            reportDate: moment.tz(Date.now(), row.timeZone).format('YYYY-MM-DD'),
          }))
        : plans.map((plan) => ({ timeZone: plan.timeZone, reportDate }));
    const topReportDate =
      planDateRows.length > 0
        ? planDateRows.every((row) => row.reportDate === planDateRows[0].reportDate)
          ? planDateRows[0].reportDate
          : normalizedDate
        : normalizedDate;
    debugLog('plans_loaded', {
      reportDate: topReportDate, force, planCount: plans.length,
      planIds: plans.map((plan) => Number(plan.beatPlanId)),
    });

    if (plans.length === 0) {
      debugLog('no_active_assigned_plans');
      const empty = { reportDate: topReportDate, beatPlans: [], cache: false };
      await this.cacheService.set(cacheKey, empty, cacheConfig.beatPlanCustomersTtl);
      return empty;
    }

    const scheduleIds = [...new Set(plans.map((plan) => Number(plan.scheduleId)))];
    const [revisions, customerMemberships, areaMemberships] = await Promise.all([
      this.repo.scheduleRevisions(actor.hostId, scheduleIds),
      this.repo.scheduleCustomerMemberships(
        actor.hostId,
        plans
          .filter((plan) => plan.selectionType === 'CUSTOMER')
          .map((plan) => Number(plan.scheduleId))
      ),
      this.repo.scheduleAreaMemberships(
        actor.hostId,
        plans.filter((plan) => plan.selectionType === 'AREA').map((plan) => Number(plan.scheduleId))
      ),
    ]);

    const applicableSchedules: ApplicableBeatPlanRow[] = [];
    const revisionsBySchedule = new Map<number, typeof revisions>();
    for (const revision of revisions) {
      const scheduleId = Number(revision.scheduleId);
      const list = revisionsBySchedule.get(scheduleId) ?? [];
      list.push(revision);
      revisionsBySchedule.set(scheduleId, list);
    }

    for (const plan of plans) {
      const scheduleId = Number(plan.scheduleId);
      const effectiveReportDate =
        reportDate ?? moment.tz(Date.now(), plan.timeZone).format('YYYY-MM-DD');
      const day = moment.tz(effectiveReportDate, 'YYYY-MM-DD', true, plan.timeZone);
      if (!day.isValid() || day.format('YYYY-MM-DD') !== effectiveReportDate) {
        debugLog('schedule_skipped', { scheduleId, reportDate: effectiveReportDate, reason: 'invalid_plan_date' });
        continue;
      }
      const reportDay = day.startOf('day').unix();
      const scheduleRevisions = revisionsBySchedule.get(scheduleId);
      const fallbackRevision = {
        id: scheduleId,
        effectiveDate: Number(plan.startDate),
        recurrenceType: plan.recurrenceType,
        dayOfWeek: plan.dayOfWeek == null ? null : Number(plan.dayOfWeek),
        intervalDays: plan.intervalDays == null ? null : Number(plan.intervalDays),
        endDate: plan.endDate == null ? null : Number(plan.endDate),
        scheduledTime: plan.scheduledTime,
      };
      const revision = beatRevisionForDay(
        scheduleRevisions && scheduleRevisions.length > 0
          ? scheduleRevisions.map((item) => ({
              id: Number(item.id),
              effectiveDate: Number(item.effectiveDate),
              recurrenceType: item.recurrenceType,
              dayOfWeek: item.dayOfWeek,
              intervalDays: item.intervalDays,
              endDate: item.endDate,
              scheduledTime: item.scheduledTime,
            }))
          : [fallbackRevision],
        reportDay
      );
      if (revision && isBeatCycle(reportDay, Number(plan.startDate), plan.timeZone, revision)) {
        applicableSchedules.push({
          ...plan,
          recurrenceType: revision.recurrenceType,
          dayOfWeek: revision.dayOfWeek == null ? null : Number(revision.dayOfWeek),
          intervalDays: revision.intervalDays == null ? null : Number(revision.intervalDays),
        });
        debugLog('schedule_selected', { scheduleId, reportDate: effectiveReportDate });
      } else {
        debugLog('schedule_skipped', {
          scheduleId, reportDate: effectiveReportDate,
          reason: revision ? 'not_a_beat_cycle' : 'no_effective_revision',
        });
      }
    }

    if (applicableSchedules.length === 0) {
      debugLog('no_applicable_schedules', { scheduleCount: plans.length });
      const empty = { reportDate: topReportDate, beatPlans: [], cache: false };
      await this.cacheService.set(cacheKey, empty, cacheConfig.beatPlanCustomersTtl);
      return empty;
    }

    const applicableScheduleIds = [
      ...new Set(applicableSchedules.map((plan) => Number(plan.scheduleId))),
    ];
    const customerScheduleIds = applicableSchedules
      .filter((plan) => plan.selectionType === 'CUSTOMER')
      .map((plan) => Number(plan.scheduleId));
    const areaScheduleIds = applicableSchedules
      .filter((plan) => plan.selectionType === 'AREA')
      .map((plan) => Number(plan.scheduleId));

    const customerIds = [
      ...new Set(
        customerMemberships
          .filter((row) => customerScheduleIds.includes(Number(row.scheduleId)))
          .map((row) => Number(row.customerId))
      ),
    ];
    const selectedAreaIds = [
      ...new Set(
        areaMemberships
          .filter((row) => areaScheduleIds.includes(Number(row.scheduleId)))
          .map((row) => Number(row.areaId))
      ),
    ];

    const [eligibleCustomers, areaPolygons, areaRadii] = await Promise.all([
      this.repo.eligibleCustomers(actor.hostId, actor.id, customerIds, selectedAreaIds),
      this.repo.scheduleAreasWithPolygons(actor.hostId, selectedAreaIds),
      selectedAreaIds.length ? this.repo.scheduleRadiusAreas(actor.hostId, selectedAreaIds) : Promise.resolve([]),
    ]);
    debugLog('candidates_loaded', {
      applicableScheduleCount: applicableSchedules.length,
      selectedCustomerCount: customerIds.length,
      selectedAreaIds,
      eligibleCustomerCount: eligibleCustomers.length,
      polygonCount: areaPolygons.length,
      radiusCount: areaRadii.length,
    });
    const customerById = new Map<number, CustomerRow>();
    for (const customer of eligibleCustomers) customerById.set(Number(customer.id), customer);

    const polygonByArea = new Map<number, GeoJSONPolygon[]>();
    const polygonIds = new Map<GeoJSONPolygon, number>();
    for (const row of areaPolygons) {
      const polygon = parseGeoJSONPolygon(row.coordinates);
      if (!polygon) {
        debugLog('polygon_skipped', { areaId: Number(row.areaId), reason: 'invalid_polygon' });
        continue;
      }
      const areaId = Number(row.areaId);
      const list = polygonByArea.get(areaId) ?? [];
      list.push(polygon);
      polygonByArea.set(areaId, list);
      if (debug) polygonIds.set(polygon, Number(row.id));
    }
    const radiusByArea = new Map<number, RadiusArea>();
    for (const row of areaRadii) {
      const latitude = row.latitude === null ? NaN : Number(row.latitude);
      const longitude = row.longitude === null ? NaN : Number(row.longitude);
      const radiusMeters = row.radiusMeters === null ? NaN : Number(row.radiusMeters);
      if (!validCoordinate(latitude, longitude) || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
        throw new Error(`Invalid radius boundary for area ${row.id}`);
      }
      radiusByArea.set(Number(row.id), { latitude, longitude, radiusMeters });
    }

    const membershipsBySchedule = new Map<number, Set<number>>();
    for (const membership of customerMemberships) {
      const scheduleId = Number(membership.scheduleId);
      const set = membershipsBySchedule.get(scheduleId) ?? new Set<number>();
      set.add(Number(membership.customerId));
      membershipsBySchedule.set(scheduleId, set);
    }
    const areasBySchedule = new Map<number, Set<number>>();
    const areaNamesBySchedule = new Map<number, Map<number, string>>();
    for (const membership of areaMemberships) {
      const scheduleId = Number(membership.scheduleId);
      const areaId = Number(membership.areaId);
      const set = areasBySchedule.get(scheduleId) ?? new Set<number>();
      set.add(areaId);
      areasBySchedule.set(scheduleId, set);
      const names = areaNamesBySchedule.get(scheduleId) ?? new Map<number, string>();
      names.set(areaId, membership.areaName);
      areaNamesBySchedule.set(scheduleId, names);
    }

    const scheduleCustomers = new Map<number, Map<number, CustomerRow>>();
    for (const plan of applicableSchedules) {
      const scheduleId = Number(plan.scheduleId);
      const resolved = scheduleCustomers.get(scheduleId) ?? new Map<number, CustomerRow>();
      if (plan.selectionType === 'CUSTOMER') {
        for (const customerId of membershipsBySchedule.get(scheduleId) ?? []) {
          const customer = customerById.get(customerId);
          if (customer) resolved.set(customerId, customer);
          debugLog('customer_decision', {
            scheduleId, customerId, selected: Boolean(customer),
            reason: customer ? 'customer_membership' : 'excluded_by_eligibility_query',
          });
        }
        if (debug) {
          const members = membershipsBySchedule.get(scheduleId);
          for (const customer of eligibleCustomers) {
            const customerId = Number(customer.id);
            if (!members?.has(customerId)) {
              debugLog('customer_decision', {
                scheduleId, customerId, selected: false, reason: 'not_a_schedule_member',
              });
            }
          }
        }
      } else {
        const selectedAreaIdsForSchedule = areasBySchedule.get(scheduleId) ?? new Set<number>();
        if (debug) {
          for (const areaId of selectedAreaIdsForSchedule) {
            const radius = radiusByArea.get(areaId);
            const polygons = polygonByArea.get(areaId) ?? [];
            debugLog('schedule_area', {
              scheduleId, areaId, areaName: areaNamesBySchedule.get(scheduleId)?.get(areaId),
              radiusMeters: radius?.radiusMeters ?? null,
              areaLatitude: radius?.latitude ?? null,
              areaLongitude: radius?.longitude ?? null,
              polygonIds: polygons.map((polygon) => polygonIds.get(polygon)),
              boundaryTypes: [
                ...(radius ? ['RADIUS'] : []),
                ...(polygons.length ? ['POLYGON'] : []),
              ],
            });
          }
        }
        for (const customer of eligibleCustomers) {
          const customerId = Number(customer.id);
          const customerAreaId = customer.areaId == null ? null : Number(customer.areaId);
          if (customerAreaId != null) {
            const matched = selectedAreaIdsForSchedule.has(customerAreaId);
            if (matched) resolved.set(customerId, customer);
            debugLog('customer_decision', {
              scheduleId, customerId, customerAreaId, selected: matched,
              reason: matched ? 'assigned_area_matches' : 'assigned_area_not_selected',
              boundaryChecked: false,
            });
            continue;
          }
          const point = customerCoordinates(customer);
          if (!point) {
            debugLog('customer_decision', {
              scheduleId, customerId, selected: false, reason: 'missing_or_invalid_coordinates',
            });
            continue;
          }
          let matchedAreaId: number | null = null;
          for (const selectedAreaId of selectedAreaIdsForSchedule) {
            const radius = radiusByArea.get(selectedAreaId);
            const polygons = polygonByArea.get(selectedAreaId) ?? [];
            const areaName = areaNamesBySchedule.get(scheduleId)?.get(selectedAreaId);
            let matched = false;
            if (radius) {
              const distanceMeters = haversineDistance(point, radius) * 1000;
              matched = distanceMeters <= radius.radiusMeters;
              debugLog('area_boundary_check', {
                scheduleId, customerId, areaId: selectedAreaId, areaName, boundaryType: 'RADIUS',
                customerLatitude: point.latitude, customerLongitude: point.longitude,
                areaLatitude: radius.latitude, areaLongitude: radius.longitude,
                radiusMeters: radius.radiusMeters, distanceMeters, matched,
              });
            }
            if (debug && !radius && polygons.length === 0) {
              debugLog('area_boundary_check', {
                scheduleId, customerId, areaId: selectedAreaId, areaName,
                customerLatitude: point.latitude, customerLongitude: point.longitude,
                boundaryType: 'NONE', matched: false, reason: 'no_valid_boundary',
              });
            }
            for (const polygon of polygons) {
              const inside = pointInPolygon(point.latitude, point.longitude, polygon);
              if (debug) {
                const distanceMeters = inside
                  ? 0
                  : distanceToPolygonKm(point.latitude, point.longitude, polygon) * 1000;
                debugLog('area_boundary_check', {
                  scheduleId, customerId, areaId: selectedAreaId, areaName, boundaryType: 'POLYGON',
                  customerLatitude: point.latitude, customerLongitude: point.longitude,
                  polygonId: polygonIds.get(polygon), matched: inside,
                  approximateDistanceToBoundaryMeters: Number.isFinite(distanceMeters) ? distanceMeters : null,
                });
              }
              if (inside) {
                matched = true;
                break;
              }
            }
            if (matched) {
              resolved.set(customerId, customer);
              matchedAreaId = selectedAreaId;
              break;
            }
          }
          debugLog('customer_decision', {
            scheduleId, customerId, selected: matchedAreaId !== null, matchedAreaId,
            reason: matchedAreaId !== null ? 'inside_area_boundary' : 'outside_area_boundaries',
          });
        }
      }
      scheduleCustomers.set(scheduleId, resolved);
      debugLog('schedule_customers_resolved', {
        scheduleId, selectionType: plan.selectionType, customerCount: resolved.size,
        selectedAreaIds: [...(areasBySchedule.get(scheduleId) ?? [])],
      });
    }

    const uniqueCustomerIds = [
      ...new Set([...scheduleCustomers.values()].flatMap((customers) => [...customers.keys()])),
    ].sort((first, second) => first - second);
    debugLog('customers_resolved', { uniqueCustomerCount: uniqueCustomerIds.length });

    const periods = new Map<number, { start: number; end: number }>();
    for (const plan of applicableSchedules) {
      const effectiveDate = reportDate ?? moment.tz(Date.now(), plan.timeZone).format('YYYY-MM-DD');
      const day = moment.tz(effectiveDate, 'YYYY-MM-DD', true, plan.timeZone).startOf('day');
      periods.set(Number(plan.scheduleId), {
        start: day.unix(),
        end: day.clone().add(1, 'day').unix(),
      });
    }
    const periodValues = [...periods.values()];
    const [latestOrders, latestVisits, userTimeZone, statusVisits] = await Promise.all([
      this.repo.latestOrders(actor.hostId, uniqueCustomerIds),
      this.repo.latestVisits(actor.hostId, uniqueCustomerIds),
      this.repo.userTimeZone(actor.hostId, actor.id),
      this.repo.customerVisitsForStatus(
        actor.hostId, actor.id, uniqueCustomerIds,
        Math.min(...periodValues.map((period) => period.start)),
        Math.max(...periodValues.map((period) => period.end))
      ),
    ]);
    const visitIds = [...new Set(latestVisits.map((row) => Number(row.visitId)))];
    const feedbackRows: VisitFeedbackRow[] = await this.repo.latestVisitFeedbacks(
      actor.hostId,
      visitIds
    );

    const ordersByCustomer = new Map<number, LastOrderRow>();
    for (const row of latestOrders) ordersByCustomer.set(Number(row.customerId), row);
    const visitsByCustomer = new Map<number, LastVisitRow>();
    for (const row of latestVisits) visitsByCustomer.set(Number(row.customerId), row);
    const statusVisitsByCustomer = new Map<number, CustomerVisitStatusRow[]>();
    for (const row of statusVisits) {
      const customerId = Number(row.customerId);
      const visits = statusVisitsByCustomer.get(customerId) ?? [];
      visits.push(row);
      statusVisitsByCustomer.set(customerId, visits);
    }
    const feedbackByVisit = new Map<number, VisitFeedbackRow>();
    for (const row of feedbackRows) {
      if (!feedbackByVisit.has(Number(row.visitId))) feedbackByVisit.set(Number(row.visitId), row);
    }

    const beatPlans = applicableSchedules.map((plan) => {
      const scheduleId = Number(plan.scheduleId);
      const period = periods.get(scheduleId)!;
      const customers = [...(scheduleCustomers.get(scheduleId)?.values() ?? [])];
      const schedulePolygons = new Map<number, GeoJSONPolygon[]>();
      const scheduleRadii = new Map<number, RadiusArea>();
      for (const areaId of areasBySchedule.get(scheduleId) ?? []) {
        const polygons = polygonByArea.get(areaId);
        if (polygons) schedulePolygons.set(areaId, polygons);
        const radius = radiusByArea.get(areaId);
        if (radius) scheduleRadii.set(areaId, radius);
      }
      const ordered = this.orderApplicableCustomers(
        customers,
        { latitude, longitude },
        schedulePolygons,
        scheduleRadii,
      );
      const areas = [...(areaNamesBySchedule.get(scheduleId) ?? new Map<number, string>())]
        .map(([areaId, areaName]) => ({ areaId, areaName }));
      return {
        beatPlanId: Number(plan.beatPlanId),
        beatPlanName: plan.beatPlanName,
        scheduleId,
        areaName: areas.map((area) => area.areaName).join(', '),
        areas,
        frequency: plan.recurrenceType,
        ...(plan.recurrenceType === 'INTERVAL' ? { intervalDays: Number(plan.intervalDays) } : {}),
        ...(plan.recurrenceType === 'WEEKLY'
          ? {
              dayOfWeek: Number(plan.dayOfWeek),
              dayName: moment.localeData('en').weekdays()[Number(plan.dayOfWeek) % 7],
            }
          : {}),
        customers: ordered.map((customer) => {
          const customerId = Number(customer.id);
          const order = ordersByCustomer.get(customerId);
          const visit = visitsByCustomer.get(customerId);
          const feedback = visit ? feedbackByVisit.get(Number(visit.visitId)) : undefined;
          const point = customerCoordinates(customer);
          const dayVisits = (statusVisitsByCustomer.get(customerId) ?? []).filter((row) =>
            Number(row.checkInTime) >= period.start && Number(row.checkInTime) < period.end
          );
          const statusVisit = dayVisits.find((row) => row.checkOutTime == null) ?? dayVisits[0];
          return {
            customerId,
            customerName: customer.customerName,
            customerCode: customer.customerCode ?? null,
            contactPerson: customer.contactPerson ?? null,
            mobile: customer.mobile ?? null,
            alternateMobile: customer.alternateMobile ?? null,
            email: customer.email ?? null,
            addressLine1: customer.addressLine1 ?? null,
            addressLine2: customer.addressLine2 ?? null,
            city: customer.city ?? null,
            stateName: customer.stateName ?? null,
            postalCode: customer.postalCode ?? null,
            countryName: customer.countryName ?? null,
            areaId: customer.areaId == null ? null : Number(customer.areaId),
            latitude: point?.latitude ?? null,
            longitude: point?.longitude ?? null,
            visitStatus: statusVisit
              ? {
                  visitId: Number(statusVisit.visitId),
                  status: statusVisit.checkOutTime == null ? 'IN_PROGRESS' : 'COMPLETED',
                  isOutsideBeatPlan: statusVisit.beatPlanId == null,
                }
              : { visitId: null, status: 'PENDING', isOutsideBeatPlan: false },
            lastOrder: order
              ? {
                  orderId: Number(order.orderId),
                  orderNumber: order.orderNumber,
                  orderTime: Number(order.orderTime),
                  totalAmount: Number(order.totalAmount),
                  userId: Number(order.userId),
                  userName: order.userName,
                }
              : null,
            lastVisit: visit
              ? {
                  visitId: Number(visit.visitId),
                  checkInTime: Number(visit.checkInTime),
                  status: visit.status ?? null,
                  remarks: visit.remarks ?? null,
                  userId: Number(visit.userId),
                  userName: visit.userName,
                  feedback: feedback
                    ? {
                        id: Number(feedback.id),
                        remarks: feedback.remarks,
                        mediaUrl: feedback.mediaUrl,
                      }
                    : null,
                }
              : null,
          };
        }),
      };
    });

    const responseSettings =
      userTimeZone && moment.tz.zone(userTimeZone)
        ? { ...hostSettings, timeZone: userTimeZone }
        : hostSettings;
    const result = formatDateTimeFieldsBySettings(
      { reportDate: topReportDate, beatPlans, cache: false },
      responseSettings
    );
    debugLog('response_ready', {
      beatPlanCount: beatPlans.length,
      customerCounts: beatPlans.map((plan) => ({
        scheduleId: plan.scheduleId, customerCount: plan.customers.length,
      })),
    });
    await this.cacheService.set(cacheKey, result, cacheConfig.beatPlanCustomersTtl);
    return result;
  }

  private orderApplicableCustomers(
    customers: CustomerRow[],
    startingLocation: { latitude: number; longitude: number },
    polygonsByArea: Map<number, GeoJSONPolygon[]> = new Map(),
    radiiByArea: Map<number, RadiusArea> = new Map(),
  ): CustomerRow[] {
    const withCoordinates = customers.map((customer) => ({
      customer,
      point: customerCoordinates(customer),
    }));
    const valid = withCoordinates
      .filter((item): item is { customer: CustomerRow; point: ValidPoint } => item.point !== null)
      .sort((first, second) => Number(first.customer.id) - Number(second.customer.id));
    const invalid = withCoordinates
      .filter((item) => item.point === null)
      .map((item) => item.customer)
      .sort((first, second) => Number(first.id) - Number(second.id));

    const areaDistances = new Map<number, number>();
    for (const [areaId, polygons] of polygonsByArea) {
      areaDistances.set(
        areaId,
        polygons.reduce(
          (nearestDistance, polygon) => Math.min(
            nearestDistance,
            distanceToPolygonKm(startingLocation.latitude, startingLocation.longitude, polygon),
          ),
          Number.POSITIVE_INFINITY,
        ),
      );
    }
    for (const [areaId, radius] of radiiByArea) {
      areaDistances.set(areaId, Math.max(0, haversineDistance(startingLocation, radius) - radius.radiusMeters / 1000));
    }
    if (areaDistances.size > 0) {
      invalid.sort((first, second) => {
        const firstAreaId = first.areaId == null ? null : Number(first.areaId);
        const secondAreaId = second.areaId == null ? null : Number(second.areaId);
        const firstDistance = firstAreaId == null
          ? Number.POSITIVE_INFINITY
          : areaDistances.get(firstAreaId) ?? Number.POSITIVE_INFINITY;
        const secondDistance = secondAreaId == null
          ? Number.POSITIVE_INFINITY
          : areaDistances.get(secondAreaId) ?? Number.POSITIVE_INFINITY;
        if (firstDistance !== secondDistance) return firstDistance < secondDistance ? -1 : 1;
        if (firstAreaId !== secondAreaId) {
          if (firstAreaId == null) return 1;
          if (secondAreaId == null) return -1;
          return firstAreaId - secondAreaId;
        }
        return Number(first.id) - Number(second.id);
      });
    }
    if (valid.length === 0) return invalid;

    const remaining = [...valid];
    const ordered: CustomerRow[] = [];
    let current = startingLocation;
    while (remaining.length > 0) {
      let nearestIndex = 0;
      let nearestDistance = haversineDistance(current, remaining[0].point);
      for (let index = 1; index < remaining.length; index += 1) {
        const distance = haversineDistance(current, remaining[index].point);
        if (
          distance < nearestDistance ||
          (distance === nearestDistance &&
            Number(remaining[index].customer.id) < Number(remaining[nearestIndex].customer.id))
        ) {
          nearestDistance = distance;
          nearestIndex = index;
        }
      }
      const nearest = remaining.splice(nearestIndex, 1)[0];
      ordered.push(nearest.customer);
      current = nearest.point;
    }
    return [...ordered, ...invalid];
  }

  async areasAdd(actor: BeatActor, body: Body) {
    const ids = areaIds(body.areaIds);
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.selectionType !== 'AREA') throw fail('CUSTOMER Beat Plans cannot contain areas');
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      await this.checkAreas(actor, plan, schedule, ids, transaction);
      const existing = await this.repo.areaMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      if (existing.some((member) => ids.includes(Number(member.areaId))))
        throw fail('Area is already in this schedule', 409);
      const areas = await this.repo.createAreaMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        ids,
        nowSeconds(),
        transaction
      );
      return { areas: areas.map((area) => area.toJSON()) };
    });
  }

  async areasRemove(actor: BeatActor, body: Body) {
    const ids = areaIds(body.areaIds);
    return this.write(actor, body.beatPlanId, async (plan, transaction) => {
      if (plan.selectionType !== 'AREA') throw fail('CUSTOMER Beat Plans cannot contain areas');
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      const members = await this.repo.areaMemberships(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        transaction
      );
      const selected = members.filter((member) => ids.includes(Number(member.areaId)));
      if (selected.length !== ids.length) throw fail('Area membership not found', 404);
      const now = nowSeconds();
      for (const member of selected)
        await member.update({ isDeleted: 1, deletedAt: now, updatedAt: now }, { transaction });
      return { areas: selected.map((area) => area.toJSON()), affectedVisitCount: 0 };
    });
  }

  async areasList(actor: BeatActor, body: Body) {
    this.requireActor(actor);
    const { page, limit } = pageOptions(body);
    return this.repo.transaction(async (transaction) => {
      const plan = await this.plan(actor, body.beatPlanId, transaction);
      const schedule = await this.schedule(actor, plan, body.scheduleId, transaction);
      const result = await this.repo.listAreas(
        actor.hostId,
        Number(plan.id),
        Number(schedule.id),
        page,
        limit,
        transaction
      );
      return {
        schedule: schedule.toJSON(),
        areas: result.rows.map((area) => area.toJSON()),
        pagination: pagination(page, limit, result.count),
      };
    });
  }
}

export default new BeatPlanService();

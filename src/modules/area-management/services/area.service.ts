import { Transaction, UniqueConstraintError } from 'sequelize';
import type Area from '../../../models/schemas/Area';
import type { AreaBoundaryType } from '../../../models/schemas/Area';
import type AreaPolygon from '../../../models/schemas/AreaPolygon';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { getHostDateTimeSettings, HostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import areaRepository, { AreaRepository } from '../repositories/area.repository';
import { validatePolygonCollection } from '../helpers/geojson.validator';
import type {
  AreaActor,
  AreaListQuery,
} from '../types/area.types';

type Body = Record<string, unknown>;

const fail = (message: string, status = 400) =>
  createConfiguredError(
    'AREA_ERROR',
    message,
    status,
    status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : 'VALIDATION_ERROR'
  );
const nowSeconds = () => Math.floor(Date.now() / 1000);

function duplicateAreaName() {
  return createConfiguredError(
    'AREA_NAME_EXISTS',
    'An area with this name already exists for this host',
    409,
    'AREA_NAME_EXISTS'
  );
}

function rethrowNameConflict(error: unknown): never {
  if (
    error instanceof UniqueConstraintError &&
    (Object.prototype.hasOwnProperty.call(error.fields, 'uq_areas_host_active_name') ||
      error.errors.some((item) => item.path === 'activeName'))
  ) {
    throw duplicateAreaName();
  }
  throw error;
}

function isRecord(value: unknown): value is Body {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function positiveInteger(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw fail(`${fieldName} must be a positive integer`);
  }
  return value;
}

function areaName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > 150) {
    throw fail('name must contain 1 to 150 characters');
  }
  return value.trim();
}

function areaDescription(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || Array.from(value).length > 500) {
    throw fail('description must not exceed 500 characters');
  }
  return value.trim() || null;
}

function boundaryType(value: unknown): AreaBoundaryType {
  if (value !== 'POLYGON' && value !== 'RADIUS') {
    throw fail('boundaryType must be POLYGON or RADIUS');
  }
  return value;
}

function radiusBoundary(body: Body, current?: Area) {
  const latitude = body.latitude === undefined ? current?.latitude : body.latitude;
  const longitude = body.longitude === undefined ? current?.longitude : body.longitude;
  const radiusMeters = body.radiusMeters === undefined ? current?.radiusMeters : body.radiusMeters;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw fail('latitude must be a number between -90 and 90');
  }
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw fail('longitude must be a number between -180 and 180');
  }
  if (typeof radiusMeters !== 'number' || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    throw fail('radiusMeters must be a positive number');
  }
  return { latitude, longitude, radiusMeters };
}

function validateBoundaryFields(body: Body, type: AreaBoundaryType): void {
  if (type === 'RADIUS' && Object.prototype.hasOwnProperty.call(body, 'polygons')) {
    throw fail('polygons are not allowed for a radius area');
  }
  if (type === 'POLYGON' && ['latitude', 'longitude', 'radiusMeters'].some(
    (key) => Object.prototype.hasOwnProperty.call(body, key)
  )) {
    throw fail('latitude, longitude and radiusMeters are not allowed for a polygon area');
  }
}

function toPlain<T extends { toJSON?: () => unknown }>(value: T): Record<string, unknown> {
  const plain = typeof value.toJSON === 'function' ? value.toJSON() : value;
  if (!isRecord(plain)) throw new Error('Area repository returned an invalid record');
  return plain;
}

function polygonToPlain(polygon: AreaPolygon): Record<string, unknown> {
  const { coordinates, ...polygonFields } = toPlain(polygon);
  return { ...polygonFields, boundary: coordinates };
}

function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

function formatAuditFields(
  record: Record<string, unknown>,
  settings: HostDateTimeSettings
): Record<string, unknown> {
  const timestamps: Record<string, unknown> = {};
  for (const key of ['createdAt', 'updatedAt']) {
    if (Object.prototype.hasOwnProperty.call(record, key)) timestamps[key] = record[key];
  }
  return { ...record, ...formatDateTimeFieldsBySettings(timestamps, settings) };
}

export class AreaService {
  constructor(
    private readonly repo: AreaRepository = areaRepository,
    private readonly settings = getHostDateTimeSettings
  ) {}

  async assertCustomerArea(hostId: number, areaId: number): Promise<void> {
    if (!(await this.repo.findArea(hostId, areaId))) {
      throw createConfiguredError('VALIDATION_ERROR', 'areaId must reference an area in this host');
    }
  }

  private requireAdmin(actor: AreaActor): void {
    positiveInteger(actor.hostId, 'hostId');
    positiveInteger(actor.id, 'userId');
    if (!actor.isAdmin) throw fail('Admin access required', 403);
  }

  private async requireActorExists(
    actor: AreaActor,
    transaction: Transaction
  ): Promise<void> {
    if (!(await this.repo.findActor(actor.hostId, actor.id, transaction))) {
      throw fail('Authenticated admin not found for this host', 403);
    }
  }

  private async findArea(actor: AreaActor, areaId: unknown, transaction?: Transaction): Promise<Area> {
    const area = await this.repo.findArea(
      actor.hostId,
      positiveInteger(areaId, 'areaId'),
      transaction
    );
    if (!area) throw fail('Area not found', 404);
    return area;
  }

  private async ensureUniqueName(
    hostId: number,
    name: string,
    transaction: Transaction,
    excludeId?: number
  ): Promise<void> {
    if (await this.repo.findAreaByName(hostId, name, transaction, excludeId)) {
      throw duplicateAreaName();
    }
  }

  private areaWithPolygons(
    area: Area,
    polygons: AreaPolygon[]
  ): { area: Record<string, unknown> } {
    return {
      area: {
        ...toPlain(area),
        polygons: polygons.map(polygonToPlain),
      },
    };
  }

  async create(actor: AreaActor, body: Body): Promise<{ area: Record<string, unknown> }> {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');

    const name = areaName(body.name);
    const description = areaDescription(body.description);
    const type = boundaryType(body.boundaryType);
    validateBoundaryFields(body, type);
    const polygons = type === 'POLYGON' ? validatePolygonCollection(body.polygons) : [];
    const radius = type === 'RADIUS'
      ? radiusBoundary(body)
      : { latitude: null, longitude: null, radiusMeters: null };
    const now = nowSeconds();

    return this.repo.transaction(async (transaction) => {
      await this.requireActorExists(actor, transaction);
      await this.ensureUniqueName(actor.hostId, name, transaction);
      let area: Area;
      try {
        area = await this.repo.createArea(
          {
            hostId: actor.hostId,
            name,
            description,
            boundaryType: type,
            ...radius,
            createdAt: now,
            createdByUserId: actor.id,
          },
          transaction
        );
      } catch (error) {
        rethrowNameConflict(error);
      }
      const createdPolygons: AreaPolygon[] = [];
      for (const polygon of polygons) {
        createdPolygons.push(
          await this.repo.createPolygon(
            {
              hostId: actor.hostId,
              areaId: Number(area.id),
              coordinates: polygon.boundary,
              sequence: polygon.sequence,
              createdAt: now,
              updatedAt: now,
            },
            transaction
          )
        );
      }
      return this.areaWithPolygons(area, createdPolygons);
    });
  }

  async update(actor: AreaActor, body: Body): Promise<{ area: Record<string, unknown> }> {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const areaId = positiveInteger(body.areaId, 'areaId');
    const hasName = Object.prototype.hasOwnProperty.call(body, 'name');
    const hasDescription = Object.prototype.hasOwnProperty.call(body, 'description');
    const hasPolygons = Object.prototype.hasOwnProperty.call(body, 'polygons');
    const type = boundaryType(body.boundaryType);
    validateBoundaryFields(body, type);
    const name = hasName ? areaName(body.name) : undefined;
    const description = hasDescription ? areaDescription(body.description) : undefined;
    const polygons = hasPolygons ? validatePolygonCollection(body.polygons) : undefined;
    const now = nowSeconds();

    return this.repo.transaction(async (transaction) => {
      await this.requireActorExists(actor, transaction);
      const area = await this.findArea(actor, areaId, transaction);
      const typeChanged = area.boundaryType !== type;
      if (type === 'POLYGON' && typeChanged && !polygons) {
        throw fail('polygons are required when changing to a polygon area');
      }
      const radius = type === 'RADIUS'
        ? radiusBoundary(body, typeChanged ? undefined : area)
        : { latitude: null, longitude: null, radiusMeters: null };
      if (name !== undefined) await this.ensureUniqueName(actor.hostId, name, transaction, areaId);
      try {
        await this.repo.updateArea(
          area,
          {
            ...(name === undefined ? {} : { name }),
            ...(hasDescription ? { description: description ?? null } : {}),
            boundaryType: type,
            ...radius,
            updatedAt: now,
          },
          transaction
        );
      } catch (error) {
        rethrowNameConflict(error);
      }

      if (type === 'RADIUS') {
        if (typeChanged) await this.repo.softDeleteAreaPolygons(actor.hostId, areaId, now, transaction);
        return this.areaWithPolygons(area, []);
      }

      const currentPolygons = await this.repo.findPolygons(
        actor.hostId,
        areaId,
        transaction
      );
      if (!polygons) return this.areaWithPolygons(area, currentPolygons);

      const currentById = new Map(currentPolygons.map((polygon) => [Number(polygon.id), polygon]));
      for (const polygon of polygons) {
        if (polygon.id !== undefined && !currentById.has(polygon.id)) {
          throw fail('One or more polygon IDs do not belong to this active area', 404);
        }
      }

      const retainedIds: number[] = [];
      const updatedPolygons: AreaPolygon[] = [];
      for (const polygon of polygons) {
        if (polygon.id !== undefined) {
          const current = currentById.get(polygon.id);
          if (!current) throw fail('Polygon not found', 404);
          retainedIds.push(polygon.id);
          updatedPolygons.push(
            await this.repo.updatePolygon(
              current,
              {
                coordinates: polygon.boundary,
                sequence: polygon.sequence,
                updatedAt: now,
              },
              transaction
            )
          );
        } else {
          const created = await this.repo.createPolygon(
            {
              hostId: actor.hostId,
              areaId,
              coordinates: polygon.boundary,
              sequence: polygon.sequence,
              createdAt: now,
              updatedAt: now,
            },
            transaction
          );
          retainedIds.push(Number(created.id));
          updatedPolygons.push(created);
        }
      }
      await this.repo.softDeleteOmittedPolygons(
        actor.hostId,
        areaId,
        retainedIds,
        now,
        transaction
      );
      updatedPolygons.sort(
        (left, right) =>
          Number(left.sequence) - Number(right.sequence) || Number(left.id) - Number(right.id)
      );
      return this.areaWithPolygons(area, updatedPolygons);
    });
  }

  async list(actor: AreaActor, body: Body) {
    this.requireAdmin(actor);
    return this.listForActor(actor, body);
  }

  async getAllAreas(actor: AreaActor, body: Body) {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const areas = await this.repo.getAllAreas(actor.hostId);
    return { areas: areas.map(({ id, name }) => ({ id, name })) };
  }

  async appList(actor: AreaActor, body: Body) {
    positiveInteger(actor.hostId, 'hostId');
    positiveInteger(actor.id, 'userId');
    if (!isRecord(body)) throw fail('Request body must be an object');
    const areas = await this.repo.listAppAreas(actor.hostId);
    const polygonAreaIds = areas
      .filter((area) => area.boundaryType === 'POLYGON')
      .map((area) => Number(area.id));
    const polygons = polygonAreaIds.length
      ? await this.repo.listAppPolygons(actor.hostId, polygonAreaIds)
      : [];
    const polygonsByArea = new Map<number, Array<{ id: number; sequence: number; boundary: AreaPolygon['coordinates'] }>>();
    for (const polygon of polygons) {
      const areaId = Number(polygon.areaId);
      const group = polygonsByArea.get(areaId) ?? [];
      group.push({ id: polygon.id, sequence: polygon.sequence, boundary: polygon.coordinates });
      polygonsByArea.set(areaId, group);
    }
    return {
      areas: areas.map(({ id, hostId, name, boundaryType, latitude, longitude, radiusMeters }) => ({
        id,
        hostId,
        name,
        boundaryType,
        ...(boundaryType === 'RADIUS'
          ? { latitude, longitude, radiusMeters }
          : { polygons: polygonsByArea.get(Number(id)) ?? [] }),
      })),
    };
  }

  private async listForActor(actor: AreaActor, body: Body) {
    if (!isRecord(body)) throw fail('Request body must be an object');

    const page =
      body.page === undefined ? 1 : positiveInteger(body.page, 'page');
    const limit =
      body.limit === undefined ? 20 : positiveInteger(body.limit, 'limit');
    if (limit > 100) throw fail('limit must not exceed 100');
    if (!Number.isSafeInteger((page - 1) * limit)) throw fail('page and limit exceed the supported range');
    if (body.search !== undefined || body.isEnabled !== undefined) {
      throw fail('search and isEnabled must be provided inside filters');
    }
    const filters = body.filters === undefined ? {} : body.filters;
    if (!isRecord(filters)) throw fail('filters must be an object');
    const search = filters.search === undefined ? '' : filters.search;
    if (typeof search !== 'string') throw fail('filters.search must be a string');
    let enabledFilter: number | undefined;
    if (filters.isEnabled === 0 || filters.isEnabled === 1) {
      enabledFilter = filters.isEnabled;
    } else if (filters.isEnabled !== undefined) {
      throw fail('filters.isEnabled must be 0 or 1');
    }
    const query: AreaListQuery = {
      page,
      limit,
      search: search.trim(),
      ...(enabledFilter === undefined ? {} : { isEnabled: enabledFilter }),
    };

    const result = await this.repo.listAreas(actor.hostId, query);
    const rows = result.rows.map((area) => toPlain(area));
    const counts = rows.length
      ? await this.repo.polygonCounts(
          actor.hostId,
          rows.map((area) => Number(area.id))
        )
      : [];
    const countByAreaId = new Map(
      counts.map((item) => [Number(item.areaId), Number(item.polygonCount)])
    );
    const areas = rows.map((area) => ({
      ...area,
      polygonCount: countByAreaId.get(Number(area.id)) ?? 0,
    }));
    if (areas.length) {
      const settings = await this.settings(actor.hostId);
      return {
        areas: areas.map((area) => formatAuditFields(area, settings)),
        pagination: pagination(page, limit, result.count),
      };
    }
    return {
      areas,
      pagination: pagination(page, limit, result.count),
    };
  }

  async details(actor: AreaActor, body: Body): Promise<{ area: Record<string, unknown> }> {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const area = await this.findArea(actor, body.areaId);
    const polygons = await this.repo.findPolygons(actor.hostId, Number(area.id));
    const settings = await this.settings(actor.hostId);
    return {
      area: {
        ...formatAuditFields(toPlain(area), settings),
        polygons: polygons.map((polygon) => formatAuditFields(polygonToPlain(polygon), settings)),
      },
    };
  }

  async changeStatus(actor: AreaActor, body: Body) {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const areaId = positiveInteger(body.areaId, 'areaId');
    let isEnabled: number;
    if (body.isEnabled === 0 || body.isEnabled === 1) {
      isEnabled = body.isEnabled;
    } else {
      throw fail('isEnabled must be 0 or 1');
    }
    const now = nowSeconds();

    return this.repo.transaction(async (transaction) => {
      await this.requireActorExists(actor, transaction);
      const area = await this.findArea(actor, areaId, transaction);
      await this.repo.updateArea(area, { isEnabled, updatedAt: now }, transaction);
      return { area: toPlain(area) };
    });
  }

  async delete(actor: AreaActor, body: Body) {
    this.requireAdmin(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const areaId = positiveInteger(body.areaId, 'areaId');
    const now = nowSeconds();

    return this.repo.transaction(async (transaction) => {
      await this.requireActorExists(actor, transaction);
      const area = await this.findArea(actor, areaId, transaction);
      await this.repo.updateArea(
        area,
        { isDeleted: 1, deletedAt: now, updatedAt: now },
        transaction
      );
      await this.repo.softDeleteAreaPolygons(actor.hostId, areaId, now, transaction);
      return { areaId, isDeleted: true };
    });
  }
}

export default new AreaService();

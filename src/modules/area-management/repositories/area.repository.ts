import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import { Area, AreaPolygon, User, sequelize } from '../../../models';
import type { AreaAttributes } from '../../../models/schemas/Area';
import type { AreaPolygonAttributes } from '../../../models/schemas/AreaPolygon';
import type AreaModel from '../../../models/schemas/Area';
import type AreaPolygonModel from '../../../models/schemas/AreaPolygon';
import type { AreaListQuery } from '../types/area.types';

export class AreaRepository {
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(work);
  }

  findActor(hostId: number, id: number, transaction: Transaction) {
    return User.findOne({
      attributes: ['id'],
      where: { hostId, id, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  createArea(
    data: Omit<AreaAttributes, 'id' | 'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'>,
    transaction: Transaction
  ) {
    return Area.create(data, { transaction });
  }

  findArea(hostId: number, id: number, transaction?: Transaction) {
    return Area.findOne({
      where: { hostId, id, isDeleted: 0 },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  findAreaByName(hostId: number, name: string, transaction: Transaction, excludeId?: number) {
    return Area.findOne({
      attributes: ['id'],
      where: {
        hostId,
        name,
        isDeleted: 0,
        ...(excludeId === undefined ? {} : { id: { [Op.ne]: excludeId } }),
      },
      transaction,
    });
  }

  updateArea(
    area: AreaModel,
    values: Partial<Pick<AreaAttributes, 'name' | 'description' | 'boundaryType' | 'latitude' | 'longitude' | 'radiusMeters' | 'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'>>,
    transaction: Transaction
  ) {
    return area.update(values, { transaction });
  }

  createPolygon(
    data: Omit<AreaPolygonAttributes, 'id' | 'isDeleted' | 'deletedAt'>,
    transaction: Transaction
  ) {
    return AreaPolygon.create(data, { transaction });
  }

  findPolygons(hostId: number, areaId: number, transaction?: Transaction) {
    return AreaPolygon.findAll({
      where: { hostId, areaId, isDeleted: 0 },
      order: [['sequence', 'ASC'], ['id', 'ASC']],
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  updatePolygon(
    polygon: AreaPolygonModel,
    values: Pick<AreaPolygonAttributes, 'coordinates' | 'sequence' | 'updatedAt'>,
    transaction: Transaction
  ) {
    return polygon.update(values, { transaction });
  }

  softDeleteOmittedPolygons(
    hostId: number,
    areaId: number,
    retainedIds: number[],
    now: number,
    transaction: Transaction
  ) {
    const where: Record<string, unknown> = {
      hostId,
      areaId,
      isDeleted: 0,
    };
    if (retainedIds.length) where.id = { [Op.notIn]: retainedIds };
    return AreaPolygon.update(
      { isDeleted: 1, deletedAt: now, updatedAt: now },
      { where, transaction }
    );
  }

  softDeleteAreaPolygons(hostId: number, areaId: number, now: number, transaction: Transaction) {
    return AreaPolygon.update(
      { isDeleted: 1, deletedAt: now, updatedAt: now },
      { where: { hostId, areaId, isDeleted: 0 }, transaction }
    );
  }

  async listAreas(hostId: number, query: AreaListQuery) {
    const where: WhereOptions<AreaAttributes> = { hostId, isDeleted: 0 };
    if (query.search) where.name = { [Op.like]: `%${query.search}%` };
    if (query.isEnabled !== undefined) where.isEnabled = query.isEnabled;

    return Area.findAndCountAll({
      attributes: ['id', 'hostId', 'name', 'description', 'boundaryType', 'latitude', 'longitude', 'radiusMeters', 'isEnabled', 'createdAt', 'createdByUserId', 'updatedAt'],
      where,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: query.limit,
      offset: (query.page - 1) * query.limit,
    });
  }

  getAllAreas(hostId: number) {
    return Area.findAll({
      attributes: ['id', 'name'],
      where: { hostId, isEnabled: 1, isDeleted: 0 },
      order: [['name', 'ASC'], ['id', 'ASC']],
      raw: true,
    });
  }

  listAppAreas(hostId: number) {
    return Area.findAll({
      attributes: ['id', 'hostId', 'name', 'boundaryType', 'latitude', 'longitude', 'radiusMeters'],
      where: { hostId, isEnabled: 1, isDeleted: 0 },
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      raw: true,
    });
  }

  listAppPolygons(hostId: number, areaIds: number[]) {
    return AreaPolygon.findAll({
      attributes: ['id', 'areaId', 'sequence', 'coordinates'],
      where: { hostId, areaId: { [Op.in]: areaIds }, isDeleted: 0 },
      order: [['sequence', 'ASC'], ['id', 'ASC']],
    });
  }

  polygonCounts(hostId: number, areaIds: number[]) {
    return sequelize.query<{ areaId: number | string; polygonCount: number | string }>(
      `SELECT areaId, COUNT(*) AS polygonCount
       FROM wd_area_polygons
       WHERE hostId = :hostId AND areaId IN (:areaIds) AND isDeleted = 0
       GROUP BY areaId`,
      { replacements: { hostId, areaIds }, type: QueryTypes.SELECT }
    );
  }

}

export default new AreaRepository();

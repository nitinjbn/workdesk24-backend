const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_NAME_TEST = 'wd_area_management_unit_test';

const { UniqueConstraintError, Op } = require('sequelize');
const { sequelize, Area, AreaPolygon } = require('../../src/models');
const areaService = require('../../src/modules/area-management/services/area.service');
const { AreaService } = areaService;
const { AreaRepository } = require('../../src/modules/area-management/repositories/area.repository');
const areaMigration = require('../../src/migrations/20261209100000-create-area-management-tables');
const uniqueNameMigration = require('../../src/migrations/20261209110000-unique-area-names-per-host');
const radiusMigration = require('../../src/migrations/20261215100000-add-area-boundary-type');
const creatorMigration = require('../../src/migrations/20261226170000-rename-area-creator');
const {
  validateGeoJSONPolygon,
  validatePolygonCollection,
} = require('../../src/modules/area-management/helpers/geojson.validator');
const areaRoutes = require('../../src/routes/v1/admin/areas.routes').default;
const adminRoutes = require('../../src/routes/v1/admin').default;
const appAreaRoutes = require('../../src/routes/v1/app/areas.routes').default;
const appRoutes = require('../../src/routes/v1/app').default;
const { authMiddleware } = require('../../src/shared/middleware/auth.middleware');

const actor = { id: 7, hostId: 12, isAdmin: true };
const dateTimeSettings = {
  timeZone: 'Asia/Kolkata',
  dateTimeFormat: 'DD/MM/YYYY HH:mm',
  dateFormat: 'DD/MM/YYYY',
  timeFormat: 'HH:mm',
};
const polygon = (offset = 0) => ({
  type: 'Polygon',
  coordinates: [[
    [77 + offset, 28],
    [78 + offset, 28],
    [78 + offset, 29],
    [77 + offset, 29],
    [77 + offset, 28],
  ]],
});

function model(data) {
  return {
    ...data,
    toJSON() {
      const { toJSON, update, ...plain } = this;
      if (Object.hasOwn(plain, 'createdByUserId')) plain.createdBy = plain.createdByUserId;
      return plain;
    },
    async update(values) {
      Object.assign(this, values);
      return this;
    },
  };
}

function repository(overrides = {}) {
  const areas = [];
  const polygons = [];
  let nextAreaId = 1;
  let nextPolygonId = 1;
  let rollbackObserved = false;
  const repo = {
    areas,
    polygons,
    get rollbackObserved() {
      return rollbackObserved;
    },
    transaction: async (work) => {
      try {
        return await work({ LOCK: { UPDATE: 'UPDATE' } });
      } catch (error) {
        rollbackObserved = true;
        throw error;
      }
    },
    findActor: async (hostId, id) => (hostId === actor.hostId && id === actor.id ? { id } : null),
    createArea: async (values) => {
      const created = model({ id: nextAreaId++, isEnabled: 1, isDeleted: 0, ...values });
      areas.push(created);
      return created;
    },
    findArea: async (hostId, id) =>
      areas.find((area) => area.hostId === hostId && area.id === id && area.isDeleted === 0) ?? null,
    findAreaByName: async (hostId, name, _transaction, excludeId) =>
      areas.find((area) =>
        area.hostId === hostId && area.id !== excludeId && area.isDeleted === 0 &&
        area.name.toLowerCase() === name.toLowerCase()) ?? null,
    updateArea: async (area, values) => area.update(values),
    createPolygon: async (values) => {
      const created = model({ id: nextPolygonId++, isDeleted: 0, ...values });
      polygons.push(created);
      return created;
    },
    findPolygons: async (hostId, areaId) =>
      polygons
        .filter((item) => item.hostId === hostId && item.areaId === areaId && item.isDeleted === 0)
        .sort((left, right) => left.sequence - right.sequence),
    updatePolygon: async (item, values) => item.update(values),
    softDeleteOmittedPolygons: async (hostId, areaId, ids, now) => {
      for (const item of polygons) {
        if (
          item.hostId === hostId &&
          item.areaId === areaId &&
          item.isDeleted === 0 &&
          !ids.includes(item.id)
        ) {
          Object.assign(item, { isDeleted: 1, deletedAt: now, updatedAt: now });
        }
      }
    },
    softDeleteAreaPolygons: async (hostId, areaId, now) => {
      for (const item of polygons) {
        if (item.hostId === hostId && item.areaId === areaId && item.isDeleted === 0) {
          Object.assign(item, { isDeleted: 1, deletedAt: now, updatedAt: now });
        }
      }
    },
    listAreas: async () => ({ rows: [], count: 0 }),
    polygonCounts: async () => [],
    ...overrides,
  };
  return repo;
}

test.after(() => sequelize.close());

test('validates closed GeoJSON polygons with holes and rejects malformed geometry', () => {
  const withHole = {
    type: 'Polygon',
    coordinates: [
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]],
    ],
  };
  assert.deepEqual(validateGeoJSONPolygon(withHole), withHole);

  assert.throws(() =>
    validateGeoJSONPolygon({
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]],
    })
  );
  assert.throws(() =>
    validateGeoJSONPolygon({
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0, 20]]],
    })
  );
  assert.throws(() =>
    validateGeoJSONPolygon({
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]], [[2, 2], [2, 3], [3, 3], [3, 2], [2, 2]]],
    })
  );
});

test('assigns missing polygon sequences and rejects repeated ids or sequence values', () => {
  assert.deepEqual(
    validatePolygonCollection([{ boundary: polygon() }, { boundary: polygon(1) }])
      .map((item) => item.sequence),
    [1, 2]
  );
  assert.throws(() =>
    validatePolygonCollection([
      { id: 4, sequence: 1, boundary: polygon() },
      { id: 4, sequence: 2, boundary: polygon(1) },
    ])
  );
  assert.throws(() =>
    validatePolygonCollection([
      { sequence: 1, boundary: polygon() },
      { sequence: 1, boundary: polygon(1) },
    ])
  );
});

test('creates an area and multiple polygons using only the authenticated tenant and creator', async () => {
  const repo = repository();
  const service = new AreaService(repo);

  const result = await service.create(actor, {
    boundaryType: 'POLYGON',
    hostId: 999,
    createdBy: 999,
    createdByUserId: 999,
    name: ' North ',
    description: ' Territory ',
    polygons: [{ boundary: polygon() }, { boundary: polygon(1) }],
  });

  assert.equal(result.area.name, 'North');
  assert.equal(result.area.description, 'Territory');
  assert.equal(result.area.hostId, actor.hostId);
  assert.equal(result.area.createdBy, actor.id);
  assert.equal(result.area.createdByUserId, actor.id);
  assert.equal(repo.areas[0].createdByUserId, actor.id);
  assert.equal(Object.hasOwn(repo.areas[0], 'createdBy'), false);
  assert.deepEqual(result.area.polygons.map((item) => item.sequence), [1, 2]);
  assert.deepEqual(result.area.polygons.map((item) => item.boundary), [polygon(), polygon(1)]);
  assert.ok(result.area.polygons.every((item) => !Object.hasOwn(item, 'coordinates')));
  assert.deepEqual(repo.polygons.map((item) => item.coordinates), [polygon(), polygon(1)]);
  assert.equal(repo.areas.length, 1);
  assert.equal(repo.polygons.length, 2);
});

test('Area model uses one creator column and preserves the legacy response field', () => {
  const area = Area.build({ createdByUserId: actor.id, createdAt: 1 });
  assert.equal(Area.rawAttributes.createdBy, undefined);
  assert.equal(Area.associations.creator.foreignKey, 'createdByUserId');
  assert.equal(area.toJSON().createdBy, actor.id);
  assert.equal(area.toJSON().createdByUserId, actor.id);
});

test('Area creator migration renames and rolls back safely, including retries', async () => {
  const columns = { createdBy: { type: 'BIGINT(20)', allowNull: false } };
  const statements = [];
  const qi = {
    describeTable: async () => columns,
    sequelize: { query: async (sql) => {
      statements.push(sql);
      const [, from, to] = sql.match(/CHANGE COLUMN `([^`]+)` `([^`]+)` BIGINT NOT NULL AFTER `createdAt`/);
      columns[to] = columns[from];
      delete columns[from];
    } },
  };
  await creatorMigration.up(qi);
  await creatorMigration.up(qi);
  await creatorMigration.down(qi);
  await creatorMigration.down(qi);
  assert.equal(statements.length, 2);
  columns.createdByUserId = { type: 'BIGINT', allowNull: false };
  await assert.rejects(creatorMigration.up(qi), /Both Area creator columns/);
  delete columns.createdByUserId;
  columns.createdBy.allowNull = true;
  await assert.rejects(creatorMigration.up(qi), /definition/);
  delete columns.createdBy;
  await assert.rejects(creatorMigration.up(qi), /missing/);
});

test('creates and partially updates radius areas and switches boundary types transactionally', async () => {
  const repo = repository();
  const service = new AreaService(repo, async () => dateTimeSettings);
  const created = (await service.create(actor, {
    name: 'Radius', boundaryType: 'RADIUS', latitude: 0, longitude: 77.123456789, radiusMeters: 250.5,
  })).area;
  assert.equal(created.boundaryType, 'RADIUS');
  assert.equal(created.latitude, 0);
  assert.equal(created.longitude, 77.123456789);
  assert.equal(created.radiusMeters, 250.5);
  assert.deepEqual(created.polygons, []);
  assert.equal(repo.polygons.length, 0);

  const updated = (await service.update(actor, {
    areaId: created.id, boundaryType: 'RADIUS', radiusMeters: 500,
  })).area;
  assert.equal(updated.latitude, 0);
  assert.equal(updated.longitude, 77.123456789);
  assert.equal(updated.radiusMeters, 500);
  assert.equal((await service.details(actor, { areaId: created.id })).area.radiusMeters, 500);

  const polygonArea = (await service.update(actor, {
    areaId: created.id, boundaryType: 'POLYGON', polygons: [{ boundary: polygon() }],
  })).area;
  assert.equal(polygonArea.latitude, null);
  assert.equal(polygonArea.longitude, null);
  assert.equal(polygonArea.radiusMeters, null);
  assert.equal(polygonArea.polygons.length, 1);
  const backToRadius = (await service.update(actor, {
    areaId: created.id, boundaryType: 'RADIUS', latitude: 28.6, longitude: 77.2, radiusMeters: 100,
  })).area;
  assert.deepEqual(backToRadius.polygons, []);
  assert.equal(repo.polygons[0].isDeleted, 1);
  assert.ok(repo.polygons[0].deletedAt > 0);
});

test('validates boundary type, radius fields, incompatible fields and type switches', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  for (const body of [
    { name: 'Missing', polygons: [{ boundary: polygon() }] },
    { name: 'Invalid', boundaryType: 'CIRCLE' },
    { name: 'Missing latitude', boundaryType: 'RADIUS', longitude: 0, radiusMeters: 1 },
    { name: 'Latitude', boundaryType: 'RADIUS', latitude: 91, longitude: 0, radiusMeters: 1 },
    { name: 'Longitude', boundaryType: 'RADIUS', latitude: 0, longitude: -181, radiusMeters: 1 },
    { name: 'Radius', boundaryType: 'RADIUS', latitude: 0, longitude: 0, radiusMeters: 0 },
    { name: 'Radius', boundaryType: 'RADIUS', latitude: 0, longitude: 0, radiusMeters: Infinity },
    { name: 'Radius', boundaryType: 'RADIUS', latitude: 0, longitude: 0, radiusMeters: 1, polygons: [] },
    { name: 'Polygon', boundaryType: 'POLYGON', latitude: 0, polygons: [{ boundary: polygon() }] },
  ]) {
    await assert.rejects(() => service.create(actor, body), { statusCode: 400, code: 'VALIDATION_ERROR' });
  }
  const area = (await service.create(actor, {
    name: 'Polygon', boundaryType: 'POLYGON', polygons: [{ boundary: polygon() }],
  })).area;
  for (const body of [
    { areaId: area.id, name: 'Missing boundaryType' },
    { areaId: area.id, boundaryType: 'RADIUS', radiusMeters: 10 },
    { areaId: area.id, boundaryType: 'POLYGON', radiusMeters: 10 },
  ]) {
    await assert.rejects(() => service.update(actor, body), { statusCode: 400 });
  }
  assert.equal(repo.areas[0].boundaryType, 'POLYGON');
  assert.equal(repo.polygons[0].isDeleted, 0);
  const radiusArea = (await service.create(actor, {
    name: 'Radius', boundaryType: 'RADIUS', latitude: 28, longitude: 77, radiusMeters: 10,
  })).area;
  await assert.rejects(() => service.update(actor, {
    areaId: radiusArea.id, boundaryType: 'POLYGON',
  }), /polygons are required/);
});

test('requires boundary and rejects the old polygon-level coordinates key', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  for (const shape of [
    { coordinates: polygon() },
    { boundary: polygon(), coordinates: polygon(1) },
    {},
    { boundary: { type: 'Polygon', coordinates: [] } },
  ]) {
    await assert.rejects(() => service.create(actor, { boundaryType: 'POLYGON', name: 'North', polygons: [shape] }), { statusCode: 400 });
  }
  assert.equal(repo.areas.length, 0);

  const created = await service.create(actor, { boundaryType: 'POLYGON', name: 'North', polygons: [{ boundary: polygon() }] });
  await assert.rejects(() => service.update(actor, {
    boundaryType: 'POLYGON', areaId: created.area.id, polygons: [{ id: created.area.polygons[0].id, coordinates: polygon(1) }],
  }), /use boundary/);
  assert.deepEqual(repo.polygons[0].coordinates, polygon());
  const updated = await service.update(actor, { boundaryType: 'POLYGON', areaId: created.area.id, description: 'Unchanged polygon' });
  assert.deepEqual(updated.area.polygons[0].boundary, polygon());
  assert.equal(Object.hasOwn(updated.area.polygons[0], 'coordinates'), false);
});

test('area names are unique per host, excluding deleted areas and the record being edited', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  const create = (name) => service.create(actor, { boundaryType: 'POLYGON', name, polygons: [{ boundary: polygon() }] });
  const north = (await create(' North ')).area;
  const south = (await create('South')).area;
  repo.areas.find((area) => area.id === north.id).isEnabled = 0;
  repo.areas.push(model({ id: 100, hostId: 99, name: 'West', isDeleted: 0 }));
  repo.areas.push(model({ id: 101, hostId: actor.hostId, name: 'East', isDeleted: 1 }));

  await assert.rejects(() => create('north'), { code: 'AREA_NAME_EXISTS', statusCode: 409 });
  await assert.rejects(
    () => service.update(actor, { boundaryType: 'POLYGON', areaId: south.id, name: ' NORTH ' }),
    { code: 'AREA_NAME_EXISTS', statusCode: 409 }
  );
  assert.equal(repo.areas.find((area) => area.id === south.id).name, 'South');
  assert.equal((await service.update(actor, { boundaryType: 'POLYGON', areaId: north.id, name: 'North' })).area.name, 'North');
  assert.equal((await create('West')).area.name, 'West');
  assert.equal((await create('East')).area.name, 'East');
});

test('duplicate-name constraint violations return a conflict, while unrelated errors propagate', async () => {
  const conflict = new UniqueConstraintError({ fields: { uq_areas_host_active_name: '12-North' } });
  const repo = repository({ createArea: async () => { throw conflict; } });
  const service = new AreaService(repo);
  await assert.rejects(
    () => service.create(actor, { boundaryType: 'POLYGON', name: 'North', polygons: [{ boundary: polygon() }] }),
    { code: 'AREA_NAME_EXISTS', statusCode: 409 }
  );
  const otherError = new UniqueConstraintError({ fields: { other_index: 'value' } });
  repo.createArea = async () => { throw otherError; };
  await assert.rejects(
    () => service.create(actor, { boundaryType: 'POLYGON', name: 'North', polygons: [{ boundary: polygon() }] }),
    (error) => error === otherError
  );
  repo.areas.push(model({ id: 1, hostId: actor.hostId, name: 'South', boundaryType: 'POLYGON', isDeleted: 0 }));
  repo.updateArea = async () => { throw conflict; };
  await assert.rejects(
    () => service.update(actor, { boundaryType: 'POLYGON', areaId: 1, name: 'North' }),
    { code: 'AREA_NAME_EXISTS', statusCode: 409 }
  );
});

test('duplicate-name lookup scopes host and non-deleted rows and excludes the edited ID', async (t) => {
  let options;
  t.mock.method(Area, 'findOne', async (value) => { options = value; return null; });
  const transaction = {};
  await new AreaRepository().findAreaByName(12, 'North', transaction, 5);
  assert.equal(options.where.hostId, 12);
  assert.equal(options.where.name, 'North');
  assert.equal(options.where.isDeleted, 0);
  assert.equal(options.where.id[Op.ne], 5);
  assert.equal(options.transaction, transaction);
});

test('rolls back a create operation when a polygon insert fails', async () => {
  let calls = 0;
  const repo = repository({
    createPolygon: async () => {
      calls += 1;
      if (calls === 2) throw new Error('injected polygon insert failure');
      return model({ id: calls });
    },
  });
  const service = new AreaService(repo);

  await assert.rejects(() =>
    service.create(actor, {
      boundaryType: 'POLYGON',
      name: 'North',
      polygons: [{ boundary: polygon() }, { boundary: polygon(1) }],
    })
  );
  assert.equal(repo.rollbackObserved, true);
});

test('replaces polygon collections while preserving submitted IDs and soft-deleting omissions', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  const created = await service.create(actor, {
    boundaryType: 'POLYGON',
    name: 'North',
    polygons: [{ boundary: polygon() }, { boundary: polygon(1) }],
  });
  const areaId = created.area.id;
  const existing = created.area.polygons;

  const result = await service.update(actor, {
    boundaryType: 'POLYGON',
    areaId,
    name: 'North East',
    polygons: [
      { id: existing[0].id, sequence: 2, boundary: polygon(2) },
      { sequence: 1, boundary: polygon(3) },
    ],
  });

  assert.equal(result.area.name, 'North East');
  assert.equal(result.area.polygons.length, 2);
  assert.equal(result.area.polygons[0].sequence, 1);
  assert.equal(result.area.polygons[1].id, existing[0].id);
  assert.deepEqual(result.area.polygons.map((item) => item.boundary), [polygon(3), polygon(2)]);
  assert.ok(result.area.polygons.every((item) => !Object.hasOwn(item, 'coordinates')));
  assert.deepEqual(repo.polygons.find((item) => item.id === existing[0].id).coordinates, polygon(2));
  assert.equal(repo.polygons.find((item) => item.id === existing[1].id).isDeleted, 1);
  assert.equal(
    repo.polygons.find((item) => item.id === result.area.polygons[0].id).isDeleted,
    0
  );
});

test('rejects polygon IDs outside the active area collection without applying the update', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  const created = await service.create(actor, {
    boundaryType: 'POLYGON',
    name: 'North',
    polygons: [{ boundary: polygon() }],
  });
  repo.polygons.push(
    model({
      id: 500,
      hostId: actor.hostId + 1,
      areaId: created.area.id,
      sequence: 1,
      coordinates: polygon(),
      isDeleted: 0,
    })
  );

  await assert.rejects(
    () =>
      service.update(actor, {
        boundaryType: 'POLYGON',
        areaId: created.area.id,
        polygons: [{ id: 500, boundary: polygon() }],
      }),
    /polygon IDs do not belong/
  );
  assert.equal(repo.polygons[0].isDeleted, 0);
});

test('tenant-scopes details and rejects non-admin actors', async () => {
  let queriedHostId;
  const repo = repository({
    findArea: async (hostId) => {
      queriedHostId = hostId;
      return null;
    },
  });
  const service = new AreaService(repo);
  await assert.rejects(() => service.details({ ...actor, hostId: 99 }, { areaId: 1 }), /Area not found/);
  assert.equal(queriedHostId, 99);
  await assert.rejects(() => service.list({ ...actor, isAdmin: false }, {}), /Admin access required/);
});

test('returns paginated search results with polygon counts but no polygon coordinates', async () => {
  const area = model({
    id: 3,
    hostId: actor.hostId,
    name: 'North',
    description: null,
    isEnabled: 1,
    createdAt: 100,
  });
  let capturedQuery;
  const repo = repository({
    listAreas: async (hostId, query) => {
      assert.equal(hostId, actor.hostId);
      capturedQuery = query;
      return { rows: [area], count: 5 };
    },
    polygonCounts: async (hostId, areaIds) => {
      assert.equal(hostId, actor.hostId);
      assert.deepEqual(areaIds, [3]);
      return [{ areaId: 3, polygonCount: 2 }];
    },
  });
  const result = await new AreaService(repo, async () => dateTimeSettings).list(actor, {
    page: 2,
    limit: 10,
    filters: { search: ' North ', isEnabled: 1 },
  });

  assert.deepEqual(capturedQuery, { page: 2, limit: 10, search: 'North', isEnabled: 1 });
  assert.equal(result.areas[0].polygonCount, 2);
  assert.equal(Object.hasOwn(result.areas[0], 'polygons'), false);
  assert.deepEqual(result.pagination, { page: 2, limit: 10, total: 5, totalPages: 1 });
});

test('admin area list selects and returns radius boundary fields', async (t) => {
  const query = t.mock.method(Area, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
  await new AreaRepository().listAreas(actor.hostId, { page: 1, limit: 20, search: '' });
  const options = query.mock.calls[0].arguments[0];
  for (const field of ['boundaryType', 'latitude', 'longitude', 'radiusMeters', 'createdByUserId']) {
    assert.ok(options.attributes.includes(field));
  }
  assert.equal(options.attributes.includes('createdBy'), false);
  assert.equal(options.where.hostId, actor.hostId);
  const radiusArea = model({
    id: 2, hostId: actor.hostId, name: 'Radius', boundaryType: 'RADIUS',
    latitude: 28.6, longitude: 77.2, radiusMeters: 100, createdAt: 100,
  });
  const service = new AreaService(repository({
    listAreas: async () => ({ rows: [radiusArea], count: 1 }),
  }), async () => dateTimeSettings);
  const listed = (await service.list(actor, {})).areas[0];
  assert.equal(listed.boundaryType, 'RADIUS');
  assert.equal(listed.latitude, 28.6);
  assert.equal(listed.longitude, 77.2);
  assert.equal(listed.radiusMeters, 100);
  assert.equal(listed.polygonCount, 0);
});

test('list and details format area and polygon audit timestamps using host settings', async () => {
  const area = model({
    id: 3,
    hostId: actor.hostId,
    name: 'North',
    isDeleted: 0,
    createdAt: 1704067200,
    updatedAt: '1704070800',
    deletedAt: null,
  });
  const shape = model({
    id: 4,
    hostId: actor.hostId,
    areaId: 3,
    sequence: 1,
    coordinates: polygon(),
    createdAt: '1704067200',
    updatedAt: null,
  });
  const settingsHosts = [];
  const repo = repository({
    listAreas: async () => ({ rows: [area], count: 1 }),
    polygonCounts: async () => [{ areaId: 3, polygonCount: 1 }],
    findArea: async () => area,
    findPolygons: async () => [shape],
  });
  const service = new AreaService(repo, async (hostId) => {
    settingsHosts.push(hostId);
    return dateTimeSettings;
  });

  const listed = await service.list(actor, {});
  assert.equal(listed.areas[0].createdAt, '01/01/2024 05:30');
  assert.equal(listed.areas[0].updatedAt, '01/01/2024 06:30');
  const details = await service.details(actor, { areaId: 3 });
  assert.equal(details.area.createdAt, '01/01/2024 05:30');
  assert.equal(details.area.updatedAt, '01/01/2024 06:30');
  assert.equal(details.area.deletedAt, null);
  assert.equal(details.area.polygons[0].createdAt, '01/01/2024 05:30');
  assert.equal(details.area.polygons[0].updatedAt, null);
  assert.deepEqual(details.area.polygons[0].boundary, polygon());
  assert.equal(Object.hasOwn(details.area.polygons[0], 'coordinates'), false);
  assert.deepEqual(settingsHosts, [actor.hostId, actor.hostId]);
  assert.equal(area.createdAt, 1704067200);
  assert.equal(shape.createdAt, '1704067200');
});

test('area list validates filters and supports omitted filters and disabled status', async () => {
  const queries = [];
  const service = new AreaService(repository({
    listAreas: async (_hostId, query) => {
      queries.push(query);
      return { rows: [], count: 0 };
    },
  }));
  await service.list(actor, {});
  await service.list(actor, { filters: { isEnabled: 0 } });
  assert.deepEqual(queries, [
    { page: 1, limit: 20, search: '' },
    { page: 1, limit: 20, search: '', isEnabled: 0 },
  ]);
  for (const body of [
    { filters: null },
    { filters: [] },
    { filters: { search: 4 } },
    { filters: { isEnabled: 2 } },
    { search: 'North' },
    { isEnabled: 0 },
  ]) {
    await assert.rejects(() => service.list(actor, body), { statusCode: 400 });
  }
});

test('admin getAllAreas returns all id/name pairs using only the authenticated host', async () => {
  const calls = [];
  const areas = Array.from({ length: 125 }, (_, index) => ({
    id: index + 1, name: `Area ${index + 1}`, hostId: 12, description: 'Private detail',
  }));
  const service = new AreaService(repository({
    getAllAreas: async (hostId) => {
      calls.push(hostId);
      return areas;
    },
  }), async () => { throw new Error('getAllAreas must not request date settings'); });

  const result = await service.getAllAreas(actor, {});
  assert.deepEqual(result, { areas: areas.map(({ id, name }) => ({ id, name })) });
  assert.equal(result.areas.length, 125);
  assert.deepEqual(await service.getAllAreas(actor, { hostId: 999, page: 2, limit: 5 }), result);
  assert.deepEqual(calls, [12, 12]);
  await assert.rejects(() => service.getAllAreas({ ...actor, isAdmin: false }, {}), { statusCode: 403 });
  await assert.rejects(() => service.getAllAreas({ ...actor, hostId: 0 }, {}), { statusCode: 400 });
  await assert.rejects(() => service.getAllAreas(actor, null), { statusCode: 400 });
  const emptyService = new AreaService(repository({ getAllAreas: async () => [] }));
  assert.deepEqual(await emptyService.getAllAreas(actor, {}), { areas: [] });
});

test('admin getAllAreas queries active non-deleted host areas by name ascending without pagination', async (t) => {
  const findAll = t.mock.method(Area, 'findAll', async () => []);
  await new AreaRepository().getAllAreas(12);
  assert.deepEqual(findAll.mock.calls[0].arguments[0], {
    attributes: ['id', 'name'],
    where: { hostId: 12, isEnabled: 1, isDeleted: 0 },
    order: [['name', 'ASC'], ['id', 'ASC']],
    raw: true,
  });
});

test('admin getAllAreas forwards the authenticated actor and returns the expected response', async (t) => {
  const route = areaRoutes.stack.find((layer) => layer.route.path === '/getAllAreas').route;
  const result = { areas: [{ id: 12, name: 'Artha SEZ Greater Noida West' }] };
  const getAllAreas = t.mock.method(areaService.default, 'getAllAreas', async () => result);
  const handler = route.stack[0].handle;
  let response;
  await handler(
    { user: { id: 7, hostId: 12, isAdminUser: 1 }, body: {} },
    { status(code) { assert.equal(code, 200); return this; }, json(value) { response = value; } },
    (error) => { throw error; }
  );
  assert.deepEqual(getAllAreas.mock.calls[0].arguments, [actor, {}]);
  assert.deepEqual(response, { success: true, message: 'Area request completed successfully', data: result });
  let error;
  await handler({ body: {} }, {}, (value) => { error = value; });
  assert.equal(error.statusCode, 401);
  await handler(
    { user: { id: 7, hostId: 12, isAdminUser: 1 }, body: [] },
    {},
    (value) => { error = value; }
  );
  assert.equal(error.statusCode, 400);
  assert.equal(getAllAreas.mock.callCount(), 1);
  const failure = new Error('Area query failed');
  getAllAreas.mock.mockImplementation(async () => { throw failure; });
  await handler(
    { user: { id: 7, hostId: 12, isAdminUser: 1 }, body: {} },
    {},
    (value) => { error = value; }
  );
  assert.equal(error, failure);
});

test('app area list returns boundary-specific fields for the authenticated host without granting admin access', async () => {
  const calls = [];
  const areas = Array.from({ length: 125 }, (_, index) => ({
    id: index + 1, hostId: 12, name: `Area ${index + 1}`, description: 'Private detail',
    boundaryType: index < 2 ? 'POLYGON' : 'RADIUS',
    latitude: 28.5, longitude: 77.2, radiusMeters: 300,
  }));
  const service = new AreaService(repository({
    listAppAreas: async (hostId) => {
      calls.push(hostId);
      return areas;
    },
    listAppPolygons: async (hostId, areaIds) => {
      calls.push([hostId, areaIds]);
      return [
        { id: 8, areaId: 1, sequence: 1, coordinates: polygon() },
        { id: 9, areaId: 1, sequence: 2, coordinates: polygon(1) },
      ];
    },
  }), async () => { throw new Error('App list must not request date settings'); });
  const body = { hostId: 999, page: 2, limit: 5, filters: { search: 'North', isEnabled: 0 } };
  const employee = { ...actor, isAdmin: false };
  const appResult = await service.appList(employee, body);
  assert.equal(appResult.areas.length, 125);
  assert.deepEqual(appResult.areas[0], {
    id: 1, hostId: 12, name: 'Area 1', boundaryType: 'POLYGON',
    polygons: [
      { id: 8, sequence: 1, boundary: polygon() },
      { id: 9, sequence: 2, boundary: polygon(1) },
    ],
  });
  assert.deepEqual(appResult.areas[1], {
    id: 2, hostId: 12, name: 'Area 2', boundaryType: 'POLYGON', polygons: [],
  });
  assert.deepEqual(appResult.areas[2], {
    id: 3, hostId: 12, name: 'Area 3', boundaryType: 'RADIUS',
    latitude: 28.5, longitude: 77.2, radiusMeters: 300,
  });
  assert.deepEqual(Object.keys(appResult), ['areas']);
  assert.deepEqual(calls, [12, [12, [1, 2]]]);
  await assert.rejects(() => service.list(employee, body), { statusCode: 403 });
  await assert.rejects(() => service.create(employee, {}), { statusCode: 403 });
  await assert.rejects(() => service.appList({ ...employee, hostId: 0 }, body), { statusCode: 400 });
  await assert.rejects(() => service.appList(employee, null), { statusCode: 400 });
});

test('app area list skips polygon lookup when no polygon areas exist', async () => {
  const service = new AreaService(repository({
    listAppAreas: async () => [{
      id: 1, hostId: 12, name: 'Radius', boundaryType: 'RADIUS',
      latitude: 0, longitude: 0, radiusMeters: 10,
    }],
    listAppPolygons: async () => { throw new Error('Unexpected polygon query'); },
  }));
  assert.deepEqual(await service.appList(actor, {}), {
    areas: [{
      id: 1, hostId: 12, name: 'Radius', boundaryType: 'RADIUS',
      latitude: 0, longitude: 0, radiusMeters: 10,
    }],
  });
});

test('app area query selects only enabled non-deleted areas for the host without pagination', async (t) => {
  const findAll = t.mock.method(Area, 'findAll', async () => []);
  await new AreaRepository().listAppAreas(12);
  assert.deepEqual(findAll.mock.calls[0].arguments[0], {
    attributes: ['id', 'hostId', 'name', 'boundaryType', 'latitude', 'longitude', 'radiusMeters'],
    where: { hostId: 12, isEnabled: 1, isDeleted: 0 },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    raw: true,
  });
});

test('app polygon query selects active polygons for the host and requested areas in order', async (t) => {
  const findAll = t.mock.method(AreaPolygon, 'findAll', async () => []);
  await new AreaRepository().listAppPolygons(12, [1, 2]);
  assert.deepEqual(findAll.mock.calls[0].arguments[0], {
    attributes: ['id', 'areaId', 'sequence', 'coordinates'],
    where: { hostId: 12, areaId: { [Op.in]: [1, 2] }, isDeleted: 0 },
    order: [['sequence', 'ASC'], ['id', 'ASC']],
  });
});

test('app area list is routed after authentication and forwards the authenticated actor', async (t) => {
  assert.deepEqual(appAreaRoutes.stack.map((layer) => layer.route.path), ['/list']);
  const route = appAreaRoutes.stack[0].route;
  assert.deepEqual(Object.keys(route.methods), ['post']);
  const authIndex = appRoutes.stack.findIndex((layer) => layer.handle === authMiddleware);
  const routeIndex = appRoutes.stack.findIndex((layer) => layer.handle === appAreaRoutes);
  assert.ok(authIndex >= 0 && routeIndex > authIndex);
  assert.ok(appRoutes.stack[routeIndex].match('/areas/list'));

  const result = { areas: [] };
  const list = t.mock.method(areaService.default, 'appList', async () => result);
  const handler = route.stack[0].handle;
  const body = { hostId: 999, filters: { search: 'North' } };
  let response;
  await handler(
    { user: { id: 7, hostId: 12, isAdminUser: 0 }, body },
    { status(code) { assert.equal(code, 200); return this; }, json(value) { response = value; } },
    (error) => { throw error; }
  );
  assert.deepEqual(list.mock.calls[0].arguments, [{ id: 7, hostId: 12, isAdmin: false }, body]);
  assert.deepEqual(response, { success: true, message: 'Area request completed successfully', data: result });
  let error;
  await handler({ body: {} }, {}, (value) => { error = value; });
  assert.equal(error.statusCode, 401);
  assert.equal(list.mock.callCount(), 1);
});

test('changes status and soft-deletes areas and their polygons', async () => {
  const repo = repository();
  const service = new AreaService(repo);
  const created = await service.create(actor, {
    boundaryType: 'POLYGON',
    name: 'North',
    polygons: [{ boundary: polygon() }],
  });

  const areaId = created.area.id;

  const status = await service.changeStatus(actor, { areaId, isEnabled: 0 });
  assert.equal(status.area.isEnabled, 0);
  const deleted = await service.delete(actor, { areaId });
  assert.deepEqual(deleted, { areaId, isDeleted: true });
  assert.equal(repo.areas[0].isDeleted, 1);
  assert.equal(repo.polygons[0].isDeleted, 1);
  assert.ok(repo.polygons[0].deletedAt > 0);
});

test('radius migration defaults existing areas to polygon and refuses lossy rollback', async () => {
  const columns = {};
  const added = [];
  const qi = {
    describeTable: async () => columns,
    addColumn: async (_table, name, definition) => { columns[name] = definition; added.push(name); },
    removeColumn: async (_table, name) => { delete columns[name]; },
    sequelize: { query: async () => [[{ id: 1 }]] },
  };
  await radiusMigration.up(qi, require('sequelize'));
  assert.deepEqual(added, ['boundaryType', 'latitude', 'longitude', 'radiusMeters']);
  assert.equal(columns.boundaryType.defaultValue, 'POLYGON');
  await radiusMigration.up(qi, require('sequelize'));
  assert.equal(added.length, 4);
  await assert.rejects(() => radiusMigration.down(qi), /radius data exists/);
  assert.equal(Object.keys(columns).length, 4);
  qi.sequelize.query = async () => [[]];
  await radiusMigration.down(qi);
  assert.deepEqual(columns, {});
});

test('registers only POST management routes under the authenticated admin router', () => {
  assert.deepEqual(
    areaRoutes.stack.map((layer) => layer.route.path),
    ['/create', '/update', '/list', '/getAllAreas', '/details', '/changeStatus', '/delete']
  );
  for (const layer of areaRoutes.stack) {
    assert.deepEqual(Object.keys(layer.route.methods), ['post']);
  }
  assert.ok(adminRoutes.stack.some((layer) => layer.handle === areaRoutes));
});

test('migration defines tenant-scoped area and polygon tables, indexes, and foreign keys', async () => {
  const tables = new Map();
  const indexes = new Map();
  const constraints = [];
  const queryInterface = {
    showAllTables: async () => ['wd_hosts', 'wd_users'],
    createTable: async (name, columns) => tables.set(name, columns),
    showIndex: async (name) => indexes.get(name) ?? [],
    addIndex: async (name, fields, options) => {
      const current = indexes.get(name) ?? [];
      current.push({ name: options.name, fields, unique: options.unique });
      indexes.set(name, current);
    },
    addConstraint: async (name, options) => constraints.push({ table: name, ...options }),
    sequelize: { query: async () => [[], {}] },
  };
  const sequelizeTypes = {
    BIGINT: 'BIGINT',
    TINYINT: 'TINYINT',
    INTEGER: 'INTEGER',
    JSON: 'JSON',
    STRING: (length) => `VARCHAR(${length})`,
  };

  await areaMigration.up(queryInterface, sequelizeTypes);

  assert.equal(tables.get('wd_areas').name.type, 'VARCHAR(150)');
  assert.equal(tables.get('wd_areas').description.type, 'VARCHAR(500)');
  assert.equal(tables.get('wd_area_polygons').coordinates.type, 'JSON');
  assert.equal(tables.get('wd_area_polygons').sequence.type, 'INTEGER');
  assert.equal(tables.get('wd_area_polygons').isDeleted.defaultValue, 0);
  assert.ok(indexes.get('wd_areas').some((index) => index.name === 'idx_areas_host_status'));
  assert.ok(indexes.get('wd_area_polygons').some((index) => index.name === 'idx_area_polygons_host_area_active'));
  assert.ok(
    constraints.some(
      (constraint) =>
        constraint.table === 'wd_area_polygons' &&
        constraint.name === 'fk_area_polygons_area' &&
        constraint.fields.join(',') === 'hostId,areaId'
    )
  );
});

test('unique-name migration refuses existing duplicates and adds an active-name index', async () => {
  let duplicates = [{ hostId: 12 }];
  const queries = [];
  const indexes = [];
  const queryInterface = {
    sequelize: { query: async (sql) => { queries.push(sql); return [duplicates]; } },
    describeTable: async () => ({}),
    showIndex: async () => indexes,
    addIndex: async (table, fields, options) => indexes.push({ table, fields, ...options }),
  };
  await assert.rejects(() => uniqueNameMigration.up(queryInterface), /Duplicate active area names/);
  assert.equal(indexes.length, 0);
  duplicates = [];
  await uniqueNameMigration.up(queryInterface);
  assert.ok(queries.some((sql) => sql.includes('GENERATED ALWAYS AS')));
  assert.deepEqual(indexes, [{
    table: 'wd_areas',
    fields: ['hostId', 'activeName'],
    name: 'uq_areas_host_active_name',
    unique: true,
  }]);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_beat_plan_customers_unit_test';

const {
  pointInPolygon,
  haversineDistance,
  distanceToPolygonKm,
  validCoordinate,
} = require('../../src/modules/staff/services/applicable-beat-plan-geo');
const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
const { BeatPlanRepository } = require('../../src/modules/staff/repositories/beat-plan.repository');
const { sequelize } = require('../../src/models');
const { buildTenantCacheKey } = require('../../src/shared/cache');
const { logger } = require('../../src/config/database');

const squarePolygon = {
  type: 'Polygon',
  coordinates: [[
    [77.1, 28.5],
    [77.3, 28.5],
    [77.3, 28.7],
    [77.1, 28.7],
    [77.1, 28.5],
  ]],
};

test('point-in-polygon uses GeoJSON longitude then latitude', () => {
  assert.equal(pointInPolygon(28.6, 77.2, squarePolygon), true);
  assert.equal(pointInPolygon(28.9, 77.2, squarePolygon), false);
  assert.equal(pointInPolygon(28.6, 77.2, {
    type: 'Polygon',
    coordinates: [],
  }), false);
});

test('coordinate validation rejects missing and out-of-range coordinates', () => {
  assert.equal(validCoordinate(28.6, 77.2), true);
  assert.equal(validCoordinate(NaN, 77.2), false);
  assert.equal(validCoordinate(91, 77.2), false);
  assert.equal(validCoordinate(28.6, 181), false);
});

test('Haversine distance is finite and symmetric', () => {
  const first = { latitude: 28.6139, longitude: 77.2090 };
  const second = { latitude: 28.6200, longitude: 77.2150 };
  const distanceForward = haversineDistance(first, second);
  const distanceReverse = haversineDistance(second, first);
  assert.ok(Number.isFinite(distanceForward));
  assert.ok(distanceForward > 0);
  assert.ok(Math.abs(distanceForward - distanceReverse) < 0.000001);
});

test('customers without coordinates are ordered by distance to their area polygons', () => {
  const service = new BeatPlanService({});
  const origin = { latitude: 28.6, longitude: 77.2 };
  const nearPolygon = {
    type: 'Polygon',
    coordinates: [[[77.19, 28.59], [77.21, 28.59], [77.21, 28.61], [77.19, 28.61], [77.19, 28.59]]],
  };
  const farPolygon = {
    type: 'Polygon',
    coordinates: [[[77.5, 28.5], [77.52, 28.5], [77.52, 28.52], [77.5, 28.52], [77.5, 28.5]]],
  };
  assert.equal(distanceToPolygonKm(origin.latitude, origin.longitude, nearPolygon), 0);

  const ordered = service.orderApplicableCustomers([
    { id: 1, customerName: 'Far area', areaId: 10, latitude: null, longitude: null },
    { id: 2, customerName: 'Near area', areaId: 20, latitude: null, longitude: null },
  ], origin, new Map([
    [10, [farPolygon]],
    [20, [nearPolygon]],
  ]));
  assert.deepEqual(ordered.map((customer) => customer.id), [2, 1]);
});

test('customers without coordinates are ordered by distance to radius boundaries', () => {
  const service = new BeatPlanService({});
  const origin = { latitude: 28.6, longitude: 77.2 };
  const ordered = service.orderApplicableCustomers([
    { id: 1, areaId: 10, latitude: null, longitude: null },
    { id: 2, areaId: 20, latitude: null, longitude: null },
  ], origin, new Map(), new Map([
    [10, { latitude: 28.8, longitude: 77.2, radiusMeters: 100 }],
    [20, { latitude: 28.61, longitude: 77.2, radiusMeters: 2000 }],
  ]));
  assert.deepEqual(ordered.map((customer) => customer.id), [2, 1]);
});

test('area beat plans match unassigned customers inside radius, including the boundary', async (t) => {
  const previousDebug = process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
  t.after(() => {
    if (previousDebug === undefined) delete process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
    else process.env.BEAT_PLAN_CUSTOMERS_DEBUG = previousDebug;
  });
  delete process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
  const log = t.mock.method(logger, 'info', () => {});
  const center = { latitude: 28.6, longitude: 77.2 };
  const boundary = { latitude: 28.61, longitude: 77.2 };
  const radiusMeters = haversineDistance(center, boundary) * 1000;
  const service = new BeatPlanService({
    applicablePlans: async () => [{
      beatPlanId: 5, beatPlanName: 'Radius', assignedUserId: 42, selectionType: 'AREA',
      timeZone: 'Asia/Kolkata', scheduleId: 50, recurrenceType: 'WEEKLY', dayOfWeek: 4,
      intervalDays: null, startDate: moment.tz('2026-12-01', 'Asia/Kolkata').unix(),
      endDate: null, scheduledTime: null,
    }],
    scheduleRevisions: async () => [],
    scheduleCustomerMemberships: async () => [],
    scheduleAreaMemberships: async () => [{ scheduleId: 50, areaId: 20, areaName: 'Radius' }],
    eligibleCustomers: async (hostId, userId, customerIds, areaIds) => {
      assert.deepEqual([hostId, userId, customerIds, areaIds], [7, 42, [], [20]]);
      return [
        { id: 1, customerName: 'Inside', areaId: null, ...center },
        { id: 2, customerName: 'Boundary', areaId: null, ...boundary },
        { id: 3, customerName: 'Outside', areaId: null, latitude: '28.7', longitude: '77.2' },
        { id: 4, customerName: 'Assigned', areaId: 20, latitude: null, longitude: null },
        { id: 5, customerName: 'Other area', areaId: 99, ...center },
        { id: 6, customerName: 'Invalid coordinates', areaId: null, latitude: null, longitude: null },
      ];
    },
    scheduleAreasWithPolygons: async () => [],
    scheduleRadiusAreas: async (hostId, ids) => {
      assert.equal(hostId, 7);
      assert.deepEqual(ids, [20]);
      return [{ id: 20, ...center, radiusMeters }];
    },
    latestOrders: async () => [],
    latestVisits: async () => [],
    userTimeZone: async () => null,
    customerVisitsForStatus: async () => [],
    latestVisitFeedbacks: async () => [],
  }, async () => ({
    timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm',
    dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }), undefined, undefined, { get: async () => null, set: async () => true });
  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', ...center },
  );
  assert.deepEqual(result.beatPlans[0].customers.map((customer) => customer.customerId), [1, 2, 4]);
  assert.equal(log.mock.callCount(), 0);
  process.env.BEAT_PLAN_CUSTOMERS_DEBUG = 'true';
  const debugResult = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', ...center },
  );
  assert.deepEqual(debugResult, result);
  const events = log.mock.calls.map((call) => call.arguments[1]);
  const candidates = events.find((event) => event.event === 'candidates_loaded');
  assert.equal(candidates.eligibleCustomerCount, 6);
  const decisions = events.filter((event) => event.event === 'customer_decision');
  assert.deepEqual(decisions.map(({ customerId, reason }) => [customerId, reason]), [
    [1, 'inside_area_boundary'],
    [2, 'inside_area_boundary'],
    [3, 'outside_area_boundaries'],
    [4, 'assigned_area_matches'],
    [5, 'assigned_area_not_selected'],
    [6, 'missing_or_invalid_coordinates'],
  ]);
  assert.equal(events.find((event) => event.event === 'schedule_customers_resolved').customerCount, 3);
  assert.equal(events.find((event) => event.event === 'customers_resolved').uniqueCustomerCount, 3);
  const area = events.find((event) => event.event === 'schedule_area');
  assert.deepEqual({ areaId: area.areaId, areaName: area.areaName, boundaryTypes: area.boundaryTypes, radiusMeters: area.radiusMeters }, {
    areaId: 20, areaName: 'Radius', boundaryTypes: ['RADIUS'], radiusMeters,
  });
  const radiusChecks = events.filter((event) => event.event === 'area_boundary_check');
  assert.deepEqual(radiusChecks.map(({ customerId, boundaryType, matched }) => [customerId, boundaryType, matched]), [
    [1, 'RADIUS', true], [2, 'RADIUS', true], [3, 'RADIUS', false],
  ]);
  assert.equal(radiusChecks[1].distanceMeters, radiusMeters);
  assert.equal(radiusChecks[2].distanceMeters, haversineDistance(center, { latitude: 28.7, longitude: 77.2 }) * 1000);
  assert.ok(Math.abs(radiusChecks[2].distanceMeters - 11119.49) < 0.02);
  assert.deepEqual({
    customerLatitude: radiusChecks[2].customerLatitude,
    customerLongitude: radiusChecks[2].customerLongitude,
    areaLatitude: radiusChecks[2].areaLatitude,
    areaLongitude: radiusChecks[2].areaLongitude,
  }, {
    customerLatitude: 28.7, customerLongitude: 77.2, areaLatitude: 28.6, areaLongitude: 77.2,
  });
  assert.equal(area.areaLatitude, 28.6);
  assert.equal(area.areaLongitude, 77.2);
  assert.ok(radiusChecks[2].distanceMeters > radiusChecks[2].radiusMeters);
  assert.equal(decisions.find((event) => event.customerId === 5).boundaryChecked, false);
  assert.equal(JSON.stringify(events).includes('customerName'), false);
});

test('debug logs polygon comparisons and areas without valid boundaries', async (t) => {
  const previousDebug = process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
  t.after(() => {
    if (previousDebug === undefined) delete process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
    else process.env.BEAT_PLAN_CUSTOMERS_DEBUG = previousDebug;
  });
  const log = t.mock.method(logger, 'info', () => {});
  const service = new BeatPlanService({
    applicablePlans: async () => [{
      beatPlanId: 5, beatPlanName: 'Polygon', assignedUserId: 42, selectionType: 'AREA',
      timeZone: 'Asia/Kolkata', scheduleId: 50, recurrenceType: 'WEEKLY', dayOfWeek: 4,
      intervalDays: null, startDate: moment.tz('2026-12-01', 'Asia/Kolkata').unix(),
      endDate: null, scheduledTime: null,
    }],
    scheduleRevisions: async () => [],
    scheduleCustomerMemberships: async () => [],
    scheduleAreaMemberships: async () => [
      { scheduleId: 50, areaId: 21, areaName: 'No boundary' },
      { scheduleId: 50, areaId: 20, areaName: 'Square' },
    ],
    eligibleCustomers: async () => [
      { id: 1, customerName: 'Inside', areaId: null, latitude: 28.6, longitude: 77.2 },
      { id: 2, customerName: 'Outside', areaId: null, latitude: 28.9, longitude: 77.2 },
    ],
    scheduleAreasWithPolygons: async () => [{ id: 200, areaId: 20, coordinates: squarePolygon, sequence: 1 }],
    scheduleRadiusAreas: async () => [],
    latestOrders: async () => [],
    latestVisits: async () => [],
    userTimeZone: async () => null,
    customerVisitsForStatus: async () => [],
    latestVisitFeedbacks: async () => [],
  }, async () => ({
    timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm',
    dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }), undefined, undefined, { get: async () => null, set: async () => true });
  const actor = { id: 42, hostId: 7, scope: 'app', isAdmin: false };
  const request = { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2 };
  delete process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
  const result = await service.applicableCustomers(actor, request);
  assert.equal(log.mock.callCount(), 0);
  process.env.BEAT_PLAN_CUSTOMERS_DEBUG = 'true';
  assert.deepEqual(await service.applicableCustomers(actor, request), result);
  assert.deepEqual(result.beatPlans[0].customers.map((customer) => customer.customerId), [1]);
  const events = log.mock.calls.map((call) => call.arguments[1]);
  const area = events.find((event) => event.event === 'schedule_area' && event.areaId === 20);
  assert.deepEqual(area.boundaryTypes, ['POLYGON']);
  assert.deepEqual(area.polygonIds, [200]);
  const checks = events.filter((event) => event.event === 'area_boundary_check');
  assert.deepEqual(checks.map(({ customerId, areaId, boundaryType, matched }) =>
    [customerId, areaId, boundaryType, matched]), [
    [1, 21, 'NONE', false], [1, 20, 'POLYGON', true],
    [2, 21, 'NONE', false], [2, 20, 'POLYGON', false],
  ]);
  assert.equal(checks[0].reason, 'no_valid_boundary');
  assert.equal(checks[1].polygonId, 200);
  assert.equal(checks[1].approximateDistanceToBoundaryMeters, 0);
  assert.equal(checks[3].areaName, 'Square');
  assert.equal(checks[3].customerLatitude, 28.9);
  assert.equal(checks[3].customerLongitude, 77.2);
  assert.equal(checks[3].approximateDistanceToBoundaryMeters, distanceToPolygonKm(28.9, 77.2, squarePolygon) * 1000);
  assert.ok(checks[3].approximateDistanceToBoundaryMeters > 0);
});

test('debug logs identify customer memberships excluded by the eligibility query', async (t) => {
  const previousDebug = process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
  t.after(() => {
    if (previousDebug === undefined) delete process.env.BEAT_PLAN_CUSTOMERS_DEBUG;
    else process.env.BEAT_PLAN_CUSTOMERS_DEBUG = previousDebug;
  });
  process.env.BEAT_PLAN_CUSTOMERS_DEBUG = 'true';
  const log = t.mock.method(logger, 'info', () => {});
  const service = new BeatPlanService({
    applicablePlans: async () => [{
      beatPlanId: 5, beatPlanName: 'Route', assignedUserId: 42, selectionType: 'CUSTOMER',
      timeZone: 'Asia/Kolkata', scheduleId: 50, recurrenceType: 'WEEKLY', dayOfWeek: 4,
      intervalDays: null, startDate: moment.tz('2026-12-01', 'Asia/Kolkata').unix(),
      endDate: null, scheduledTime: null,
    }],
    scheduleRevisions: async () => [],
    scheduleCustomerMemberships: async () => [{ scheduleId: 50, customerId: 101 }, { scheduleId: 50, customerId: 102 }],
    scheduleAreaMemberships: async () => [],
    eligibleCustomers: async (hostId, userId, customerIds, areaIds) => {
      assert.deepEqual([hostId, userId, customerIds, areaIds], [7, 42, [101, 102], []]);
      return [{ id: 101, customerName: 'Selected', areaId: null, latitude: null, longitude: null }];
    },
    scheduleAreasWithPolygons: async () => [],
    latestOrders: async () => [],
    latestVisits: async () => [],
    userTimeZone: async () => null,
    customerVisitsForStatus: async () => [],
    latestVisitFeedbacks: async () => [],
  }, async () => ({
    timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm',
    dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }), undefined, undefined, { get: async () => null, set: async () => true });
  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2 },
  );
  assert.deepEqual(result.beatPlans[0].customers.map((customer) => customer.customerId), [101]);
  const decisions = log.mock.calls.map((call) => call.arguments[1])
    .filter((event) => event.event === 'customer_decision');
  assert.deepEqual(decisions.map(({ customerId, reason }) => [customerId, reason]), [
    [101, 'customer_membership'], [102, 'excluded_by_eligibility_query'],
  ]);
});

test('radius area query is scoped to active areas and the authenticated host', async (t) => {
  const query = t.mock.method(sequelize, 'query', async () => []);
  await new BeatPlanRepository().scheduleRadiusAreas(7, [20]);
  const [sql, options] = query.mock.calls[0].arguments;
  assert.match(sql, /hostId = :hostId/);
  assert.match(sql, /isEnabled = 1 AND isDeleted = 0 AND boundaryType = 'RADIUS'/);
  assert.deepEqual(options.replacements, { hostId: 7, areaIds: [20] });
  await new BeatPlanRepository().scheduleRadiusAreas(7, []);
  assert.equal(query.mock.callCount(), 1);
});

test('nearest-neighbour ordering uses supplied location and appends invalid coordinates', () => {
  const service = new BeatPlanService(
    {},
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
  );
  const customers = [
    { id: 10, customerName: 'Far', areaId: null, latitude: 28.75, longitude: 77.25 },
    { id: 20, customerName: 'Near', areaId: null, latitude: 28.61, longitude: 77.21 },
    { id: 30, customerName: 'Invalid', areaId: null, latitude: null, longitude: null },
  ];
  const ordered = service.orderApplicableCustomers(customers, {
    latitude: 28.6139,
    longitude: 77.2090,
    locationTime: 1796800000,
  });
  assert.deepEqual(ordered.map((customer) => customer.id), [20, 10, 30]);
});

test('cache key separates host employee and report date', () => {
  const first = buildTenantCacheKey({
    version: 'v1',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 42,
    date: '2026-12-10',
  });
  const second = buildTenantCacheKey({
    version: 'v1',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 43,
    date: '2026-12-10',
  });
  const third = buildTenantCacheKey({
    version: 'v1',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 42,
    date: '2026-12-11',
  });
  const differentStartingLocation = buildTenantCacheKey({
    version: 'v1',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 42,
    date: '2026-12-10',
    identifier: 'lat-28.6-lng-77.2',
  });
  const anotherStartingLocation = buildTenantCacheKey({
    version: 'v1',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 42,
    date: '2026-12-10',
    identifier: 'lat-28.7-lng-77.3',
  });
  assert.notEqual(first, second);
  assert.notEqual(first, third);
  assert.notEqual(differentStartingLocation, anotherStartingLocation);
  assert.match(first, /beat-plan-customers:7:/);
  assert.match(first, /user-42/);
  assert.match(first, /date-2026-12-10/);
});

test('applicableCustomers rejects invalid reportDate strictly', async () => {
  const service = new BeatPlanService(
    {
      applicablePlans: async () => [],
      applicablePlanTimeZones: async () => [],
    },
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
    undefined,
    undefined,
    { get: async () => null, set: async () => true },
  );
  await assert.rejects(
    service.applicableCustomers(
      { id: 42, hostId: 7, scope: 'app', isAdmin: false },
      { reportDate: '2026-02-30', latitude: 28.6, longitude: 77.2 },
    ),
    /Invalid reportDate/,
  );
});

test('force skips cache reads and returns cache false after fresh calculation', async () => {
  let cacheGetCalls = 0;
  const service = new BeatPlanService(
    {
      applicablePlans: async () => [],
      applicablePlanTimeZones: async () => [],
    },
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
    undefined,
    undefined,
    {
      get: async () => {
        cacheGetCalls += 1;
        return { reportDate: '2026-12-10', beatPlans: [{ stale: true }] };
      },
      set: async () => true,
    },
  );
  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2, force: true },
  );
  assert.equal(cacheGetCalls, 0);
  assert.equal(result.cache, false);
  assert.deepEqual(result.beatPlans, []);
});

test('cache hit returns cache true', async () => {
  const service = new BeatPlanService(
    {},
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
    undefined,
    undefined,
    {
      get: async () => ({ reportDate: '2026-12-10', beatPlans: [], cache: false }),
      set: async () => true,
    },
  );
  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2, force: false },
  );
  assert.equal(result.cache, true);
});

test('cached results without the areas array are not reused', async () => {
  const previousKey = buildTenantCacheKey({
    version: 'v10',
    module: 'staff',
    resource: 'beat-plan-customers',
    hostId: 7,
    userId: 42,
    date: '2026-12-10',
    identifier: 'lat-28.6-lng-77.2',
  });
  let writtenKey;
  const service = new BeatPlanService(
    { applicablePlans: async () => [] },
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
    undefined,
    undefined,
    {
      get: async (key) => key === previousKey
        ? { reportDate: '2026-12-10', beatPlans: [{ stale: true }] }
        : null,
      set: async (key) => { writtenKey = key; return true; },
    },
  );
  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2 },
  );
  assert.deepEqual(result.beatPlans, []);
  assert.equal(result.cache, false);
  assert.ok(writtenKey);
  assert.notEqual(writtenKey, previousKey);
});

test('applicable customers returns recurrence details from effective revisions and fallback schedules', async () => {
  const zone = 'Asia/Kolkata';
  const day = (value) => moment.tz(value, 'YYYY-MM-DD', true, zone).startOf('day').unix();
  const schedule = (scheduleId, recurrenceType, dayOfWeek, intervalDays) => ({
    beatPlanId: scheduleId, beatPlanName: 'Route', assignedUserId: 42, selectionType: 'CUSTOMER',
    timeZone: zone, scheduleId, recurrenceType, dayOfWeek, intervalDays,
    startDate: day('2026-12-01'), endDate: null, scheduledTime: null,
  });
  const stored = new Map();
  const keys = [];
  const service = new BeatPlanService({
    applicablePlans: async () => [
      schedule(50, 'INTERVAL', null, 5),
      schedule(51, 'INTERVAL', null, '3'),
      schedule(52, 'INTERVAL', null, 5),
      schedule(53, 'WEEKLY', '4', null),
      ...Array.from({ length: 7 }, (_, index) => schedule(60 + index, 'WEEKLY', index + 1, null)),
      ...[70, 71, 72].map((id) => ({ ...schedule(id, 'WEEKLY', 4, null), selectionType: 'AREA' })),
    ],
    scheduleRevisions: async () => [
      { id: 1, scheduleId: 50, effectiveDate: day('2026-12-01'), recurrenceType: 'INTERVAL', intervalDays: 3 },
      { id: 2, scheduleId: 50, effectiveDate: day('2026-12-11'), recurrenceType: 'INTERVAL', intervalDays: 5 },
      { id: 3, scheduleId: 52, effectiveDate: day('2026-12-01'), recurrenceType: 'WEEKLY', dayOfWeek: 4 },
    ],
    scheduleCustomerMemberships: async () => [],
    scheduleAreaMemberships: async (hostId, scheduleIds) => {
      assert.equal(hostId, 7);
      assert.deepEqual(scheduleIds, [70, 71, 72]);
      return [
        { scheduleId: 70, areaId: '3', areaName: 'North' },
        { scheduleId: 70, areaId: 4, areaName: 'South' },
        { scheduleId: 71, areaId: 4, areaName: 'South' },
      ];
    },
    eligibleCustomers: async () => [],
    scheduleAreasWithPolygons: async () => [],
    scheduleRadiusAreas: async () => [],
    latestOrders: async () => [],
    latestVisits: async () => [],
    userTimeZone: async () => null,
    customerVisitsForStatus: async () => [],
    latestVisitFeedbacks: async () => [],
  }, async () => ({
    timeZone: zone, dateTimeFormat: 'YYYY-MM-DD HH:mm',
    dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }), undefined, undefined, {
    get: async (key) => { keys.push(key); return stored.get(key) ?? null; },
    set: async (key, value) => { stored.set(key, value); return true; },
  });

  const actor = { id: 42, hostId: 7, scope: 'app', isAdmin: false };
  const request = { reportDate: '2026-12-10', latitude: 28.6, longitude: 77.2 };
  const fresh = await service.applicableCustomers(actor, request);
  assert.deepEqual(fresh.beatPlans.filter(({ scheduleId }) => scheduleId < 60).map(({ scheduleId, frequency, intervalDays }) =>
    ({ scheduleId, frequency, intervalDays })), [
    { scheduleId: 50, frequency: 'INTERVAL', intervalDays: 3 },
    { scheduleId: 51, frequency: 'INTERVAL', intervalDays: 3 },
    { scheduleId: 52, frequency: 'WEEKLY', intervalDays: undefined },
    { scheduleId: 53, frequency: 'WEEKLY', intervalDays: undefined },
  ]);
  assert.equal('intervalDays' in fresh.beatPlans[2], false);
  assert.equal(fresh.beatPlans[2].dayOfWeek, 4);
  assert.equal(fresh.beatPlans[2].dayName, 'Thursday');
  assert.equal(fresh.beatPlans[3].dayOfWeek, 4);
  assert.equal(fresh.beatPlans[3].dayName, 'Thursday');
  assert.equal('dayOfWeek' in fresh.beatPlans[0], false);
  assert.equal('dayName' in fresh.beatPlans[0], false);
  assert.equal(fresh.beatPlans[0].areaName, '');
  assert.deepEqual(fresh.beatPlans[0].areas, []);
  assert.equal('areaNames' in fresh.beatPlans[0], false);
  assert.deepEqual(fresh.beatPlans.filter(({ scheduleId }) => scheduleId >= 70)
    .map(({ scheduleId, areaName }) => ({ scheduleId, areaName })), [
    { scheduleId: 70, areaName: 'North, South' },
    { scheduleId: 71, areaName: 'South' },
    { scheduleId: 72, areaName: '' },
  ]);
  assert.deepEqual(fresh.beatPlans.filter(({ scheduleId }) => scheduleId >= 70)
    .map(({ scheduleId, areas }) => ({ scheduleId, areas })), [
    { scheduleId: 70, areas: [{ areaId: 3, areaName: 'North' }, { areaId: 4, areaName: 'South' }] },
    { scheduleId: 71, areas: [{ areaId: 4, areaName: 'South' }] },
    { scheduleId: 72, areas: [] },
  ]);
  assert.match(keys[0], /v11/);
  const cached = await service.applicableCustomers(actor, request);
  assert.equal(cached.cache, true);
  assert.deepEqual(cached.beatPlans, fresh.beatPlans);
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  for (let index = 0; index < names.length; index += 1) {
    const reportDate = moment.utc('2026-12-07').add(index, 'days').format('YYYY-MM-DD');
    const result = await service.applicableCustomers(actor, { ...request, reportDate });
    const plan = result.beatPlans.find(({ scheduleId }) => scheduleId === 60 + index);
    assert.equal(plan.dayOfWeek, index + 1);
    assert.equal(plan.dayName, names[index]);
  }
});

test('schedule area memberships include active tenant-scoped area names', async (t) => {
  const query = t.mock.method(sequelize, 'query', async () => []);
  await new BeatPlanRepository().scheduleAreaMemberships(7, [70, 71]);
  const [sql, options] = query.mock.calls[0].arguments;
  assert.match(sql, /area\.name AS areaName/);
  assert.match(sql, /area\.hostId = mapping\.hostId/);
  assert.match(sql, /area\.isEnabled = 1/);
  assert.match(sql, /area\.isDeleted = 0/);
  assert.match(sql, /mapping\.hostId = :hostId/);
  assert.match(sql, /mapping\.isDeleted = 0/);
  assert.deepEqual(options.replacements, { hostId: 7, scheduleIds: [70, 71] });
  await new BeatPlanRepository().scheduleAreaMemberships(7, []);
  assert.equal(query.mock.callCount(), 1);
});

test('force must be boolean when provided', async () => {
  const service = new BeatPlanService(
    {},
    async () => ({ timeZone: 'Asia/Kolkata', dateTimeFormat: 'DD-MM-YYYY', dateFormat: 'DD-MM-YYYY', timeFormat: 'HH:mm' }),
  );
  await assert.rejects(
    service.applicableCustomers(
      { id: 42, hostId: 7, scope: 'app', isAdmin: false },
      { latitude: 28.6, longitude: 77.2, force: 'true' },
    ),
    /force must be a boolean/,
  );
});

test('last order and visit times use employee timezone and include responsible users', async () => {
  const reportDate = '2026-12-10';
  const startDate = moment.tz('2026-12-01', 'YYYY-MM-DD', true, 'Asia/Kolkata').unix();
  const orderTime = 1796800000;
  const checkInTime = 1796700000;
  let feedbackRows = [{ visitId: 701, id: 801, remarks: 'Good', mediaUrl: 'https://example.test/feedback.jpg' }];
  const service = new BeatPlanService(
    {
      applicablePlans: async () => [{
        beatPlanId: 5,
        beatPlanName: 'North Route',
        assignedUserId: 42,
        selectionType: 'CUSTOMER',
        timeZone: 'Asia/Kolkata',
        scheduleId: 50,
        recurrenceType: 'WEEKLY',
        dayOfWeek: 4,
        intervalDays: null,
        startDate,
        endDate: null,
        scheduledTime: null,
      }],
      applicablePlanTimeZones: async () => [],
      scheduleRevisions: async () => [],
      scheduleCustomerMemberships: async () => [{ scheduleId: 50, customerId: 100 }],
      scheduleAreaMemberships: async () => [],
      eligibleCustomers: async () => [{
        id: 100,
        customerName: 'Corner Shop',
        customerCode: 'CS-100',
        contactPerson: 'Alex',
        mobile: '1234567890',
        alternateMobile: '0987654321',
        email: 'alex@example.test',
        addressLine1: '10 Main Street',
        addressLine2: 'Suite 2',
        city: 'Springfield',
        stateName: 'State',
        postalCode: '12345',
        countryName: 'Country',
        areaId: null,
        latitude: 28.6,
        longitude: 77.2,
      }],
      scheduleAreasWithPolygons: async () => [],
      latestOrders: async () => [{
        customerId: 100, orderId: 501, orderNumber: 'O-501',
        orderTime, totalAmount: 99, userId: 55, userName: 'Order Booker',
      }],
      latestVisits: async () => [{
        customerId: 100, visitId: 701, checkInTime, remarks: 'Visited',
        status: 'COMPLETED', userId: 56, userName: 'Field Visitor',
      }],
      customerVisitsForStatus: async () => [],
      userTimeZone: async () => 'America/Los_Angeles',
      latestVisitFeedbacks: async (hostId, visitIds) => {
        assert.equal(hostId, 7);
        assert.deepEqual(visitIds, [701]);
        return feedbackRows;
      },
    },
    async () => ({
      timeZone: 'Asia/Kolkata',
      dateTimeFormat: 'YYYY-MM-DD HH:mm',
      dateFormat: 'YYYY-MM-DD',
      timeFormat: 'HH:mm',
    }),
    undefined,
    undefined,
    { get: async () => null, set: async () => true },
  );

  const result = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate, latitude: 28.61, longitude: 77.21 },
  );
  const customer = result.beatPlans[0].customers[0];
  assert.equal(customer.contactPerson, 'Alex');
  assert.equal(customer.mobile, '1234567890');
  assert.equal(customer.email, 'alex@example.test');
  assert.equal(customer.addressLine1, '10 Main Street');
  assert.equal(customer.city, 'Springfield');
  assert.equal(customer.lastOrder.orderTime,
    moment.tz(orderTime * 1000, 'America/Los_Angeles').format('YYYY-MM-DD HH:mm'));
  assert.equal(customer.lastOrder.userId, 55);
  assert.equal(customer.lastOrder.userName, 'Order Booker');
  assert.equal(customer.lastVisit.checkInTime,
    moment.tz(checkInTime * 1000, 'America/Los_Angeles').format('YYYY-MM-DD HH:mm'));
  assert.equal(customer.lastVisit.userId, 56);
  assert.equal(customer.lastVisit.userName, 'Field Visitor');
  assert.deepEqual(customer.lastVisit.feedback, {
    id: 801, remarks: 'Good', mediaUrl: 'https://example.test/feedback.jpg',
  });
  feedbackRows = [{ visitId: 701, id: 801, remarks: 'Good', mediaUrl: null }];
  const withoutMedia = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate, latitude: 28.61, longitude: 77.21 },
  );
  assert.equal(withoutMedia.beatPlans[0].customers[0].lastVisit.feedback.mediaUrl, null);
  feedbackRows = [];
  const withoutFeedback = await service.applicableCustomers(
    { id: 42, hostId: 7, scope: 'app', isAdmin: false },
    { reportDate, latitude: 28.61, longitude: 77.21 },
  );
  assert.equal(withoutFeedback.beatPlans[0].customers[0].lastVisit.feedback, null);
});

test('latest feedback query selects the media URL from the same ranked feedback', async (t) => {
  const query = t.mock.method(sequelize, 'query', async () => []);
  await new BeatPlanRepository().latestVisitFeedbacks(7, [701]);
  const [sql, options] = query.mock.calls[0].arguments;
  assert.match(sql, /feedback\.mediaUrl/);
  assert.match(sql, /SELECT visitId, id, remarks, mediaUrl\s+FROM rankedFeedback\s+WHERE rowNumber = 1/);
  assert.match(sql, /feedback\.hostId = :hostId/);
  assert.deepEqual(options.replacements, { hostId: 7, visitIds: [701] });
  await new BeatPlanRepository().latestVisitFeedbacks(7, []);
  assert.equal(query.mock.callCount(), 1);
});

test('visit status query scopes host, employee, customers and check-in date', async (t) => {
  const query = t.mock.method(sequelize, 'query', async () => []);
  await new BeatPlanRepository().customerVisitsForStatus(7, 42, [100, 101], 10, 20);
  const [sql, options] = query.mock.calls[0].arguments;
  assert.match(sql, /hostId = :hostId AND userId = :userId AND isDeleted = 0/);
  assert.match(sql, /customerId IN \(:customerIds\)/);
  assert.match(sql, /checkInTime >= :start AND checkInTime < :end/);
  assert.match(sql, /ORDER BY checkInTime DESC, id DESC/);
  assert.deepEqual(options.replacements, {
    hostId: 7, userId: 42, customerIds: [100, 101], start: 10, end: 20,
  });
  await new BeatPlanRepository().customerVisitsForStatus(7, 42, [], 10, 20);
  assert.equal(query.mock.callCount(), 1);
});

test('customer statuses use employee and plan-local day, prioritize open visits, and refresh on force', async () => {
  const zone = 'America/New_York';
  const reportDate = '2026-03-08';
  const day = moment.tz(reportDate, 'YYYY-MM-DD', zone).startOf('day');
  const start = day.unix();
  const end = day.clone().add(1, 'day').unix();
  const visits = [
    { hostId: 7, userId: 42, customerId: 102, visitId: 12, checkInTime: start + 300, checkOutTime: null, beatPlanId: 5 },
    { hostId: 7, userId: 42, customerId: 103, visitId: 13, checkInTime: start + 400, checkOutTime: start + 450, beatPlanId: 5 },
    { hostId: 7, userId: 42, customerId: 103, visitId: 22, checkInTime: start + 350, checkOutTime: start + 360, beatPlanId: null },
    { hostId: 7, userId: 42, customerId: 104, visitId: 14, checkInTime: start + 500, checkOutTime: null, beatPlanId: null },
    { hostId: 7, userId: 42, customerId: 105, visitId: 15, checkInTime: start + 600, checkOutTime: start + 700, beatPlanId: null, visitPlanId: 501 },
    { hostId: 7, userId: 42, customerId: 106, visitId: 16, checkInTime: start + 900, checkOutTime: start + 950, beatPlanId: 5 },
    { hostId: 7, userId: 42, customerId: 106, visitId: 17, checkInTime: start + 800, checkOutTime: null, beatPlanId: 5 },
    { hostId: 7, userId: 42, customerId: 106, visitId: 18, checkInTime: start + 700, checkOutTime: null, beatPlanId: null },
    { hostId: 7, userId: 99, customerId: 101, visitId: 19, checkInTime: start + 100, checkOutTime: null, beatPlanId: 5 },
    { hostId: 8, userId: 42, customerId: 101, visitId: 20, checkInTime: start + 100, checkOutTime: null, beatPlanId: 5 },
    { hostId: 7, userId: 42, customerId: 101, visitId: 21, checkInTime: start - 1, checkOutTime: null, beatPlanId: 5 },
  ];
  let queries = 0;
  let cached = { reportDate, beatPlans: [{ stale: true }] };
  const service = new BeatPlanService({
    applicablePlans: async () => [{
      beatPlanId: 5, beatPlanName: 'Route', assignedUserId: 42, selectionType: 'CUSTOMER',
      timeZone: zone, scheduleId: 50, recurrenceType: 'WEEKLY', dayOfWeek: 7,
      intervalDays: null, startDate: start, endDate: null, scheduledTime: null,
    }],
    scheduleRevisions: async () => [],
    scheduleCustomerMemberships: async () => [101, 102, 103, 104, 105, 106].map((customerId) => ({ scheduleId: 50, customerId })),
    scheduleAreaMemberships: async () => [],
    eligibleCustomers: async () => [101, 102, 103, 104, 105, 106].map((id) => ({
      id, customerName: String(id), areaId: null, latitude: null, longitude: null,
    })),
    scheduleAreasWithPolygons: async () => [],
    latestOrders: async () => [],
    latestVisits: async () => [],
    latestVisitFeedbacks: async () => [],
    userTimeZone: async () => null,
    customerVisitsForStatus: async (hostId, userId, customerIds, from, to) => {
      queries += 1;
      assert.equal(from, start);
      assert.equal(to, end);
      return visits.filter((v) => v.hostId === hostId && v.userId === userId &&
        customerIds.includes(v.customerId) && v.checkInTime >= from && v.checkInTime < to)
        .sort((a, b) => b.checkInTime - a.checkInTime || b.visitId - a.visitId);
    },
  }, async () => ({
    timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm',
    dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }), undefined, undefined, {
    get: async () => cached,
    set: async (_key, value) => { cached = value; return true; },
  });
  const actor = { id: 42, hostId: 7, scope: 'app', isAdmin: false };
  const request = { reportDate, latitude: 28.6, longitude: 77.2 };
  assert.equal((await service.applicableCustomers(actor, request)).beatPlans[0].stale, true);
  assert.equal(queries, 0);
  const fresh = await service.applicableCustomers(actor, { ...request, force: true });
  assert.equal(fresh.cache, false);
  assert.equal(queries, 1);
  const byId = new Map(fresh.beatPlans[0].customers.map((customer) => [customer.customerId, customer.visitStatus]));
  assert.deepEqual(byId.get(101), { visitId: null, status: 'PENDING', isOutsideBeatPlan: false });
  assert.deepEqual(byId.get(102), { visitId: 12, status: 'IN_PROGRESS', isOutsideBeatPlan: false });
  assert.deepEqual(byId.get(103), { visitId: 13, status: 'COMPLETED', isOutsideBeatPlan: false });
  assert.deepEqual(byId.get(104), { visitId: 14, status: 'IN_PROGRESS', isOutsideBeatPlan: true });
  assert.deepEqual(byId.get(105), { visitId: 15, status: 'COMPLETED', isOutsideBeatPlan: true });
  assert.deepEqual(byId.get(106), { visitId: 17, status: 'IN_PROGRESS', isOutsideBeatPlan: false });
  visits[0].checkOutTime = start + 350;
  assert.equal((await service.applicableCustomers(actor, request)).cache, true);
  const refreshed = await service.applicableCustomers(actor, { ...request, force: true });
  assert.equal(refreshed.beatPlans[0].customers.find((c) => c.customerId === 102).visitStatus.status, 'COMPLETED');
  assert.equal(queries, 2);
});

test('applicableCustomers requires valid latitude and longitude', async () => {
  const service = new BeatPlanService({});
  const actor = { id: 42, hostId: 7, scope: 'app', isAdmin: false };
  await assert.rejects(service.applicableCustomers(actor, {}), /latitude and longitude are required/);
  await assert.rejects(
    service.applicableCustomers(actor, { latitude: 91, longitude: 77.2 }),
    /latitude and longitude are required/,
  );
});

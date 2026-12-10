const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_beat_plan_customers_unit_test';

const {
  pointInPolygon,
  haversineDistance,
  validCoordinate,
} = require('../../src/modules/staff/services/applicable-beat-plan-geo');
const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
const { buildTenantCacheKey } = require('../../src/shared/cache');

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

test('nearest-neighbour ordering uses employee location and appends invalid coordinates', () => {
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
  assert.notEqual(first, second);
  assert.notEqual(first, third);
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
      { reportDate: '2026-02-30' },
    ),
    /Invalid reportDate/,
  );
});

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
      userTimeZone: async () => 'America/Los_Angeles',
      latestVisitFeedbacks: async () => [],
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

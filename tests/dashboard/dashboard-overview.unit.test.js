require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const db = require('../../src/models');
const { DashboardService } = require('../../src/modules/dashboard/services/dashboard.service');
const { DashboardCacheInvalidationService } = require('../../src/modules/dashboard/services/dashboard-cache-invalidation.service');
const dashboardService = require('../../src/modules/dashboard/services/dashboard.service').default;
const dashboardRoutes = require('../../src/routes/v1/admin/dashboard.routes').default;
const reportService = require('../../src/modules/reporting/services/report.service').default;

class FakeDashboardCache {
  constructor() {
    this.nowMs = 0;
    this.values = new Map();
    this.getOrSetCalls = 0;
    this.incrementCalls = [];
    this.fail = false;
  }

  advance(ms) {
    this.nowMs += ms;
  }

  read(key) {
    const row = this.values.get(key);
    if (!row) return null;
    if (row.expiresAt !== null && row.expiresAt <= this.nowMs) {
      this.values.delete(key);
      return null;
    }
    return row.value;
  }

  async get(key) {
    if (this.fail) return null;
    return this.read(key);
  }

  async set(key, value, ttlSeconds = 60) {
    if (this.fail) return false;
    this.values.set(key, { value, expiresAt: this.nowMs + ttlSeconds * 1000 });
    return true;
  }

  async delete(key) {
    return this.values.delete(key);
  }

  async exists(key) {
    return this.read(key) !== null;
  }

  async deleteMany(keys) {
    return keys.reduce((count, key) => count + (this.values.delete(key) ? 1 : 0), 0);
  }

  async increment(key, ttlSeconds = 60) {
    this.incrementCalls.push({ key, ttlSeconds });
    if (this.fail) return null;
    const next = Number(this.read(key) || 0) + 1;
    await this.set(key, next, ttlSeconds);
    return next;
  }

  async getOrSet(key, factory, ttlSeconds) {
    return this.getOrSetWithLock(key, factory, ttlSeconds);
  }

  async getOrSetWithLock(key, factory, ttlSeconds) {
    const result = await this.getOrSetWithLockResult(key, factory, ttlSeconds);
    return result.value;
  }

  async getOrSetWithLockResult(key, factory, ttlSeconds) {
    this.getOrSetCalls += 1;
    if (!this.fail) {
      const cached = this.read(key);
      if (cached !== null) return { value: cached, hit: true };
    }
    const fresh = await factory();
    if (!this.fail) await this.set(key, fresh, ttlSeconds);
    return { value: fresh, hit: false };
  }
}

function createRepository() {
  const calls = {
    aggregate: 0,
    scopes: [],
  };

  return {
    calls,
    async resolveScopedEmployeeIds(hostId, filters, userAccess) {
      calls.scopes.push({ hostId, filters, userAccess });
      const selected = filters.employeeIds || (filters.teamIds ? [301, 302] : undefined);
      if (userAccess.allowedUserIds === null) return selected;
      return (selected || userAccess.allowedUserIds).filter((id) => userAccess.allowedUserIds.includes(id)).sort((a, b) => a - b);
    },
    async getKpiCounts(scope) {
      calls.aggregate += 1;
      return {
        totalEmployees: scope.hostId,
        presentToday: 3,
        onLeaveToday: 1,
        totalVisits: 7,
        totalOrders: 5,
        totalPaymentAmount: 1234.5,
        pendingDayovers: 2,
        totalNewCustomers: 6,
      };
    },
    async getVisitCounts() {
      return { totalVisits: 7, completed: 6, inProgress: 1 };
    },
    async getOrderCounts() {
      return { totalOrders: 5, totalOrderAmount: 2000 };
    },
    async getPaymentCounts() {
      return { totalPayments: 4, totalPaymentAmount: 1234.5 };
    },
    async getFeedbackCounts() {
      return { totalFeedback: 2 };
    },
    async getImageCounts() {
      return { totalUploaded: 9 };
    },
    async getSummaryTrend() {
      return [{ date: '2026-09-03', present: 3, totalVisits: 7, totalOrders: 5, totalOrderAmount: 2000, totalPayments: 4, totalPaymentAmount: 1234.5, totalFeedback: 2, totalUploaded: 9 }];
    },
    async getLeaveTrend() {
      return new Map([['2026-09-03', 1]]);
    },
    async getDayoverCounts() {
      return { completed: 1, pending: 2, missing: 0 };
    },
  };
}

function createService(options = {}) {
  const cache = options.cache || new FakeDashboardCache();
  const repository = options.repository || createRepository();
  const performanceCalls = [];
  const activityCalls = [];
  const performance = {
    async getBestPerformers(params) { performanceCalls.push(['overall', params]); return [{ rank: 1, employee: { id: 1 } }]; },
    async getTopVisitPerformers(params) { performanceCalls.push(['visits', params]); return [{ rank: 1, employee: { id: 2 } }]; },
    async getTopOrderPerformers(params) { performanceCalls.push(['orders', params]); return [{ rank: 1, employee: { id: 3 } }]; },
    async getTopPaymentPerformers(params) { performanceCalls.push(['payments', params]); return [{ rank: 1, employee: { id: 4 } }]; },
  };
  const reporting = {
    async getAllActivitiesReport(payload, scope) {
      activityCalls.push({ payload, scope });
      return { activities: [{ id: 1, module: 'ATTENDANCE' }] };
    },
  };
  const versionReader = options.versionReader || { async getOverviewVersion(hostId) { return hostId === 200 ? 2 : 1; } };
  const service = new DashboardService(
    repository,
    cache,
    performance,
    options.reporting || reporting,
    versionReader,
    async () => ({ timeZone: 'Asia/Kolkata' })
  );

  return { service, cache, repository, performanceCalls, activityCalls };
}

const overviewRequest = {
  filter: { date: { type: 'custom', startDate: '2026-09-03', endDate: '2026-09-03' } },
  options: { trendGranularity: 'day', topPerformersLimit: 5, activityLimit: 10, includeActivity: true },
};
const adminAccess = { allowedUserIds: null };

test('overview route takes access scope from trusted context, not the body', async (t) => {
  const getOverview = t.mock.method(dashboardService, 'getOverview', async (payload) => payload);
  const handler = dashboardRoutes.stack.find((layer) => layer.route?.path === '/dashboard/overview').route.stack.at(-1).handle;
  const body = { userAccess: { allowedUserIds: null }, allowedUsers: [99] };
  const user = { id: 9, hostId: 105 };
  let response;
  let error;
  await handler(
    { user, body, context: { isTeamLeader: true, isAdminUser: false, allowedUsers: [22, 23] } },
    { json: (value) => { response = value; } },
    (caught) => { error = caught; }
  );
  assert.equal(error, undefined);
  assert.deepEqual(response.data.userAccess, { allowedUserIds: [22, 23] });
  assert.deepEqual(body.allowedUsers, [99]);
  await handler({ user, body }, { json() {} }, (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(getOverview.mock.callCount(), 1);
});

test('authenticated tenant receives its own dashboard and tenant cache keys are isolated', async () => {
  const { service } = createService();

  const tenantA = await service.getOverview({ hostId: 100, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  const tenantB = await service.getOverview({ hostId: 200, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });

  assert.equal(tenantA.meta.hostId, 100);
  assert.equal(tenantB.meta.hostId, 200);
  assert.equal(tenantA.kpis.totalEmployees, 100);
  assert.equal(tenantB.kpis.totalEmployees, 200);
  assert.equal(tenantA.kpis.totalNewCustomers, 6);
  assert.notEqual(tenantA.meta.cache.key, tenantB.meta.cache.key);
  assert.match(tenantA.meta.cache.key, /:100:/);
  assert.match(tenantB.meta.cache.key, /:200:/);
});

test('dashboard cache hit avoids database aggregation and miss stores result', async () => {
  const first = createService();
  const result = await first.service.getOverview({ hostId: 101, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  assert.equal(first.repository.calls.aggregate, 1);
  assert.equal(first.cache.values.size, 1);
  assert.equal(result.meta.cache.hit, false);
  assert.equal(result.meta.cache.source, 'database');

  const second = await first.service.getOverview({ hostId: 101, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  assert.equal(first.repository.calls.aggregate, 1);
  assert.deepEqual(second.kpis, result.kpis);
  assert.equal(second.meta.cache.hit, true);
  assert.equal(second.meta.cache.source, 'cache');
});

test('expired dashboard cache recalculates and Redis unavailable falls back to aggregation', async () => {
  const cached = createService();
  await cached.service.getOverview({ hostId: 102, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  cached.cache.advance(601000);
  await cached.service.getOverview({ hostId: 102, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  assert.equal(cached.repository.calls.aggregate, 2);

  const failing = createService();
  failing.cache.fail = true;
  const result = await failing.service.getOverview({ hostId: 103, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  assert.equal(result.meta.hostId, 103);
  assert.equal(result.meta.cache.hit, false);
  assert.equal(result.meta.cache.source, 'database');
  assert.equal(failing.repository.calls.aggregate, 1);
});

test('date filters generate different cache keys', async () => {
  const { service } = createService();
  const today = await service.getOverview({ hostId: 104, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });
  const yesterday = await service.getOverview({
    hostId: 104,
    requestUserId: 1,
    userAccess: adminAccess,
    request: {
      ...overviewRequest,
      filter: { date: { type: 'custom', startDate: '2026-09-02', endDate: '2026-09-02' } },
    },
  });

  assert.notEqual(today.meta.cache.key, yesterday.meta.cache.key);
});

test('dashboard reuses top performer and activity services without changing existing APIs', async () => {
  const { service, performanceCalls, activityCalls } = createService();
  const result = await service.getOverview({ hostId: 105, requestUserId: 1, userAccess: adminAccess, request: overviewRequest });

  assert.equal(performanceCalls.length, 4);
  assert.equal(activityCalls.length, 1);
  assert.deepEqual(activityCalls[0].scope, { hostId: 105, userAccess: adminAccess });
  assert.deepEqual(result.performance.overall, [{ rank: 1, employee: { id: 1 } }]);
  assert.deepEqual(result.activity.items, [{ id: 1, module: 'ATTENDANCE' }]);

  const reportsRoutes = fs.readFileSync('src/routes/v1/admin/reports.routes.ts', 'utf8');
  const performanceRepository = fs.readFileSync('src/modules/ai-insights/repositories/performance-insight.repository.ts', 'utf8');
  assert.match(reportsRoutes, /reports\/getAllActivities/);
  assert.match(reportsRoutes, /reports\/getLastLocations/);
  assert.match(performanceRepository, /getBestPerformers/);
  assert.match(performanceRepository, /getTopVisitPerformers/);
});

test('dashboard scopes aggregation, performance, activity and cache by permitted users', async () => {
  const { service, repository, performanceCalls, activityCalls } = createService();
  const request = { ...overviewRequest, filter: { ...overviewRequest.filter, employeeIds: [22, 23, 99] } };
  const base = { hostId: 105, requestUserId: 9, request };

  const admin = await service.getOverview({ ...base, userAccess: adminAccess });
  const leader = await service.getOverview({ ...base, userAccess: { allowedUserIds: [23, 22] } });
  assert.deepEqual(leader.meta.filters.employeeIds, [22, 23]);
  assert.deepEqual(repository.calls.scopes.at(-1).userAccess.allowedUserIds, [23, 22]);
  assert.deepEqual(performanceCalls.at(-1)[1].employeeIds, [22, 23]);
  assert.deepEqual(activityCalls.at(-1).scope.userAccess.allowedUserIds, [22, 23]);
  assert.notEqual(admin.meta.cache.key, leader.meta.cache.key);
  assert.equal(leader.meta.cache.hit, false);

  const repeated = await service.getOverview({ ...base, userAccess: { allowedUserIds: [22, 23] } });
  assert.equal(repeated.meta.cache.hit, true);
  const other = await service.getOverview({ ...base, userAccess: { allowedUserIds: [99] } });
  assert.notEqual(other.meta.cache.key, leader.meta.cache.key);
  assert.deepEqual(activityCalls.at(-1).scope.userAccess.allowedUserIds, [99]);
  assert.equal(activityCalls.at(-1).payload.filter.userId, 99);

  const before = { performance: performanceCalls.length, activity: activityCalls.length };
  const empty = await service.getOverview({ ...base, userAccess: { allowedUserIds: [] } });
  assert.notEqual(empty.meta.cache.key, admin.meta.cache.key);
  assert.deepEqual(empty.meta.filters.employeeIds, []);
  assert.deepEqual(empty.performance, { overall: [], byVisits: [], byOrders: [], byPayments: [] });
  assert.deepEqual(empty.activity.items, []);
  assert.equal(performanceCalls.length, before.performance);
  assert.equal(activityCalls.length, before.activity);
});

test('unfiltered admin and empty leader scopes never share cache entries', async () => {
  const { service, repository } = createService();
  const base = { hostId: 106, requestUserId: 9, request: overviewRequest };
  const admin = await service.getOverview({ ...base, userAccess: adminAccess });
  const empty = await service.getOverview({ ...base, userAccess: { allowedUserIds: [] } });
  assert.notEqual(admin.meta.cache.key, empty.meta.cache.key);
  assert.equal(empty.meta.cache.hit, false);
  assert.equal(repository.calls.aggregate, 2);
});

test('activity feed applies multiple permitted users before its limit', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`CREATE TABLE activity (hostId INTEGER, userId INTEGER, activityTime INTEGER, module TEXT, action TEXT, entityId INTEGER);
    INSERT INTO activity VALUES (105, 22, 1788422400, 'VISIT', 'CREATE', 1),
      (105, 23, 1788422500, 'VISIT', 'CREATE', 2),
      (105, 99, 1788422600, 'VISIT', 'CREATE', 3);`);
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  t.mock.method(db.ActivityLog, 'findAndCountAll', async (options) => {
    const where = db.sequelize.getQueryInterface().queryGenerator.whereQuery(options.where);
    const count = memory.prepare(`SELECT COUNT(*) AS count FROM activity ${where}`).get().count;
    const rows = memory.prepare(`SELECT * FROM activity ${where} ORDER BY activityTime DESC LIMIT ${options.limit} OFFSET ${options.offset}`).all();
    return { rows, count };
  });
  const { service } = createService({ reporting: reportService });
  const result = await service.getOverview({
    hostId: 105,
    requestUserId: 9,
    userAccess: { allowedUserIds: [22, 23] },
    request: { ...overviewRequest, options: { ...overviewRequest.options, activityLimit: 2 } },
  });
  assert.deepEqual(result.activity.items.map((row) => row.userId), [23, 22]);
});

test('business invalidation bumps only tenant dashboard overview version', async () => {
  const cache = new FakeDashboardCache();
  const invalidation = new DashboardCacheInvalidationService(cache);

  assert.equal(await invalidation.getOverviewVersion(111), 0);
  await invalidation.invalidateOverview({ hostId: 111, event: 'payment.changed', occurredAt: 1788373800 });
  assert.equal(await invalidation.getOverviewVersion(111), 1);
  assert.equal(await invalidation.getOverviewVersion(222), 0);
  assert.equal(cache.incrementCalls.length, 1);
  assert.match(cache.incrementCalls[0].key, /:dashboard:overview:version:111$/);
});
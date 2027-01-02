require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models');

const { DashboardOverviewRepository } = require('../../src/modules/dashboard/repositories/dashboard-overview.repository');

function createRange(label) {
  return {
    preset: label,
    startDate: label === 'custom' ? '2026-09-01' : '2026-09-03',
    endDate: label === 'custom' ? '2026-09-02' : '2026-09-03',
    startUnix: label === 'custom' ? 1788192000 : 1788364800,
    endUnix: label === 'custom' ? 1788364799 : 1788451199,
    startDateTime: '2026-09-01T00:00:00.000Z',
    endDateTime: '2026-09-02T23:59:59.000Z',
    timezone: 'Asia/Kolkata',
  };
}

function createScope() {
  return {
    hostId: 123,
    range: createRange('custom'),
    todayRange: createRange('today'),
    filters: {},
    granularity: 'day',
  };
}

test('KPI counts use selected dashboard range instead of today range', async () => {
  const repository = new DashboardOverviewRepository();
  const ranges = [];

  repository.getTotalEmployees = async () => 10;
  repository.getPresentCount = async (_hostId, range) => { ranges.push(['present', range]); return 4; };
  repository.getOnLeaveCount = async (_hostId, range) => { ranges.push(['leave', range]); return 1; };
  repository.getVisitCounts = async () => ({ totalVisits: 7, completed: 6, inProgress: 1 });
  repository.getOrderCounts = async () => ({ totalOrders: 5, totalOrderAmount: 100 });
  repository.getPaymentCounts = async () => ({ totalPayments: 3, totalPaymentAmount: 90 });
  repository.getPendingDayovers = async (_hostId, range) => { ranges.push(['pendingDayover', range]); return 2; };
  repository.getNewCustomerCount = async () => 0;

  const result = await repository.getKpiCounts(createScope());

  assert.equal(result.presentToday, 4);
  assert.equal(result.onLeaveToday, 1);
  assert.equal(result.pendingDayovers, 2);
  assert.deepEqual(ranges.map(([name, range]) => [name, range.startDate, range.endDate]), [
    ['present', '2026-09-01', '2026-09-02'],
    ['leave', '2026-09-01', '2026-09-02'],
    ['pendingDayover', '2026-09-01', '2026-09-02'],
  ]);
});

test('dayover counts use selected dashboard range instead of today range', async () => {
  const repository = new DashboardOverviewRepository();
  const ranges = [];

  repository.getCompletedDayovers = async (_hostId, range) => { ranges.push(['completed', range]); return 3; };
  repository.getPendingDayovers = async (_hostId, range) => { ranges.push(['pending', range]); return 2; };

  const result = await repository.getDayoverCounts(createScope(), 10, 1);

  assert.deepEqual(result, { completed: 3, pending: 2, missing: 4 });
  assert.deepEqual(ranges.map(([name, range]) => [name, range.startDate, range.endDate]), [
    ['completed', '2026-09-01', '2026-09-02'],
    ['pending', '2026-09-01', '2026-09-02'],
  ]);
});

test('employee and team filters intersect the permitted users', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`CREATE TABLE users (id INTEGER, hostId INTEGER, isDeleted INTEGER, isFieldAppUser INTEGER, accountStatus TEXT, reportingManagerId INTEGER);
    INSERT INTO users VALUES (22, 123, 0, 1, 'ACTIVE', 9), (23, 123, 0, 1, 'ACTIVE', 8),
      (99, 123, 0, 1, 'ACTIVE', 9), (22, 999, 0, 1, 'ACTIVE', 9);`);
  const find = t.mock.method(db.User, 'findAll', async ({ where }) => {
    const sql = db.sequelize.getQueryInterface().queryGenerator.whereQuery(where);
    return memory.prepare(`SELECT id FROM users ${sql}`).all();
  });
  const repository = new DashboardOverviewRepository();
  const access = { allowedUserIds: [23, 22] };
  assert.deepEqual(await repository.resolveScopedEmployeeIds(123, {}, access), [22, 23]);
  assert.equal(await repository.resolveScopedEmployeeIds(123, {}, { allowedUserIds: null }), undefined);
  assert.deepEqual(await repository.resolveScopedEmployeeIds(123, { employeeIds: [99, 22] }, access), [22]);
  assert.deepEqual(await repository.resolveScopedEmployeeIds(123, { teamIds: [9] }, access), [22]);
  assert.deepEqual(await repository.resolveScopedEmployeeIds(123, { teamIds: [9] }, { allowedUserIds: null }), [22, 99]);
  const previousCalls = find.mock.callCount();
  assert.deepEqual(await repository.resolveScopedEmployeeIds(123, { teamIds: [9] }, { allowedUserIds: [] }), []);
  assert.equal(find.mock.callCount(), previousCalls);
});

test('dashboard aggregates and trends exclude users outside the effective scope', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE users (id INTEGER, hostId INTEGER, isDeleted INTEGER, isFieldAppUser INTEGER, accountStatus TEXT);
    CREATE TABLE attendance (hostId INTEGER, isDeleted INTEGER, userId INTEGER, attendanceStatus TEXT, attendanceTime INTEGER, dayoverTime INTEGER);
    CREATE TABLE leave_days (hostId INTEGER, userId INTEGER, leaveDate TEXT);
    CREATE TABLE visits (hostId INTEGER, isDeleted INTEGER, userId INTEGER, checkInTime INTEGER, checkOutTime INTEGER);
    CREATE TABLE orders (hostId INTEGER, isDeleted INTEGER, userId INTEGER, orderTime INTEGER, totalAmount REAL);
    CREATE TABLE payments (hostId INTEGER, isDeleted INTEGER, userId INTEGER, paymentDate INTEGER, amount REAL);
    CREATE TABLE feedback (hostId INTEGER, isDeleted INTEGER, userId INTEGER, feedbackTime INTEGER);
    CREATE TABLE images (hostId INTEGER, isDeleted INTEGER, userId INTEGER, capturedAt INTEGER);
    CREATE TABLE wd_user_daily_summary (hostId INTEGER, isDeleted INTEGER, userId INTEGER, reportDate INTEGER, attendanceStatus TEXT, totalVisits INTEGER, totalOrders INTEGER, orderAmount REAL, totalPayments INTEGER, paymentAmount REAL, totalFeedbacks INTEGER, totalImages INTEGER, totalCustomersCreated INTEGER);
    CREATE TABLE wd_leave_requests (id INTEGER, hostId INTEGER, status TEXT, isDeleted INTEGER);
    CREATE TABLE wd_leave_request_days (hostId INTEGER, leaveRequestId INTEGER, userId INTEGER, leaveDate TEXT);
    INSERT INTO users VALUES (22, 123, 0, 1, 'ACTIVE'), (23, 123, 0, 1, 'ACTIVE'), (99, 123, 0, 1, 'ACTIVE'), (22, 999, 0, 1, 'ACTIVE');
    INSERT INTO attendance VALUES (123, 0, 22, 'Present', 1788193000, NULL), (123, 0, 23, 'Present', 1788193000, 1), (123, 0, 99, 'Present', 1788193000, 1);
    INSERT INTO leave_days VALUES (123, 22, '2026-09-01'), (123, 23, '2026-09-01'), (123, 99, '2026-09-01');
    INSERT INTO visits VALUES (123, 0, 22, 1788193000, NULL), (123, 0, 23, 1788193000, 1), (123, 0, 99, 1788193000, 1);
    INSERT INTO orders VALUES (123, 0, 22, 1788193000, 10), (123, 0, 23, 1788193000, 20), (123, 0, 99, 1788193000, 999);
    INSERT INTO payments VALUES (123, 0, 22, 1788193000, 10), (123, 0, 23, 1788193000, 20), (123, 0, 99, 1788193000, 999);
    INSERT INTO feedback VALUES (123, 0, 22, 1788193000), (123, 0, 23, 1788193000), (123, 0, 99, 1788193000);
    INSERT INTO images VALUES (123, 0, 22, 1788193000), (123, 0, 23, 1788193000), (123, 0, 99, 1788193000);
    INSERT INTO wd_user_daily_summary VALUES (123, 0, 22, 1788193000, 'Present', 1, 1, 10, 1, 10, 1, 1, 2), (123, 0, 23, 1788193000, 'Present', 2, 1, 20, 1, 20, 1, 1, 3), (123, 0, 99, 1788193000, 'Present', 100, 1, 999, 1, 999, 1, 1, 100);
    -- Another host, a deleted row and a date outside the range must not be counted.
    INSERT INTO wd_user_daily_summary (hostId, isDeleted, userId, reportDate, totalCustomersCreated) VALUES (999, 0, 22, 1788193000, 50), (123, 1, 22, 1788193000, 50), (123, 0, 22, 1, 50);
    INSERT INTO wd_leave_requests VALUES (1, 123, 'APPROVED', 0), (2, 123, 'APPROVED', 0), (3, 123, 'APPROVED', 0);
    INSERT INTO wd_leave_request_days VALUES (123, 1, 22, '2026-09-01'), (123, 2, 23, '2026-09-01'), (123, 3, 99, '2026-09-01');
  `);
  const whereSql = (where) => db.sequelize.getQueryInterface().queryGenerator.whereQuery(where);
  for (const [model, table] of [[db.User, 'users'], [db.Attendance, 'attendance'], [db.LeaveRequestDay, 'leave_days'], [db.Visit, 'visits'], [db.Feedback, 'feedback'], [db.Image, 'images']]) {
    t.mock.method(model, 'count', async (options) => {
      const field = options.distinct ? `DISTINCT ${options.col}` : '*';
      return memory.prepare(`SELECT COUNT(${field}) AS count FROM ${table} ${whereSql(options.where)}`).get().count;
    });
  }
  for (const [model, table, column, countKey, sumKey] of [
    [db.Order, 'orders', 'totalAmount', 'totalOrders', 'totalOrderAmount'],
    [db.Payment, 'payments', 'amount', 'totalPayments', 'totalPaymentAmount'],
  ]) {
    t.mock.method(model, 'findOne', async (options) => memory.prepare(
      `SELECT COUNT(*) AS ${countKey}, SUM(${column}) AS ${sumKey} FROM ${table} ${whereSql(options.where)}`
    ).get());
  }
  t.mock.method(db.UserDailySummary, 'sum', async (column, options) => memory.prepare(
    `SELECT SUM(${column}) AS total FROM wd_user_daily_summary ${whereSql(options.where)}`
  ).get().total);
  t.mock.method(db.sequelize, 'query', async (sql, { replacements }) => {
    const ids = replacements.employeeIds;
    if (ids?.length) sql = sql.replace(':employeeIds', ids.map((_, index) => `:allowed${index}`).join(', '));
    const names = new Set([...sql.matchAll(/:(\w+)/g)].map((match) => match[1]));
    const params = Object.fromEntries([...names].map((name) => [
      name, name.startsWith('allowed') ? ids[Number(name.slice(7))] : replacements[name],
    ]));
    return memory.prepare(sql).all(params);
  });

  const repository = new DashboardOverviewRepository();
  const scope = { ...createScope(), filters: { employeeIds: [22, 23] } };
  const kpis = await repository.getKpiCounts(scope);
  assert.equal(kpis.totalEmployees, 2);
  assert.equal(kpis.presentToday, 2);
  assert.equal(kpis.onLeaveToday, 2);
  assert.equal(kpis.totalVisits, 2);
  assert.equal(kpis.totalOrders, 2);
  assert.equal(kpis.totalPaymentAmount, 30);
  assert.equal(kpis.pendingDayovers, 1);
  assert.equal(kpis.totalNewCustomers, 5);
  assert.equal((await repository.getVisitCounts(scope)).completed, 1);
  assert.equal((await repository.getOrderCounts(scope)).totalOrderAmount, 30);
  assert.equal((await repository.getFeedbackCounts(scope)).totalFeedback, 2);
  assert.equal((await repository.getImageCounts(scope)).totalUploaded, 2);
  assert.equal((await repository.getSummaryTrend(scope))[0].totalVisits, 3);
  assert.equal((await repository.getLeaveTrend(scope)).get('2026-09-01'), 2);

  const empty = { ...scope, filters: { employeeIds: [] } };
  assert.deepEqual(await repository.getKpiCounts(empty), {
    totalEmployees: 0, presentToday: 0, onLeaveToday: 0, totalVisits: 0,
    totalOrders: 0, totalPaymentAmount: 0, pendingDayovers: 0, totalNewCustomers: 0,
  });
  assert.deepEqual(await repository.getVisitCounts(empty), { totalVisits: 0, completed: 0, inProgress: 0 });
  assert.deepEqual(await repository.getDayoverCounts(empty, 0, 0), { completed: 0, pending: 0, missing: 0 });
  assert.equal((await repository.getFeedbackCounts(empty)).totalFeedback, 0);
  assert.equal((await repository.getImageCounts(empty)).totalUploaded, 0);
  assert.deepEqual(await repository.getSummaryTrend(empty), []);
  assert.equal((await repository.getLeaveTrend(empty)).size, 0);
  assert.equal((await repository.getKpiCounts({ ...scope, filters: {} })).totalEmployees, 3);
});
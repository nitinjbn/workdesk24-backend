require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { Op } = require('sequelize');
const db = require('../../src/models').default;
const controller = require('../../src/modules/reporting/controllers/report.controller').default;
const reportService = require('../../src/modules/reporting/services/report.service').default;
const targetController = require('../../src/modules/targets/controllers/target.controller').default;
const targetService = require('../../src/modules/targets/services/target.service').default;
const { AttendanceReportRepository } = require('../../src/modules/reporting/repositories/attendance-report.repository');
const { VisitsReportRepository } = require('../../src/modules/reporting/repositories/visits-report.repository');
const { OrdersReportRepository } = require('../../src/modules/reporting/repositories/orders-report.repository');
const { PaymentsReportRepository } = require('../../src/modules/reporting/repositories/payments-report.repository');
const { FeedbacksReportRepository } = require('../../src/modules/reporting/repositories/feedbacks-report.repository');
const { ImagesReportRepository } = require('../../src/modules/reporting/repositories/images-report.repository');
const { ActivityLogsReportRepository } = require('../../src/modules/reporting/repositories/activity-logs-report.repository');
const { GpsHistoryReportRepository } = require('../../src/modules/reporting/repositories/gps-history-report.repository');
const { ActivityTrendReportRepository } = require('../../src/modules/reporting/repositories/activity-trend-report.repository');
const { EmployeePerformanceReportRepository } = require('../../src/modules/reporting/repositories/employee-performance-report.repository');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');

const leader = { allowedUserIds: [42] };
const empty = { allowedUserIds: [] };
const admin = { allowedUserIds: null };
const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [42] };

function assertScoped(where, ids, column = 'userId') {
  assert.deepEqual(where[Op.and][1][column][Op.in], ids);
}

test('admin report controllers use trusted context rather than request body', async (t) => {
  const methods = [
    ['getAdminGpsHistory', 'getAdminGpsHistoryReport'],
    ['getAdminGpsHistoryJourney', 'getAdminGpsHistoryJourneyReport'],
    ['getAdminAttendance', 'getAttendanceReport'],
    ['getVisits', 'getVisitsReport'], ['getOrders', 'getOrdersReport'],
    ['getPayments', 'getPaymentsReport'], ['getFeedbacks', 'getFeedbacksReport'],
    ['getImages', 'getImagesReport'], ['getAllActivities', 'getAllActivitiesReport'],
    ['getLastLocations', 'getLastLocationsReport'], ['getActivityTrend', 'getActivityTrendReport'],
    ['getMonthlyAttendance', 'getMonthlyAttendanceReport'], ['getEmployeePerformance', 'getEmployeePerformanceReport'],
  ];
  for (const [action, serviceMethod] of methods) {
    await t.test(action, async (t) => {
      const call = t.mock.method(reportService, serviceMethod, async () => ({}));
      const body = { hostId: 99, allowedUsers: [43], isAdminUser: true };
      const response = { json(value) { this.body = value; } };
      await controller[action]({ user: { hostId: 7, id: 8 }, body, context }, response, assert.ifError);
      assert.equal(call.mock.calls[0].arguments[0], body);
      assert.equal(call.mock.calls[0].arguments[1].hostId, 7);
      assert.deepEqual(call.mock.calls[0].arguments[1].userAccess, leader);
      let error;
      await controller[action]({ user: { hostId: 7, id: 8 }, body }, response, (value) => { error = value; });
      assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
      assert.equal(call.mock.calls.length, 1);
    });
  }
  for (const action of ['dailyReport', 'dailyHistory', 'monthlyReport', 'monthlyHistory']) {
    await t.test(action, async (t) => {
      const call = t.mock.method(targetService, action, async () => ({}));
      const body = { allowedUsers: [43], isAdminUser: true };
      await targetController[action]({ user: { hostId: 7, id: 8 }, body, context }, { json() {} }, assert.ifError);
      assert.equal(call.mock.calls[0].arguments[1], body);
      assert.deepEqual(call.mock.calls[0].arguments[2], leader);
      let error;
      await targetController[action]({ user: { hostId: 7, id: 8 }, body }, { json() {} }, (value) => { error = value; });
      assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
      assert.equal(call.mock.calls.length, 1);
    });
  }
});

test('report queries scope root and nested user records before counting and download', async (t) => {
  const cases = [
    [AttendanceReportRepository, 'getReport', db.Attendance, [], { filter: { userId: 43 }, userId: 43, enforceActiveUsersOnly: false, sortBy: 'createdAt', sortOrder: 'DESC' }],
    [VisitsReportRepository, 'getVisitsReport', db.Visit, ['visitSummary'], {}],
    [OrdersReportRepository, 'getOrdersReport', db.Order, ['products', 'visit'], {}],
    [PaymentsReportRepository, 'getPaymentsReport', db.Visit, ['visitSummary', 'payments'], {}],
    [FeedbacksReportRepository, 'getFeedbacksReport', db.Visit, ['feedbacks'], {}],
    [ImagesReportRepository, 'getImagesReport', db.Visit, ['images'], {}],
    [ActivityLogsReportRepository, 'getAllActivitiesReport', db.ActivityLog, [], {}],
  ];
  for (const [Repository, method, model, includes, extra] of cases) {
    await t.test(method, async (t) => {
      const count = t.mock.method(model, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
      const all = t.mock.method(model, 'findAll', async () => []);
      const repository = new Repository();
      const params = { hostId: 7, page: 1, limit: 10, filter: { userId: 43 }, ...extra };
      await repository[method]({ ...params, userAccess: leader });
      const query = count.mock.calls[0].arguments[0];
      assertScoped(query.where, [42]);
      for (const name of includes) {
        assertScoped(query.include.find((include) => include.as === name).where, [42]);
      }
      if (method !== 'getAllActivitiesReport') {
        await repository[method]({ ...params, download: true, userAccess: empty });
        assertScoped(all.mock.calls[0].arguments[0].where, []);
      }
      await repository[method]({ ...params, userAccess: admin });
      assert.equal(count.mock.calls[1].arguments[0].where[Op.and], undefined);
    });
  }
});

test('monthly attendance scopes both attendance and employee selection', async (t) => {
  const attendance = t.mock.method(db.Attendance, 'findAll', async () => []);
  const users = t.mock.method(db.User, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
  t.mock.method(db.HolidayCalendar, 'findOne', async () => null);
  t.mock.method(db.LeaveRequestDay, 'findAll', async () => []);
  t.mock.method(db.Holiday, 'findAll', async () => []);
  const repository = new AttendanceReportRepository();
  await repository.getMonthlyAttendanceReport({
    hostId: 7, filter: { userId: [43], attendanceTime: { from: 1, to: 2 } }, page: 1, limit: 10,
  }, 'UTC', empty);
  assertScoped(attendance.mock.calls[0].arguments[0].where, []);
  assertScoped(users.mock.calls[0].arguments[0].where, [], 'id');
});

test('last locations scope the attendance users before loading their GPS', async (t) => {
  const attendance = t.mock.method(db.Attendance, 'findAll', async () => [
    { toJSON: () => ({ userId: 42 }) },
  ]);
  const locations = t.mock.method(db.UserLastLocation, 'findAll', async () => []);
  await new GpsHistoryReportRepository().getLastLocationsReport({
    hostId: 7, filter: { userId: [42, 43], createdAt: { from: 1, to: 2 } }, userAccess: leader,
  });
  assertScoped(attendance.mock.calls[0].arguments[0].where, [42]);
  assert.deepEqual(locations.mock.calls[0].arguments[0].where.userId[Op.in], [42]);
});

test('target employee selection intersects team and requested users with the trusted scope', async (t) => {
  const team = t.mock.method(db.Team, 'findOne', async () => ({ id: 9, teamLeaderId: 44 }));
  const members = t.mock.method(db.TeamMember, 'findAll', async () => [{ userId: 42 }, { userId: 43 }]);
  const users = t.mock.method(db.User, 'findAll', async () => []);
  const repository = new TargetRepository();
  const transaction = {};
  await repository.findReportUsers(7, [42, 44], 9, transaction, leader);
  const where = users.mock.calls[0].arguments[0].where;
  assert.deepEqual(where[Op.and][0].id[Op.in], [42, 44]);
  assertScoped(where, [42], 'id');
  assert.equal(users.mock.calls[0].arguments[0].transaction, transaction);
  assert.equal(team.mock.calls[0].arguments[0].transaction, transaction);
  assert.equal(members.mock.calls[0].arguments[0].transaction, transaction);
  await repository.findReportUsers(7, [44], 9, transaction, { allowedUserIds: [44] });
  const leaderWhere = users.mock.calls[1].arguments[0].where;
  assert.deepEqual(leaderWhere[Op.and][0].id[Op.in], [44]);
  assertScoped(leaderWhere, [44], 'id');
  await repository.findReportUsers(7, undefined, undefined, {}, empty);
  assertScoped(users.mock.calls[2].arguments[0].where, [], 'id');
  await repository.findReportUsers(7, [], 9, {}, leader);
  assert.equal(users.mock.calls.length, 3);
});

test('raw aggregate and employee queries restrict scope before producing results', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE wd_user_daily_summary
      (hostId INTEGER, userId INTEGER, reportDate INTEGER, isDeleted INTEGER,
       attendanceStatus TEXT, totalVisits INTEGER, totalOrders INTEGER, totalPayments INTEGER);
    INSERT INTO wd_user_daily_summary VALUES
      (7, 42, 100, 0, 'Present', 2, 3, 4), (7, 43, 100, 0, 'Present', 20, 30, 40);
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, employeeCode TEXT,
      isDeleted INTEGER, isFieldAppUser INTEGER, accountStatus TEXT);
    INSERT INTO wd_users VALUES
      (42, 7, 'A', 'A', 0, 1, 'ACTIVE'), (43, 7, 'B', 'B', 0, 1, 'ACTIVE');
  `);
  let queries = 0;
  t.mock.method(db.sequelize, 'query', async (sql, options) => {
    queries += 1;
    for (const [key, value] of Object.entries(options.replacements)) {
      const replacement = Array.isArray(value) ? value.join(',') : String(value);
      sql = sql.replaceAll(`:${key}`, replacement);
    }
    return sqlite.prepare(sql).all().map((row) => ({ ...row }));
  });
  const trend = new ActivityTrendReportRepository();
  const scoped = await trend.getActivityTrendReport({ hostId: 7, fromDateUnix: 1, tillDateUnix: 200, userAccess: leader });
  assert.deepEqual(scoped, [{ reportDate: 100, attendance: 1, visits: 2, orders: 3, payments: 4 }]);
  const before = queries;
  assert.deepEqual(await trend.getActivityTrendReport({ hostId: 7, fromDateUnix: 1, tillDateUnix: 200, userAccess: empty }), []);
  assert.equal(queries, before);
  const employees = new EmployeePerformanceReportRepository();
  assert.deepEqual((await employees.getEmployees(7, undefined, leader)).map((row) => row.id), [42]);
  assert.deepEqual(await employees.getEmployees(7, 43, leader), []);
  assert.deepEqual(await employees.getEmployees(7, undefined, empty), []);
  assert.deepEqual((await employees.getEmployees(7, undefined, admin)).map((row) => row.id), [42, 43]);
});

test('GPS reports reject users outside the scope before database access', async () => {
  const scope = { hostId: 7, userAccess: leader };
  await assert.rejects(reportService.getAdminGpsHistoryReport({
    filter: { userId: 43, reportTime: { from: 1, to: 2 } },
  }, scope), (error) => error.code === 'USER_NOT_FOUND');
  await assert.rejects(reportService.getAdminGpsHistoryJourneyReport({
    filter: { userId: 43, createdAt: { from: 1, to: 2 } },
  }, scope), (error) => error.code === 'USER_NOT_FOUND');
});

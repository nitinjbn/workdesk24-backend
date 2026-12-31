require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models').default;
const teamRepository = require('../../src/modules/auth/repositories/team.repository').default;
const { parseTeamId, resolveTeamFilter } = require('../../src/modules/auth/services/team-filter.service');
const reportService = require('../../src/modules/reporting/services/report.service').default;
const hostSettings = require('../../src/shared/utils/host-settings.util');
const taskService = require('../../src/modules/task/services/task.service').default;
const taskRepository = require('../../src/modules/task/repositories/task.repository').default;
const { TaskController } = require('../../src/modules/task/controllers/task.controller');

const settings = { timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss' };

function stubTeam(t, members = [42, 43], teamLeaderId = null) {
  const team = t.mock.method(teamRepository, 'findEnabledTeam', async () => ({ id: 9, teamLeaderId }));
  const lookup = t.mock.method(teamRepository, 'findActiveMemberIds', async () => members.map((userId) => ({ userId })));
  return { team, lookup };
}

test('team scope validates IDs and intersects enabled host members with access scope', async (t) => {
  const { team, lookup } = stubTeam(t);
  const access = { allowedUserIds: [42, 99] };
  for (const id of [undefined, null, '', 0]) {
    assert.equal(await resolveTeamFilter(7, id, access), access);
  }
  assert.deepEqual(await resolveTeamFilter(7, '9', access), { allowedUserIds: [42] });
  assert.deepEqual(team.mock.calls[0].arguments, [7, 9, undefined]);
  assert.deepEqual(lookup.mock.calls[0].arguments, [7, 9, undefined]);
  assert.deepEqual(await resolveTeamFilter(7, 9, { allowedUserIds: [] }), { allowedUserIds: [] });
  for (const id of [-1, 1.5, '1e2', {}, [], true]) {
    await assert.rejects(resolveTeamFilter(7, id), (error) => error.statusCode === 400);
  }
});

test('shared team ID parser accepts integer strings and rejects invalid IDs', () => {
  assert.equal(parseTeamId('8'), 8);
  assert.equal(parseTeamId(8), 8);
  for (const id of [null, undefined, '', ' ', '0', 0, '-1', '1.5', '8x', '1e2', '9007199254740992', true, {}]) {
    assert.throws(() => parseTeamId(id), (error) =>
      error.statusCode === 400 && error.code === 'VALIDATION_ERROR' &&
      error.message === 'teamId must be a positive integer');
  }
});

test('team scope includes the leader once and still applies access restrictions', async (t) => {
  stubTeam(t, [42, 43, 41], 41);
  assert.deepEqual(await resolveTeamFilter(7, 9), { allowedUserIds: [42, 43, 41] });
  assert.deepEqual(await resolveTeamFilter(7, 9, { allowedUserIds: [41, 42] }), { allowedUserIds: [42, 41] });
  assert.deepEqual(await resolveTeamFilter(7, 9, { allowedUserIds: [42] }), { allowedUserIds: [42] });
});

test('a team with no active members still includes its leader', async (t) => {
  stubTeam(t, [], 41);
  assert.deepEqual(await resolveTeamFilter(7, 9), { allowedUserIds: [41] });
});

test('team lookup rejects missing or disabled teams and empty membership stays restricted', async (t) => {
  const { team, lookup } = stubTeam(t, []);
  assert.deepEqual(await resolveTeamFilter(7, 9), { allowedUserIds: [] });
  team.mock.mockImplementation(async () => null);
  await assert.rejects(resolveTeamFilter(7, 10), (error) => error.code === 'TEAM_NOT_FOUND');
  assert.equal(lookup.mock.callCount(), 1);
});

test('team repository queries are tenant-scoped and only include enabled records', async (t) => {
  const team = t.mock.method(db.Team, 'findOne', async () => null);
  const members = t.mock.method(db.TeamMember, 'findAll', async () => []);
  await teamRepository.findEnabledTeam(7, 9);
  await teamRepository.findActiveMemberIds(7, 9);
  assert.deepEqual(team.mock.calls[0].arguments[0].where, { id: 9, hostId: 7, isEnabled: 1, isDeleted: 0 });
  assert.deepEqual(team.mock.calls[0].arguments[0].attributes, ['id', 'teamLeaderId']);
  assert.deepEqual(members.mock.calls[0].arguments[0].where, { hostId: 7, teamId: 9, isEnabled: 1 });
});

test('team leader is forwarded to reports and admin task list without bypassing access', async (t) => {
  stubTeam(t, [42], 41);
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => settings);
  const attendance = require('../../src/modules/reporting/repositories/attendance-report.repository').default;
  const report = t.mock.method(attendance, 'getReport', async () => ({ data: [], pagination: {} }));
  const tasks = t.mock.method(taskRepository, 'listTasks', async () => ({ rows: [], count: 0 }));
  const userAccess = { allowedUserIds: [41, 42] };
  await reportService.getAttendanceReport({ filter: { teamId: 9 } }, { hostId: 7, userAccess });
  await taskService.listTasks({
    hostId: 7, userId: 8, isAdmin: true, teamFilterEnabled: true,
    userAccess, filters: { teamId: 9, assignedToUserId: 41 },
  });
  assert.deepEqual(report.mock.calls[0].arguments[0].userAccess.allowedUserIds, [42, 41]);
  assert.deepEqual(tasks.mock.calls[0].arguments[0].userAccess.allowedUserIds, [42, 41]);
  assert.equal(tasks.mock.calls[0].arguments[0].filters.assignedToUserId, 41);
});

test('employee performance includes eligible leaders and respects user and access filters', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, employeeCode TEXT,
      isDeleted INTEGER, isFieldAppUser INTEGER, accountStatus TEXT);
    INSERT INTO wd_users VALUES
      (41, 7, 'Leader', 'L', 0, 1, 'ACTIVE'),
      (42, 7, 'Member', 'M', 0, 1, 'ACTIVE'),
      (43, 7, 'Inactive', 'I', 0, 1, 'INACTIVE'),
      (44, 8, 'Other host', 'O', 0, 1, 'ACTIVE');
  `);
  stubTeam(t, [42, 43, 44], 41);
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => settings);
  t.mock.method(db.sequelize, 'query', async (sql, options) => {
    for (const [key, value] of Object.entries(options.replacements)) {
      sql = sql.replaceAll(`:${key}`, Array.isArray(value) ? value.join(',') : String(value));
    }
    return sqlite.prepare(sql).all().map((row) => ({ ...row }));
  });
  const repository = require('../../src/modules/reporting/repositories/employee-performance-report.repository').default;
  t.mock.method(repository, 'getDailyActivity', async () => []);
  t.mock.method(repository, 'getCustomerCreations', async () => []);
  const filters = { startDate: '2026-12-01', endDate: '2026-12-02', teamId: 9 };
  const scope = { hostId: 7, userAccess: { allowedUserIds: [41, 42, 43, 44] } };
  const report = await reportService.getEmployeePerformanceReport({ filters }, scope);
  assert.deepEqual(report.employees.map((employee) => employee.userId), [41, 42]);
  const leaderOnly = await reportService.getEmployeePerformanceReport({
    filters: { ...filters, userId: 41 },
  }, scope);
  assert.deepEqual(leaderOnly.employees.map((employee) => employee.userId), [41]);
  const denied = await reportService.getEmployeePerformanceReport({
    filters: { ...filters, userId: 41 },
  }, { hostId: 7, userAccess: { allowedUserIds: [42] } });
  assert.deepEqual(denied.employees, []);
  sqlite.exec('UPDATE wd_users SET isFieldAppUser = 0 WHERE id = 41');
  const ineligible = await reportService.getEmployeePerformanceReport({ filters }, scope);
  assert.deepEqual(ineligible.employees.map((employee) => employee.userId), [42]);
});

test('report services pass team restrictions to the correct report queries', async (t) => {
  stubTeam(t);
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => settings);
  const cases = [
    ['getAttendanceReport', 'attendance-report', 'getReport', 'userAccess'],
    ['getVisitsReport', 'visits-report', 'getVisitsReport', 'teamAccess'],
    ['getOrdersReport', 'orders-report', 'getOrdersReport', 'teamAccess'],
    ['getPaymentsReport', 'payments-report', 'getPaymentsReport', 'teamAccess'],
    ['getFeedbacksReport', 'feedbacks-report', 'getFeedbacksReport', 'teamAccess'],
    ['getImagesReport', 'images-report', 'getImagesReport', 'teamAccess'],
    ['getAllActivitiesReport', 'activity-logs-report', 'getAllActivitiesReport', 'userAccess'],
  ];
  for (const [serviceMethod, module, method, field] of cases) {
    await t.test(serviceMethod, async (t) => {
      const repo = require(`../../src/modules/reporting/repositories/${module}.repository`).default;
      const call = t.mock.method(repo, method, async () => ({ data: [], pagination: {} }));
      await reportService[serviceMethod]({ filter: { teamId: '9', userId: 44 } }, {
        hostId: 7, userAccess: { allowedUserIds: [42] },
      });
      const params = call.mock.calls[0].arguments[0];
      assert.equal(params.filter.userId, 44);
      assert.deepEqual(params[field], { allowedUserIds: field === 'teamAccess' ? [42, 43] : [42] });
    });
  }
  const gps = require('../../src/modules/reporting/repositories/gps-history-report.repository').default;
  const last = t.mock.method(gps, 'getLastLocationsReport', async () => ({ lastLocations: [] }));
  await reportService.getLastLocationsReport({ filter: { teamId: 9, userId: [44] } }, { hostId: 7, userAccess: { allowedUserIds: [42] } });
  assert.deepEqual(last.mock.calls[0].arguments[0].userAccess, { allowedUserIds: [42] });

  const attendance = require('../../src/modules/reporting/repositories/attendance-report.repository').default;
  const monthly = t.mock.method(attendance, 'getMonthlyAttendanceReport', async () => ({
    users: [], attendance: [], leaveDates: [], holidays: [], pagination: {},
  }));
  await reportService.getMonthlyAttendanceReport({
    filter: { teamId: 9, userId: [44], attendanceTime: { month: 12, year: 2026 } },
  }, { hostId: 7, userAccess: { allowedUserIds: [42] } });
  assert.deepEqual(monthly.mock.calls[0].arguments[0].filter.userId, [44]);
  assert.deepEqual(monthly.mock.calls[0].arguments[2], { allowedUserIds: [42] });
});

test('team constraints apply to the same records as userId, without changing related-record access', async (t) => {
  const cases = [
    ['visits-report', 'VisitsReportRepository', 'getVisitsReport', db.Visit, null],
    ['orders-report', 'OrdersReportRepository', 'getOrdersReport', db.Order, null],
    ['payments-report', 'PaymentsReportRepository', 'getPaymentsReport', db.Visit, 'payments'],
    ['feedbacks-report', 'FeedbacksReportRepository', 'getFeedbacksReport', db.Visit, 'feedbacks'],
    ['images-report', 'ImagesReportRepository', 'getImagesReport', db.Visit, 'images'],
  ];
  for (const [module, name, method, model, include] of cases) {
    await t.test(method, async (t) => {
      const count = t.mock.method(model, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
      const all = t.mock.method(model, 'findAll', async () => []);
      const Repository = require(`../../src/modules/reporting/repositories/${module}.repository`)[name];
      const repo = new Repository();
      const params = { hostId: 7, page: 1, limit: 10, filter: { userId: 44 }, teamAccess: { allowedUserIds: [42, 43] } };
      await repo[method](params);
      await repo[method]({ ...params, download: true });
      for (const call of [count.mock.calls[0], all.mock.calls[0]]) {
        const query = call.arguments[0];
        const where = include ? query.include.find((item) => item.as === include).where : query.where;
        assert.equal(where[Op.and][0].userId, 44);
        assert.deepEqual(where[Op.and][1].userId[Op.in], [42, 43]);
        if (include) assert.equal(query.where[Op.and], undefined);
      }
    });
  }
});

test('admin task list intersects team, assignees and access scope; app list remains unchanged', async (t) => {
  const { team } = stubTeam(t);
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => settings);
  const list = t.mock.method(taskRepository, 'listTasks', async () => ({ rows: [], count: 0 }));
  const payload = {
    hostId: 7, userId: 8, isAdmin: true, teamFilterEnabled: true,
    userAccess: { allowedUserIds: [42] }, filters: { teamId: 9, assignedToUserId: [42, 44] },
  };
  await taskService.listTasks(payload);
  assert.deepEqual(list.mock.calls[0].arguments[0].userAccess, { allowedUserIds: [42] });
  assert.deepEqual(list.mock.calls[0].arguments[0].filters.assignedToUserId, [42, 44]);
  await taskService.listTasks({ ...payload, isAdmin: false, teamFilterEnabled: false });
  assert.equal(team.mock.callCount(), 1);
});

test('task query combines an empty team with an existing assignee filter before pagination', async (t) => {
  const query = t.mock.method(db.Task, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
  await taskRepository.listTasks({
    hostId: 7, userId: 8, isAdmin: true, userAccess: { allowedUserIds: [] },
    filters: { assignedToUserId: [42, 44] }, page: 1, limit: 10,
    sortBy: 'createdAt', sortOrder: 'DESC', overdueCutoff: 1,
  });
  const options = query.mock.calls[0].arguments[0];
  assert.deepEqual(options.where[Op.and][0].assignedToUserId[Op.in], [42, 44]);
  assert.deepEqual(options.where[Op.and][1].assignedToUserId[Op.in], []);
  assert.equal(options.limit, 10);
});

test('task controllers preserve nested and top-level filters and enable team filtering only for admin', async (t) => {
  const call = t.mock.method(taskService, 'listTasks', async () => ({ tasks: [], pagination: {} }));
  const context = { isAdminUser: true, isTeamLeader: false, allowedUsers: [] };
  for (const [scope, body, enabled] of [
    ['admin', { filters: { teamId: 9 } }, true],
    ['admin', { teamId: 9 }, true],
    ['app', { filters: { teamId: 9 }, teamFilterEnabled: true }, false],
  ]) {
    const controller = new TaskController(scope);
    await controller.getTasks({ user: { hostId: 7, id: 8, isAdminUser: 1 }, context, body },
      { json() {} }, assert.ifError);
    const payload = call.mock.calls.at(-1).arguments[0];
    assert.equal(payload.filters.teamId, 9);
    assert.equal(payload.teamFilterEnabled, enabled);
  }
});

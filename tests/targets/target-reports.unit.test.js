require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const targetController = require('../../src/modules/targets/controllers/target.controller').default;
const targetService = require('../../src/modules/targets/services/target.service').default;
const { EmployeeTarget, EmployeeTargetRevision, EmployeeTargetAssignment, UserDailySummary } = require('../../src/models');
const { Op } = require('sequelize');
const { formatDateTimeFieldsBySettings } = require('../../src/shared/utils/date-time-format.util');
const teamRepository = require('../../src/modules/auth/repositories/team.repository').default;
const { User } = require('../../src/models');

const actor = { hostId: 7, id: 8 };
const settings = async () => ({
  timeZone: 'Asia/Kolkata',
  dateTimeFormat: 'YYYY-MM-DD HH:mm:ss',
  dateFormat: 'YYYY-MM-DD',
  timeFormat: 'HH:mm:ss',
});

function fixture(overrides = {}) {
  const users = overrides.users ?? [
    { id: 47, name: 'Rahul Sharma', profileImageUrl: null },
    { id: 56, name: 'Priya Singh', profileImageUrl: 'https://example.test/priya.jpg' },
  ];
  const targets = overrides.targets ?? [];
  const assignments = overrides.assignments ?? [];
  const summaries = overrides.summaries ?? [];
  const revisions = overrides.revisions ?? targets.map((target) => ({
    targetId: target.id, effectiveFrom: target.startDate ?? target.startMonth, effectiveTo: null,
    applicableToAllUsers: target.applicableToAllUsers, totalOrders: target.totalOrders,
    totalOrderAmount: target.totalOrderAmount, totalVisits: target.totalVisits,
    totalNewCustomers: target.totalNewCustomers,
  }));
  const assignmentRows = assignments.map((row) => ({
    ...row,
    effectiveFrom: Object.hasOwn(row, 'effectiveFrom') ? row.effectiveFrom :
      (targets.find((target) => target.id === row.targetId)?.startDate ??
        targets.find((target) => target.id === row.targetId)?.startMonth),
    effectiveTo: row.effectiveTo ?? null,
  }));
  const repo = {
    readTransaction: async (work) => work({ marker: 'read' }),
    findReportTeam: async () => overrides.team ?? { id: 2 },
    findReportUsers: async (_hostId, userIds, _teamId, _transaction, scope) =>
      users.filter((user) => (!userIds || userIds.includes(Number(user.id))) &&
        (scope.allowedUserIds === null || scope.allowedUserIds.includes(Number(user.id)))),
    findReportTargets: async (hostId, createdByUserId, period, start, end) => targets.filter((target) => {
      const from = period === 'DAILY' ? target.startDate : target.startMonth;
      const to = period === 'DAILY' ? target.endDate : target.endMonth;
      const creator = Object.hasOwn(target, 'createdByUserId') ? target.createdByUserId : 8;
      return (target.hostId ?? 7) === hostId && (createdByUserId === null || creator === createdByUserId) &&
        !target.isDeleted && (!target.targetPeriod || target.targetPeriod === period) &&
        from != null && from < end && (to == null || to >= start);
    }),
    findReportRevisions: async (_hostId, ids, start, end) => revisions.filter((row) =>
      !row.isDeleted && ids.includes(row.targetId) &&
      row.effectiveFrom < end && (row.effectiveTo == null || row.effectiveTo > start)),
    findReportAssignments: async (_hostId, ids, start, end) => assignmentRows.filter((row) =>
      !row.isDeleted && ids.includes(row.targetId) &&
      (row.effectiveFrom == null || row.effectiveFrom < end) &&
      (row.effectiveTo == null || row.effectiveTo > start)),
    findReportSummaries: async (_hostId, ids, start, end) => summaries.filter((row) =>
      !row.isDeleted && ids.includes(Number(row.userId)) && Number(row.reportDate) >= start && Number(row.reportDate) < end),
  };
  const service = new TargetService(repo, overrides.settings ?? settings);
  for (const method of ['dailyReport', 'dailyHistory', 'monthlyReport', 'monthlyHistory']) {
    const original = service[method].bind(service);
    service[method] = (actor, body, scope = { allowedUserIds: null }) => original(actor, body, scope);
  }
  return service;
}

test('all four reports include only targets created by the authenticated user', async () => {
  const date = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const targets = [
    ['DAILY', 8, 10, true, 7],
    ['DAILY', 9, 70, true, 7],
    ['DAILY', 8, 3, false, 7],
    ['DAILY', 8, 900, true, 9],
    ['DAILY', null, 900, true, 7],
    ['MONTHLY', 8, 20, true, 7],
    ['MONTHLY', 9, 50, true, 7],
    ['MONTHLY', 8, 5, false, 7],
    ['MONTHLY', 8, 900, true, 9],
    ['MONTHLY', null, 900, true, 7],
  ].map(([targetPeriod, createdByUserId, totalOrders, applicableToAllUsers, hostId], index) => ({
    id: index + 1, hostId, targetPeriod, createdByUserId, totalOrders, applicableToAllUsers,
    startDate: targetPeriod === 'DAILY' ? date : null,
    startMonth: targetPeriod === 'MONTHLY' ? date : null,
    endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0,
  }));
  const service = fixture({
    targets,
    assignments: [{ targetId: 3, userId: 47 }, { targetId: 8, userId: 47 }],
    summaries: [{ userId: 47, reportDate: date, totalOrders: 4 }],
  });
  const scope = { allowedUserIds: [47] };
  for (const [method, filters, dataField, ownTotal, otherTotal] of [
    ['dailyReport', { reportDate: '2025-01-01', teamId: 2 }, 'employees', 13, 70],
    ['dailyHistory', { userId: 47, startDate: '2025-01-01', endDate: '2025-01-01', teamId: 2 }, 'dailyData', 13, 70],
    ['monthlyReport', { reportMonth: '2025-01', teamId: 2 }, 'employees', 25, 50],
    ['monthlyHistory', { userId: 47, startMonth: '2025-01', endMonth: '2025-01', teamId: 2 }, 'monthlyData', 25, 50],
  ]) {
    const body = { filters, createdByUserId: 9 };
    const own = await service[method](actor, body, scope);
    assert.equal(own[dataField].length, 1, method);
    assert.equal(own[dataField][0].targets.totalOrders.target, ownTotal, method);
    assert.equal(own[dataField][0].targets.totalOrders.achieved, 4, method);
    const ownChart = dataField === 'employees' ? own.charts.totalOrders : own.charts.totalOrders.data[0];
    assert.equal(ownChart.target, ownTotal, method);
    assert.equal(ownChart.achieved, 4, method);
    const other = await service[method]({ hostId: 7, id: 9 }, body, scope);
    assert.equal(other[dataField][0].targets.totalOrders.target, otherTotal, method);
    const empty = await service[method]({ hostId: 7, id: 10 }, body, scope);
    assert.deepEqual(empty[dataField], [], method);
    assert.equal(empty.pagination.total, 0, method);
  }
});

test('all four report controllers use the authenticated creator, not body IDs', async (t) => {
  const body = { createdByUserId: 99, hostId: 99, filters: { createdByUserId: 99 } };
  for (const method of ['dailyReport', 'dailyHistory', 'monthlyReport', 'monthlyHistory']) {
    const call = t.mock.method(targetService, method, async () => ({}));
    for (const [id, isAdminUser, authContext] of [
      [8, true, undefined],
      [9, false, undefined],
      [10, true, { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' }],
    ]) {
      const req = {
        user: { hostId: 7, id }, context: { isAdminUser, allowedUsers: [47] },
        authContext, body,
      };
      await targetController[method](req, { json() {} }, assert.ifError);
      assert.deepEqual(call.mock.calls.at(-1).arguments[0], { hostId: 7, id });
    }
  }
});

test('app histories report only the authenticated employee across target creators within the host', async (t) => {
  const date = moment.tz('2025-01-01', 'Asia/Kolkata').unix();
  const employee = { hostId: 7, id: 47 };
  const targets = ['DAILY', 'MONTHLY'].flatMap((targetPeriod, index) =>
    [
      { createdByUserId: 8, applicableToAllUsers: true, totalOrders: 10 },
      { createdByUserId: 9, applicableToAllUsers: false, totalOrders: 5 },
      { createdByUserId: 9, applicableToAllUsers: false, totalOrders: 90 },
      { createdByUserId: 8, hostId: 99, applicableToAllUsers: true, totalOrders: 900 },
    ].map((target, offset) => ({
      ...target, id: index * 4 + offset + 1, targetPeriod,
      startDate: targetPeriod === 'DAILY' ? date : null,
      startMonth: targetPeriod === 'MONTHLY' ? date : null,
      endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
      totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0,
    }))
  );
  const service = fixture({
    targets,
    assignments: [
      { targetId: 2, userId: 47 }, { targetId: 3, userId: 56 },
      { targetId: 6, userId: 47 }, { targetId: 7, userId: 56 },
    ],
    summaries: [
      { userId: 47, reportDate: date, totalOrders: 4 },
      { userId: 56, reportDate: date, totalOrders: 999 },
    ],
  });
  const findUsers = t.mock.method(service.repo, 'findReportUsers', service.repo.findReportUsers);
  const findSummaries = t.mock.method(service.repo, 'findReportSummaries', service.repo.findReportSummaries);
  for (const [method, filters, field] of [
    ['appDailyHistory', { startDate: '2025-01-01', endDate: '2025-01-01' }, 'dailyData'],
    ['appMonthlyHistory', { startMonth: '2025-01', endMonth: '2025-01' }, 'monthlyData'],
  ]) {
    const result = await service[method](employee, {
      hostId: 99, userId: 56, createdByUserId: 9,
      filters: { ...filters, userId: [56], createdByUserId: 9, hostId: 99 },
    });
    assert.equal(result.userId, 47);
    assert.equal(result[field].length, 1);
    assert.equal(result[field][0].targets.totalOrders.target, 15);
    assert.equal(result[field][0].targets.totalOrders.achieved, 4);
    assert.equal(result.charts.totalOrders.data[0].target, 15);
    assert.equal(result.charts.totalOrders.data[0].achieved, 4);
    assert.deepEqual(findUsers.mock.calls.at(-1).arguments, [
      7, [47], undefined, { marker: 'read' }, { allowedUserIds: [47] },
    ]);
    assert.deepEqual(findSummaries.mock.calls.at(-1).arguments.slice(0, 2), [7, [47]]);
  }
});

test('app histories independently default omitted boundaries in the reporting timezone', async (t) => {
  t.mock.method(moment, 'now', () => Date.parse('2026-12-31T20:00:00Z'));
  const service = fixture();
  for (const [method, start, end, today, earlier] of [
    ['appDailyHistory', 'startDate', 'endDate', '2027-01-01', '2026-12-31'],
    ['appMonthlyHistory', 'startMonth', 'endMonth', '2027-01', '2026-12'],
  ]) {
    for (const body of [{}, { filters: {} }, { filters: { [end]: today } }]) {
      const result = await service[method]({ hostId: 7, id: 47 }, body);
      assert.deepEqual(result.filters, { [start]: today, [end]: today });
    }
    const result = await service[method]({ hostId: 7, id: 47 }, { filters: { [start]: earlier } });
    assert.deepEqual(result.filters, { [start]: earlier, [end]: today });
  }
});

test('app histories retain team validation, date validation, pagination and download', async (t) => {
  const date = moment.tz('2025-01-01', 'Asia/Kolkata').unix();
  const service = fixture({
    targets: ['DAILY', 'MONTHLY'].map((targetPeriod, index) => ({
      id: index + 1, targetPeriod, applicableToAllUsers: true,
      startDate: targetPeriod === 'DAILY' ? date : null,
      startMonth: targetPeriod === 'MONTHLY' ? date : null,
      endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
      totalOrders: 10, totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0,
    })),
  });
  const findUsers = t.mock.method(service.repo, 'findReportUsers', service.repo.findReportUsers);
  const employee = { hostId: 7, id: 47 };
  for (const [method, start, end, first, last, field, countField] of [
    ['appDailyHistory', 'startDate', 'endDate', '2025-01-01', '2025-01-02', 'dailyData', 'totalTargetDays'],
    ['appMonthlyHistory', 'startMonth', 'endMonth', '2025-01', '2025-02', 'monthlyData', 'totalTargetMonths'],
  ]) {
    const body = { page: 2, limit: 1, filters: { [start]: first, [end]: last, teamId: '2' } };
    const paged = await service[method](employee, body);
    assert.equal(paged[field].length, 1);
    assert.equal(paged.pagination.total, 2);
    assert.equal(paged.summary[countField], 2);
    assert.equal(paged.charts.totalOrders.data.length, 2);
    assert.equal(findUsers.mock.calls.at(-1).arguments[2], 2);
    const download = await service[method](employee, { ...body, download: true });
    assert.equal(download[field].length, 2);
    assert.equal(Object.hasOwn(download, 'pagination'), false);
    for (const invalidBody of [
      [], { filters: null }, { filters: [] },
      { filters: { [start]: '' } }, { filters: { [end]: null } },
      { filters: { [start]: '2025-99-99' } },
      { filters: { [start]: last, [end]: first } },
      { filters: { ...body.filters, teamId: 'invalid' } },
    ]) {
      await assert.rejects(service[method](employee, invalidBody),
        (error) => error.code === 'VALIDATION_ERROR');
    }
    await assert.rejects(service[method]({ hostId: 7, id: NaN }, body),
      (error) => error.statusCode === 401 || error.code === 'AUTH_REQUIRED');
  }
  findUsers.mock.mockImplementation(async () => []);
  await assert.rejects(service.appDailyHistory(employee, {
    filters: { startDate: '2025-01-01', endDate: '2025-01-01', teamId: 2 },
  }), (error) => error.code === 'USER_NOT_FOUND');
});

test('app target routes use self-history controllers without requiring admin context', async (t) => {
  const router = require('../../src/routes/v1/app/targets.routes').default;
  for (const [path, method, message] of [
    ['/dailyTargetsHistory', 'appDailyHistory', 'Daily target history retrieved successfully'],
    ['/monthlyTargetsHistory', 'appMonthlyHistory', 'Monthly target history retrieved successfully'],
  ]) {
    const data = { userId: 47 };
    const call = t.mock.method(targetService, method, async () => data);
    const body = { hostId: 99, filters: { userId: 56 } };
    const route = router.stack.find((layer) => layer.route?.path === path).route;
    assert.equal(route.methods.post, true);
    let response;
    await route.stack[0].handle(
      { user: { hostId: 7, id: 47 }, body },
      { json(value) { response = value; } },
      assert.ifError
    );
    assert.deepEqual(call.mock.calls[0].arguments, [{ hostId: 7, id: 47 }, body]);
    assert.deepEqual(response, { success: true, message, data });
    const failure = new Error('Report failed');
    call.mock.mockImplementation(async () => { throw failure; });
    let forwarded;
    await route.stack[0].handle(
      { user: { hostId: 7, id: 47 }, body },
      { json() { assert.fail('Errors must not return success'); } },
      (error) => { forwarded = error; }
    );
    assert.equal(forwarded, failure);
  }
});

test('all target reports parse and validate team IDs before filtering users', async (t) => {
  const scope = { allowedUserIds: [47] };
  for (const [method, filters, userIds] of [
    ['dailyReport', { userId: null, reportDate: '2026-12-26' }, undefined],
    ['dailyHistory', { userId: 47, startDate: '2026-12-26', endDate: '2026-12-26' }, [47]],
    ['monthlyReport', { userId: null, reportMonth: '2026-12' }, undefined],
    ['monthlyHistory', { userId: 47, startMonth: '2026-12', endMonth: '2026-12' }, [47]],
  ]) {
    const service = fixture();
    const findTeam = t.mock.method(service.repo, 'findReportTeam', async () => ({ id: 8 }));
    const findUsers = t.mock.method(service.repo, 'findReportUsers', async () => [{ id: 47, name: 'Rahul' }]);
    for (const teamId of ['8', 8]) {
      await service[method](actor, {
        page: 1, limit: 10, hostId: 1, filters: { ...filters, teamId }, download: false,
      }, scope);
      assert.deepEqual(findTeam.mock.calls.at(-1).arguments, [7, 8, { marker: 'read' }], method);
      assert.deepEqual(findUsers.mock.calls.at(-1).arguments, [7, userIds, 8, { marker: 'read' }, scope], method);
    }
    for (const teamId of [null, undefined]) {
      await service[method](actor, { filters: { ...filters, teamId } }, scope);
      assert.equal(findUsers.mock.calls.at(-1).arguments[2], undefined, method);
    }
    for (const teamId of ['', ' ', '0', '-1', '1.5', '8x', '1e2', '9007199254740992', 0, true, {}]) {
      await assert.rejects(
        service[method](actor, { filters: { ...filters, teamId } }, scope),
        (error) => error.code === 'VALIDATION_ERROR' && error.message === 'teamId must be a positive integer',
        `${method}: teamId ${JSON.stringify(teamId)}`
      );
    }
    assert.equal(findTeam.mock.callCount(), 2, method);
  }
});

test('all four target reports include an eligible team leader within the user access scope', async (t) => {
  const date = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const targets = ['DAILY', 'MONTHLY'].map((targetPeriod, index) => ({
    id: index + 1, targetPeriod, applicableToAllUsers: true,
    startDate: targetPeriod === 'DAILY' ? date : null,
    startMonth: targetPeriod === 'MONTHLY' ? date : null,
    endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrders: 10, totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0,
  }));
  const service = fixture({ targets });
  const repository = new TargetRepository();
  service.repo.findReportUsers = repository.findReportUsers.bind(repository);
  t.mock.method(teamRepository, 'findEnabledTeam', async () => ({ id: 2, teamLeaderId: 47 }));
  t.mock.method(teamRepository, 'findActiveMemberIds', async () => [{ userId: 56 }]);
  t.mock.method(User, 'findAll', async ({ where }) => {
    const conditions = where[Op.and] ?? [where];
    return [{ id: 47, name: 'Leader' }, { id: 56, name: 'Member' }].filter((user) =>
      conditions.every((condition) => !condition.id || condition.id[Op.in].includes(user.id))
    );
  });
  const scope = { allowedUserIds: [47, 56] };
  const daily = await service.dailyReport(actor, { filters: { teamId: 2, reportDate: '2025-01-01' } }, scope);
  const monthly = await service.monthlyReport(actor, { filters: { teamId: 2, reportMonth: '2025-01' } }, scope);
  assert.deepEqual(daily.employees.map((employee) => employee.userId), [47, 56]);
  assert.deepEqual(monthly.employees.map((employee) => employee.userId), [47, 56]);
  const dailyHistory = await service.dailyHistory(actor, {
    filters: { teamId: 2, userId: 47, startDate: '2025-01-01', endDate: '2025-01-01' },
  }, scope);
  const monthlyHistory = await service.monthlyHistory(actor, {
    filters: { teamId: 2, userId: 47, startMonth: '2025-01', endMonth: '2025-01' },
  }, scope);
  assert.equal(dailyHistory.userId, 47);
  assert.equal(monthlyHistory.userId, 47);
  const limited = await service.dailyReport(actor, {
    filters: { teamId: 2, reportDate: '2025-01-01' },
  }, { allowedUserIds: [56] });
  assert.deepEqual(limited.employees.map((employee) => employee.userId), [56]);
});

test('target reports scope employees, charts and history to allowed users', async () => {
  const date = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const service = fixture({
    targets: [
      { id: 1, targetPeriod: 'DAILY', applicableToAllUsers: true, startDate: date, endDate: null,
        timeZone: 'Asia/Kolkata', totalOrders: 10, totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0 },
      { id: 2, targetPeriod: 'MONTHLY', applicableToAllUsers: true, startMonth: date, endMonth: null,
        timeZone: 'Asia/Kolkata', totalOrders: 20, totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0 },
    ],
    summaries: [
      { userId: 47, reportDate: date, totalOrders: 3 },
      { userId: 56, reportDate: date, totalOrders: 9 },
    ],
  });
  const scope = { allowedUserIds: [47] };
  for (const [method, filters, target] of [
    ['dailyReport', { reportDate: '2025-01-01' }, 10],
    ['monthlyReport', { reportMonth: '2025-01' }, 20],
  ]) {
    const report = await service[method](actor, { filters, allowedUsers: [56], limit: 1 }, scope);
    assert.deepEqual(report.employees.map((employee) => employee.userId), [47]);
    assert.equal(report.pagination.total, 1);
    assert.equal(report.charts.totalOrders.target, target);
    assert.equal(report.charts.totalOrders.achieved, 3);
    const filtered = await service[method](actor, { filters: { ...filters, userId: [47, 56] } }, scope);
    assert.deepEqual(filtered.employees.map((employee) => employee.userId), [47]);
    const denied = await service[method](actor, { filters: { ...filters, userId: 56 } }, scope);
    assert.equal(denied.pagination.total, 0);
    const empty = await service[method](actor, { filters }, { allowedUserIds: [] });
    assert.equal(empty.pagination.total, 0);
    assert.equal(empty.charts.totalOrders.target, 0);
  }
  for (const [method, filters] of [
    ['dailyHistory', { userId: 56, startDate: '2025-01-01', endDate: '2025-01-01' }],
    ['monthlyHistory', { userId: 56, startMonth: '2025-01', endMonth: '2025-01' }],
  ]) {
    await assert.rejects(service[method](actor, { filters }, scope), (error) => error.code === 'USER_NOT_FOUND');
    await assert.rejects(service[method](actor, { filters: { ...filters, userId: 47 } }, { allowedUserIds: [] }),
      (error) => error.code === 'USER_NOT_FOUND');
  }
});

test('daily consolidated report combines metrics, excludes missing summaries, and keeps charts independent of pagination', async () => {
  const date = moment.tz('2026-12-19', 'Asia/Kolkata').startOf('day').unix();
  const service = fixture({
    targets: [
      {
        id: 1,
        applicableToAllUsers: true,
        startDate: date,
        endDate: null,
        startMonth: null,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 10,
        totalOrderAmount: 10000,
        totalVisits: 0,
        totalNewCustomers: 5,
      },
    ],
    summaries: [
      { userId: 47, reportDate: date, totalOrders: 8, orderAmount: 8000, totalVisits: 0, totalCustomersCreated: 3 },
      { userId: 56, reportDate: date, totalOrders: 4, orderAmount: 4000, totalVisits: 0, totalCustomersCreated: 1 },
    ],
  });
  const pageOne = await service.dailyReport(actor, {
    filters: { reportDate: '2026-12-19' }, page: 1, limit: 1,
  });
  assert.equal(pageOne.summary.totalEmployees, 2);
  assert.equal(pageOne.pagination.total, 2);
  assert.equal(pageOne.employees.length, 1);
  assert.equal(pageOne.employees[0].targets.totalOrders.target, 10);
  assert.equal(pageOne.employees[0].targets.totalVisits.target, 0);
  assert.equal(pageOne.employees[0].targets.totalVisits.achievementPercentage, 0);
  assert.equal(pageOne.employees[0].targets.totalOrders.remaining, 2);

  const pageTwo = await service.dailyReport(actor, {
    filters: { reportDate: '2026-12-19' }, page: 2, limit: 1,
  });
  assert.deepEqual(pageTwo.charts, pageOne.charts);
  assert.deepEqual(pageTwo.summary, pageOne.summary);
  assert.equal(pageTwo.charts.totalOrders.target, 20);
  assert.equal(pageTwo.charts.totalOrders.achieved, 12);
  assert.equal(pageTwo.employees[0].userId, 56);
});

test('daily history resolves revisions and returns metric-specific chart series', async () => {
  const first = moment.tz('2026-12-17', 'Asia/Kolkata').startOf('day').unix();
  const revised = moment.tz('2026-12-18', 'Asia/Kolkata').startOf('day').unix();
  const service = fixture({
    users: [{ id: 47, name: 'Rahul Sharma', profileImageUrl: null }],
    targets: [
      {
        id: 1,
        applicableToAllUsers: false,
        startDate: first,
        endDate: revised - 86400,
        startMonth: null,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 10,
        totalOrderAmount: 10000,
        totalVisits: 8,
        totalNewCustomers: 5,
      },
      {
        id: 2,
        applicableToAllUsers: false,
        startDate: revised,
        endDate: null,
        startMonth: null,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 12,
        totalOrderAmount: 12000,
        totalVisits: 9,
        totalNewCustomers: 6,
      },
    ],
    assignments: [
      { targetId: 1, userId: 47 },
      { targetId: 2, userId: 47 },
    ],
    summaries: [
      { userId: 47, reportDate: first, totalOrders: 8, orderAmount: 8000, totalVisits: 6, totalCustomersCreated: 3 },
      { userId: 47, reportDate: revised, totalOrders: 12, orderAmount: 13000, totalVisits: 9, totalCustomersCreated: 6 },
    ],
  });
  const result = await service.dailyHistory(actor, {
    filters: { userId: 47, startDate: '2026-12-17', endDate: '2026-12-18' },
  });
  assert.equal(result.dailyData.length, 2);
  assert.equal(result.dailyData[0].targets.totalOrders.target, 12);
  assert.equal(result.dailyData[1].targets.totalOrders.target, 10);
  assert.equal(result.charts.totalOrders.data[0].achieved, 12);
  assert.equal(result.charts.orderAmount.data[0].target, 12000);
});

test('daily history uses host date format with Kolkata reporting boundaries', async () => {
  for (const [timeZone, dateFormat, expected] of [
    ['Asia/Kolkata', 'DD/MM/YYYY', '01/02/2025'],
    ['America/Los_Angeles', 'MMM DD, YYYY', 'Feb 01, 2025'],
  ]) {
    const start = moment.tz('2025-01-30', timeZone).startOf('day').unix();
    const service = fixture({
      settings: async () => ({ timeZone, dateFormat, dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }),
      users: [{ id: 47, name: 'Rahul', profileImageUrl: null }],
      targets: [{
        id: 1, targetPeriod: 'DAILY', applicableToAllUsers: true, startDate: start,
        endDate: null, startMonth: null, endMonth: null, timeZone,
        totalOrders: 3, totalOrderAmount: 10, totalVisits: 2, totalNewCustomers: 1,
      }],
    });
    const result = await service.dailyHistory(actor, {
      page: 1, limit: 1,
      filters: { userId: 47, startDate: '2025-01-31', endDate: '2025-02-01' },
    });
    assert.equal(result.dailyData[0].reportDate, expected);
    assert.equal(result.dailyData[0].reportDate, formatDateTimeFieldsBySettings({
      reportDate: moment.tz('2025-02-01', 'Asia/Kolkata').startOf('day').unix(),
    }, { timeZone: 'Asia/Kolkata', dateFormat, dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }).reportDate);
    assert.equal(result.pagination.total, 2);
    assert.deepEqual(result.charts.totalOrders.data.map((point) => point.date), ['2025-02-01', '2025-01-31']);
    assert.deepEqual(result.filters, { startDate: '2025-01-31', endDate: '2025-02-01' });
  }
});

test('monthly consolidated report uses month-to-date and full-month achievement boundaries', async () => {
  const month = moment.tz('2026-12-01', 'Asia/Kolkata').startOf('month').unix();
  const service = fixture({
    targets: [
      {
        id: 10,
        applicableToAllUsers: true,
        startDate: null,
        endDate: null,
        startMonth: month,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 100,
        totalOrderAmount: 100000,
        totalVisits: 80,
        totalNewCustomers: 50,
      },
    ],
    summaries: [
      { userId: 47, reportDate: month, totalOrders: 95, orderAmount: 95000, totalVisits: 75, totalCustomersCreated: 40 },
    ],
  });
  const result = await service.monthlyReport(actor, {
    filters: { reportMonth: '2026-12' }, page: 1, limit: 20,
  });
  assert.equal(result.employees.length, 2);
  assert.equal(result.employees[0].targets.totalOrders.target, 100);
  assert.equal(result.employees[0].targets.totalOrders.achieved, 95);
  assert.equal(result.charts.totalOrders.target, 200);
  assert.equal(result.charts.totalOrders.achieved, 95);
});

test('monthly history sums overlapping targets without duplicate month rows and validates host ownership', async () => {
  const october = moment.tz('2026-10-01', 'Asia/Kolkata').startOf('month').unix();
  const december = moment.tz('2026-12-01', 'Asia/Kolkata').startOf('month').unix();
  const service = fixture({
    users: [{ id: 47, name: 'Rahul Sharma', profileImageUrl: null }],
    targets: [
      {
        id: 20,
        applicableToAllUsers: false,
        startDate: null,
        endDate: null,
        startMonth: october,
        endMonth: december,
        timeZone: 'Asia/Kolkata',
        totalOrders: 100,
        totalOrderAmount: 100000,
        totalVisits: 80,
        totalNewCustomers: 50,
      },
      {
        id: 21,
        applicableToAllUsers: false,
        startDate: null,
        endDate: null,
        startMonth: december,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 120,
        totalOrderAmount: 120000,
        totalVisits: 90,
        totalNewCustomers: 60,
      },
    ],
    assignments: [
      { targetId: 20, userId: 47 },
      { targetId: 21, userId: 47 },
    ],
  });
  const result = await service.monthlyHistory(actor, {
    filters: { userId: 47, startMonth: '2026-10', endMonth: '2026-12' },
  });
  assert.equal(result.summary.totalTargetMonths, 3);
  assert.equal(result.monthlyData[0].targets.totalOrders.target, 220);
  assert.equal(result.charts.totalOrders.data.length, 3);

  await assert.rejects(
    fixture({ users: [] }).monthlyHistory(actor, {
      filters: { userId: 999, startMonth: '2026-10', endMonth: '2026-12' },
    }),
    (error) => error.statusCode === 404
  );
});

test('monthly history formats Kolkata report months and preserves chart months', async () => {
  for (const timeZone of ['Asia/Kolkata', 'America/Los_Angeles']) {
    const start = moment.tz('2025-11-01', timeZone).startOf('month').unix();
    const hostSettings = {
      timeZone, dateFormat: 'DD/MM/YYYY', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm',
    };
    const service = fixture({
      settings: async () => hostSettings,
      users: [{ id: 47, name: 'Rahul', profileImageUrl: null }],
      targets: [{
        id: 1, targetPeriod: 'MONTHLY', applicableToAllUsers: true, startDate: null,
        endDate: null, startMonth: start, endMonth: null, timeZone,
        totalOrders: 3, totalOrderAmount: 10, totalVisits: 2, totalNewCustomers: 1,
      }],
    });
    const result = await service.monthlyHistory(actor, {
      page: 1, limit: 1,
      filters: { userId: 47, startMonth: '2025-12', endMonth: '2026-01' },
    });
    assert.equal(result.monthlyData[0].reportMonth, 'Jan 2026');
    assert.equal(result.monthlyData[0].reportMonth, formatDateTimeFieldsBySettings({
      reportMonth: moment.tz('2026-01-01', 'Asia/Kolkata').startOf('month').unix(),
    }, { ...hostSettings, timeZone: 'Asia/Kolkata' }).reportMonth);
    assert.equal(result.pagination.total, 2);
    assert.deepEqual(result.charts.totalOrders.data.map((point) => point.month), ['2026-01', '2025-12']);
    assert.deepEqual(result.filters, { startMonth: '2025-12', endMonth: '2026-01' });
  }
});

test('history target metrics match consolidated calculations, including zero and exceeded targets', async () => {
  const start = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const target = {
    applicableToAllUsers: true, endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrders: 3, totalOrderAmount: 10, totalVisits: 0, totalNewCustomers: 5,
  };
  const service = fixture({
    users: [{ id: 47, name: 'Rahul', profileImageUrl: null }],
    targets: [
      { ...target, id: 1, targetPeriod: 'DAILY', startDate: start, startMonth: null },
      { ...target, id: 2, targetPeriod: 'MONTHLY', startDate: null, startMonth: start },
    ],
    summaries: [
      { userId: 47, reportDate: start, totalOrders: 2, orderAmount: 15, totalVisits: 2, totalCustomersCreated: 0 },
    ],
  });
  const daily = await service.dailyHistory(actor, {
    filters: { userId: 47, startDate: '2025-01-01', endDate: '2025-01-02' },
  });
  const monthly = await service.monthlyHistory(actor, {
    filters: { userId: 47, startMonth: '2025-01', endMonth: '2025-02' },
  });
  const dailyConsolidated = await service.dailyReport(actor, { filters: { reportDate: '2025-01-01' } });
  const monthlyConsolidated = await service.monthlyReport(actor, { filters: { reportMonth: '2025-01' } });

  for (const [history, consolidated] of [
    [daily.dailyData[1], dailyConsolidated.employees[0]],
    [monthly.monthlyData[1], monthlyConsolidated.employees[0]],
  ]) {
    assert.deepEqual(history.targets, consolidated.targets);
    assert.deepEqual(history.targets.totalOrders, {
      target: 3, achieved: 2, remaining: 1, achievementPercentage: 66.67,
    });
    assert.deepEqual(history.targets.orderAmount, {
      target: 10, achieved: 15, remaining: 0, achievementPercentage: 150,
    });
    assert.deepEqual(history.targets.totalVisits, {
      target: 0, achieved: 2, remaining: 0, achievementPercentage: 0,
    });
  }
  assert.deepEqual(daily.dailyData[0].targets.totalOrders, {
    target: 3, achieved: 0, remaining: 3, achievementPercentage: 0,
  });
  assert.deepEqual(monthly.monthlyData[0].targets.totalOrders, {
    target: 3, achieved: 0, remaining: 3, achievementPercentage: 0,
  });
  assert.deepEqual(daily.charts.totalOrders.data[1], { date: '2025-01-01', target: 3, achieved: 2 });
  assert.deepEqual(monthly.charts.totalOrders.data[1], { month: '2025-01', target: 3, achieved: 2 });
});

test('daily and monthly consolidated reports accept userId as one ID or an array', async () => {
  const date = moment.tz('2026-12-19', 'Asia/Kolkata').startOf('day').unix();
  const month = moment.tz('2026-12-01', 'Asia/Kolkata').startOf('month').unix();
  const service = fixture({
    targets: [
      {
        id: 30,
        targetPeriod: 'DAILY',
        applicableToAllUsers: true,
        startDate: date,
        endDate: null,
        startMonth: null,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 10,
        totalOrderAmount: 10000,
        totalVisits: 8,
        totalNewCustomers: 5,
      },
      {
        id: 31,
        targetPeriod: 'MONTHLY',
        applicableToAllUsers: true,
        startDate: null,
        endDate: null,
        startMonth: month,
        endMonth: null,
        timeZone: 'Asia/Kolkata',
        totalOrders: 100,
        totalOrderAmount: 100000,
        totalVisits: 80,
        totalNewCustomers: 50,
      },
    ],
  });

  const dailySingle = await service.dailyReport(actor, {
    filters: { reportDate: '2026-12-19', userId: 47 },
  });
  const dailyMultiple = await service.dailyReport(actor, {
    filters: { reportDate: '2026-12-19', userId: [47, 56] },
  });
  const monthlySingle = await service.monthlyReport(actor, {
    filters: { reportMonth: '2026-12', userId: 47 },
  });
  const monthlyMultiple = await service.monthlyReport(actor, {
    filters: { reportMonth: '2026-12', userId: [47, 56] },
  });

  assert.deepEqual(dailySingle.employees.map((employee) => employee.userId).sort(), [47]);
  assert.deepEqual(dailyMultiple.employees.map((employee) => employee.userId).sort(), [47, 56]);
  assert.deepEqual(monthlySingle.employees.map((employee) => employee.userId).sort(), [47]);
  assert.deepEqual(monthlyMultiple.employees.map((employee) => employee.userId).sort(), [47, 56]);
});

test('consolidated reports use shared pagination defaults and retain full-set charts across pages', async () => {
  const date = moment.tz('2026-12-19', 'Asia/Kolkata').startOf('day').unix();
  const month = moment.tz('2026-12-01', 'Asia/Kolkata').startOf('month').unix();
  const users = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1, name: `Employee ${index + 1}`, profileImageUrl: null,
  }));
  const target = {
    applicableToAllUsers: true, endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrders: 10, totalOrderAmount: 100, totalVisits: 2, totalNewCustomers: 1,
  };
  const service = fixture({
    users,
    targets: [
      { ...target, id: 1, targetPeriod: 'DAILY', startDate: date, startMonth: null },
      { ...target, id: 2, targetPeriod: 'MONTHLY', startDate: null, startMonth: month },
    ],
  });
  for (const [method, filters] of [
    ['dailyReport', { reportDate: '2026-12-19' }],
    ['monthlyReport', { reportMonth: '2026-12' }],
  ]) {
    const first = await service[method](actor, { filters });
    const second = await service[method](actor, { filters: { ...filters, page: 1, limit: 1 }, page: 2 });
    assert.deepEqual(first.pagination, {
      total: 16, page: 1, limit: 10, totalPages: 2, hasNextPage: true,
      hasPreviousPage: false, nextPage: 2, previousPage: null,
    });
    assert.deepEqual(second.pagination, {
      total: 16, page: 2, limit: 10, totalPages: 2, hasNextPage: false,
      hasPreviousPage: true, nextPage: null, previousPage: 1,
    });
    assert.equal(first.employees.length, 10);
    assert.equal(second.employees.length, 6);
    assert.deepEqual(second.charts, first.charts);
    assert.deepEqual(second.summary, first.summary);
    assert.equal(first.charts.totalOrders.target, 160);

    const beyond = await service[method](actor, { filters, page: 3 });
    assert.equal(beyond.employees.length, 0);
    assert.equal(beyond.pagination.previousPage, 2);
    assert.equal(beyond.pagination.hasNextPage, false);

    const normalized = await service[method](actor, { filters, page: '2', limit: 200 });
    assert.equal(normalized.pagination.page, 2);
    assert.equal(normalized.pagination.limit, 100);
  }
});

test('empty consolidated reports return shared empty pagination metadata', async () => {
  const service = fixture();
  for (const [method, filters] of [
    ['dailyReport', { reportDate: '2026-12-19' }],
    ['monthlyReport', { reportMonth: '2026-12' }],
  ]) {
    const result = await service[method](actor, { filters, page: 2 });
    assert.deepEqual(result.pagination, {
      total: 0, page: 2, limit: 10, totalPages: 0, hasNextPage: false,
      hasPreviousPage: false, nextPage: null, previousPage: null,
    });
    assert.deepEqual(result.employees, []);
  }
});

test('admin and app histories paginate newest-first rows while retaining complete summaries and charts', async () => {
  const start = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const baseTarget = {
    applicableToAllUsers: true, endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrders: 10, totalOrderAmount: 100, totalVisits: 2, totalNewCustomers: 1,
  };
  const service = fixture({
    users: [{ id: 47, name: 'Rahul', profileImageUrl: null }],
    targets: [
      { ...baseTarget, id: 1, targetPeriod: 'DAILY', startDate: start, startMonth: null },
      { ...baseTarget, id: 2, targetPeriod: 'MONTHLY', startDate: null, startMonth: start },
    ],
  });
  for (const [method, key, dateKey, filters, total, lastPageSize] of [
    ['dailyHistory', 'dailyData', 'reportDate', { userId: 47, startDate: '2025-01-01', endDate: '2025-01-16' }, 16, 6],
    ['monthlyHistory', 'monthlyData', 'reportMonth', { userId: 47, startMonth: '2025-01', endMonth: '2025-12' }, 12, 2],
    ['appDailyHistory', 'dailyData', 'reportDate', { startDate: '2025-01-01', endDate: '2025-01-16' }, 16, 6],
    ['appMonthlyHistory', 'monthlyData', 'reportMonth', { startMonth: '2025-01', endMonth: '2025-12' }, 12, 2],
  ]) {
    const reportActor = method.startsWith('app') ? { hostId: 7, id: 47 } : actor;
    const first = await service[method](reportActor, { filters });
    const second = await service[method](reportActor, { filters: { ...filters, page: 1, limit: 1 }, page: 2 });
    assert.deepEqual(first.pagination, {
      total, page: 1, limit: 10, totalPages: 2, hasNextPage: true,
      hasPreviousPage: false, nextPage: 2, previousPage: null,
    });
    assert.deepEqual(second.pagination, {
      total, page: 2, limit: 10, totalPages: 2, hasNextPage: false,
      hasPreviousPage: true, nextPage: null, previousPage: 1,
    });
    assert.equal(first[key].length, 10);
    assert.equal(second[key].length, lastPageSize);
    assert.equal(first[key][0][dateKey], key === 'dailyData' ? '2025-01-16' : 'Dec 2025');
    assert.equal(first[key][9][dateKey], key === 'dailyData' ? '2025-01-07' : 'Mar 2025');
    assert.equal(second[key][0][dateKey], key === 'dailyData' ? '2025-01-06' : 'Feb 2025');
    assert.equal(first.charts.totalOrders.data.length, total);
    assert.deepEqual(second.charts, first.charts);
    assert.deepEqual(second.summary, first.summary);
    const download = await service[method](reportActor, { filters, page: 2, download: true });
    assert.deepEqual(download[key], [...first[key], ...second[key]]);
    assert.deepEqual(download.charts, first.charts);
    for (const chart of Object.values(download.charts)) {
      const periods = chart.data.map((point) => point.date ?? point.month);
      assert.deepEqual(periods, [...periods].sort().reverse());
    }
    const beyond = await service[method](reportActor, { filters, page: 3 });
    assert.deepEqual(beyond[key], []);
    assert.equal(beyond.pagination.previousPage, 2);
    assert.deepEqual(beyond.charts, first.charts);

    const custom = await service[method](reportActor, { filters, page: 2, limit: 3 });
    assert.equal(custom[key].length, 3);
    assert.equal(custom[key][0][dateKey], first[key][3][dateKey]);
    assert.equal(custom.pagination.total, total);
  }
});

test('download returns every row without pagination metadata in all four target reports', async () => {
  const dayStart = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('day').unix();
  const monthStart = moment.tz('2025-01-01', 'Asia/Kolkata').startOf('month').unix();
  const targetMetrics = {
    applicableToAllUsers: true, endDate: null, endMonth: null, timeZone: 'Asia/Kolkata',
    totalOrders: 10, totalOrderAmount: 100, totalVisits: 2, totalNewCustomers: 1,
  };
  const service = fixture({
    users: [
      { id: 47, name: 'Rahul', profileImageUrl: null },
      { id: 56, name: 'Priya', profileImageUrl: null },
    ],
    targets: [
      { ...targetMetrics, id: 1, targetPeriod: 'DAILY', startDate: dayStart, startMonth: null },
      { ...targetMetrics, id: 2, targetPeriod: 'MONTHLY', startDate: null, startMonth: monthStart },
    ],
  });
  const requests = [
    ['dailyReport', 'employees', { reportDate: '2025-01-01' }, 2],
    ['monthlyReport', 'employees', { reportMonth: '2025-01' }, 2],
    ['dailyHistory', 'dailyData', { userId: 47, startDate: '2025-01-01', endDate: '2025-01-12' }, 12],
    ['monthlyHistory', 'monthlyData', { userId: 47, startMonth: '2025-01', endMonth: '2025-12' }, 12],
  ];

  for (const [method, rowsKey, filters, totalRows] of requests) {
    const result = await service[method](actor, {
      filters, page: 2, limit: 1, download: true,
    });
    assert.equal(result[rowsKey].length, totalRows, method);
    assert.equal(Object.hasOwn(result, 'pagination'), false, method);
  }
});

test('empty history reports return shared empty pagination metadata', async () => {
  const service = fixture({ users: [{ id: 47, name: 'Rahul', profileImageUrl: null }] });
  for (const [method, key, filters] of [
    ['dailyHistory', 'dailyData', { userId: 47, startDate: '2025-01-01', endDate: '2025-01-16' }],
    ['monthlyHistory', 'monthlyData', { userId: 47, startMonth: '2025-01', endMonth: '2025-12' }],
  ]) {
    const result = await service[method](actor, { filters, page: 2 });
    assert.deepEqual(result[key], []);
    assert.deepEqual(result.pagination, {
      total: 0, page: 2, limit: 10, totalPages: 0, hasNextPage: false,
      hasPreviousPage: false, nextPage: null, previousPage: null,
    });
    assert.deepEqual(result.charts.totalOrders.data, []);
  }
});

const kolkata = (date) => moment.tz(date, 'Asia/Kolkata').startOf('day').unix();
const revision = (targetId, effectiveFrom, effectiveTo, applicableToAllUsers, orders) => ({
  targetId, effectiveFrom, effectiveTo, applicableToAllUsers,
  totalOrders: orders, totalOrderAmount: orders * 10, totalVisits: orders * 2, totalNewCustomers: orders * 3,
});
const summary = (userId, reportDate, orders) => ({
  userId, reportDate, totalOrders: orders, orderAmount: orders * 10,
  totalVisits: orders * 2, totalCustomersCreated: orders * 3,
});

for (const period of ['DAILY', 'MONTHLY']) {
  test(`${period} reports sum all applicable targets per employee and period without multiplying achievements`, async () => {
    const daily = period === 'DAILY';
    const dates = daily
      ? ['2025-01-01', '2025-01-02', '2025-01-03']
      : ['2025-01-01', '2025-02-01', '2025-03-01'];
    const [before, current, after] = dates.map(kolkata);
    const targets = [
      { id: 1, start: before }, { id: 2, start: current },
      { id: 3, start: before }, { id: 4, start: before },
      { id: 5, start: before }, { id: 6, start: before, isDeleted: 1 },
    ].map(({ start, ...target }) => ({
      ...target, targetPeriod: period,
      startDate: daily ? start : null, endDate: null,
      startMonth: daily ? null : start, endMonth: null,
      timeZone: 'Asia/Kolkata',
    }));
    const service = fixture({
      targets,
      revisions: [
        revision(1, before, current, true, 1),
        revision(1, current, null, true, 10),
        revision(2, current, after, true, 20),
        revision(2, after, null, true, 200),
        revision(3, before, null, false, 5),
        revision(4, before, null, false, 7),
        revision(5, before, null, false, 100),
        revision(6, before, null, true, 1000),
        { ...revision(1, current, null, true, 1000), isDeleted: 1 },
      ],
      assignments: [
        { targetId: 3, userId: 88, effectiveFrom: before, effectiveTo: current },
        { targetId: 3, userId: 47, effectiveFrom: current, effectiveTo: after },
        { targetId: 3, userId: 56, effectiveFrom: after, effectiveTo: null },
        { targetId: 4, userId: 56, effectiveFrom: before, effectiveTo: null },
        { targetId: 5, userId: 88, effectiveFrom: before, effectiveTo: null },
        { targetId: 5, userId: 47, effectiveFrom: before, effectiveTo: null, isDeleted: 1 },
      ],
      summaries: [summary(47, before, 2), summary(47, current, 5),
        summary(56, current, 4), summary(47, after, 6)],
    });
    const reportMethod = daily ? 'dailyReport' : 'monthlyReport';
    const reportFilters = daily ? { reportDate: dates[1] } : { reportMonth: '2025-02' };
    const first = await service[reportMethod](actor, { filters: reportFilters, limit: 1 });
    const second = await service[reportMethod](actor, { filters: reportFilters, page: 2, limit: 1 });
    assert.equal(first.summary.totalEmployees, 2);
    assert.equal(first.pagination.total, 2);
    assert.equal(second.employees[0].userId, 56);
    for (const [result, orders, achieved] of [[first, 35, 5], [second, 37, 4]]) {
      for (const [key, scale] of [
        ['totalOrders', 1], ['orderAmount', 10], ['totalVisits', 2], ['newCustomers', 3],
      ]) {
        assert.equal(result.employees[0].targets[key].target, orders * scale);
        assert.equal(result.employees[0].targets[key].achieved, achieved * scale);
        assert.equal(result.employees[0].targets[key].remaining, (orders - achieved) * scale);
        assert.equal(result.charts[key].target, 72 * scale);
        assert.equal(result.charts[key].achieved, 9 * scale);
      }
    }
    assert.equal(first.employees[0].targets.totalOrders.achievementPercentage, 14.29);
    assert.equal(first.charts.totalOrders.achievementPercentage, 12.5);
    assert.deepEqual(first.charts, second.charts);

    const historyMethod = daily ? 'dailyHistory' : 'monthlyHistory';
    const historyFilters = daily
      ? { userId: 47, startDate: dates[0], endDate: dates[2] }
      : { userId: 47, startMonth: '2025-01', endMonth: '2025-03' };
    const history = await service[historyMethod](actor, { filters: historyFilters });
    const rows = daily ? history.dailyData : history.monthlyData;
    assert.equal(rows.length, 3);
    assert.equal(history.pagination.total, 3);
    assert.deepEqual(rows[1].targets, first.employees[0].targets);
    for (const [key, scale] of [
      ['totalOrders', 1], ['orderAmount', 10], ['totalVisits', 2], ['newCustomers', 3],
    ]) {
      assert.deepEqual(rows.map((row) => row.targets[key].target), [210, 35, 1].map((n) => n * scale));
      assert.deepEqual(history.charts[key].data.map((point) => point.target), [210, 35, 1].map((n) => n * scale));
      assert.deepEqual(history.charts[key].data.map((point) => point.achieved), [6, 5, 2].map((n) => n * scale));
    }
  });
}

test('daily reports resolve revisions and assignment transitions at Kolkata boundaries', async () => {
  const [day1, day2, day3] = ['2025-01-01', '2025-01-02', '2025-01-03'].map(kolkata);
  const service = fixture({
    settings: async () => ({ timeZone: 'America/New_York', dateFormat: 'YYYY-MM-DD', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }),
    targets: [{
      id: 1, targetPeriod: 'DAILY', startDate: moment.tz('2024-12-30', 'America/Los_Angeles').unix(),
      endDate: null, startMonth: null, endMonth: null, timeZone: 'America/Los_Angeles',
      applicableToAllUsers: true, totalOrders: 999, totalOrderAmount: 999, totalVisits: 999, totalNewCustomers: 999,
    }],
    revisions: [
      revision(1, day1, day2, false, 10),
      revision(1, day2, day3, true, 20),
      revision(1, day3, null, false, 30),
    ],
    assignments: [
      { targetId: 1, userId: 47, effectiveFrom: day1, effectiveTo: day2 },
      { targetId: 1, userId: 56, effectiveFrom: day3, effectiveTo: null },
    ],
    summaries: [summary(47, day1, 2), summary(47, day2, 3), summary(56, day2, 4), summary(56, day3, 5)],
  });
  const first = await service.dailyReport(actor, { filters: { reportDate: '2025-01-01' } });
  const second = await service.dailyReport(actor, { filters: { reportDate: '2025-01-02' }, limit: 1 });
  const secondPage = await service.dailyReport(actor, { filters: { reportDate: '2025-01-02' }, page: 2, limit: 1 });
  const third = await service.dailyReport(actor, { filters: { reportDate: '2025-01-03' } });
  assert.deepEqual(first.employees.map((row) => row.userId), [47]);
  assert.deepEqual(third.employees.map((row) => row.userId), [56]);
  assert.deepEqual(first.employees[0].targets.totalOrders, { target: 10, achieved: 2, remaining: 8, achievementPercentage: 20 });
  assert.equal(first.employees[0].targets.orderAmount.target, 100);
  assert.equal(first.employees[0].targets.totalVisits.achieved, 4);
  assert.equal(first.employees[0].targets.newCustomers.achieved, 6);
  assert.equal(second.summary.totalEmployees, 2);
  assert.equal(second.charts.totalOrders.target, 40);
  assert.equal(second.charts.totalOrders.achieved, 7);
  assert.deepEqual(secondPage.charts, second.charts);
  assert.equal(third.employees[0].targets.totalOrders.target, 30);
  assert.equal(third.employees[0].targets.totalOrders.achieved, 5);
  const history = await service.dailyHistory(actor, {
    filters: { userId: 47, startDate: '2025-01-01', endDate: '2025-01-03' },
  });
  assert.deepEqual(history.dailyData.map((row) => row.reportDate), ['2025-01-02', '2025-01-01']);
  assert.deepEqual(history.charts.totalOrders.data.map((point) => point.target), [20, 10]);
});

test('monthly reports resolve mode, metrics and summaries independently for each Kolkata month', async () => {
  const [jan, feb, mar] = ['2025-01-01', '2025-02-01', '2025-03-01'].map(kolkata);
  const service = fixture({
    settings: async () => ({ timeZone: 'America/New_York', dateFormat: 'YYYY-MM-DD', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }),
    targets: [{
      id: 2, targetPeriod: 'MONTHLY', startDate: null, endDate: null,
      startMonth: moment.tz('2024-12-01', 'America/Los_Angeles').unix(), endMonth: null,
      timeZone: 'America/Los_Angeles', applicableToAllUsers: true,
      totalOrders: 999, totalOrderAmount: 999, totalVisits: 999, totalNewCustomers: 999,
    }],
    revisions: [
      revision(2, jan, feb, false, 10), revision(2, feb, mar, true, 20), revision(2, mar, null, false, 30),
    ],
    assignments: [
      { targetId: 2, userId: 47, effectiveFrom: jan, effectiveTo: feb },
      { targetId: 2, userId: 56, effectiveFrom: mar, effectiveTo: null },
    ],
    summaries: [
      summary(47, jan, 2), summary(47, kolkata('2025-01-31'), 3),
      summary(47, feb, 4), summary(56, feb, 5), summary(56, mar, 6),
    ],
  });
  const january = await service.monthlyReport(actor, { filters: { reportMonth: '2025-01' } });
  const february = await service.monthlyReport(actor, { filters: { reportMonth: '2025-02' }, limit: 1 });
  const februaryPage2 = await service.monthlyReport(actor, { filters: { reportMonth: '2025-02' }, page: 2, limit: 1 });
  const march = await service.monthlyReport(actor, { filters: { reportMonth: '2025-03' } });
  assert.deepEqual(january.employees.map((row) => row.userId), [47]);
  assert.equal(january.employees[0].targets.totalOrders.target, 10);
  assert.equal(january.employees[0].targets.totalOrders.achieved, 5);
  assert.equal(february.summary.totalEmployees, 2);
  assert.equal(february.charts.totalOrders.target, 40);
  assert.equal(february.charts.totalOrders.achieved, 9);
  assert.deepEqual(februaryPage2.charts, february.charts);
  assert.deepEqual(march.employees.map((row) => row.userId), [56]);
  assert.equal(march.employees[0].targets.totalOrders.target, 30);
  const history = await service.monthlyHistory(actor, {
    filters: { userId: 47, startMonth: '2025-01', endMonth: '2025-03' },
  });
  assert.deepEqual(history.monthlyData.map((row) => row.reportMonth), ['Feb 2025', 'Jan 2025']);
  assert.deepEqual(history.charts.totalOrders.data.map((point) => point.target), [20, 10]);
  assert.deepEqual(history.charts.totalOrders.data.map((point) => point.achieved), [4, 5]);
});

test('foreign-timezone effective instants are compared to Kolkata boundaries without conversion', async () => {
  const start = moment.tz('2024-12-30', 'America/Los_Angeles').startOf('day').unix();
  const change = moment.tz('2025-01-02', 'America/Los_Angeles').startOf('day').unix();
  const service = fixture({
    settings: async () => ({ timeZone: 'America/New_York', dateFormat: 'YYYY-MM-DD', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }),
    targets: [{
      id: 1, targetPeriod: 'DAILY', startDate: start, endDate: null, startMonth: null, endMonth: null,
      timeZone: 'America/Los_Angeles',
    }],
    revisions: [revision(1, start, change, true, 10), revision(1, change, null, false, 20)],
    assignments: [{ targetId: 1, userId: 47, effectiveFrom: change, effectiveTo: null }],
    summaries: [summary(47, kolkata('2025-01-02'), 2), summary(47, kolkata('2025-01-03'), 3)],
  });
  const before = await service.dailyReport(actor, { filters: { reportDate: '2025-01-02' } });
  const after = await service.dailyReport(actor, { filters: { reportDate: '2025-01-03' } });
  assert.equal(before.summary.totalEmployees, 2);
  assert.equal(before.employees[0].targets.totalOrders.target, 10);
  assert.equal(before.employees[0].targets.totalOrders.achieved, 2);
  assert.deepEqual(after.employees.map((row) => row.userId), [47]);
  assert.equal(after.employees[0].targets.totalOrders.target, 20);
  assert.equal(after.employees[0].targets.totalOrders.achieved, 3);
});

test('foreign-timezone monthly changes take effect at the first subsequent Kolkata month boundary', async () => {
  const start = moment.tz('2024-12-01', 'America/Los_Angeles').startOf('month').unix();
  const change = moment.tz('2025-02-01', 'America/Los_Angeles').startOf('month').unix();
  const service = fixture({
    targets: [{
      id: 1, targetPeriod: 'MONTHLY', startDate: null, endDate: null, startMonth: start, endMonth: null,
      timeZone: 'America/Los_Angeles',
    }],
    revisions: [revision(1, start, change, true, 10), revision(1, change, null, false, 20)],
    assignments: [{ targetId: 1, userId: 47, effectiveFrom: change, effectiveTo: null }],
    summaries: [summary(47, kolkata('2025-02-01'), 2), summary(47, kolkata('2025-03-01'), 3)],
  });
  const february = await service.monthlyReport(actor, { filters: { reportMonth: '2025-02' } });
  const march = await service.monthlyReport(actor, { filters: { reportMonth: '2025-03' } });
  assert.equal(february.summary.totalEmployees, 2);
  assert.equal(february.employees[0].targets.totalOrders.target, 10);
  assert.equal(february.employees[0].targets.totalOrders.achieved, 2);
  assert.deepEqual(march.employees.map((row) => row.userId), [47]);
  assert.equal(march.employees[0].targets.totalOrders.target, 20);
  assert.equal(march.employees[0].targets.totalOrders.achieved, 3);
});

test('history integrity errors do not fall back to live target values or unknown assignments', async () => {
  const day = kolkata('2025-01-01');
  const target = {
    id: 1, targetPeriod: 'DAILY', startDate: day, endDate: null, startMonth: null, endMonth: null,
    timeZone: 'Asia/Kolkata', applicableToAllUsers: true,
    totalOrders: 99, totalOrderAmount: 99, totalVisits: 99, totalNewCustomers: 99,
  };
  const good = revision(1, day, null, false, 3);
  const cases = [
    { revisions: [] },
    { revisions: [{ ...good, applicableToAllUsers: null }] },
    { revisions: [{ ...good, totalOrders: null }] },
    { revisions: [{ ...good, totalOrders: -1 }] },
    { revisions: [good, { ...good, totalOrders: 7 }] },
    { revisions: [{ ...good, isDeleted: 1 }] },
    { revisions: [good], assignments: [] },
    { revisions: [good], assignments: [{ targetId: 1, userId: 47, effectiveFrom: null, effectiveTo: null }] },
    { revisions: [good], assignments: [
      { targetId: 1, userId: 47, effectiveFrom: day, effectiveTo: null },
      { targetId: 1, userId: 47, effectiveFrom: day, effectiveTo: null },
    ] },
    { revisions: [good], assignments: [{ targetId: 1, userId: 47, effectiveFrom: day, effectiveTo: null, isDeleted: 1 }] },
  ];
  for (const input of cases) {
    await assert.rejects(fixture({ targets: [target], ...input }).dailyReport(actor, {
      filters: { reportDate: '2025-01-01' },
    }), (error) => error.statusCode === 409 && error.code === 'TARGET_HISTORY_INTEGRITY');
  }
});

test('adjacent assignments resolve without overlap and deleted history is ignored', async () => {
  const [first, second] = ['2025-01-01', '2025-01-02'].map(kolkata);
  const target = {
    id: 1, targetPeriod: 'DAILY', startDate: first, endDate: null, startMonth: null, endMonth: null,
    timeZone: 'Asia/Kolkata', applicableToAllUsers: true,
    totalOrders: 99, totalOrderAmount: 99, totalVisits: 99, totalNewCustomers: 99,
  };
  const service = fixture({
    targets: [target], revisions: [revision(1, first, null, false, 5)],
    assignments: [
      { targetId: 1, userId: 47, effectiveFrom: first, effectiveTo: second },
      { targetId: 1, userId: 47, effectiveFrom: second, effectiveTo: null },
      { targetId: 1, userId: 47, effectiveFrom: first, effectiveTo: null, isDeleted: 1 },
    ],
  });
  const report = await service.dailyReport(actor, { filters: { reportDate: '2025-01-02' } });
  assert.deepEqual(report.employees.map((row) => row.userId), [47]);
  assert.equal(report.employees[0].targets.totalOrders.target, 5);
  assert.equal(report.employees[0].targets.totalOrders.achieved, 0);
});

test('all-user revisions do not infer eligibility from unknown legacy assignments', async () => {
  const first = kolkata('2025-01-01');
  const service = fixture({
    targets: [{
      id: 1, targetPeriod: 'DAILY', startDate: first, endDate: null, startMonth: null, endMonth: null,
      timeZone: 'Asia/Kolkata',
    }],
    revisions: [revision(1, first, null, true, 5)],
    assignments: [{ targetId: 1, userId: 47, effectiveFrom: null, effectiveTo: null }],
  });
  const report = await service.dailyReport(actor, { filters: { reportDate: '2025-01-01' } });
  assert.deepEqual(report.employees.map((row) => row.userId), [47, 56]);
});

test('overlapping targets add their metrics and count achievements once', async () => {
  const day1 = kolkata('2025-01-01');
  const day2 = kolkata('2025-01-02');
  const base = { targetPeriod: 'DAILY', endDate: null, startMonth: null, endMonth: null, timeZone: 'Asia/Kolkata' };
  const service = fixture({
    targets: [
      { ...base, id: 1, startDate: day1 },
      { ...base, id: 2, startDate: day2 },
    ],
    revisions: [revision(1, day1, null, true, 10), revision(2, day2, null, true, 20)],
    summaries: [summary(47, day2, 3)],
  });
  const result = await service.dailyReport(actor, { filters: { reportDate: '2025-01-02', userId: 47 } });
  assert.equal(result.employees[0].targets.totalOrders.target, 30);
  assert.equal(result.employees[0].targets.totalOrders.achieved, 3);
  assert.equal(result.charts.totalOrders.achieved, 3);
});

test('report queries are tenant-scoped, bounded, and use the read transaction', async (t) => {
  const targetFind = t.mock.method(EmployeeTarget, 'findAll', async () => []);
  const revisionFind = t.mock.method(EmployeeTargetRevision, 'findAll', async () => []);
  const assignmentFind = t.mock.method(EmployeeTargetAssignment, 'findAll', async () => []);
  const summaryFind = t.mock.method(UserDailySummary, 'findAll', async () => []);
  const transaction = { marker: 'read' };
  const repo = new TargetRepository();
  await repo.findReportTargets(7, 8, 'DAILY', 100, 200, transaction);
  await repo.findReportRevisions(7, [1], 100, 200, transaction);
  await repo.findReportAssignments(7, [1], 100, 200, transaction);
  await repo.findReportSummaries(7, [47], 100, 200, transaction);
  for (const mock of [targetFind, revisionFind, assignmentFind, summaryFind]) {
    const options = mock.mock.calls[0].arguments[0];
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isDeleted, 0);
    assert.equal(options.transaction, transaction);
  }
  assert.equal(targetFind.mock.calls[0].arguments[0].where.startDate[Op.lt], 200);
  assert.equal(targetFind.mock.calls[0].arguments[0].where.createdByUserId, 8);
  await repo.findReportTargets(7, null, 'DAILY', 100, 200, transaction);
  const appOptions = targetFind.mock.calls[1].arguments[0];
  assert.equal(appOptions.where.hostId, 7);
  assert.equal(appOptions.where.isDeleted, 0);
  assert.equal(appOptions.transaction, transaction);
  assert.equal(Object.hasOwn(appOptions.where, 'createdByUserId'), false);
  assert.equal(revisionFind.mock.calls[0].arguments[0].where.effectiveFrom[Op.lt], 200);
  assert.equal(summaryFind.mock.calls[0].arguments[0].where.reportDate[Op.gte], 100);
});

test('all four reports surface unresolved revision and assignment history', async () => {
  const first = kolkata('2025-01-01');
  for (const [method, period, filters] of [
    ['dailyReport', 'DAILY', { reportDate: '2025-01-01' }],
    ['dailyHistory', 'DAILY', { userId: 47, startDate: '2025-01-01', endDate: '2025-01-01' }],
    ['monthlyReport', 'MONTHLY', { reportMonth: '2025-01' }],
    ['monthlyHistory', 'MONTHLY', { userId: 47, startMonth: '2025-01', endMonth: '2025-01' }],
  ]) {
    const target = {
      id: 1, targetPeriod: period, timeZone: 'Asia/Kolkata',
      startDate: period === 'DAILY' ? first : null, endDate: null,
      startMonth: period === 'MONTHLY' ? first : null, endMonth: null,
    };
    const selected = revision(1, first, null, false, 5);
    for (const data of [
      { revisions: [] },
      { revisions: [selected, selected] },
      { revisions: [selected], assignments: [] },
      { revisions: [selected], assignments: [{ targetId: 1, userId: 47, effectiveFrom: null, effectiveTo: null }] },
      { revisions: [selected], assignments: [
        { targetId: 1, userId: 47, effectiveFrom: first, effectiveTo: null },
        { targetId: 1, userId: 47, effectiveFrom: first, effectiveTo: null },
      ] },
    ]) {
      await assert.rejects(fixture({ targets: [target], ...data })[method](actor, { filters }),
        (error) => error.statusCode === 409 && error.code === 'TARGET_HISTORY_INTEGRITY');
    }
  }
});

test('daily history excludes a removed employee until a later reassignment', async () => {
  const [day1, day2, day3] = ['2025-01-01', '2025-01-02', '2025-01-03'].map(kolkata);
  const service = fixture({
    targets: [{
      id: 1, targetPeriod: 'DAILY', timeZone: 'Asia/Kolkata', startDate: day1, endDate: null,
      startMonth: null, endMonth: null,
    }],
    revisions: [revision(1, day1, null, false, 5), { ...revision(1, day1, null, false, 50), isDeleted: 1 }],
    assignments: [
      { targetId: 1, userId: 47, effectiveFrom: day1, effectiveTo: day2 },
      { targetId: 1, userId: 47, effectiveFrom: day3, effectiveTo: null },
      { targetId: 1, userId: 56, effectiveFrom: day1, effectiveTo: null },
    ],
    summaries: [summary(47, day1, 1), summary(47, day2, 2), summary(47, day3, 3)],
  });
  const result = await service.dailyHistory(actor, {
    filters: { userId: 47, startDate: '2025-01-01', endDate: '2025-01-03' },
  });
  assert.deepEqual(result.dailyData.map((row) => row.reportDate), ['2025-01-03', '2025-01-01']);
  assert.deepEqual(result.charts.totalOrders.data.map((point) => point.achieved), [3, 1]);
  assert.deepEqual(result.charts.totalOrders.data.map((point) => point.target), [5, 5]);
});

test('monthly history spanning the future retains past and month-to-date summaries', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2025-02-10T12:00:00Z'));
  const jan = kolkata('2025-01-01');
  const service = fixture({
    targets: [{
      id: 1, targetPeriod: 'MONTHLY', timeZone: 'Asia/Kolkata', startDate: null, endDate: null,
      startMonth: jan, endMonth: null,
    }],
    revisions: [revision(1, jan, null, true, 10)],
    summaries: [
      summary(47, jan, 1), summary(47, kolkata('2025-02-10'), 2),
      summary(47, kolkata('2025-02-11'), 99), summary(47, kolkata('2025-03-01'), 99),
    ],
  });
  const result = await service.monthlyHistory(actor, {
    filters: { userId: 47, startMonth: '2025-01', endMonth: '2025-03' },
  });
  assert.deepEqual(result.charts.totalOrders.data.map((point) => point.achieved), [0, 2, 1]);
});

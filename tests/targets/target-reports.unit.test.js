require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { formatDateTimeFieldsBySettings } = require('../../src/shared/utils/date-time-format.util');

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
  const repo = {
    readTransaction: async (work) => work({ marker: 'read' }),
    findReportTeam: async () => overrides.team ?? { id: 2 },
    findReportUsers: async (_hostId, userIds) =>
      userIds ? users.filter((user) => userIds.includes(Number(user.id))) : users,
    findReportTargets: async (_hostId, period) =>
      targets.filter((target) => !target.targetPeriod || target.targetPeriod === period),
    findReportAssignments: async () => assignments,
    findReportSummaries: async () => summaries,
  };
  return new TargetService(repo, overrides.settings ?? settings);
}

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
  assert.equal(result.dailyData[0].targets.totalOrders.target, 10);
  assert.equal(result.dailyData[1].targets.totalOrders.target, 12);
  assert.equal(result.charts.totalOrders.data[1].achieved, 12);
  assert.equal(result.charts.orderAmount.data[1].target, 12000);
});

test('daily history formats paginated reportDate using host settings without changing chart dates', async () => {
  for (const [timeZone, dateFormat, expected] of [
    ['Asia/Kolkata', 'DD/MM/YYYY', '01/02/2025'],
    ['America/Los_Angeles', 'MMM DD, YYYY', 'Feb 01, 2025'],
  ]) {
    const start = moment.tz('2025-01-31', timeZone).startOf('day').unix();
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
      page: 2, limit: 1,
      filters: { userId: 47, startDate: '2025-01-31', endDate: '2025-02-01' },
    });
    assert.equal(result.dailyData[0].reportDate, expected);
    assert.equal(result.dailyData[0].reportDate, formatDateTimeFieldsBySettings({
      reportDate: moment.tz('2025-02-01', timeZone).startOf('day').unix(),
    }, { timeZone, dateFormat, dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', timeFormat: 'HH:mm' }).reportDate);
    assert.equal(result.pagination.total, 2);
    assert.deepEqual(result.charts.totalOrders.data.map((point) => point.date), ['2025-01-31', '2025-02-01']);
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

test('monthly history excludes overlap duplicates and validates host ownership', async () => {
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
  assert.equal(result.monthlyData[2].targets.totalOrders.target, 120);
  assert.equal(result.charts.totalOrders.data.length, 3);

  await assert.rejects(
    fixture({ users: [] }).monthlyHistory(actor, {
      filters: { userId: 999, startMonth: '2026-10', endMonth: '2026-12' },
    }),
    (error) => error.statusCode === 404
  );
});

test('monthly history formats paginated reportMonth in the host timezone and preserves chart months', async () => {
  for (const timeZone of ['Asia/Kolkata', 'America/Los_Angeles']) {
    const start = moment.tz('2025-12-01', timeZone).startOf('month').unix();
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
      page: 2, limit: 1,
      filters: { userId: 47, startMonth: '2025-12', endMonth: '2026-01' },
    });
    assert.equal(result.monthlyData[0].reportMonth, 'Jan 2026');
    assert.equal(result.monthlyData[0].reportMonth, formatDateTimeFieldsBySettings({
      reportMonth: moment.tz('2026-01-01', timeZone).startOf('month').unix(),
    }, hostSettings).reportMonth);
    assert.equal(result.pagination.total, 2);
    assert.deepEqual(result.charts.totalOrders.data.map((point) => point.month), ['2025-12', '2026-01']);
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
    [daily.dailyData[0], dailyConsolidated.employees[0]],
    [monthly.monthlyData[0], monthlyConsolidated.employees[0]],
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
  assert.deepEqual(daily.dailyData[1].targets.totalOrders, {
    target: 3, achieved: 0, remaining: 3, achievementPercentage: 0,
  });
  assert.deepEqual(monthly.monthlyData[1].targets.totalOrders, {
    target: 3, achieved: 0, remaining: 3, achievementPercentage: 0,
  });
  assert.deepEqual(daily.charts.totalOrders.data[0], { date: '2025-01-01', target: 3, achieved: 2 });
  assert.deepEqual(monthly.charts.totalOrders.data[0], { month: '2025-01', target: 3, achieved: 2 });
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

test('history reports paginate rows while retaining complete summaries and chart series', async () => {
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
  ]) {
    const first = await service[method](actor, { filters });
    const second = await service[method](actor, { filters: { ...filters, page: 1, limit: 1 }, page: 2 });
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
    assert.equal(first[key][9][dateKey], key === 'dailyData' ? '2025-01-10' : 'Oct 2025');
    assert.equal(second[key][0][dateKey], key === 'dailyData' ? '2025-01-11' : 'Nov 2025');
    assert.equal(first.charts.totalOrders.data.length, total);
    assert.deepEqual(second.charts, first.charts);
    assert.deepEqual(second.summary, first.summary);
    const beyond = await service[method](actor, { filters, page: 3 });
    assert.deepEqual(beyond[key], []);
    assert.equal(beyond.pagination.previousPage, 2);
    assert.deepEqual(beyond.charts, first.charts);

    const custom = await service[method](actor, { filters, page: 2, limit: 3 });
    assert.equal(custom[key].length, 3);
    assert.equal(custom[key][0][dateKey], first[key][3][dateKey]);
    assert.equal(custom.pagination.total, total);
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

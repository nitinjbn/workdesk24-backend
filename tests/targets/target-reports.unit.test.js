require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { TargetService } = require('../../src/modules/targets/services/target.service');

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
  return new TargetService(repo, settings);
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
    filters: { reportDate: '2026-12-19', page: 1, limit: 1 },
  });
  assert.equal(pageOne.summary.totalEmployees, 2);
  assert.equal(pageOne.pagination.totalRecords, 2);
  assert.equal(pageOne.employees.length, 1);
  assert.equal(pageOne.employees[0].targets.totalOrders.target, 10);
  assert.equal(pageOne.employees[0].targets.totalVisits.target, 0);
  assert.equal(pageOne.employees[0].targets.totalVisits.achievementPercentage, 0);
  assert.equal(pageOne.employees[0].targets.totalOrders.remaining, 2);

  const pageTwo = await service.dailyReport(actor, {
    filters: { reportDate: '2026-12-19', page: 2, limit: 1 },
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
    filters: { reportMonth: '2026-12', page: 1, limit: 20 },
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

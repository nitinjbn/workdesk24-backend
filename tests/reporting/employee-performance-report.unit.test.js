require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');

const employeePerformanceRepository =
  require('../../src/modules/reporting/repositories/employee-performance-report.repository').default;
const hostSettingsUtil = require('../../src/shared/utils/host-settings.util');
const reportService = require('../../src/modules/reporting/services/report.service').default;

const hostSettings = {
  timeZone: 'Asia/Kolkata',
  dateTimeFormat: 'DD-MMM-YYYY hh:mm A',
  dateFormat: 'DD-MMM-YYYY',
  timeFormat: 'hh:mm A',
};

test('employee performance merges daily activity and customer creations with zeroes', async (t) => {
  const originalSettings = hostSettingsUtil.getHostDateTimeSettings;
  const originalTeamExists = employeePerformanceRepository.teamExists;
  const originalEmployees = employeePerformanceRepository.getEmployees;
  const originalActivity = employeePerformanceRepository.getDailyActivity;
  const originalCustomers = employeePerformanceRepository.getCustomerCreations;

  hostSettingsUtil.getHostDateTimeSettings = async () => hostSettings;
  employeePerformanceRepository.teamExists = async () => true;
  employeePerformanceRepository.getEmployees = async () => [
    { id: 47, name: 'Rahul', employeeCode: 'EMP47' },
    { id: 48, name: 'Priya', employeeCode: 'EMP48' },
  ];
  employeePerformanceRepository.getDailyActivity = async () => [
    {
      userId: 47,
      totalVisits: 42,
      totalOrders: 35,
      orderAmount: '125000',
      totalPayments: 18,
      paymentAmount: '65000',
      totalFeedbacks: 20,
      totalImages: 55,
      workingMinutes: 950,
      travelDistance: '125.50',
    },
  ];
  employeePerformanceRepository.getCustomerCreations = async () => [
    { userId: 48, customersCreated: 12 },
  ];

  t.after(() => {
    hostSettingsUtil.getHostDateTimeSettings = originalSettings;
    employeePerformanceRepository.teamExists = originalTeamExists;
    employeePerformanceRepository.getEmployees = originalEmployees;
    employeePerformanceRepository.getDailyActivity = originalActivity;
    employeePerformanceRepository.getCustomerCreations = originalCustomers;
  });

  const paginated = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      page: 2,
      limit: 1,
      download: false,
    },
    { hostId: 42 }
  );
  const result = await reportService.getEmployeePerformanceReport(
    {
      filters: {
        startDate: '2026-12-01',
        endDate: '2026-12-09',
        teamId: 3,
        userId: null,
      },
      download: false,
    },
    { hostId: 42 }
  );

  assert.equal(paginated.summary.totalEmployees, 2);
  assert.equal(paginated.employees.length, 1);
  assert.equal(paginated.employees[0].userId, 48);
  assert.equal(paginated.pagination.total, 2);
  assert.equal(result.summary.totalEmployees, 2);
  assert.equal(result.summary.customersCreated, 12);
  assert.equal(result.summary.totalOrders, 35);
  assert.equal(result.summary.orderAmount, 125000);
  assert.equal(result.summary.travelDistance, 125.5);
  assert.equal(result.employees[0].customersCreated, 0);
  assert.equal(result.employees[1].totalVisits, 0);
  assert.equal(result.employees[1].customersCreated, 12);
  assert.equal(result.pagination.total, 2);
});

test('employee performance rejects invalid and reversed date ranges', async (t) => {
  const originalSettings = hostSettingsUtil.getHostDateTimeSettings;
  hostSettingsUtil.getHostDateTimeSettings = async () => hostSettings;
  t.after(() => {
    hostSettingsUtil.getHostDateTimeSettings = originalSettings;
  });

  await assert.rejects(
    reportService.getEmployeePerformanceReport(
      { filters: { startDate: '2026-13-01', endDate: '2026-12-09' } },
      { hostId: 42 }
    ),
    (error) => error.statusCode === 400 || error.status === 400
  );

  await assert.rejects(
    reportService.getEmployeePerformanceReport(
      { filters: { startDate: '2026-12-10', endDate: '2026-12-09' } },
      { hostId: 42 }
    ),
    (error) => error.statusCode === 400 || error.status === 400
  );
});

test('employee performance sorts employees by requested metric and direction', async (t) => {
  const originals = {
    settings: hostSettingsUtil.getHostDateTimeSettings,
    teamExists: employeePerformanceRepository.teamExists,
    employees: employeePerformanceRepository.getEmployees,
    activity: employeePerformanceRepository.getDailyActivity,
    customers: employeePerformanceRepository.getCustomerCreations,
  };
  hostSettingsUtil.getHostDateTimeSettings = async () => hostSettings;
  employeePerformanceRepository.teamExists = async () => true;
  employeePerformanceRepository.getEmployees = async () => [
    { id: 47, name: 'Rahul', employeeCode: 'EMP47' },
    { id: 48, name: 'Priya', employeeCode: 'EMP48' },
  ];
  employeePerformanceRepository.getDailyActivity = async () => [
    { userId: 47, totalVisits: 15 },
    { userId: 48, totalVisits: 4 },
  ];
  employeePerformanceRepository.getCustomerCreations = async () => [
    { userId: 47, customersCreated: 3 },
    { userId: 48, customersCreated: 10 },
  ];
  t.after(() => {
    hostSettingsUtil.getHostDateTimeSettings = originals.settings;
    employeePerformanceRepository.teamExists = originals.teamExists;
    employeePerformanceRepository.getEmployees = originals.employees;
    employeePerformanceRepository.getDailyActivity = originals.activity;
    employeePerformanceRepository.getCustomerCreations = originals.customers;
  });

  const descending = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      sortBy: 'totalVisits',
      sortOrder: 'DESC',
    },
    { hostId: 42 }
  );
  const ascending = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      sort: { by: 'totalVisits', order: 'asc' },
    },
    { hostId: 42 }
  );
  const customersDescending = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      sortBy: 'customersCreated',
      sortOrder: 'DESC',
    },
    { hostId: 42 }
  );
  const customersAscending = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      sort: { by: 'customersCreated', order: 'asc' },
    },
    { hostId: 42 }
  );

  assert.deepEqual(descending.employees.map((employee) => employee.userId), [47, 48]);
  assert.deepEqual(ascending.employees.map((employee) => employee.userId), [48, 47]);
  assert.deepEqual(customersDescending.employees.map((employee) => employee.userId), [48, 47]);
  assert.deepEqual(customersAscending.employees.map((employee) => employee.userId), [47, 48]);
});

test('download returns all employees without pagination metadata', async (t) => {
  const originals = {
    settings: hostSettingsUtil.getHostDateTimeSettings,
    teamExists: employeePerformanceRepository.teamExists,
    employees: employeePerformanceRepository.getEmployees,
    activity: employeePerformanceRepository.getDailyActivity,
    customers: employeePerformanceRepository.getCustomerCreations,
  };
  hostSettingsUtil.getHostDateTimeSettings = async () => hostSettings;
  employeePerformanceRepository.teamExists = async () => true;
  employeePerformanceRepository.getEmployees = async () => [
    { id: 47, name: 'Rahul', employeeCode: 'EMP47' },
    { id: 48, name: 'Priya', employeeCode: 'EMP48' },
  ];
  employeePerformanceRepository.getDailyActivity = async () => [];
  employeePerformanceRepository.getCustomerCreations = async () => [];
  t.after(() => {
    hostSettingsUtil.getHostDateTimeSettings = originals.settings;
    employeePerformanceRepository.teamExists = originals.teamExists;
    employeePerformanceRepository.getEmployees = originals.employees;
    employeePerformanceRepository.getDailyActivity = originals.activity;
    employeePerformanceRepository.getCustomerCreations = originals.customers;
  });

  const result = await reportService.getEmployeePerformanceReport(
    {
      filters: { startDate: '2026-12-01', endDate: '2026-12-09' },
      page: 2,
      limit: 1,
      download: true,
    },
    { hostId: 42 }
  );

  assert.equal(result.summary.totalEmployees, 2);
  assert.equal(result.employees.length, 2);
  assert.equal('pagination' in result, false);
});

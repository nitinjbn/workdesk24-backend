require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');

const employeePerformanceRepository =
  require('../../src/modules/reporting/repositories/employee-performance-report.repository').default;
const hostSettingsUtil = require('../../src/shared/utils/host-settings.util');
const reportService = require('../../src/modules/reporting/services/report.service').default;
const {
  buildEmployeePerformanceExcel,
} = require('../../src/modules/reporting/helpers/employee-performance-excel.helper');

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

  assert.equal(result.summary.totalEmployees, 2);
  assert.equal(result.summary.customersCreated, 12);
  assert.equal(result.summary.totalOrders, 35);
  assert.equal(result.summary.orderAmount, 125000);
  assert.equal(result.summary.travelDistance, 125.5);
  assert.equal(result.employees[0].customersCreated, 0);
  assert.equal(result.employees[1].totalVisits, 0);
  assert.equal(result.employees[1].customersCreated, 12);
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

test('employee performance Excel output includes title, headers and employee totals', () => {
  const report = {
    summary: {
      totalEmployees: 1,
      customersCreated: 12,
      totalOrders: 35,
      orderAmount: 125000,
      totalVisits: 42,
      totalPayments: 18,
      paymentAmount: 65000,
      totalFeedbacks: 20,
      totalImages: 55,
      workingMinutes: 950,
      travelDistance: 125.5,
    },
    employees: [
      {
        userId: 47,
        employeeName: 'Rahul',
        employeeCode: 'EMP47',
        customersCreated: 12,
        totalVisits: 42,
        totalOrders: 35,
        orderAmount: 125000,
        totalPayments: 18,
        paymentAmount: 65000,
        totalFeedbacks: 20,
        totalImages: 55,
        workingMinutes: 950,
        travelDistance: 125.5,
      },
    ],
  };

  const buffer = buildEmployeePerformanceExcel(report, '2026-12-01', '2026-12-09');
  const xml = buffer.toString('utf8');
  assert.match(xml, /Employee Performance Report/);
  assert.match(xml, /Date Range: 2026-12-01 to 2026-12-09/);
  assert.match(xml, /Employee Name/);
  assert.match(xml, /Travel Distance/);
  assert.match(xml, /Rahul/);
});

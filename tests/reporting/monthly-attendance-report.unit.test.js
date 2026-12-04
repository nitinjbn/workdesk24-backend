require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const hostSettingsUtil = require('../../src/shared/utils/host-settings.util');
const attendanceReportRepositoryModule = require('../../src/modules/reporting/repositories/attendance-report.repository');
const reportService = require('../../src/modules/reporting/services/report.service').default;
const attendanceReportRepository = attendanceReportRepositoryModule.default;

const HOST_TIMEZONE = 'Asia/Kolkata';

function dayStartUnix(date) {
  return moment.tz(date, 'YYYY-MM-DD', HOST_TIMEZONE).startOf('day').unix();
}

test('future holidays do not reduce elapsed working days for attendance percentage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-02T06:30:00.000Z') });
  const originalSettings = hostSettingsUtil.getHostDateTimeSettings;
  hostSettingsUtil.getHostDateTimeSettings = async () => ({
    timeZone: HOST_TIMEZONE,
    dateTimeFormat: 'DD-MMM-YYYY hh:mm A',
    dateFormat: 'DD-MMM-YYYY',
    timeFormat: 'hh:mm A',
  });
  t.after(() => {
    hostSettingsUtil.getHostDateTimeSettings = originalSettings;
  });

  const originalReport = attendanceReportRepository.getMonthlyAttendanceReport;
  attendanceReportRepository.getMonthlyAttendanceReport = async () => ({
    users: [{
      id: 7,
      employeeCode: 'EMP-7',
      name: 'Employee',
      holidayCalendarId: 12,
      settings: [{ settingName: 'weeklyOffMask', settingValue: '0' }],
    }],
    attendance: [
      { userId: 7, attendanceTime: dayStartUnix('2026-12-01'), attendanceStatus: 'Present' },
      { userId: 7, attendanceTime: dayStartUnix('2026-12-02'), attendanceStatus: 'Present' },
    ],
    leaveDates: [],
    holidays: [{ holidayCalendarId: 12, holidayDate: '2026-12-25' }],
    pagination: { total: 1, page: 1, limit: 50, totalPages: 1 },
  });
  t.after(() => {
    attendanceReportRepository.getMonthlyAttendanceReport = originalReport;
  });

  const result = await reportService.getMonthlyAttendanceReport({
    hostId: 42,
    filter: { attendanceTime: { month: 12, year: 2026 } },
  });

  assert.equal(result.employees[0].summary.present, 2);
  assert.equal(result.employees[0].summary.holiday, 1);
  assert.equal(result.employees[0].summary.workingDays, 2);
  assert.equal(result.employees[0].summary.attendancePercentage, 100);
});

require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ScheduledBusinessSummaryService } = require('../../src/modules/reporting/services/scheduled-business-summary.service');

test('business summary returns the approved named parameters without rounding decimal totals', async () => {
  let received;
  const service = new ScheduledBusinessSummaryService({
    async get(hostId, start, end) {
      received = { hostId, start, end };
      return {
        companyName: ' Example Company ', employeesPresent: '2', visitsCompleted: 3,
        newCustomers: 4, ordersTaken: 5, orderAmount: '90071992547409.10',
      };
    },
  });
  const input = {
    hostId: 7, reportPeriodStart: 1767225600, reportPeriodEnd: 1767290400, timeZone: 'UTC',
  };
  const result = await service.generate(input);
  assert.deepEqual(received, { hostId: 7, start: input.reportPeriodStart, end: input.reportPeriodEnd });
  assert.deepEqual(result.parameters, {
    company_name: 'Example Company', report_date: '01 Jan 2026',
    employees_present: '2', visits_completed: '3', new_customers: '4',
    orders_taken: '5', order_amount: '90071992547409.10',
  });
  assert.match(result.messageText, /Example Company/);
});

test('business summary rejects invalid periods and invalid stored aggregates', async () => {
  const service = new ScheduledBusinessSummaryService({
    async get() {
      return {
        companyName: 'Example', employeesPresent: 'invalid', visitsCompleted: 0,
        newCustomers: 0, ordersTaken: 0, orderAmount: '0',
      };
    },
  });
  await assert.rejects(service.generate({ hostId: 7, reportPeriodStart: 2, reportPeriodEnd: 1, timeZone: 'UTC' }), /Invalid/);
  await assert.rejects(service.generate({ hostId: 7, reportPeriodStart: 1, reportPeriodEnd: 2, timeZone: 'bad/zone' }), /Invalid/);
  await assert.rejects(service.generate({ hostId: 7, reportPeriodStart: 1, reportPeriodEnd: 2, timeZone: 'UTC' }), /Invalid stored/);
});

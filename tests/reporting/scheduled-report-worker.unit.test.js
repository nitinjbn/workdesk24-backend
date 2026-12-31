require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ScheduledReportWorkerService } = require('../../src/modules/reporting/services/scheduled-report-worker.service');

const values = {
  company_name: 'Example', report_date: '31 Dec 2026', employees_present: '2', visits_completed: '3',
  new_customers: '4', orders_taken: '5', order_amount: '123.00',
};

function execution(id) {
  return {
    id, hostId: 7, scheduleId: 1, recipientId: id, reportType: 'BUSINESS_SUMMARY', reportFilters: {},
    reportPeriodStart: 10, reportPeriodEnd: 20, timeZone: 'UTC', recipientPhone: '+12025550123',
    recipientUserId: null, templateName: 'report', languageCode: 'en_US', senderHostId: 8,
    whatsappTransactionId: null, attemptCount: 1, workerId: `worker-${id}`, processingStartedAt: 100,
    messageText: null, messageParameters: null,
  };
}

test('worker isolates failures and uses numbered templates in the documented order', async () => {
  const pending = [execution(1), execution(2)];
  const failures = [];
  const sent = [];
  const repo = {
    async recoverStaleSending() { return false; },
    async claimNext(_now, _lease, _attempts, types) { assert.deepEqual(types, ['BUSINESS_SUMMARY', 'ATTENDANCE', 'VISITS', 'ORDERS']); return pending.shift() || null; },
    async storeGenerated(item) { return item.id !== 1; },
    async failProcessing(item, _message, _now, nextRetryAt) { failures.push([item.id, nextRetryAt]); return true; },
  };
  const generator = { async generate() { return { messageText: 'summary', parameters: values }; } };
  const sender = {
    async listTemplates() { return [{ bodyText: '{{1}} {{2}} {{3}} {{4}} {{5}} {{6}} {{7}}' }]; },
    async sendScheduledReport(request) { sent.push(request); return { transactionId: 10, status: 'PROCESSING', outcome: 'unknown' }; },
  };
  const scheduler = { async discover() { return { examined: 2, advanced: 2, failed: 0 }; } };
  const result = await new ScheduledReportWorkerService(repo, generator, sender, scheduler, () => 100).run();
  assert.equal(result.processed, 2);
  assert.deepEqual(failures, [[1, 160]]);
  assert.deepEqual(sent[0].parameters, Object.values(values));
});

test('worker reuses persisted parameters and never resends when template variables do not match', async () => {
  const pending = [{ ...execution(1), attemptCount: 2, messageText: 'snapshot', messageParameters: JSON.stringify(values), whatsappTransactionId: 4 }];
  const failures = [];
  const repo = {
    async recoverStaleSending() { return false; },
    async claimNext() { return pending.shift() || null; },
    async failProcessing(_item, _message, _now, nextRetryAt) { failures.push(nextRetryAt); return true; },
  };
  const generator = { async generate() { throw new Error('must not regenerate'); } };
  const sender = {
    async listTemplates() { return [{ bodyText: 'Hi {{company_name}}' }]; },
    async sendScheduledReport() { throw new Error('must not send'); },
  };
  const scheduler = { async discover() { return { examined: 0, advanced: 0, failed: 0 }; } };
  await new ScheduledReportWorkerService(repo, generator, sender, scheduler, () => 100).run();
  assert.deepEqual(failures, [220]);
});

test('individual reports send only their own approved template variables', async () => {
  const pending = ['ATTENDANCE', 'VISITS', 'ORDERS'].map((reportType, index) => ({ ...execution(index + 1), reportType }));
  const snapshots = [];
  const requests = [];
  const repo = {
    async recoverStaleSending() { return false; },
    async claimNext() { return pending.shift() || null; },
    async storeGenerated(item, text, parameters) { snapshots.push({ type: item.reportType, text, parameters }); return true; },
  };
  const generator = { async generate() { return { messageText: 'summary', parameters: values }; } };
  const sender = {
    async listTemplates() {
      const current = snapshots[snapshots.length - 1];
      return [{ bodyText: Object.keys(current.parameters).map((name) => `{{${name}}}`).join(' ') }];
    },
    async sendScheduledReport(request) { requests.push(request); return { transactionId: requests.length, status: 'SENT' }; },
  };
  const scheduler = { async discover() { return { examined: 3, advanced: 3, failed: 0 }; } };
  await new ScheduledReportWorkerService(repo, generator, sender, scheduler, () => 100).run();
  assert.deepEqual(snapshots.map((item) => Object.keys(item.parameters)), [
    ['company_name', 'report_date', 'employees_present'],
    ['company_name', 'report_date', 'visits_completed'],
    ['company_name', 'report_date', 'orders_taken', 'order_amount'],
  ]);
  assert.equal(requests.length, 3);
  assert.match(snapshots[2].text, /Total order amount: 123.00/);
});

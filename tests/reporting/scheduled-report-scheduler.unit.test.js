require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('report scheduler and processor require both feature flags', async () => {
  const previous = { reports: process.env.SCHEDULED_REPORTS_ENABLED, whatsapp: process.env.WHATSAPP_ENABLED };
  const queuePath = require.resolve('../../src/infrastructure/background-jobs/queues/report.queue');
  const workerPath = require.resolve('../../src/modules/reporting/services/scheduled-report-worker.service');
  const calls = [];
  require.cache[queuePath] = {
    id: queuePath, filename: queuePath, loaded: true,
    exports: { reportQueue: {
      async upsertJobScheduler(...args) { calls.push(['upsert', ...args]); },
      async removeJobScheduler(...args) { calls.push(['remove', ...args]); },
    } },
  };
  require.cache[workerPath] = {
    id: workerPath, filename: workerPath, loaded: true,
    exports: { __esModule: true, default: { async run() { return { processed: 1 }; } } },
  };
  const { registerReportSchedulers } = require('../../src/infrastructure/background-jobs/schedulers/report.scheduler');
  const { ReportProcessor } = require('../../src/infrastructure/background-jobs/processors/report.processor');
  try {
    process.env.SCHEDULED_REPORTS_ENABLED = 'false';
    process.env.WHATSAPP_ENABLED = 'true';
    await registerReportSchedulers();
    assert.deepEqual(calls[0], ['remove', 'process-scheduled-reports']);
    await assert.rejects(new ReportProcessor().process({ name: 'process-scheduled-reports' }), /disabled/);
    process.env.SCHEDULED_REPORTS_ENABLED = 'true';
    await registerReportSchedulers();
    assert.equal(calls[1][0], 'upsert');
    assert.equal(calls[1][2].pattern, '* * * * *');
    assert.deepEqual(await new ReportProcessor().process({ name: 'process-scheduled-reports' }), { processed: 1 });
    await assert.rejects(new ReportProcessor().process({ name: 'other' }), /Unknown report job/);
  } finally {
    if (previous.reports === undefined) delete process.env.SCHEDULED_REPORTS_ENABLED; else process.env.SCHEDULED_REPORTS_ENABLED = previous.reports;
    if (previous.whatsapp === undefined) delete process.env.WHATSAPP_ENABLED; else process.env.WHATSAPP_ENABLED = previous.whatsapp;
  }
});

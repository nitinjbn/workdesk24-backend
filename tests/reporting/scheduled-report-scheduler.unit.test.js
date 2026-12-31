require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
    assert.deepEqual(calls[1][2], { pattern: '*/15 * * * *', tz: 'UTC' });
    assert.deepEqual(await new ReportProcessor().process({ name: 'process-scheduled-reports' }), { processed: 1 });
    await assert.rejects(new ReportProcessor().process({ name: 'other' }), /Unknown report job/);
  } finally {
    if (previous.reports === undefined) delete process.env.SCHEDULED_REPORTS_ENABLED; else process.env.SCHEDULED_REPORTS_ENABLED = previous.reports;
    if (previous.whatsapp === undefined) delete process.env.WHATSAPP_ENABLED; else process.env.WHATSAPP_ENABLED = previous.whatsapp;
  }
});

test('scheduler entry point loads .env before constructing Redis and honors process environment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-scheduler-test-'));
  const envFile = path.join(dir, '.env');
  const entry = require.resolve('../../src/infrastructure/background-jobs/register-schedulers');
  const project = path.resolve(__dirname, '../../tsconfig.json');
  const preload = require.resolve('ts-node/register/transpile-only');
  const script = `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(request, parent, isMain) {
      if (request === './schedulers' || request === './config/redis.config') {
        assert.equal(process.env.SCHEDULED_REPORTS_ENABLED, 'true');
        assert.equal(process.env.WHATSAPP_ENABLED, process.env.EXPECT_WHATSAPP);
        assert.equal(process.env.REDIS_HOST, 'example-redis');
        return request === './schedulers'
          ? { registerAllSchedulers: async () => {} }
          : { redisConnection: { quit: async () => {} } };
      }
      return load.apply(this, arguments);
    };
    require(${JSON.stringify(entry)});
  `;
  try {
    fs.writeFileSync(envFile, 'SCHEDULED_REPORTS_ENABLED=true\nWHATSAPP_ENABLED=true\nREDIS_HOST=example-redis\n');
    for (const override of [undefined, 'false']) {
      const env = { ...process.env, TS_NODE_PROJECT: project, EXPECT_WHATSAPP: override ?? 'true' };
      delete env.SCHEDULED_REPORTS_ENABLED;
      delete env.WHATSAPP_ENABLED;
      delete env.REDIS_HOST;
      delete env.DOTENV_CONFIG_PATH;
      delete env.DOTENV_CONFIG_OVERRIDE;
      delete env.NODE_OPTIONS;
      if (override !== undefined) env.WHATSAPP_ENABLED = override;
      const result = spawnSync(process.execPath, ['-r', preload, '-e', script], { cwd: dir, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Registration completed successfully/);
    }
  } finally {
    fs.unlinkSync(envFile);
    fs.rmdirSync(dir);
  }
});

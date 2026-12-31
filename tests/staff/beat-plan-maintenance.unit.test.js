const test = require('node:test');
const assert = require('node:assert/strict');

test('maintenance scheduler registers daily Beat Plan generation with retries', async (context) => {
  const previous = process.env.WHATSAPP_ENABLED;
  process.env.WHATSAPP_ENABLED = 'false';
  context.after(() => {
    if (previous === undefined) delete process.env.WHATSAPP_ENABLED;
    else process.env.WHATSAPP_ENABLED = previous;
  });
  const queuePath = require.resolve('../../src/infrastructure/background-jobs/queues/maintenance.queue');
  const calls = [];
  const removed = [];
  require.cache[queuePath] = {
    id: queuePath, filename: queuePath, loaded: true,
    exports: { maintenanceQueue: {
      async upsertJobScheduler(...args) { calls.push(args); },
      async removeJobScheduler(name) { removed.push(name); },
    } },
  };
  const { registerMaintenanceSchedulers } = require('../../src/infrastructure/background-jobs/schedulers/maintenance.scheduler');
  await registerMaintenanceSchedulers();
  const [id, repeat, job] = calls.find(([name]) => name === 'generate-beat-plans');
  assert.equal(id, 'generate-beat-plans');
  assert.deepEqual(repeat, { pattern: '0 4 * * *', tz: 'Asia/Kolkata' });
  assert.equal(job.name, id);
  assert.equal(job.opts.attempts, 5);
  assert.deepEqual(job.opts.backoff, { type: 'exponential', delay: 60000 });
  assert.deepEqual(removed, ['process-whatsapp-webhooks']);
  process.env.WHATSAPP_ENABLED = 'true';
  await registerMaintenanceSchedulers();
  const [, whatsappRepeat, whatsappJob] = calls.find(([name]) => name === 'process-whatsapp-webhooks');
  assert.deepEqual(whatsappRepeat, { pattern: '* * * * *', tz: 'UTC' });
  assert.equal(whatsappJob.name, 'process-whatsapp-webhooks');
});

test('maintenance processor dispatches generation and propagates failures for retry', async () => {
  const generationPath = require.resolve('../../src/modules/staff/services/beat-plan-generation.service');
  let calls = 0;
  let failure = false;
  require.cache[generationPath] = {
    id: generationPath, filename: generationPath, loaded: true,
    exports: { __esModule: true, default: { async generateAll() {
      calls += 1;
      if (failure) throw new Error('generation failed');
    } } },
  };
  const { MaintenanceProcessor } = require('../../src/infrastructure/background-jobs/processors/maintenance.processor');
  const processor = new MaintenanceProcessor();
  assert.deepEqual(await processor.process({ name: 'generate-beat-plans' }), {
    acknowledged: true, handled: 'generate-beat-plans',
  });
  failure = true;
  await assert.rejects(processor.process({ name: 'generate-beat-plans' }), /generation failed/);
  assert.equal(calls, 2);
  await assert.rejects(processor.process({ name: 'unknown' }), /Unknown maintenance job/);
});

require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

test('schedule route derives host and actor from authenticated context', async (t) => {
  const servicePath = require.resolve('../../src/modules/reporting/services/scheduled-report-schedule.service');
  const executionServicePath = require.resolve('../../src/modules/reporting/services/scheduled-report-execution.service');
  let received;
  require.cache[servicePath] = {
    id: servicePath, filename: servicePath, loaded: true,
    exports: { __esModule: true, default: { async save(hostId, actorId, body) { received = { hostId, actorId, body }; return { scheduleId: 1 }; } } },
  };
  require.cache[executionServicePath] = {
    id: executionServicePath, filename: executionServicePath, loaded: true,
    exports: { __esModule: true, default: { async get(hostId, body) { received = { hostId, body }; return {}; } } },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { hostId: 7, id: 10 };
    req.context = { isAdminUser: true };
    next();
  });
  app.use('/admin', require('../../src/routes/v1/admin/scheduled-report-catalog.routes').default);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/admin/report-schedules/save`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId: 8, actorId: 11 }),
  });
  assert.equal(response.status, 200);
  assert.equal(received.hostId, 7);
  assert.equal(received.actorId, 10);
  const executionResponse = await fetch(`http://127.0.0.1:${server.address().port}/admin/report-schedules/executions/get`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId: 8, id: 1 }),
  });
  assert.equal(executionResponse.status, 200);
  assert.equal(received.hostId, 7);
});

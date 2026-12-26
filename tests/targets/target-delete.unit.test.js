require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { sequelize } = require('../../src/models');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const targetService = require('../../src/modules/targets/services/target.service').default;
const controller = require('../../src/modules/targets/controllers/target.controller').default;
const routes = require('../../src/routes/v1/admin/targets.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');

const actor = { hostId: 7, id: 8 };

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE wd_employee_targets (
      id INTEGER, hostId INTEGER, name TEXT, targetPeriod TEXT, applicableToAllUsers INTEGER,
      startDate INTEGER, endDate INTEGER, startMonth INTEGER, endMonth INTEGER, timeZone TEXT,
      totalOrders REAL, totalOrderAmount REAL, totalVisits REAL, totalNewCustomers REAL,
      createdAt INTEGER, updatedAt INTEGER, isDeleted INTEGER, deletedAt INTEGER
    );
    CREATE TABLE wd_employee_target_assignments (
      id INTEGER, hostId INTEGER, targetId INTEGER, userId INTEGER, isDeleted INTEGER
    );
    INSERT INTO wd_employee_targets VALUES
      (1, 7, 'Assigned', 'DAILY', 0, 1704067200, NULL, NULL, NULL, 'UTC', 1, 2, 3, 4, 1704067200, 1704067200, 0, NULL),
      (2, 7, 'All users', 'MONTHLY', 1, NULL, NULL, 1704067200, NULL, 'UTC', 1, 2, 3, 4, 1704067200, 1704067200, 0, NULL),
      (3, 9, 'Other host', 'DAILY', 1, 1704067200, NULL, NULL, NULL, 'UTC', 1, 2, 3, 4, 1704067200, 1704067200, 0, NULL),
      (4, 7, 'Already deleted', 'DAILY', 1, 1704067200, NULL, NULL, NULL, 'UTC', 1, 2, 3, 4, 1704067200, 1704067200, 1, 1704067200);
    INSERT INTO wd_employee_target_assignments VALUES (1, 7, 1, 42, 0);
    ALTER TABLE wd_employee_targets ADD COLUMN createdByUserId INTEGER DEFAULT 8;
  `);
  t.mock.method(sequelize, 'query', async (sql, options) => {
    const statement = db.prepare(typeof sql === 'string' ? sql : sql.query);
    if (options.type === 'BULKUPDATE') {
      const bindings = Object.fromEntries(sql.bind.map((value, index) => [`$${index + 1}`, value]));
      return Number(statement.run(bindings).changes);
    }
    const records = statement.all();
    const results = options.model && !options.raw
      ? records.map((row) => options.model.build({ ...row }, { isNewRecord: false, raw: true }))
      : records.map((row) => ({ ...row }));
    return options.plain ? results[0] || null : results;
  });
  const repo = new TargetRepository();
  repo.readTransaction = (work) => work({});
  const settings = async () => ({ timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'YYYY-MM-DD' });
  return { service: new TargetService(repo, settings), db };
}

test('soft-delete is host-scoped, preserves assignments, and removes target from list and detail', async (t) => {
  const { service, db } = setup(t);
  const before = Math.floor(Date.now() / 1000);
  assert.deepEqual(await service.delete(actor, { targetId: 1, hostId: 9 }), { targetId: 1 });
  const after = Math.floor(Date.now() / 1000);
  const row = db.prepare('SELECT isDeleted, deletedAt, updatedAt FROM wd_employee_targets WHERE id = 1').get();
  assert.equal(row.isDeleted, 1);
  assert.ok(row.deletedAt >= before && row.deletedAt <= after);
  assert.equal(row.updatedAt, row.deletedAt);
  assert.equal(db.prepare('SELECT isDeleted FROM wd_employee_target_assignments WHERE id = 1').get().isDeleted, 0);
  assert.deepEqual((await service.list(actor, {}, { allowedUserIds: null })).targets.map((target) => target.id), [2]);
  await assert.rejects(service.detail(actor, { targetId: 1 }), (error) => error.statusCode === 404);
  assert.deepEqual(await service.delete(actor, { targetId: 2 }), { targetId: 2 });
  assert.deepEqual((await service.list(actor, {}, { allowedUserIds: null })).targets, []);
});

test('rejects invalid input and does not change missing, deleted or other-host targets', async (t) => {
  const { service, db } = setup(t);
  for (const body of [{}, { targetId: 0 }, { targetId: '1' }, { targetId: 1.5 }, []]) {
    await assert.rejects(service.delete(actor, body), (error) => error.statusCode === 400);
  }
  await assert.rejects(service.delete({ hostId: 0, id: 8 }, { targetId: 1 }),
    (error) => error.statusCode === 401);
  for (const targetId of [3, 4, 999]) {
    await assert.rejects(service.delete(actor, { targetId, hostId: 9 }),
      (error) => error.statusCode === 404 && error.code === 'TARGET_NOT_FOUND');
  }
  assert.equal(db.prepare('SELECT isDeleted FROM wd_employee_targets WHERE id = 3').get().isDeleted, 0);
  assert.equal(db.prepare('SELECT deletedAt FROM wd_employee_targets WHERE id = 4').get().deletedAt, 1704067200);
  await service.delete(actor, { targetId: 1 });
  await assert.rejects(service.delete(actor, { targetId: 1 }), (error) => error.statusCode === 404);
  const failure = new Error('Database unavailable');
  t.mock.method(sequelize, 'query', async () => { throw failure; });
  await assert.rejects(service.delete(actor, { targetId: 2 }), (error) => error === failure);
});

test('delete route uses authenticated host, propagates errors, and is forbidden in read-only support mode', async (t) => {
  const mock = t.mock.method(targetService, 'delete', async () => ({ targetId: 1 }));
  const res = { json(body) { this.body = body; return this; } };
  await controller.delete({ user: { hostId: '7', id: '8' }, body: { targetId: 1, hostId: 9 } }, res, assert.ifError);
  assert.deepEqual(mock.mock.calls[0].arguments[0], actor);
  assert.deepEqual(res.body, { success: true, message: 'Target deleted successfully', data: { targetId: 1 } });
  assert.ok(routes.stack.some((layer) => layer.route?.path === '/delete' && layer.route.methods.post));
  const failure = new Error('Database unavailable');
  mock.mock.mockImplementation(async () => { throw failure; });
  let received;
  await controller.delete({ user: actor, body: { targetId: 1 } }, res, (error) => { received = error; });
  assert.equal(received, failure);
  const supportResponse = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  requireSupportReadOnlyPolicy({
    path: '/targets/delete', authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' },
  }, supportResponse, () => assert.fail('Deletion should not be allowed'));
  assert.equal(supportResponse.statusCode, 403);
});

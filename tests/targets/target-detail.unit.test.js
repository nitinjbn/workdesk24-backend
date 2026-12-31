require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { sequelize } = require('../../src/models');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const controller = require('../../src/modules/targets/controllers/target.controller').default;
const targetService = require('../../src/modules/targets/services/target.service').default;
const routes = require('../../src/routes/v1/admin/targets.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');

const actor = { hostId: 7, id: 8 };

function setup(t, timeZone = 'Asia/Kolkata', dateFormat = 'YYYY-MM-DD') {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE wd_employee_targets (
      id INTEGER, hostId INTEGER, name TEXT, targetPeriod TEXT, applicableToAllUsers INTEGER,
      startDate INTEGER, endDate INTEGER, startMonth INTEGER, endMonth INTEGER, timeZone TEXT,
      totalOrders REAL, totalOrderAmount REAL, totalVisits REAL, totalNewCustomers REAL,
      createdAt INTEGER, updatedAt INTEGER, isDeleted INTEGER
    );
    CREATE TABLE wd_employee_target_assignments (
      id INTEGER, hostId INTEGER, targetId INTEGER, userId INTEGER, isDeleted INTEGER,
      effectiveFrom INTEGER DEFAULT 0, effectiveTo INTEGER DEFAULT NULL
    );
    CREATE TABLE wd_users (
      id INTEGER, hostId INTEGER, name TEXT, accountStatus TEXT, isFieldAppUser INTEGER, isDeleted INTEGER
    );
    INSERT INTO wd_employee_targets VALUES
      (1, 7, 'All', 'DAILY', 1, 1797445800, NULL, NULL, NULL, 'Asia/Kolkata', 1, 2, 3, 4, 1704067200, NULL, 0),
      (2, 7, 'Assigned', 'MONTHLY', 0, NULL, NULL, 1796063400, NULL, 'Asia/Kolkata', 1, 2, 3, 4, 1704067200, 1704070800, 0),
      (3, 9, 'Other host', 'DAILY', 1, 1797445800, NULL, NULL, NULL, 'Asia/Kolkata', 1, 2, 3, 4, 1704067200, NULL, 0),
      (4, 7, 'Deleted', 'DAILY', 1, 1797445800, NULL, NULL, NULL, 'Asia/Kolkata', 1, 2, 3, 4, 1704067200, NULL, 1),
      (5, 7, 'Empty', 'DAILY', 0, 1797445800, NULL, NULL, NULL, 'Asia/Kolkata', 1, 2, 3, 4, 1704067200, NULL, 0);
    INSERT INTO wd_users VALUES
      (42, 7, 'Zoe', 'ACTIVE', 1, 0),
      (44, 7, 'Alice', 'INACTIVE', 0, 0),
      (99, 7, 'Former', 'INACTIVE', 1, 1),
      (51, 9, 'Other host', 'ACTIVE', 1, 0);
    INSERT INTO wd_employee_target_assignments (id, hostId, targetId, userId, isDeleted) VALUES
      (1, 7, 2, 42, 0), (2, 7, 2, 44, 0), (3, 7, 2, 99, 0),
      (4, 7, 2, 51, 0), (5, 7, 2, 42, 1), (6, 9, 2, 51, 0);
  `);
  const sqls = [];
  t.mock.method(sequelize, 'query', async (sql, options) => {
    sqls.push(sql);
    const statement = db.prepare(sql);
    const rows = options.replacements ? statement.all(options.replacements) : statement.all();
    const results = options.model && !options.raw
      ? rows.map((row) => options.model.build({ ...row }, { isNewRecord: false, raw: true }))
      : rows.map((row) => ({ ...row }));
    return options.plain ? results[0] || null : results;
  });
  const repo = new TargetRepository();
  repo.readTransaction = (work) => work({});
  const settings = async (hostId) => {
    assert.equal(hostId, 7);
    return { timeZone, dateTimeFormat: 'YYYY-MM-DD HH:mm:ss',
      dateFormat, timeFormat: 'HH:mm:ss' };
  };
  return { service: new TargetService(repo, settings), repo, db, sqls };
}

test('all-user target dynamically returns all non-deleted host users without assignment records', async (t) => {
  const { service, db, sqls } = setup(t);
  let result = await service.detail(actor, { targetId: 1, hostId: 9 });
  assert.deepEqual(result.target.users, [{ userId: 44, name: 'Alice' }, { userId: 42, name: 'Zoe' }]);
  assert.deepEqual(result.target.userIds, []);
  assert.equal(result.target.createdAt, '2024-01-01 05:30:00');
  assert.equal(result.target.updatedAt, null);
  assert.equal(result.target.startDate, '2026-12-17');
  assert.equal(result.target.formattedStartDate, '2026-12-17');
  assert.equal(result.target.endDate, '');
  assert.equal(result.target.formattedEndDate, '');
  assert.equal(result.target.startMonth, '');
  assert.equal(result.target.formattedStartMonth, '');
  assert.equal(sqls.length, 2);
  db.exec("INSERT INTO wd_users VALUES (45, 7, 'Bob', 'ACTIVE', 1, 0)");
  result = await service.detail(actor, { targetId: 1 });
  assert.deepEqual(result.target.users.map((user) => user.userId), [44, 45, 42]);
});

test('detail uses the saved timezone for period values and the host format for display dates', async (t) => {
  const { service } = setup(t, 'America/New_York', 'DD/MM/YYYY');
  const daily = (await service.detail(actor, { targetId: 1 })).target;
  assert.equal(daily.startDate, '2026-12-17');
  assert.equal(daily.formattedStartDate, '17/12/2026');
  assert.equal(daily.createdAt, '2023-12-31 19:00:00');
  const monthly = (await service.detail(actor, { targetId: 2 })).target;
  assert.equal(monthly.startMonth, '2026-12');
  assert.equal(monthly.formattedStartMonth, 'Dec 2026');
  assert.equal(monthly.formattedEndMonth, '');
});

test('assigned target returns scoped assignments, including inactive and historical deleted users', async (t) => {
  const { service, sqls } = setup(t);
  const result = await service.detail(actor, { targetId: 2 });
  assert.deepEqual(result.target.users, [
    { userId: 44, name: 'Alice' }, { userId: 99, name: 'Former' }, { userId: 42, name: 'Zoe' },
  ]);
  assert.deepEqual(result.target.userIds, [42, 44, 99]);
  assert.equal(result.target.startMonth, '2026-12');
  assert.equal(result.target.formattedStartMonth, 'Dec 2026');
  assert.equal(result.target.endMonth, '');
  assert.equal(result.target.formattedEndMonth, '');
  assert.equal(result.target.createdAt, '2024-01-01 05:30:00');
  assert.equal(result.target.updatedAt, '2024-01-01 06:30:00');
  assert.equal(sqls.length, 2);
  assert.deepEqual((await service.detail(actor, { targetId: 5 })).target.users, []);
});

test('detail returns each currently effective assigned user once', async (t) => {
  const { service, db } = setup(t);
  const now = 1800000000;
  t.mock.method(Date, 'now', () => now * 1000);
  db.exec(`
    UPDATE wd_employee_target_assignments SET effectiveTo = ${now} WHERE id = 1;
    UPDATE wd_employee_target_assignments SET effectiveFrom = NULL WHERE id = 2;
    INSERT INTO wd_employee_target_assignments VALUES
      (7, 7, 2, 42, 0, ${now + 1}, NULL),
      (8, 7, 2, 44, 0, ${now}, NULL),
      (9, 7, 2, 44, 0, ${now - 1}, NULL);
  `);
  const target = (await service.detail(actor, { targetId: 2 })).target;
  assert.deepEqual(target.users, [{ userId: 44, name: 'Alice' }, { userId: 99, name: 'Former' }]);
  assert.deepEqual(target.userIds, [44, 99]);
  t.mock.method(Date, 'now', () => (now + 1) * 1000);
  const updated = (await service.detail(actor, { targetId: 2 })).target;
  assert.deepEqual(updated.userIds, [42, 44, 99]);
});

test('invalid IDs and missing, deleted or other-host targets do not expose data', async (t) => {
  const { service, sqls } = setup(t);
  for (const body of [{}, { targetId: 0 }, { targetId: '1' }, { targetId: 1.5 }, []]) {
    await assert.rejects(service.detail(actor, body), (error) => error.statusCode === 400);
  }
  assert.equal(sqls.length, 0);
  for (const targetId of [3, 4, 999]) {
    await assert.rejects(service.detail(actor, { targetId, hostId: 9 }),
      (error) => error.statusCode === 404 && error.code === 'TARGET_NOT_FOUND');
  }
  assert.equal(sqls.length, 3);
});

test('database and host-setting errors propagate', async (t) => {
  const { service, repo } = setup(t);
  const settingsFailure = new Error('Settings unavailable');
  const failingSettings = new TargetService(repo, async () => { throw settingsFailure; });
  await assert.rejects(failingSettings.detail(actor, { targetId: 1 }), (error) => error === settingsFailure);
  const failure = new Error('Database unavailable');
  t.mock.method(sequelize, 'query', async () => { throw failure; });
  await assert.rejects(service.detail(actor, { targetId: 1 }), (error) => error === failure);
});

test('detail route uses authenticated host and supports read-only support sessions', async (t) => {
  const detail = t.mock.method(targetService, 'detail', async () => ({ target: { id: 1, users: [] } }));
  const res = { json(body) { this.body = body; return this; } };
  await controller.detail({ user: { hostId: '7', id: '8' }, body: { targetId: 1, hostId: 9 } }, res, assert.ifError);
  assert.deepEqual(detail.mock.calls[0].arguments[0], actor);
  assert.equal(res.body.message, 'Target retrieved successfully');
  assert.ok(routes.stack.some((layer) => layer.route?.path === '/detail' && layer.route.methods.post));
  let allowed = false;
  requireSupportReadOnlyPolicy({
    path: '/targets/detail', authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' },
  }, {}, () => { allowed = true; });
  assert.equal(allowed, true);
});

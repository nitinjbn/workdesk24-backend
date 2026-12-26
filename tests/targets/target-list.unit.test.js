require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const moment = require('moment-timezone');
const { Transaction } = require('sequelize');
const { sequelize } = require('../../src/models');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const controller = require('../../src/modules/targets/controllers/target.controller').default;
const targetService = require('../../src/modules/targets/services/target.service').default;
const routes = require('../../src/routes/v1/admin/targets.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');

const actor = { hostId: 7, id: 8 };
const adminScope = { allowedUserIds: null };
const leaderScope = { allowedUserIds: [42] };
const epoch = (date, zone = 'Asia/Kolkata') => moment.tz(date, zone).unix();

function setup(t, settings = async () => ({
  timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss',
  dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss',
})) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE wd_employee_targets (
      id INTEGER, hostId INTEGER, name TEXT, targetPeriod TEXT, applicableToAllUsers INTEGER,
      startDate INTEGER, endDate INTEGER, startMonth INTEGER, endMonth INTEGER, timeZone TEXT,
      totalOrders REAL, totalOrderAmount REAL, totalVisits REAL, totalNewCustomers REAL,
      createdAt INTEGER, updatedAt INTEGER, isDeleted INTEGER, createdByUserId INTEGER DEFAULT 8
    );
    CREATE TABLE wd_employee_target_assignments (
      id INTEGER, hostId INTEGER, targetId INTEGER, userId INTEGER, isDeleted INTEGER,
      effectiveFrom INTEGER DEFAULT 0, effectiveTo INTEGER DEFAULT NULL
    );
  `);
  const insert = db.prepare('INSERT INTO wd_employee_targets (id, hostId, name, targetPeriod, applicableToAllUsers, startDate, endDate, startMonth, endMonth, timeZone, totalOrders, totalOrderAmount, totalVisits, totalNewCustomers, createdAt, updatedAt, isDeleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 2, 3, 4, 1704067200, NULL, ?)');
  insert.run(1, 7, 'Daily all', 'DAILY', 1, epoch('2026-12-01'), null, null, null, 'Asia/Kolkata', 0);
  insert.run(2, 7, 'Daily Alice', 'DAILY', 0, epoch('2026-12-05'), epoch('2026-12-10'), null, null, 'Asia/Kolkata', 0);
  insert.run(3, 7, 'Daily Bob', 'DAILY', 0, epoch('2026-12-11'), epoch('2026-12-15'), null, null, 'Asia/Kolkata', 0);
  insert.run(4, 7, 'Monthly Alice', 'MONTHLY', 0, null, null, epoch('2026-11-01'), epoch('2026-12-01'), 'Asia/Kolkata', 0);
  insert.run(5, 9, 'Other host', 'DAILY', 1, epoch('2026-12-01'), null, null, null, 'Asia/Kolkata', 0);
  insert.run(6, 7, 'Deleted', 'DAILY', 1, epoch('2026-12-01'), null, null, null, 'Asia/Kolkata', 1);
  insert.run(7, 7, 'Monthly west', 'MONTHLY', 1, null, null, epoch('2026-12-01', 'America/Los_Angeles'), null, 'America/Los_Angeles', 0);
  insert.run(8, 7, 'Daily west', 'DAILY', 1, epoch('2026-12-10', 'America/Los_Angeles'), epoch('2026-12-10', 'America/Los_Angeles'), null, null, 'America/Los_Angeles', 0);
  db.exec('UPDATE wd_employee_targets SET updatedAt = 1704070800 WHERE id = 8');
  db.exec(`
    INSERT INTO wd_employee_target_assignments (id, hostId, targetId, userId, isDeleted) VALUES
      (1, 7, 2, 42, 0), (2, 7, 3, 43, 0), (3, 7, 4, 42, 0),
      (4, 9, 3, 42, 0), (5, 7, 3, 42, 1), (6, 7, 1, 42, 0),
      (7, 7, 2, 44, 0);
  `);
  const statements = [];
  t.mock.method(sequelize, 'query', async (sql, options) => {
    statements.push(sql);
    const records = db.prepare(sql).all();
    if (options.plain) return records[0] || null;
    if (options.model && !options.raw) {
      return records.map((record) => options.model.build({ ...record }, { isNewRecord: false, raw: true }));
    }
    return records.map((record) => ({ ...record }));
  });
  const repo = new TargetRepository();
  repo.readTransaction = (work) => work({});
  const service = new TargetService(repo, settings);
  const list = service.list.bind(service);
  service.list = (actor, body, scope = adminScope) => list(actor, body, scope);
  return { service, statements, db };
}

const ids = (result) => result.targets.map((target) => target.id);

test('lists daily, monthly, or both with case-insensitive name search and host/deletion scope', async (t) => {
  const { service } = setup(t);
  assert.deepEqual(ids(await service.list(actor, { filters: { targetPeriod: 'DAILY' } })), [8, 3, 2, 1]);
  assert.deepEqual(ids(await service.list(actor, { filters: { targetPeriod: 'MONTHLY' } })), [7, 4]);
  assert.deepEqual(ids(await service.list(actor, { hostId: 9 })), [8, 7, 4, 3, 2, 1]);
  assert.deepEqual(ids(await service.list(actor, { filters: { search: 'ALICE' } })), [4, 2]);
});

test('list includes targets from other creators while preserving host and user access', async (t) => {
  const { service, db } = setup(t);
  db.exec("UPDATE wd_employee_targets SET createdByUserId = 9, timeZone = 'America/New_York' WHERE id = 3");
  const first = await service.list(actor, {
    createdByUserId: 9, page: 1, limit: 2,
    filters: { startDate: '2026-12-01', createdByUserId: 9 },
  });
  assert.deepEqual(ids(first), [8, 7]);
  assert.deepEqual(first.pagination, { page: 1, limit: 2, total: 6, totalPages: 3 });
  assert.deepEqual(ids(await service.list(actor, { page: 2, limit: 2 })), [4, 3]);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { targetPeriod: 'DAILY', startDate: '2026-12-11', endDate: '2026-12-15' },
  })), [3, 1]);
  assert.deepEqual(ids(await service.list({ hostId: 7, id: 9 }, {})), [8, 7, 4, 3, 2, 1]);
  assert.deepEqual(ids(await service.list({ hostId: 7, id: 9 }, {}, leaderScope)), [8, 7, 4, 2, 1]);
  await assert.rejects(service.list({ hostId: 7, id: 0 }, {}), { code: 'AUTH_REQUIRED', statusCode: 401 });
});

test('employee filter includes dynamic and explicit targets but excludes other and deleted assignments', async (t) => {
  const { service, statements } = setup(t);
  const result = await service.list(actor, { filters: { userId: 42 } });
  assert.deepEqual(ids(result), [8, 7, 4, 2, 1]);
  assert.deepEqual(result.targets.find((target) => target.id === 1).userIds, []);
  assert.deepEqual(result.targets.find((target) => target.id === 2).userIds, [42, 44]);
  assert.equal(statements.filter((sql) => sql.includes('FROM `wd_employee_target_assignments`')).length, 1);
  assert.deepEqual(ids(await service.list(actor, { filters: { userId: 999 } })), [8, 7, 1]);
});

test('team leader scope limits targets, assignments and pagination before counting', async (t) => {
  const { service, db } = setup(t);
  const now = epoch('2026-12-22 12:00:00');
  t.mock.method(Date, 'now', () => now * 1000);
  db.exec(`
    INSERT INTO wd_employee_target_assignments VALUES
      (8, 7, 3, 42, 0, ${now + 1}, NULL),
      (9, 7, 3, 42, 0, ${now - 100}, ${now}),
      (10, 9, 3, 42, 0, 0, NULL);
  `);
  const first = await service.list(actor, { page: 1, limit: 2, allowedUsers: [43] }, leaderScope);
  const second = await service.list(actor, { page: 2, limit: 2 }, leaderScope);
  const third = await service.list(actor, { page: 3, limit: 2 }, leaderScope);
  assert.deepEqual(ids(first), [8, 7]);
  assert.deepEqual(ids(second), [4, 2]);
  assert.deepEqual(ids(third), [1]);
  assert.deepEqual(first.pagination, { page: 1, limit: 2, total: 5, totalPages: 3 });
  assert.deepEqual(second.targets.find((target) => target.id === 2).userIds, [42]);
  assert.deepEqual(third.targets[0].userIds, []);
});

test('team leader employee filter and empty scope cannot expose all-user targets', async (t) => {
  const { service } = setup(t);
  assert.deepEqual(ids(await service.list(actor, { filters: { userId: 42 } }, leaderScope)), [8, 7, 4, 2, 1]);
  for (const [body, scope] of [
    [{ filters: { userId: 43 }, allowedUsers: [43] }, leaderScope],
    [{}, { allowedUserIds: [] }],
    [{ filters: { userId: 42 } }, { allowedUserIds: [] }],
  ]) {
    assert.deepEqual(await service.list(actor, body, scope), {
      targets: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    });
  }
});

test('list and user filtering use unique currently effective assignments without breaking pagination', async (t) => {
  const { service, db } = setup(t);
  const now = epoch('2026-12-22 12:00:00');
  t.mock.method(Date, 'now', () => now * 1000);
  db.exec(`
    UPDATE wd_employee_target_assignments SET effectiveTo = ${now} WHERE id = 1;
    INSERT INTO wd_employee_target_assignments VALUES
      (8, 7, 2, 45, 0, ${now + 1}, NULL),
      (9, 7, 2, 46, 0, NULL, NULL),
      (10, 7, 2, 47, 1, ${now - 100}, NULL);
  `);
  assert.deepEqual((await service.list(actor, { filters: { search: 'Daily Alice' } })).targets[0].userIds, [44]);
  assert.ok(!ids(await service.list(actor, { filters: { userId: 42 } })).includes(2));
  assert.ok(!ids(await service.list(actor, { filters: { userId: 45 } })).includes(2));
  assert.ok(!ids(await service.list(actor, { filters: { userId: 46 } })).includes(2));
  db.exec(`
    INSERT INTO wd_employee_target_assignments VALUES
      (11, 7, 2, 42, 0, ${now}, NULL),
      (12, 7, 2, 42, 0, ${now - 1}, NULL);
  `);
  const first = await service.list(actor, { filters: { userId: 42 }, page: 1, limit: 2 });
  const second = await service.list(actor, { filters: { userId: 42 }, page: 2, limit: 2 });
  assert.deepEqual(ids(first), [8, 7]);
  assert.deepEqual(ids(second), [4, 2]);
  assert.equal(first.pagination.total, 5);
  assert.equal(second.pagination.total, 5);
  assert.deepEqual(second.targets[1].userIds, [42, 44]);
  t.mock.method(Date, 'now', () => (now + 1) * 1000);
  assert.deepEqual((await service.list(actor, { filters: { search: 'Daily Alice' } })).targets[0].userIds, [42, 44, 45]);
});

test('date and month overlap uses each target timezone, inclusive endpoints and open ends', async (t) => {
  const { service } = setup(t);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { targetPeriod: 'DAILY', startDate: '2026-12-10', endDate: '2026-12-10' },
  })), [8, 2, 1]);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { targetPeriod: 'MONTHLY', startMonth: '2026-12', endMonth: '2026-12' },
  })), [7, 4]);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { startDate: '2026-12-10', endDate: '2026-12-10' },
  })), [8, 7, 4, 2, 1]);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { startDate: '2027-01-01', startMonth: '2027-01' },
  })), [7, 1]);
  assert.deepEqual(ids(await service.list(actor, {
    filters: { targetPeriod: 'DAILY', endDate: '2026-12-01' },
  })), [1]);
  assert.deepEqual(ids(await service.list({ hostId: 99, id: 8 }, {
    filters: { targetPeriod: 'MONTHLY', startMonth: '2026-12' },
  })), []);
});

test('pagination, empty results and response fields are stable', async (t) => {
  const { service, statements } = setup(t);
  const result = await service.list(actor, { page: 2, limit: 2 });
  assert.deepEqual(ids(result), [4, 3]);
  assert.deepEqual(result.pagination, { page: 2, limit: 2, total: 6, totalPages: 3 });
  assert.deepEqual(Object.keys(result.targets[0]).sort(), [
    'id', 'name', 'targetPeriod', 'applicableToAllUsers', 'startDate', 'endDate',
    'startMonth', 'endMonth', 'formattedStartDate', 'formattedEndDate',
    'formattedStartMonth', 'formattedEndMonth', 'totalOrders', 'totalOrderAmount', 'totalVisits',
    'totalNewCustomers', 'userIds', 'createdAt', 'updatedAt',
  ].sort());
  const count = statements.length;
  const empty = await service.list(actor, { page: 5, limit: 2 });
  assert.deepEqual(empty, { targets: [], pagination: { page: 5, limit: 2, total: 6, totalPages: 3 } });
  assert.equal(statements.length - count, 2);
});

test('formats periods in their saved timezone and audit timestamps in the current host timezone', async (t) => {
  const calls = [];
  let timeZone = 'Asia/Kolkata';
  const { service } = setup(t, async (hostId) => {
    calls.push(hostId);
    return { timeZone, dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm:ss' };
  });
  const first = (await service.list(actor, { filters: { search: 'Daily west' } })).targets[0];
  assert.equal(first.createdAt, '2024-01-01 05:30:00');
  assert.equal(first.updatedAt, '2024-01-01 06:30:00');
  assert.equal(first.startDate, '2026-12-10');
  assert.equal(first.endDate, '2026-12-10');
  assert.equal(first.formattedStartDate, '10/12/2026');
  assert.equal(first.formattedEndDate, '10/12/2026');
  assert.equal(first.startMonth, '');
  assert.equal(first.formattedStartMonth, '');
  const withoutUpdate = (await service.list(actor, { filters: { search: 'Daily all' } })).targets[0];
  assert.equal(withoutUpdate.updatedAt, null);
  assert.equal(withoutUpdate.endDate, '');
  assert.equal(withoutUpdate.formattedEndDate, '');
  timeZone = 'America/New_York';
  const second = (await service.list(actor, { filters: { search: 'Daily west' } })).targets[0];
  assert.equal(second.createdAt, '2023-12-31 19:00:00');
  assert.equal(second.updatedAt, '2023-12-31 20:00:00');
  assert.equal(second.startDate, '2026-12-10');
  assert.equal(second.formattedStartDate, '10/12/2026');
  const shifted = (await service.list(actor, { filters: { search: 'Daily all' } })).targets[0];
  assert.equal(shifted.startDate, '2026-12-01');
  assert.equal(shifted.formattedStartDate, '01/12/2026');
  assert.deepEqual(calls, [7, 7, 7, 7]);
});

test('formats monthly periods and rejects invalid stored timezones', async (t) => {
  const { service, db } = setup(t);
  const monthly = (await service.list(actor, { filters: { search: 'Monthly Alice' } })).targets[0];
  assert.equal(monthly.startMonth, '2026-11');
  assert.equal(monthly.endMonth, '2026-12');
  assert.equal(monthly.formattedStartMonth, 'Nov 2026');
  assert.equal(monthly.formattedEndMonth, 'Dec 2026');
  assert.equal(monthly.startDate, '');
  assert.equal(monthly.formattedStartDate, '');
  const open = (await service.list(actor, { filters: { search: 'Monthly west' } })).targets[0];
  assert.equal(open.endMonth, '');
  assert.equal(open.formattedEndMonth, '');
  db.exec("UPDATE wd_employee_targets SET timeZone = 'Invalid/Zone' WHERE id = 4");
  await assert.rejects(service.list(actor, { filters: { search: 'Monthly Alice' } }), /invalid timezone/);
});

test('invalid inputs are rejected before database access', async (t) => {
  const { service, statements } = setup(t);
  for (const body of [
    { page: 0 }, { limit: 101 }, { page: '1' }, { page: Number.MAX_SAFE_INTEGER, limit: 2 },
    { filters: [] }, { filters: { targetPeriod: 'YEARLY' } }, { filters: { userId: 0 } },
    { filters: { search: 3 } }, { filters: { startDate: '2026-02-29' } },
    { filters: { startMonth: '2026-13' } },
    { filters: { startDate: '2026-12-11', endDate: '2026-12-10' } },
    { filters: { startMonth: '2027-01', endMonth: '2026-12' } },
  ]) {
    await assert.rejects(service.list(actor, body), (error) => error.statusCode === 400);
  }
  assert.equal(statements.length, 0);
});

test('controller uses authenticated identity and support read-only access is permitted', async (t) => {
  const list = t.mock.method(targetService, 'list', async () => ({ targets: [], pagination: {} }));
  const res = { json(body) { this.body = body; return this; } };
  const body = { hostId: 9, createdByUserId: 9, allowedUsers: [43], isAdminUser: true };
  await controller.list({
    user: { hostId: '7', id: '8' }, body,
    context: { isAdminUser: false, isTeamLeader: true, allowedUsers: [42] },
  }, res, assert.ifError);
  assert.deepEqual(list.mock.calls[0].arguments[0], actor);
  assert.equal(list.mock.calls[0].arguments[1], body);
  assert.deepEqual(list.mock.calls[0].arguments[2], leaderScope);
  assert.equal(res.body.success, true);
  let contextError;
  await controller.list({ user: { hostId: 7, id: 8 }, body }, res, (error) => { contextError = error; });
  assert.equal(contextError.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(list.mock.calls.length, 1);
  assert.ok(routes.stack.some((layer) => layer.route?.path === '/list' && layer.route.methods.post));
  let allowed = false;
  requireSupportReadOnlyPolicy({
    path: '/targets/list', authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' },
  }, {}, () => { allowed = true; });
  assert.equal(allowed, true);
});

test('list reads share a repeatable-read transaction', async (t) => {
  const transaction = {};
  const begin = t.mock.method(sequelize, 'transaction', async (options, work) => work(transaction));
  const result = await new TargetRepository().readTransaction(async (value) => {
    assert.equal(value, transaction);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(begin.mock.calls[0].arguments[0].isolationLevel, Transaction.ISOLATION_LEVELS.REPEATABLE_READ);
});

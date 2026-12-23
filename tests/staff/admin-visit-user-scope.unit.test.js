require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const db = require('../../src/models');
const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
const service = require('../../src/modules/staff/services/visit-plan.service').default;
const { cache } = require('../../src/shared/cache');
const routes = require('../../src/routes/v1/admin/visits.routes').default;
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
}

test.after(async () => { await db.sequelize.close(); });

const leader = { id: 7, hostId: 1, isAdminUser: 0, isTeamLeader: 1 };
const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [42, 43] };
const adminContext = { isAdminUser: true, isTeamLeader: false, allowedUsers: [] };

function handler(path) {
  return routes.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
}

async function call(path, body, requestContext = context, user = leader) {
  let result;
  let error;
  await handler(path)({ user, context: requestContext, body }, {
    status() { return this; },
    json(payload) { result = payload; },
  }, (caught) => { error = caught; });
  if (error) throw error;
  return result.data;
}

function mockReadDependencies(t) {
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  t.mock.method(repository, 'beatTimeZones', async () => []);
}

test('all admin visit lists intersect their user filters with allowed users before pagination', async (t) => {
  mockReadDependencies(t);
  t.mock.method(repository, 'resolveCustomer', async () => ({
    id: 125, toJSON: () => ({ id: 125 }),
  }));
  t.mock.method(repository, 'getHistoryForVisitIds', async () => []);
  const query = t.mock.method(repository, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const path of ['/today', '/upcoming', '/overdue', '/plans', '/customerHistory']) {
    const body = { customerId: 125, page: 2, limit: 5, filters: { assignedUserId: 99 } };
    const result = await call(path, body);
    const [, where, page, limit] = query.mock.calls.at(-1).arguments;
    assert.deepEqual(where[Op.and][1], { assignedUserId: { [Op.in]: [42, 43] } }, path);
    assert.equal(page, 2);
    assert.equal(limit, 5);
    assert.equal(result.pagination.total, 0);
    if (path !== '/customerHistory') assert.equal(where[Op.and][0].assignedUserId, 99);
  }
  await call('/plans', {}, { ...context, allowedUsers: [] });
  assert.deepEqual(query.mock.calls.at(-1).arguments[1][Op.and][1], { assignedUserId: { [Op.in]: [] } });
  await call('/plans', {}, adminContext, { ...leader, isAdminUser: 1, isTeamLeader: 0 });
  assert.equal(query.mock.calls.at(-1).arguments[1][Op.and], undefined);
  await assert.rejects(call('/plans', {}, null), { code: 'ADMIN_ACCESS_CONTEXT_REQUIRED' });
});

test('visit details reapply scope to the response query and do not fall back after reassignment', async (t) => {
  mockReadDependencies(t);
  t.mock.method(repository, 'findById', async () => ({ id: 501, customerId: 125, assignedUserId: 42 }));
  const query = t.mock.method(repository, 'findAndCount', async () => ({ rows: [], count: 0 }));
  await assert.rejects(call('/details', { visitId: 501 }), { statusCode: 404 });
  assert.deepEqual(query.mock.calls[0].arguments[1][Op.and], [
    { id: 501 }, { assignedUserId: { [Op.in]: [42, 43] } },
  ]);
});

test('dashboard SQL binds allowed IDs and denies an empty scope', async (t) => {
  const query = t.mock.method(db.sequelize, 'query', async () => []);
  const scope = {
    hostId: 1, startUnix: null, endUnix: null, today: 1, nowTime: '10:00',
    teamId: null, userId: 99, customerId: null, allowedUserIds: [42, 43],
  };
  await repository.dashboard(scope);
  assert.match(query.mock.calls[0].arguments[0], /p\.assignedUserId IN \(:allowedUserIds\)/);
  assert.match(query.mock.calls[0].arguments[0], /p\.assignedUserId = :userId/);
  assert.deepEqual(query.mock.calls[0].arguments[1].replacements.allowedUserIds, [42, 43]);
  await repository.dashboard({ ...scope, allowedUserIds: [] });
  assert.match(query.mock.calls[1].arguments[0], /AND 1 = 0/);
  await repository.dashboard({ ...scope, allowedUserIds: null });
  assert.doesNotMatch(query.mock.calls[2].arguments[0], /IN \(:allowedUserIds\)|AND 1 = 0/);
});

test('dashboard aggregates only allowed assignees and intersects explicit filters', { skip: !DatabaseSync }, async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE wd_customer_visit_plans
      (hostId INTEGER, assignedUserId INTEGER, customerId INTEGER, scheduledDate INTEGER,
       scheduledTime TEXT, status TEXT, isDeleted INTEGER);
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, profileImageUrl TEXT, isDeleted INTEGER);
    INSERT INTO wd_users VALUES (42, 1, 'Allowed', NULL, 0), (99, 1, 'Other', NULL, 0);
    INSERT INTO wd_customer_visit_plans VALUES
      (1, 42, 125, 100, NULL, 'SCHEDULED', 0),
      (1, 99, 125, 100, NULL, 'SCHEDULED', 0),
      (2, 42, 125, 100, NULL, 'SCHEDULED', 0);
  `);
  t.mock.method(db.sequelize, 'query', async (sql, { replacements }) => {
    const ids = replacements.allowedUserIds;
    if (ids?.length) {
      sql = sql.replace(':allowedUserIds', ids.map((_, index) => `:allowed${index}`).join(', '));
    }
    const names = new Set([...sql.matchAll(/:(\w+)/g)].map((match) => match[1]));
    const parameters = Object.fromEntries([...names].map((name) => [
      name, name.startsWith('allowed') ? ids[Number(name.slice(7))] : replacements[name],
    ]));
    return memory.prepare(sql).all(parameters);
  });
  const scope = {
    hostId: 1, startUnix: null, endUnix: null, today: 100, nowTime: '10:00',
    teamId: null, userId: null, customerId: null, allowedUserIds: [42],
  };
  assert.deepEqual((await repository.dashboard(scope)).map((row) => row.userId), [42]);
  assert.deepEqual(await repository.dashboard({ ...scope, userId: 99 }), []);
  assert.deepEqual(await repository.dashboard({ ...scope, allowedUserIds: [] }), []);
  assert.deepEqual((await repository.dashboard({ ...scope, allowedUserIds: null })).map((row) => row.userId), [42, 99]);
});

test('dashboard cache keys separate allowed scopes, including empty and unrestricted', async (t) => {
  mockReadDependencies(t);
  const keys = [];
  t.mock.method(cache, 'getOrSetWithLock', async (key, factory) => {
    keys.push(key);
    return factory();
  });
  const dashboard = t.mock.method(repository, 'dashboard', async () => []);
  const body = { hostId: 1, filters: {} };
  await call('/dashboard', body);
  await call('/dashboard', body, { ...context, allowedUsers: [] });
  await call('/dashboard', body, adminContext, { ...leader, isAdminUser: 1, isTeamLeader: 0 });
  assert.equal(new Set(keys).size, 3);
  assert.deepEqual(dashboard.mock.calls.map((entry) => entry.arguments[0].allowedUserIds), [[42, 43], [], null]);
});

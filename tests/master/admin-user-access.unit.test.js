require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { Op } = require('sequelize');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { User, HostSettings, sequelize } = require('../../src/models');
const controller = require('../../src/modules/master/controllers/user.controller').default;
const { applyUserAccessScope, resolveUserAccessScope } = require('../../src/shared/utils/user-access-scope.util');

test.after(async () => {
  await sequelize.close();
});

function response() {
  return { json(body) { this.body = body; return this; } };
}

function createHarness(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER, isFieldAppUser INTEGER);
    INSERT INTO wd_users VALUES
      (1, 3, 'Alice', 0, 1),
      (2, 3, 'Bob', 0, 1),
      (3, 3, 'Charlie', 0, 1),
      (4, 4, 'Other host', 0, 1),
      (5, 3, 'Deleted', 1, 1),
      (6, 3, 'Admin only', 0, 0);
  `);
  const selectRows = (options) => {
    const where = User.sequelize.getQueryInterface().queryGenerator.whereQuery(options.where);
    return db.prepare(`SELECT id, name FROM wd_users ${where} ORDER BY id`).all();
  };
  const toModel = (row) => ({
    id: row.id, name: row.name, toJSON: () => ({ userId: row.id, name: row.name }),
  });
  t.mock.method(User, 'findAll', async (options) => selectRows(options).map(toModel));
  t.mock.method(User, 'findAndCountAll', async (options) => {
    const rows = selectRows(options);
    return { count: rows.length, rows: rows.slice(options.offset, options.offset + options.limit).map(toModel) };
  });
  t.mock.method(HostSettings, 'findAll', async () => []);
}

async function getUsers(context, body = { hostId: 3 }) {
  const res = response();
  let error;
  await controller.getAppUsers({ user: { id: 8, hostId: 3 }, context, body }, res, (err) => { error = err; });
  if (error) throw error;
  return res.body.data;
}

test('getUsers restricts non-admin results before pagination and preserves other filters', async (t) => {
  createHarness(t);
  const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [1, 3, 4, 5, 6] };
  const result = await getUsers(context, {
    hostId: 3, page: 1, limit: 1, allowedUsers: [2], isAdminUser: true,
  });
  assert.deepEqual(result.users.map((user) => user.userId), [1]);
  assert.equal(result.pagination.total, 2);
  assert.equal(result.pagination.totalPages, 2);

  const searched = await getUsers(context, { hostId: 3, filter: { name: 'Charlie' } });
  assert.deepEqual(searched.users.map((user) => user.userId), [3]);
  const forbidden = await getUsers(context, { hostId: 3, filter: { name: 'Bob' } });
  assert.deepEqual(forbidden.users, []);
  const empty = await getUsers({ ...context, allowedUsers: [] });
  assert.deepEqual(empty.users, []);
});

test('getUsers keeps admin results unrestricted by an empty allowed list', async (t) => {
  createHarness(t);
  const result = await getUsers({ isAdminUser: true, isTeamLeader: false, allowedUsers: [] });
  assert.deepEqual(result.users.map((user) => user.userId), [1, 2, 3]);
});

test('both malformed and missing access context fail closed', async (t) => {
  const findAll = t.mock.method(User, 'findAll', async () => []);
  for (const context of [undefined, { isAdminUser: false }, { isAdminUser: false, allowedUsers: ['1'] }]) {
    await assert.rejects(getUsers(context), (error) => error.code === 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  }
  assert.equal(findAll.mock.callCount(), 0);
});

test('reusable scope intersects existing filters for another user ID column', () => {
  const scope = resolveUserAccessScope({ isAdminUser: false, isTeamLeader: true, allowedUsers: [2, 3] });
  const condition = applyUserAccessScope({ userId: 2, hostId: 3 }, scope, 'userId');
  assert.deepEqual(condition[Op.and], [{ userId: 2, hostId: 3 }, { userId: { [Op.in]: [2, 3] } }]);
});

test('authenticated read-only support is scoped on both admin endpoints', async (t) => {
  createHarness(t);
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'admin-user-access-test-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
  const switchRepository = require('../../src/modules/auth/repositories/admin-switch-session.repository').default;
  const refreshRepository = require('../../src/modules/auth/repositories/user-refresh-token.repository').default;
  const hostService = require('../../src/modules/master/services/host.service').default;
  t.mock.method(userRepository, 'findById', async () => ({
    id: 8, hostId: 2, email: 'support@example.com', roleId: 1,
    isAdminUser: 0, isTeamLeader: 1, isSuperAdmin: 1, accountStatus: 'ACTIVE',
  }));
  t.mock.method(userRepository, 'findDirectReportIds', async (hostId, managerIds) => {
    assert.equal(hostId, 3);
    if (managerIds.includes(8)) {
      assert.deepEqual(managerIds, [8]);
      return [1, 3];
    }
    assert.deepEqual(managerIds, [1, 3]);
    return [];
  });
  t.mock.method(switchRepository, 'findBySwitchSessionId', async () => ({
    userId: 8, switchSessionId: 'switch-id', contextVersion: 1,
    originalHostId: 2, currentHostId: 3, sourceTokenFamily: 'family',
  }));
  t.mock.method(refreshRepository, 'findActiveByFamily', async () => ({ id: 1 }));
  t.mock.method(hostService, 'getSwitchHostContext', async () => ({ accessMode: 'SUPPORT_READ_ONLY' }));
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', require('../../src/routes/v1/admin').default);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const token = jwt.sign({
    userId: 8, tokenType: 'access', authContext: 'ADMIN_SWITCH',
    switchSessionId: 'switch-id', contextVersion: 1,
  }, process.env.JWT_SECRET);
  const headers = {
    authorization: `Bearer ${token}`, 'content-type': 'application/json',
    cookie: 'wd24_admin_csrf=test-csrf', 'x-csrf-token': 'test-csrf',
  };
  for (const endpoint of ['getUsers', 'getAllUsers']) {
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/users/${endpoint}`, {
      method: 'POST', headers,
      body: JSON.stringify({ hostId: 4, allowedUsers: [2], isAdminUser: true }),
    });
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.deepEqual(body.data.users.map((user) => user.userId), [1, 3]);
  }
});

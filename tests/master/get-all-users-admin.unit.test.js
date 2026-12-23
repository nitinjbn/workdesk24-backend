require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { User } = require('../../src/models');
const controller = require('../../src/modules/admin/controllers/user.controller').default;
const routes = require('../../src/routes/v1/admin/users.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');

const adminContext = { isAdminUser: true, isTeamLeader: false, allowedUsers: [] };

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('admin filter lookup returns the complete sorted field-user list for the authenticated host', async (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE wd_users (
      id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER,
      isFieldAppUser INTEGER, accountStatus TEXT
    );
    INSERT INTO wd_users VALUES
      (1, 3, 'Zoe', 0, 1, 'ACTIVE'),
      (2, 3, 'Alice', 0, 1, 'INACTIVE'),
      (3, 4, 'Other host', 0, 1, 'ACTIVE'),
      (4, 3, 'Deleted', 1, 1, 'ACTIVE'),
      (5, 3, 'Admin only', 0, 0, 'ACTIVE'),
      (6, 3, 'Alice', 0, 1, 'ACTIVE');
  `);
  const insert = database.prepare('INSERT INTO wd_users VALUES (?, 3, ?, 0, 1, ?)');
  for (let id = 7; id <= 36; id++) {
    insert.run(id, `Employee ${String(id).padStart(2, '0')}`, 'ACTIVE');
  }
  const query = t.mock.method(User.sequelize, 'query', async (sql) =>
    database.prepare(sql).all().map((row) => User.build({ ...row })));
  const res = response();

  await controller.getUserFilterOptions({
    user: { hostId: '3' },
    context: adminContext,
    body: { hostId: 4, page: 2, limit: 1, filter: { name: 'Zoe' } },
  }, res, assert.ifError);

  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(res.body, {
    success: true,
    message: 'Users retrieved successfully',
    data: { users: [
      { userId: 2, name: 'Alice' },
      { userId: 6, name: 'Alice' },
      ...Array.from({ length: 30 }, (_, index) => ({
        userId: index + 7, name: `Employee ${String(index + 7).padStart(2, '0')}`,
      })),
      { userId: 1, name: 'Zoe' },
    ] },
  });
});

test('empty results and invalid authenticated hosts are handled without trusting the body', async (t) => {
  const findAll = t.mock.method(User, 'findAll', async () => []);
  const res = response();
  await controller.getUserFilterOptions({ user: { hostId: 3 }, context: adminContext }, res, assert.ifError);
  assert.deepEqual(res.body.data, { users: [] });

  for (const hostId of [
    undefined, null, 0, -1, 1.5, '', '0', '-1', '1.5', '3e0', true, {},
    Number.MAX_SAFE_INTEGER + 1, '9007199254740992',
  ]) {
    const invalid = response();
    await controller.getUserFilterOptions({ user: { hostId }, body: { hostId: 3 } }, invalid, assert.ifError);
    assert.equal(invalid.statusCode, 401);
    assert.equal(invalid.body.success, false);
  }
  assert.equal(findAll.mock.callCount(), 1);
});

test('forwards query failures and exposes the route to read-only support', async (t) => {
  const error = new Error('Database unavailable');
  t.mock.method(User, 'findAll', async () => { throw error; });
  const res = response();
  let forwarded;
  await controller.getUserFilterOptions({ user: { hostId: 3 }, context: adminContext }, res, (err) => { forwarded = err; });
  assert.equal(forwarded, error);
  assert.equal(res.body, undefined);

  assert.ok(routes.stack.some((layer) =>
    layer.route?.path === '/users/getAllUsers' && layer.route.methods.post));
  let allowed = false;
  requireSupportReadOnlyPolicy({
    path: '/users/getAllUsers',
    authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' },
  }, response(), () => { allowed = true; });
  assert.equal(allowed, true);
});

test('filter lookup applies allowed IDs in SQL without accepting scope from the body', async (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER, isFieldAppUser INTEGER);
    INSERT INTO wd_users VALUES
      (1, 3, 'Allowed', 0, 1),
      (2, 3, 'Not allowed', 0, 1),
      (3, 4, 'Other host', 0, 1),
      (4, 3, 'Deleted', 1, 1),
      (5, 3, 'Not field user', 0, 0);
  `);
  t.mock.method(User.sequelize, 'query', async (sql) =>
    database.prepare(sql).all().map((row) => User.build({ ...row })));
  const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [1, 3, 4, 5] };
  const res = response();
  await controller.getUserFilterOptions({
    user: { hostId: 3 }, context, body: { allowedUsers: [2], isAdminUser: true },
  }, res, assert.ifError);
  assert.deepEqual(res.body.data, { users: [{ userId: 1, name: 'Allowed' }] });

  const empty = response();
  await controller.getUserFilterOptions({
    user: { hostId: 3 }, context: { ...context, allowedUsers: [] },
  }, empty, assert.ifError);
  assert.deepEqual(empty.body.data, { users: [] });
});

test('filter lookup rejects missing access context rather than exposing all users', async (t) => {
  const findAll = t.mock.method(User, 'findAll', async () => []);
  let error;
  await controller.getUserFilterOptions({ user: { hostId: 3 }, body: {} }, response(), (err) => { error = err; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(findAll.mock.callCount(), 0);
});

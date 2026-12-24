require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { Team, User } = require('../../src/models');
const controller = require('../../src/modules/admin/controllers/user.controller').default;
const routes = require('../../src/routes/v1/admin/users.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');
const userDirectoryService = require('../../src/modules/auth/services/user-directory.service').default;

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

test('filter lookup excludes single or multiple user IDs within the authenticated access scope', async (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE wd_users (
      id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER,
      isFieldAppUser INTEGER, reportingManagerId INTEGER
    );
    INSERT INTO wd_users VALUES
      (1, 3, 'Alice', 0, 1, NULL),
      (2, 3, 'Bob', 0, 1, 1),
      (3, 3, 'Charlie', 0, 1, NULL),
      (4, 4, 'Foreign', 0, 1, NULL),
      (5, 3, 'Deleted', 1, 1, NULL),
      (6, 3, 'Not field user', 0, 0, NULL);
  `);
  t.mock.method(User.sequelize, 'query', async (sql) =>
    database.prepare(sql).all().map((row) => User.build({ ...row })));
  const getUsers = async (excludeUserId, context = adminContext) => {
    const res = response();
    await controller.getUserFilterOptions({
      user: { hostId: 3 }, context, body: { filter: { excludeUserId }, hostId: 4, allowedUsers: [3] },
    }, res, assert.ifError);
    return res.body.data.users;
  };
  assert.deepEqual(await getUsers(2), [
    { userId: 3, name: 'Charlie' },
  ]);
  assert.deepEqual(await getUsers([1, 3, 3, 999]), [{ userId: 2, name: 'Bob' }]);
  assert.deepEqual(await getUsers([]), [
    { userId: 1, name: 'Alice' }, { userId: 2, name: 'Bob' }, { userId: 3, name: 'Charlie' },
  ]);
  assert.deepEqual(await userDirectoryService.getFieldUsers(3, { allowedUserIds: null }), [
    { userId: 1, name: 'Alice' }, { userId: 2, name: 'Bob' }, { userId: 3, name: 'Charlie' },
  ]);
  const restricted = { isAdminUser: false, isTeamLeader: true, allowedUsers: [1, 2, 4] };
  assert.deepEqual(await getUsers([1, 3], restricted), [{ userId: 2, name: 'Bob' }]);
  assert.deepEqual(await getUsers([1, 2], restricted), []);
});

test('filter lookup rejects invalid excluded user IDs without querying', async (t) => {
  const findAll = t.mock.method(User, 'findAll', async () => []);
  for (const excludeUserId of [null, 0, -1, 1.5, '2', true, {}, [1, null], [1, '2'], [[1]], Number.MAX_SAFE_INTEGER + 1]) {
    let error;
    await controller.getUserFilterOptions({
      user: { hostId: 3 }, context: adminContext, body: { filter: { excludeUserId } },
    }, response(), (err) => { error = err; });
    assert.equal(error?.code, 'VALIDATION_ERROR');
    assert.equal(error?.statusCode, 400);
  }
  assert.equal(findAll.mock.callCount(), 0);
});

test('filter lookup applies reporting-manager selection together with exclusions and access scope', async (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE wd_users (
      id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER,
      isFieldAppUser INTEGER, reportingManagerId INTEGER
    );
    INSERT INTO wd_users VALUES
      (1, 3, 'Unassigned', 0, 1, NULL),
      (2, 3, 'First report', 0, 1, 10),
      (3, 3, 'Second report', 0, 1, 10),
      (4, 3, 'Other report', 0, 1, 11),
      (5, 4, 'Foreign', 0, 1, 10),
      (6, 3, 'Deleted', 1, 1, 10),
      (7, 3, 'Not field user', 0, 0, 10);
  `);
  t.mock.method(User.sequelize, 'query', async (sql) =>
    database.prepare(sql).all().map((row) => User.build({ ...row })));
  const getUsers = async (filter, context = adminContext) => {
    const res = response();
    await controller.getUserFilterOptions({ user: { hostId: 3 }, context, body: { filter } }, res, assert.ifError);
    return res.body.data.users.map((user) => user.userId);
  };
  assert.deepEqual(await getUsers({}), [2, 4, 3, 1]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: false, teamLeaderId: 10 }), [2, 4, 3, 1]);
  assert.deepEqual(await getUsers({ teamLeaderId: 10 }), [2, 4, 3, 1]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true }), [1]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true, teamLeaderId: null }), [1]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true, teamLeaderId: 10 }), [2, 3]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true, teamLeaderId: 10, excludeUserId: 2 }), [3]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true, teamLeaderId: 99 }), []);
  const restricted = { isAdminUser: false, isTeamLeader: true, allowedUsers: [1, 2, 4, 5] };
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true, teamLeaderId: 10 }, restricted), [2]);
  assert.deepEqual(await getUsers({ excludeOtherTeamMembers: true }, restricted), [1]);

  const res = response();
  await controller.getUserFilterOptions({
    user: { hostId: 3 }, context: adminContext,
    body: { excludeUserId: 3, excludeOtherTeamMembers: true, teamLeaderId: 11, filter: { excludeUserId: 2 } },
  }, res, assert.ifError);
  assert.deepEqual(res.body.data.users.map((user) => user.userId), [4, 3, 1]);
});

test('filter lookup excludes other team leaders while retaining the selected leader', async (t) => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE wd_users (
      id INTEGER, hostId INTEGER, name TEXT, isDeleted INTEGER,
      isFieldAppUser INTEGER, reportingManagerId INTEGER
    );
    CREATE TABLE wd_teams (id INTEGER, hostId INTEGER, teamLeaderId INTEGER, isDeleted INTEGER, isEnabled INTEGER);
    INSERT INTO wd_users VALUES
      (1, 3, 'Ava', 0, 1, NULL),
      (2, 3, 'Ben', 0, 1, 1),
      (3, 3, 'Cal', 0, 1, 1),
      (4, 3, 'Don', 0, 1, NULL),
      (5, 3, 'Eva', 0, 1, NULL),
      (6, 3, 'Faye', 0, 1, 1),
      (7, 3, 'Gina', 0, 0, NULL),
      (8, 4, 'Foreign', 0, 1, NULL),
      (9, 3, 'Ian', 0, 1, 1);
    INSERT INTO wd_teams VALUES
      (1, 3, 1, 0, 1), (2, 3, 3, 0, 0), (3, 3, 4, 1, 1),
      (4, 4, 5, 0, 1), (5, 3, NULL, 0, 1), (6, 3, 3, 0, 1),
      (7, 3, 7, 0, 1);
  `);
  let teamQueries = 0;
  t.mock.method(User.sequelize, 'query', async (sql) => {
    const rows = database.prepare(sql).all();
    if (sql.includes('`wd_teams`')) {
      teamQueries++;
      return rows;
    }
    return rows.map((row) => User.build({ ...row }));
  });
  const getUsers = async (filter, context = adminContext) => {
    const res = response();
    await controller.getUserFilterOptions({ user: { hostId: 3 }, context, body: { filter } }, res, assert.ifError);
    return res.body.data.users.map((user) => user.userId);
  };
  assert.deepEqual(await getUsers({}), [1, 2, 3, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: false, teamLeaderId: 1 }), [1, 2, 3, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: false, teamLeaderId: 'ignored' }), [1, 2, 3, 4, 5, 6, 9]);
  assert.equal(teamQueries, 0);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true }), [2, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, teamLeaderId: null }), [2, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, teamLeaderId: 1 }), [1, 2, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, teamLeaderId: 3 }), [2, 3, 4, 5, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, excludeOtherTeamMembers: true, teamLeaderId: 1 }), [1, 2, 6, 9]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, excludeOtherTeamMembers: true, teamLeaderId: 1, excludeUserId: 1 }), [2, 6, 9]);
  const restricted = { isAdminUser: false, isTeamLeader: true, allowedUsers: [2, 3, 4] };
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, excludeOtherTeamMembers: true, teamLeaderId: 1 }, restricted), [2]);
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true, teamLeaderId: 7 }), [2, 4, 5, 6, 9]);
  database.exec('UPDATE wd_teams SET isDeleted = 1 WHERE hostId = 3');
  assert.deepEqual(await getUsers({ excludeOtherTeamLeaders: true }), [1, 2, 3, 4, 5, 6, 9]);
});

test('filter lookup forwards team-leader query errors without returning users', async (t) => {
  const failure = new Error('Database unavailable');
  t.mock.method(Team, 'findAll', async () => { throw failure; });
  const users = t.mock.method(User, 'findAll', async () => []);
  let error;
  await controller.getUserFilterOptions({
    user: { hostId: 3 }, context: adminContext, body: { filter: { excludeOtherTeamLeaders: true } },
  }, response(), (value) => { error = value; });
  assert.equal(error, failure);
  assert.equal(users.mock.callCount(), 0);
});

test('filter lookup validates the reporting-manager options before querying', async (t) => {
  const findAll = t.mock.method(User, 'findAll', async () => []);
  for (const filter of [null, [], 1, 'invalid', true]) {
    let error;
    await controller.getUserFilterOptions({
      user: { hostId: 3 }, context: adminContext, body: { filter },
    }, response(), (err) => { error = err; });
    assert.equal(error?.code, 'VALIDATION_ERROR');
    assert.equal(error?.statusCode, 400);
  }
  const invalidBodies = [
    ...[null, 0, 1, 'true', [], {}].map((excludeOtherTeamMembers) => ({ excludeOtherTeamMembers })),
    ...[null, 0, 1, 'true', [], {}].map((excludeOtherTeamLeaders) => ({ excludeOtherTeamLeaders })),
    ...[0, -1, 1.5, '10', true, [], {}, Number.MAX_SAFE_INTEGER + 1]
      .map((teamLeaderId) => ({ excludeOtherTeamMembers: true, teamLeaderId })),
    ...[0, -1, 1.5, '10', true, [], {}, Number.MAX_SAFE_INTEGER + 1]
      .map((teamLeaderId) => ({ excludeOtherTeamLeaders: true, teamLeaderId })),
  ];
  for (const body of invalidBodies) {
    let error;
    await controller.getUserFilterOptions({
      user: { hostId: 3 }, context: adminContext, body: { filter: body },
    }, response(), (err) => { error = err; });
    assert.equal(error?.code, 'VALIDATION_ERROR');
    assert.equal(error?.statusCode, 400);
  }
  assert.equal(findAll.mock.callCount(), 0);
});

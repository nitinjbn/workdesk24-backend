require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const models = require('../../src/models');
const User = require('../../src/models/schemas/User').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const authService = require('../../src/modules/auth/services/auth.service').default;
const { authMiddleware, requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
const { loadAdminAccessContext } = require('../../src/shared/middleware/admin-access-context.middleware');
const { resolveUserAccessScope } = require('../../src/shared/utils/user-access-scope.util');

test.after(async () => {
  await models.sequelize.close();
});

test('admin role gate accepts admins and team leaders but rejects other users', async () => {
  for (const [user, allowed] of [
    [{ isAdminUser: 1, isTeamLeader: 0 }, true],
    [{ isAdminUser: 0, isTeamLeader: 1 }, true],
    [{ isAdminUser: 0, isTeamLeader: 0 }, false],
  ]) {
    let continued = false;
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await requireAdminRole({ user }, res, () => { continued = true; });
    assert.equal(continued, allowed);
    if (!allowed) {
      assert.equal(res.statusCode, 403);
      assert.equal(res.body.code, 'ADMIN_ACCESS_REQUIRED');
    }
  }
});

test('direct reports are selected in the current host and returned as numeric IDs', async (t) => {
  t.mock.method(User, 'findAll', async (options) => {
    assert.deepEqual(options.attributes, ['id']);
    assert.deepEqual(options.where, { hostId: 7, reportingManagerId: 11, isDeleted: 0 });
    return [{ id: '12' }, { id: 13 }];
  });
  assert.deepEqual(await userRepository.findDirectReportIds(7, 11), [12, 13]);
});

test('direct report IDs cannot silently lose numeric precision', async (t) => {
  t.mock.method(User, 'findAll', async () => [{ id: '9007199254740993' }]);
  await assert.rejects(userRepository.findDirectReportIds(7, 11), /invalid user ID/);
});

test('leader scope includes the complete same-host hierarchy and terminates on cycles', async (t) => {
  const users = [
    { id: 11, hostId: 7, reportingManagerId: 16, isDeleted: 0 },
    { id: 12, hostId: 7, reportingManagerId: 11, isDeleted: 0 },
    { id: 13, hostId: 7, reportingManagerId: 11, isDeleted: 0 },
    { id: 14, hostId: 7, reportingManagerId: 12, isDeleted: 0 },
    { id: 15, hostId: 7, reportingManagerId: 14, isDeleted: 0 },
    { id: 16, hostId: 7, reportingManagerId: 15, isDeleted: 0 },
    { id: 17, hostId: 7, reportingManagerId: 12, isDeleted: 1 },
    { id: 18, hostId: 7, reportingManagerId: 17, isDeleted: 0 },
    { id: 19, hostId: 8, reportingManagerId: 12, isDeleted: 0 },
    { id: 20, hostId: 7, reportingManagerId: 19, isDeleted: 0 },
  ];
  const batches = [];
  t.mock.method(User, 'findAll', async ({ attributes, where }) => {
    assert.deepEqual(attributes, ['id']);
    assert.equal(where.hostId, 7);
    assert.equal(where.isDeleted, 0);
    const managerIds = where.reportingManagerId[Op.in];
    batches.push(managerIds);
    return users
      .filter((user) => user.hostId === where.hostId && user.isDeleted === where.isDeleted &&
        managerIds.includes(user.reportingManagerId))
      .map((user) => ({ id: String(user.id) }));
  });

  const req = { user: { hostId: 7, id: '11', isTeamLeader: 1, isAdminUser: 0 } };
  await loadAdminAccessContext(req, {}, (error) => assert.ifError(error));
  assert.deepEqual(req.context, {
    allowedUsers: [11, 12, 13, 14, 15, 16], isTeamLeader: true, isAdminUser: false,
  });
  assert.deepEqual(resolveUserAccessScope(req.context), { allowedUserIds: [11, 12, 13, 14, 15, 16] });
  assert.deepEqual(batches, [[11], [12, 13], [14], [15], [16]]);
});

test('hierarchy includes a numeric root without reports and rejects invalid root IDs', async (t) => {
  const findReports = t.mock.method(userRepository, 'findDirectReportIds', async () => []);
  assert.deepEqual(await authService.getReportHierarchyIds(7, '48'), [48]);
  assert.deepEqual(findReports.mock.calls[0].arguments, [7, [48]]);
  for (const id of ['9007199254740993', '0', '-1', '1.5', '', ' 48', 0]) {
    await assert.rejects(authService.getReportHierarchyIds(7, id), /invalid user ID/);
  }
  assert.equal(findReports.mock.callCount(), 1);
});

test('an error at a deeper hierarchy level is forwarded without setting partial context', async (t) => {
  const failure = new Error('Database unavailable');
  t.mock.method(userRepository, 'findDirectReportIds', async (_hostId, managerIds) => {
    if (managerIds.includes(11)) return [12];
    throw failure;
  });
  const req = { user: { hostId: 7, id: 11, isTeamLeader: 1 } };
  let result;
  await loadAdminAccessContext(req, {}, (error) => { result = error; });
  assert.equal(result, failure);
  assert.equal(req.context, undefined);
});

test('a leader receives trusted context without changing client-supplied body fields', async (t) => {
  t.mock.method(authService, 'getReportHierarchyIds', async (hostId, userId) => {
    assert.equal(hostId, 7);
    assert.equal(userId, 11);
    return [11, 12, 13];
  });
  const body = Object.freeze({ allowedUsers: [99], isTeamLeader: false, isAdminUser: false, name: 'test' });
  const req = {
    user: { hostId: 7, id: 11, isTeamLeader: 1, isAdminUser: 1 },
    body,
    context: { traceId: 'existing', allowedUsers: [999], isTeamLeader: false, isAdminUser: false },
  };
  let error;
  await loadAdminAccessContext(req, {}, (value) => { error = value; });
  assert.equal(error, undefined);
  assert.equal(req.body, body);
  assert.deepEqual(req.body, { allowedUsers: [99], isTeamLeader: false, isAdminUser: false, name: 'test' });
  assert.deepEqual(req.context, { traceId: 'existing', allowedUsers: [11, 12, 13], isTeamLeader: true, isAdminUser: true });
});

test('a non-leader receives an empty array without a database lookup', async (t) => {
  t.mock.method(authService, 'getReportHierarchyIds', async () => assert.fail('Unexpected lookup'));
  const req = {
    user: { hostId: 7, id: 11, isTeamLeader: 0, isAdminUser: 0 },
    body: { allowedUsers: [99], isTeamLeader: true, isAdminUser: true },
  };
  await loadAdminAccessContext(req, {}, (error) => assert.ifError(error));
  assert.deepEqual(req.body, { allowedUsers: [99], isTeamLeader: true, isAdminUser: true });
  assert.deepEqual(req.context, { allowedUsers: [], isTeamLeader: false, isAdminUser: false });
});

test('a leader with no direct reports receives their own ID', async (t) => {
  t.mock.method(authService, 'getReportHierarchyIds', async () => [11]);
  const req = { user: { hostId: 7, id: 11, isTeamLeader: 1, isAdminUser: 0 }, body: {} };
  await loadAdminAccessContext(req, {}, (error) => assert.ifError(error));
  assert.deepEqual(req.context, { allowedUsers: [11], isTeamLeader: true, isAdminUser: false });
  assert.deepEqual(req.body, {});
});

test('a non-leader admin keeps the admin flag', async (t) => {
  t.mock.method(authService, 'getReportHierarchyIds', async () => assert.fail('Unexpected lookup'));
  const req = { user: { hostId: 7, id: 11, isTeamLeader: 0, isAdminUser: 1 }, body: {} };
  await loadAdminAccessContext(req, {}, (error) => assert.ifError(error));
  assert.deepEqual(req.context, { allowedUsers: [], isTeamLeader: false, isAdminUser: true });
  assert.deepEqual(req.body, {});
});

test('a request without a body remains without a body', async () => {
  const req = { user: { hostId: 7, id: 11, isTeamLeader: 0, isAdminUser: 1 } };
  await loadAdminAccessContext(req, {}, (error) => assert.ifError(error));
  assert.equal(req.body, undefined);
  assert.deepEqual(req.context, { allowedUsers: [], isTeamLeader: false, isAdminUser: true });
});

test('lookup failures are forwarded rather than returning an empty list', async (t) => {
  const failure = new Error('Database unavailable');
  t.mock.method(authService, 'getReportHierarchyIds', async () => { throw failure; });
  let result;
  await loadAdminAccessContext({ user: { hostId: 7, id: 11, isTeamLeader: 1 }, body: {} }, {}, (error) => { result = error; });
  assert.equal(result, failure);
});

test('authentication populates the leader flag from the current user record', async (t) => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'allowed-users-unit-test-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  t.mock.method(userRepository, 'findById', async () => ({
    id: 11, hostId: 7, email: 'admin@example.com', roleId: 1,
    isAdminUser: 0, isTeamLeader: 1, accountStatus: 'ACTIVE', countryIsoCode: 'US',
  }));
  const token = jwt.sign({ userId: 11, tokenType: 'access' }, process.env.JWT_SECRET);
  const req = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
  await authMiddleware(req, {}, (error) => assert.ifError(error));
  assert.equal(req.user.isTeamLeader, 1);
  assert.equal(req.user.countryIsoCode, 'US');
});

test('the protected admin router preserves JSON and multipart bodies while setting context', async (t) => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'allowed-users-router-test-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  t.mock.method(userRepository, 'findById', async () => ({
    id: 11, hostId: 7, email: 'admin@example.com', roleId: 1,
    isAdminUser: 0, isTeamLeader: 1, accountStatus: 'ACTIVE',
  }));
  t.mock.method(authService, 'getReportHierarchyIds', async (hostId, userId) => {
    assert.equal(hostId, 7);
    assert.equal(userId, 11);
    return [11, 12, 13];
  });
  const dashboardController = require('../../src/modules/dashboard/controllers/dashboard.controller').default;
  const productController = require('../../src/modules/master/controllers/product.controller').default;
  const targetService = require('../../src/modules/targets/services/target.service').default;
  t.mock.method(dashboardController, 'getOverview', (req, res) => res.json({ body: req.body, context: req.context }));
  t.mock.method(productController, 'uploadMedia', (req, res) => res.json({ body: req.body, context: req.context }));
  t.mock.method(targetService, 'update', async (_actor, body) => body);
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', require('../../src/routes/v1/admin').default);
  app.use((error, _req, res, _next) => res.status(500).json({ message: error.message }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const token = jwt.sign({ userId: 11, tokenType: 'access' }, process.env.JWT_SECRET);
    const headers = {
      authorization: `Bearer ${token}`,
      cookie: 'wd24_admin_csrf=test-csrf',
      'x-csrf-token': 'test-csrf',
    };
    const root = `http://127.0.0.1:${server.address().port}/api/v1/admin`;
    const jsonResponse = await fetch(`${root}/dashboard/overview`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ allowedUsers: [99], isTeamLeader: false, isAdminUser: false, filter: 'active' }),
    });
    assert.equal(jsonResponse.status, 200);
    assert.deepEqual(await jsonResponse.json(), {
      body: { allowedUsers: [99], isTeamLeader: false, isAdminUser: false, filter: 'active' },
      context: { allowedUsers: [11, 12, 13], isTeamLeader: true, isAdminUser: false },
    });

    const data = new FormData();
    data.set('allowedUsers', '99');
    data.set('isTeamLeader', 'false');
    data.set('isAdminUser', 'false');
    data.set('name', 'example');
    const uploadResponse = await fetch(`${root}/products/uploadMedia`, {
      method: 'POST', headers, body: data,
    });
    assert.equal(uploadResponse.status, 200);
    assert.deepEqual(await uploadResponse.json(), {
      body: { name: 'example', allowedUsers: '99', isTeamLeader: 'false', isAdminUser: 'false' },
      context: { allowedUsers: [11, 12, 13], isTeamLeader: true, isAdminUser: false },
    });

    const targetResponse = await fetch(`${root}/targets/update`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ targetId: 15, name: 'Updated' }),
    });
    assert.equal(targetResponse.status, 200);
    assert.deepEqual((await targetResponse.json()).data, { targetId: 15, name: 'Updated' });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

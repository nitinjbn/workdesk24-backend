const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

process.env.NODE_ENV = 'test';
process.env.DB_NAME_TEST = 'wd_beat_management_unit_test';
const { sequelize } = require('../../src/models');
const { BeatPlanController } = require('../../src/modules/staff/controllers/beat-plan.controller');
const adminRoutes = require('../../src/routes/v1/admin/beat-plans.routes').default;
const appRoutes = require('../../src/routes/v1/app/beat-plans.routes').default;
const adminIndex = require('../../src/routes/v1/admin').default;
const appIndex = require('../../src/routes/v1/app').default;
const { authMiddleware, requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');

test.before(() => test.mock.method(sequelize, 'query', async () => { throw new Error('Unexpected shared database query'); }));
test.after(() => sequelize.close());

const adminPaths = [
  '/create', '/list', '/detail', '/update', '/pause', '/resume', '/cancel',
  '/schedules/add', '/schedules/update', '/schedules/set-enabled', '/schedules/delete',
  '/customers/add', '/customers/remove', '/customers/list',
];
const appPaths = ['/list', '/detail', '/customers/list'];

test('only admin routes expose management actions', () => {
  for (const [router, paths] of [[adminRoutes, adminPaths], [appRoutes, appPaths]]) {
    assert.deepEqual(router.stack.map((layer) => layer.route.path), paths);
    for (const layer of router.stack) assert.deepEqual(Object.keys(layer.route.methods), ['post']);
  }
  const adminMount = adminIndex.stack.findIndex((layer) => layer.handle === adminRoutes);
  const appMount = appIndex.stack.findIndex((layer) => layer.handle === appRoutes);
  const adminAuth = adminIndex.stack.findIndex((layer) => layer.handle === authMiddleware);
  const adminRole = adminIndex.stack.findIndex((layer) => layer.handle === requireAdminRole);
  const appAuth = appIndex.stack.findIndex((layer) => layer.handle === authMiddleware);
  assert.ok(adminAuth >= 0 && adminRole >= 0 && appAuth >= 0);
  assert.ok(adminMount > adminAuth && adminMount > adminRole && appMount > appAuth);
});

test('existing admin middleware rejects non-admin users', async () => {
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  await requireAdminRole({ user: { id: 2, hostId: 7, isAdminUser: 0 } }, res,
    () => assert.fail('Non-admin reached management routes'));
  assert.equal(res.code, 403);
});

test('read-only support may read Beat Plans but cannot mutate them', () => {
  for (const path of ['/beat-plans/list', '/beat-plans/detail', '/beat-plans/customers/list']) {
    let allowed = false;
    requireSupportReadOnlyPolicy({ path, authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' } },
      {}, () => { allowed = true; });
    assert.equal(allowed, true);
  }
  const res = { status(code) { this.code = code; return this; }, json() {} };
  requireSupportReadOnlyPolicy({ path: '/beat-plans/cancel',
    authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' } }, res,
  () => assert.fail('Read-only support reached a mutation'));
  assert.equal(res.code, 403);
});

test('controller uses authenticated identity and forwards failures', async () => {
  let actor;
  const service = { list: async (value) => { actor = value; return { beatPlans: [] }; } };
  const controller = new BeatPlanController('app', service);
  let response;
  const res = { status(code) { this.code = code; return this; }, json(data) { response = data; } };
  await controller.handle('list')({
    user: { id: 2, hostId: 7 }, body: { hostId: 8, userId: 4, assignedUserId: 4 },
  }, res, (error) => { throw error; });
  assert.deepEqual(actor, { id: 2, hostId: 7, scope: 'app', isAdmin: false });
  assert.equal(res.code, 200);
  assert.equal(response.success, true);
  assert.deepEqual(response.data, { beatPlans: [] });
  let error;
  await controller.handle('list')({ body: {} }, res, (caught) => { error = caught; });
  assert.equal(error.statusCode, 401);
});

test('both Postman collections document every authenticated POST endpoint', () => {
  for (const [file, groups] of [
    ['Workdesk24_API_v3.postman_collection.json', ['App', 'Admin']],
    ['docs/WorkDesk24.postman_collection.json', ['App Routes', 'Admin Routes']],
  ]) {
    const collection = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [index, group] of groups.entries()) {
      const scope = index === 0 ? 'app' : 'admin';
      const routes = collection.item.find((item) => item.name === group).item.find((item) => item.name === 'Beat Plans').item;
      const expected = scope === 'app' ? appPaths : adminPaths;
      assert.deepEqual(routes.map((item) => item.request.url.raw.split('/beat-plans')[1]), expected);
      for (const { request } of routes) {
        assert.equal(request.method, 'POST');
        assert.equal(request.header.find((header) => header.key === 'Authorization').value,
          scope === 'app' ? 'Bearer {{TOKEN}}' : 'Bearer {{ADMIN_TOKEN}}');
        if (scope === 'admin') assert.ok(request.header.find((header) => header.key === 'x-csrf-token'));
        const body = JSON.parse(request.body.raw);
        assert.equal(Object.hasOwn(body, 'hostId'), false);
        assert.equal(Object.hasOwn(body, 'createdBy'), false);
      }
    }
  }
});

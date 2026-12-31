require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../../src/models');
const taskController = require('../../src/modules/task/controllers/task.controller').default;
const taskService = require('../../src/modules/task/services/task.service').default;
const categoryController = require('../../src/modules/task/controllers/task-category.controller').default;
const categoryService = require('../../src/modules/task/services/task-category.service').default;
const tagController = require('../../src/modules/task/controllers/task-tag.controller').default;
const tagService = require('../../src/modules/task/services/task-tag.service').default;
const teamController = require('../../src/modules/admin/controllers/team.controller').default;
const teamService = require('../../src/modules/auth/services/team.service').default;
const ruleController = require('../../src/modules/admin/controllers/team-assignment-rule.controller').default;
const ruleService = require('../../src/modules/auth/services/team-assignment-rule.service').default;
const { AreaController } = require('../../src/modules/area-management/controllers/area.controller');
const { BeatPlanController } = require('../../src/modules/staff/controllers/beat-plan.controller');
const { VisitPlanController } = require('../../src/modules/staff/controllers/visit-plan.controller');

test.after(async () => { await sequelize.close(); });

function request(adminContext) {
  return {
    user: { id: 8, hostId: 3, isAdminUser: 0, isTeamLeader: 1, isSuperAdmin: 0 },
    context: adminContext ? { isTeamLeader: true, isAdminUser: false, allowedUsers: [] } : undefined,
    body: { isTeamLeader: true, hostId: 3 },
  };
}

function response() {
  return {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('admin task and team controllers recognize team leader context but do not trust request body', async (t) => {
  const cases = [
    [taskController, 'createTask', taskService, 'createTask'],
    [categoryController, 'list', categoryService, 'list'],
    [tagController, 'list', tagService, 'list'],
    [teamController, 'list', teamService, 'list'],
    [ruleController, 'list', ruleService, 'list'],
  ];
  for (const [controller, action, service, method] of cases) {
    const handler = t.mock.method(service, method, async (payload) => payload.isAdmin);
    for (const expected of [true, false]) {
      const res = response();
      await controller[action](request(expected), res, (error) => assert.ifError(error));
      assert.equal(res.body.data, expected, `${method} with admin context ${expected}`);
    }
    handler.mock.restore();
  }
});

test('area and beat-plan controllers use admin context without changing app access', async () => {
  const service = { list: async (actor) => actor.isAdmin };
  const area = new AreaController(service);
  const adminBeat = new BeatPlanController('admin', service);
  const appBeat = new BeatPlanController('app', service);
  for (const [controller, hasContext, expected] of [
    [area, true, true], [area, false, false],
    [adminBeat, true, true], [appBeat, false, false],
  ]) {
    const res = response();
    await controller.handle('list')(request(hasContext), res, (error) => assert.ifError(error));
    assert.equal(res.body.data, expected);
  }
});

test('visit dashboard recognizes team leaders only in admin scope', async () => {
  const admin = new VisitPlanController('admin');
  const app = new VisitPlanController('app');
  for (const [controller, hasContext, status] of [[admin, true, 400], [app, false, 403]]) {
    const req = request(hasContext);
    req.body.hostId = 'invalid';
    let error;
    await controller.dashboard(req, response(), (value) => { error = value; });
    assert.equal(error.statusCode, status);
  }
});

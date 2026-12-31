require('ts-node/register/transpile-only');
process.env.JWT_SECRET = 'beat-plan-scope-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models');
const { BeatPlanController } = require('../../src/modules/staff/controllers/beat-plan.controller');
const { BeatPlanRepository } = require('../../src/modules/staff/repositories/beat-plan.repository');
const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');

const leader = { id: 9, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: [22, 23] } };
const admin = { ...leader, userAccess: { allowedUserIds: null } };
const app = { id: 22, hostId: 7, scope: 'app', isAdmin: false };
const settings = async () => ({ timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss' });
test.after(async () => db.sequelize.close());

function fixture(t) {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`CREATE TABLE plans (
    id INTEGER, hostId INTEGER, assignedUserId INTEGER, isDeleted INTEGER,
    name TEXT, status TEXT, createdByUserId INTEGER, selectionType TEXT, timeZone TEXT, createdAt INTEGER
  );
  INSERT INTO plans VALUES
    (1, 7, 22, 0, 'Allowed', 'ACTIVE', 9, 'CUSTOMER', 'UTC', 1),
    (2, 7, 99, 0, 'Other', 'ACTIVE', 9, 'CUSTOMER', 'UTC', 1),
    (3, 7, 23, 0, 'Allowed too', 'ACTIVE', 9, 'AREA', 'UTC', 1),
    (4, 8, 22, 0, 'Other host', 'ACTIVE', 9, 'CUSTOMER', 'UTC', 1);`);
  const select = (where) => {
    const sql = db.sequelize.getQueryInterface().queryGenerator.whereQuery(where);
    return memory.prepare(`SELECT * FROM plans ${sql} ORDER BY id DESC`).all();
  };
  const model = (row) => row && ({
    ...row,
    toJSON() { return { ...row }; },
    async update(values) {
      if (values.assignedUserId !== undefined) {
        memory.prepare('UPDATE plans SET assignedUserId = ? WHERE hostId = ? AND id = ?')
          .run(values.assignedUserId, row.hostId, row.id);
        this.assignedUserId = values.assignedUserId;
      }
      if (values.status !== undefined) this.status = values.status;
      return this;
    },
  });
  t.mock.method(db.BeatPlan, 'findAndCountAll', async ({ where, limit, offset }) => {
    const rows = select(where);
    return { count: rows.length, rows: rows.slice(offset, offset + limit).map(model) };
  });
  const find = t.mock.method(db.BeatPlan, 'findOne', async ({ where }) => model(select(where)[0]));
  const repo = new BeatPlanRepository();
  const transaction = { LOCK: { UPDATE: 'UPDATE' }, afterCommit() {} };
  t.mock.method(repo, 'transaction', async (work) => {
    memory.exec('BEGIN');
    try {
      const result = await work(transaction);
      memory.exec('COMMIT');
      return result;
    } catch (error) {
      memory.exec('ROLLBACK');
      throw error;
    }
  });
  t.mock.method(repo, 'findUser', async (_hostId, id) => ({ id }));
  t.mock.method(repo, 'userNames', async () => []);
  t.mock.method(repo, 'scheduleCounts', async () => []);
  t.mock.method(repo, 'planCustomers', async () => []);
  t.mock.method(repo, 'planAreas', async () => []);
  t.mock.method(repo, 'listSchedules', async () => []);
  const reconciliation = {
    lockVisits: async () => [],
    cancel: async () => 0,
    reassign: async () => ({ count: 0, notifications: [] }),
  };
  return { memory, repo, find, transaction, reconciliation, service: new BeatPlanService(repo, settings, {}, reconciliation) };
}

test('admin actions use trusted context while app actions remain independent', async () => {
  const actions = [
    'create', 'list', 'detail', 'update', 'pause', 'resume', 'cancel', 'scheduleAdd',
    'scheduleUpdate', 'scheduleEnabled', 'scheduleDelete', 'customersAdd', 'customersRemove',
    'customersList', 'areasAdd', 'areasRemove', 'areasList',
  ];
  const calls = [];
  const service = Object.fromEntries(actions.map((action) => [action, async (actor) => {
    calls.push({ action, actor });
    return actor;
  }]));
  const controller = new BeatPlanController('admin', service);
  const body = { allowedUsers: [99], userAccess: { allowedUserIds: null } };
  const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [22, 23] };
  const req = { user: { id: 9, hostId: 7, isAdminUser: 0 }, context, body };
  const res = { status() { return this; }, json() {} };
  for (const action of actions) {
    await controller.handle(action)(req, res, (error) => { throw error; });
    assert.deepEqual(calls.at(-1).actor.userAccess, { allowedUserIds: [22, 23] });
    assert.equal(calls.at(-1).actor.isAdmin, true);
  }
  assert.deepEqual(body.allowedUsers, [99]);
  let error;
  await controller.handle('list')({ ...req, context: undefined }, res, (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  await controller.handle('list')({ ...req, context: { ...context, allowedUsers: [22, '99'] } }, res,
    (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(calls.length, actions.length);
  await controller.handle('list')({ ...req, user: { ...req.user, isAdminUser: 1 },
    context: { ...context, isAdminUser: true } }, res, (caught) => { throw caught; });
  assert.deepEqual(calls.at(-1).actor.userAccess, { allowedUserIds: null });
  await new BeatPlanController('app', service).handle('list')({ user: { id: 22, hostId: 7 }, body }, res,
    (caught) => { throw caught; });
  assert.equal(calls.at(-1).actor.scope, 'app');
  assert.equal(calls.at(-1).actor.userAccess, undefined);
});

test('list applies scope and requested filters before count and pagination', async (t) => {
  const { service } = fixture(t);
  const first = await service.list(leader, { page: 1, limit: 1 });
  assert.equal(first.pagination.total, 2);
  assert.deepEqual(first.beatPlans.map((plan) => plan.id), [3]);
  const second = await service.list(leader, { page: 2, limit: 1 });
  assert.deepEqual(second.beatPlans.map((plan) => plan.id), [1]);
  assert.equal((await service.list(leader, { filters: { assignedUserId: 99 } })).pagination.total, 0);
  assert.equal((await service.list({ ...leader, userAccess: { allowedUserIds: [] } }, {})).pagination.total, 0);
  assert.equal((await service.list(admin, {})).pagination.total, 3);
  assert.deepEqual((await service.list(app, { filters: { assignedUserId: 99 } })).beatPlans.map((plan) => plan.id), [1]);
});

test('detail and every nested management action reject inaccessible plans', async (t) => {
  const { service, repo, find, transaction } = fixture(t);
  const findSchedule = t.mock.method(repo, 'findSchedule', async () => { throw new Error('inaccessible plan reached schedule'); });
  const cases = [
    ['detail', {}], ['update', { name: 'New name' }], ['pause', {}], ['resume', {}], ['cancel', {}],
    ['scheduleAdd', {}], ['scheduleUpdate', { scheduleId: 5 }],
    ['scheduleEnabled', { scheduleId: 5, isEnabled: false }], ['scheduleDelete', { scheduleId: 5 }],
    ['customersAdd', { scheduleId: 5, customerIds: [1] }], ['customersRemove', { scheduleId: 5, customerIds: [1] }],
    ['customersList', { scheduleId: 5 }], ['areasAdd', { scheduleId: 5, areaIds: [1] }],
    ['areasRemove', { scheduleId: 5, areaIds: [1] }], ['areasList', { scheduleId: 5 }],
  ];
  for (const [method, extra] of cases) {
    await assert.rejects(service[method](leader, { beatPlanId: 2, ...extra }), (error) => error.statusCode === 404, method);
  }
  assert.equal(findSchedule.mock.callCount(), 0);
  assert.equal(find.mock.calls[0].arguments[0].transaction, transaction);
  assert.equal(find.mock.calls[0].arguments[0].lock, 'UPDATE');
  await assert.rejects(service.detail({ ...leader, userAccess: { allowedUserIds: [] } }, { beatPlanId: 1 }),
    (error) => error.statusCode === 404);
  assert.equal((await service.detail(leader, { beatPlanId: 1 })).beatPlan.id, 1);
  assert.equal((await service.detail(admin, { beatPlanId: 2 })).beatPlan.id, 2);
  assert.equal((await service.detail(app, { beatPlanId: 1 })).beatPlan.id, 1);
  await assert.rejects(service.detail(app, { beatPlanId: 2 }), (error) => error.statusCode === 404);
});

test('create and reassignment reject out-of-scope assignees before writes', async (t) => {
  const { service, memory } = fixture(t);
  await assert.rejects(service.create(leader, { name: 'Route', assignedUserId: 99, schedules: [{}] }),
    (error) => error.code === 'USER_NOT_FOUND');
  await assert.rejects(service.update(leader, { beatPlanId: 3, assignedUserId: 99 }),
    (error) => error.code === 'USER_NOT_FOUND');
  assert.equal(memory.prepare('SELECT assignedUserId FROM plans WHERE id = 3').get().assignedUserId, 23);
  await service.update(leader, { beatPlanId: 3, assignedUserId: 22 });
  assert.equal(memory.prepare('SELECT assignedUserId FROM plans WHERE id = 3').get().assignedUserId, 22);
});

test('reconciliation rejects outside users and rolls back earlier plan changes', async (t) => {
  const { service, memory, reconciliation } = fixture(t);
  t.mock.method(reconciliation, 'lockVisits', async () => [{ assignedUserId: 99 }]);
  const cancel = t.mock.method(reconciliation, 'cancel', async () => 0);
  const reassign = t.mock.method(reconciliation, 'reassign', async () => ({ count: 0, notifications: [] }));
  await assert.rejects(service.cancel(leader, { beatPlanId: 1 }), (error) => error.code === 'USER_NOT_FOUND');
  assert.equal(cancel.mock.callCount(), 0);
  await assert.rejects(service.update(leader, { beatPlanId: 1, assignedUserId: 23 }),
    (error) => error.code === 'USER_NOT_FOUND');
  assert.equal(reassign.mock.callCount(), 0);
  assert.equal(memory.prepare('SELECT assignedUserId FROM plans WHERE id = 1').get().assignedUserId, 22);
});

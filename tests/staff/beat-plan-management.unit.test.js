const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const moment = require('moment-timezone');

process.env.NODE_ENV = 'test';
process.env.DB_NAME_TEST = 'wd_beat_management_unit_test';
const { sequelize, BeatPlan, BeatPlanSchedule, BeatPlanScheduleRevision, BeatPlanCustomer, Customer } = require('../../src/models');
const { BeatPlanController } = require('../../src/modules/staff/controllers/beat-plan.controller');
const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
const { responseSerializerMiddleware } = require('../../src/shared/middleware/response-serializer.middleware');
const adminRoutes = require('../../src/routes/v1/admin/beat-plans.routes').default;
const appRoutes = require('../../src/routes/v1/app/beat-plans.routes').default;
const adminIndex = require('../../src/routes/v1/admin').default;
const appIndex = require('../../src/routes/v1/app').default;
const { authMiddleware, requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');
const creatorMigration = require('../../src/migrations/20261226150000-rename-beat-plan-creator');

test.before(() => test.mock.method(sequelize, 'query', async () => { throw new Error('Unexpected shared database query'); }));
test.after(() => sequelize.close());

test('creator migration renames and rolls back safely, including retries', async () => {
  const columns = { createdBy: { type: 'BIGINT(20)', allowNull: false } };
  const statements = [];
  const qi = {
    describeTable: async () => columns,
    sequelize: { query: async (sql) => {
      statements.push(sql);
      if (sql.includes('`createdBy` `createdByUserId`')) {
        columns.createdByUserId = columns.createdBy;
        delete columns.createdBy;
      } else {
        columns.createdBy = columns.createdByUserId;
        delete columns.createdByUserId;
      }
    } },
  };
  await creatorMigration.up(qi);
  await creatorMigration.up(qi);
  await creatorMigration.down(qi);
  await creatorMigration.down(qi);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /CHANGE COLUMN `createdBy` `createdByUserId` BIGINT NOT NULL AFTER `createdAt`/);
  assert.match(statements[1], /CHANGE COLUMN `createdByUserId` `createdBy` BIGINT NOT NULL AFTER `createdAt`/);
});

test('creator migration rejects ambiguous, missing and incompatible columns', async () => {
  for (const [columns, error] of [
    [{}, /missing/],
    [{ createdBy: {}, createdByUserId: {} }, /Both/],
    [{ createdBy: { type: 'BIGINT UNSIGNED', allowNull: false } }, /definition/],
    [{ createdBy: { type: 'BIGINT', allowNull: true } }, /definition/],
    [{ createdByUserId: { type: 'INT', allowNull: false } }, /definition/],
  ]) {
    const qi = { describeTable: async () => columns, sequelize: { query: async () => assert.fail('Unexpected DDL') } };
    await assert.rejects(creatorMigration.up(qi), error);
  }
});

const adminPaths = [
  '/create', '/list', '/detail', '/update', '/pause', '/resume', '/cancel',
  '/schedules/add', '/schedules/update', '/schedules/set-enabled', '/schedules/delete',
  '/customers/add', '/customers/remove', '/customers/list',
  '/areas/add', '/areas/remove', '/areas/list',
];
const appPaths = ['/list', '/detail', '/customers/list', '/areas/list'];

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
  for (const path of ['/beat-plans/list', '/beat-plans/detail', '/beat-plans/customers/list', '/beat-plans/areas/list']) {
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

test('Beat Plan endpoints return plain records through the response serializer', async () => {
  const plan = BeatPlan.build({ id: 1, hostId: 7, name: 'Route', assignedUserId: 2,
    createdByUserId: 1, timeZone: 'Asia/Kolkata', createdAt: 1 });
  const revisionData = { id: 3, hostId: 7, beatPlanId: 1, scheduleId: 2, effectiveDate: 1,
    recurrenceType: 'INTERVAL', intervalDays: 15, createdBy: 1, createdAt: 1 };
  const revision = BeatPlanScheduleRevision.build(revisionData);
  const schedule = BeatPlanSchedule.build({ id: 2, hostId: 7, beatPlanId: 1, startDate: 1,
    recurrenceType: 'INTERVAL', intervalDays: 15, remarks: 'Instructions', createdAt: 1, revisions: [revisionData] },
  { include: [{ model: BeatPlanScheduleRevision, as: 'revisions' }] });
  const customer = BeatPlanCustomer.build({ id: 4, hostId: 7, beatPlanId: 1, scheduleId: 2,
    customerId: 10, createdAt: 1, customer: { id: 10, customerName: 'Customer' } },
  { include: [{ model: Customer, as: 'customer' }] });
  for (const model of [plan, schedule, customer]) {
    model.update = async (values) => { model.set(values); return model; };
  }
  const transaction = { afterCommit() {} };
  let members = [];
  let createdPlanPayload;
  const repo = {
    transaction: (work) => work(transaction),
    findUser: async () => ({ id: 1 }),
    findCustomers: async (_host, ids) => ids.map((id) => ({ id })),
    userNames: async () => [{ id: 1, name: 'Admin' }, { id: 2, name: 'Employee' }],
    scheduleCounts: async () => [{ beatPlanId: 1, scheduleCount: 1 }],
    findPlan: async () => plan,
    createPlan: async (data) => { createdPlanPayload = data; return plan; },
    findSchedule: async () => schedule,
    createSchedule: async () => schedule,
    listPlans: async () => ({ rows: [plan], count: 1 }),
    listSchedules: async () => [schedule],
    listCustomers: async () => ({ rows: [customer], count: 1 }),
    scheduleCustomers: async () => [{ scheduleId: 2, id: 10, customerName: 'Customer' }],
    planCustomers: async () => [{ beatPlanId: 1, id: 10, customerName: 'Customer' }],
    memberships: async () => members,
    createMemberships: async () => [customer],
    activeMemberships: async () => [],
    revisionAt: async () => revision,
    createRevision: async () => revision,
  };
  const generation = { generateSchedule: async () => [], notify: async () => {} };
  const reconciliation = {
    lockVisits: async () => [],
    reassign: async () => ({ count: 0, notifications: [] }),
    cancel: async () => 0,
    schedule: async () => ({ count: 0, notifications: [] }),
  };
  const service = new BeatPlanService(repo, async () => ({ timeZone: 'Asia/Kolkata' }), generation, reconciliation);
  const date = '2099-01-01';
  const scheduleBody = { recurrenceType: 'INTERVAL', intervalDays: 15, startDate: date, customerIds: [10] };
  const checkPlain = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const key of ['dataValues', '_previousDataValues', '_changed', '_options', 'uniqno', 'isNewRecord']) {
      assert.equal(Object.hasOwn(value, key), false, `unexpected ${key}`);
    }
    for (const child of Object.values(value)) checkPlain(child);
  };
  const request = async (action, body, scope = 'admin') => {
    const controller = new BeatPlanController(scope, service);
    const req = {
      user: { id: scope === 'app' ? 2 : 1, hostId: 7, isAdminUser: 1 },
      context: scope === 'admin' ? { isAdminUser: true, isTeamLeader: false, allowedUsers: [] } : undefined,
      body,
    };
    let response;
    const res = {
      status(code) { this.code = code; return this; },
      json(value) { response = JSON.parse(JSON.stringify(value)); return this; },
    };
    responseSerializerMiddleware(req, res, () => {});
    await controller.handle(action)(req, res, (error) => { throw error; });
    assert.equal(response.success, true);
    checkPlain(response.data);
    return response.data;
  };

  const created = await request('create', { name: 'Route', assignedUserId: 2, createdBy: 99, createdByUserId: 99, schedules: [scheduleBody] });
  assert.equal(created.beatPlan.schedules[0].id, 2);
  assert.equal(createdPlanPayload.createdByUserId, 1);
  assert.equal(Object.hasOwn(createdPlanPayload, 'createdBy'), false);
  assert.equal(created.beatPlan.createdByUserId, 1);
  assert.equal(created.beatPlan.createdBy, 1);
  const adminList = await request('list', {});
  assert.equal(adminList.beatPlans[0].id, 1);
  assert.equal(adminList.beatPlans[0].createdBy, 'Admin');
  assert.equal(adminList.beatPlans[0].createdByUserId, 1);
  assert.equal(adminList.beatPlans[0].assignedUserId, 2);
  assert.equal(adminList.beatPlans[0].assignedUserName, 'Employee');
  assert.equal(adminList.beatPlans[0].scheduleCount, 1);
  assert.equal(typeof adminList.beatPlans[0].createdAt, 'string');
  const adminDetail = (await request('detail', { beatPlanId: 1 })).beatPlan;
  assert.equal(adminDetail.createdBy, 'Admin');
  assert.equal(adminDetail.createdByUserId, 1);
  assert.equal(adminDetail.assignedUserId, 2);
  assert.equal(adminDetail.assignedUserName, 'Employee');
  assert.deepEqual(adminDetail.schedules[0].customers, [{ id: 10, customerName: 'Customer' }]);
  assert.equal(typeof adminDetail.schedules[0].revisions[0].createdAt, 'string');
  const appList = (await request('list', {}, 'app')).beatPlans[0];
  assert.equal(appList.createdBy, 1);
  assert.equal(appList.createdByUserId, 1);
  assert.equal(Object.hasOwn(appList, 'scheduleCount'), false);
  assert.equal(Object.hasOwn(appList, 'assignedUserName'), false);
  const detail = await request('detail', { beatPlanId: 1 }, 'app');
  assert.equal(detail.beatPlan.createdBy, 1);
  assert.equal(detail.beatPlan.createdByUserId, 1);
  assert.equal(Object.hasOwn(detail.beatPlan, 'assignedUserName'), false);
  assert.equal(detail.beatPlan.schedules[0].revisions[0].id, 3);
  assert.equal(detail.beatPlan.schedules[0].remarks, 'Instructions');
  assert.equal(Object.hasOwn(detail.beatPlan.schedules[0], 'customers'), false);
  const customers = await request('customersList', { beatPlanId: 1, scheduleId: 2 }, 'app');
  assert.equal(customers.customers[0].customer.id, 10);
  assert.equal(customers.schedule.remarks, 'Instructions');
  assert.equal((await request('update', { beatPlanId: 1, name: 'Updated' })).beatPlan.name, 'Updated');
  assert.equal((await request('scheduleAdd', { beatPlanId: 1, schedule: scheduleBody })).schedule.id, 2);
  const changed = await request('scheduleUpdate', { beatPlanId: 1, scheduleId: 2, effectiveDate: date, intervalDays: 21 });
  assert.equal(changed.schedule.id, 2);
  assert.equal(changed.revision.id, 3);
  assert.equal((await request('scheduleEnabled', { beatPlanId: 1, scheduleId: 2, isEnabled: false })).schedule.isEnabled, 0);
  assert.equal((await request('customersAdd', { beatPlanId: 1, scheduleId: 2, customerIds: [10] })).customers[0].id, 4);
  members = [customer];
  assert.equal((await request('customersRemove', { beatPlanId: 1, scheduleId: 2, customerIds: [10] })).customers[0].id, 4);
  assert.equal((await request('scheduleDelete', { beatPlanId: 1, scheduleId: 2 })).schedule.isDeleted, 1);
  assert.equal((await request('pause', { beatPlanId: 1 })).beatPlan.status, 'PAUSED');
  assert.equal((await request('resume', { beatPlanId: 1, effectiveDate: date })).beatPlan.status, 'ACTIVE');
  assert.equal((await request('cancel', { beatPlanId: 1 })).beatPlan.status, 'CANCELLED');
});

test('Beat Plan update replaces schedules by ID and creates entries without IDs', async () => {
  const startDate = moment.tz('2099-01-15', 'YYYY-MM-DD', 'Asia/Kolkata').unix();
  const plan = BeatPlan.build({ id: 1, hostId: 7, name: 'Route', assignedUserId: 2,
    createdByUserId: 1, timeZone: 'Asia/Kolkata', createdAt: 1, status: 'PAUSED' });
  plan.update = async (values) => { plan.set(values); return plan; };
  const scheduleMap = new Map();
  const addStoredSchedule = (schedule) => {
    schedule.update = async (values) => { schedule.set(values); return schedule; };
    scheduleMap.set(Number(schedule.id), schedule);
    return schedule;
  };
  const existing = addStoredSchedule(BeatPlanSchedule.build({ id: 32, hostId: 7, beatPlanId: 1,
    startDate, recurrenceType: 'INTERVAL', intervalDays: 15, endDate: null, scheduledTime: null,
    remarks: 'Old', isEnabled: 1, isDeleted: 0, createdAt: 1 }));
  const removed = addStoredSchedule(BeatPlanSchedule.build({ id: 33, hostId: 7, beatPlanId: 1,
    startDate, recurrenceType: 'INTERVAL', intervalDays: 7, endDate: null, scheduledTime: null,
    remarks: null, isEnabled: 1, isDeleted: 0, createdAt: 1 }));
  removed.setDataValue('id', '33');
  const currentMember = {
    customerId: 10,
    async update(values) { Object.assign(this, values); },
  };
  const createdMemberships = [];
  const createdRevisions = [];
  let nextScheduleId = 33;
  const transaction = { afterCommit() {} };
  const repo = {
    transaction: (work) => work(transaction),
    findUser: async () => ({ id: 1 }),
    findPlan: async () => plan,
    listSchedules: async () => [...scheduleMap.values()].filter((schedule) => Number(schedule.isDeleted) === 0),
    findSchedule: async (_hostId, _planId, id) => {
      const schedule = scheduleMap.get(id);
      return schedule && Number(schedule.isDeleted) === 0 ? schedule : null;
    },
    memberships: async (_hostId, _planId, scheduleId) => scheduleId === 32 ? [currentMember] : [],
    findCustomers: async (_hostId, ids) => ids.map((id) => ({ id })),
    createMemberships: async (_hostId, planId, scheduleId, ids) => {
      createdMemberships.push({ planId, scheduleId, ids });
      return [];
    },
    createSchedule: async (data) => addStoredSchedule(BeatPlanSchedule.build({
      ...data, id: ++nextScheduleId, isEnabled: 1, isDeleted: 0,
    })),
    revisionAt: async (_hostId, _planId, scheduleId) => ({
      id: scheduleId, recurrenceType: 'INTERVAL', dayOfWeek: null, intervalDays: 15,
      endDate: null, scheduledTime: null,
    }),
    createRevision: async (data) => {
      createdRevisions.push(data);
      return data;
    },
  };
  const reconciliation = {
    lockVisits: async () => [],
    cancel: async () => 0,
    schedule: async () => ({ count: 0, notifications: [] }),
  };
  const generation = { generateSchedule: async () => [], notify: async () => {} };
  const service = new BeatPlanService(repo, async () => ({ timeZone: 'Asia/Kolkata' }), generation, reconciliation);

  const result = await service.update({ id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } }, {
    beatPlanId: 1,
    name: 'Updated Route',
    schedules: [
      { id: 32, recurrenceType: 'INTERVAL', intervalDays: 21, startDate: '2099-01-15',
        customerIds: [11], remarks: 'Updated' },
      { recurrenceType: 'INTERVAL', intervalDays: 21, startDate: '2099-02-01',
        customerIds: [11], remarks: 'New schedule' },
    ],
  });

  assert.equal(result.beatPlan.name, 'Updated Route');
  assert.deepEqual(result.beatPlan.schedules.map((schedule) => schedule.id), [32, 34]);
  assert.equal(existing.remarks, 'Updated');
  assert.equal(currentMember.isDeleted, 1);
  assert.deepEqual(createdMemberships.map(({ scheduleId, ids }) => [scheduleId, ids]), [[32, [11]], [34, [11]]]);
  assert.equal(createdRevisions.length, 1);
  assert.equal(createdRevisions[0].intervalDays, 21);
  assert.equal(createdRevisions[0].effectiveDate, startDate);
  assert.equal(Number(removed.isDeleted), 1);
  assert.equal(result.affectedVisitCount, 0);
  await assert.rejects(service.update({ id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } }, {
    beatPlanId: 1,
    schedules: [
      { id: 32, recurrenceType: 'INTERVAL', intervalDays: 21, startDate: '2099-01-16', customerIds: [11] },
      { id: 34, recurrenceType: 'INTERVAL', intervalDays: 21, startDate: '2099-02-01', customerIds: [11] },
    ],
  }), /startDate cannot be changed/);
});

test('admin list and detail format audit timestamps using current host settings only', async () => {
  const timestamp = 1735689600;
  const plan = BeatPlan.build({ id: 1, hostId: 7, name: 'Route', assignedUserId: 2,
    createdByUserId: 1, timeZone: 'Asia/Kolkata', createdAt: timestamp, updatedAt: null });
  const endDate = moment.tz('2025-01-03', 'YYYY-MM-DD', 'Asia/Kolkata').unix();
  const schedule = BeatPlanSchedule.build({ id: 2, hostId: 7, beatPlanId: 1,
    startDate: timestamp, endDate: String(endDate), recurrenceType: 'INTERVAL', intervalDays: 15,
    createdAt: String(timestamp), updatedAt: timestamp,
    revisions: [{ id: 3, hostId: 7, beatPlanId: 1, scheduleId: 2, effectiveDate: timestamp,
      recurrenceType: 'INTERVAL', intervalDays: 15, endDate: String(endDate),
      createdBy: 1, createdAt: timestamp, updatedAt: null }] },
  { include: [{ model: BeatPlanScheduleRevision, as: 'revisions' }] });
  const repo = {
    transaction: (work) => work({}),
    findPlan: async () => plan,
    listPlans: async () => ({ rows: [plan], count: 1 }),
    listSchedules: async () => [schedule],
    scheduleCustomers: async () => [],
    planCustomers: async () => [],
    userNames: async () => [{ id: 1, name: 'Admin' }],
    scheduleCounts: async () => [],
  };
  let timeZone = 'America/New_York';
  let calls = 0;
  const service = new BeatPlanService(repo, async (hostId) => {
    assert.equal(hostId, 7);
    calls++;
    return { timeZone, dateTimeFormat: 'YYYY-MM-DD HH:mm', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
  });
  const admin = { id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
  const app = { id: 2, hostId: 7, scope: 'app', isAdmin: false };
  const list = await service.list(admin, {});
  assert.equal(list.beatPlans[0].createdAt, '2024-12-31 19:00');
  assert.equal(list.beatPlans[0].updatedAt, null);
  const detail = (await service.detail(admin, { beatPlanId: 1 })).beatPlan;
  assert.equal(list.beatPlans[0].assignedUserName, null);
  assert.equal(detail.assignedUserName, null);
  assert.equal(detail.createdAt, '2024-12-31 19:00');
  assert.equal(detail.schedules[0].createdAt, '2024-12-31 19:00');
  assert.equal(detail.schedules[0].updatedAt, '2024-12-31 19:00');
  assert.equal(detail.schedules[0].revisions[0].createdAt, '2024-12-31 19:00');
  assert.equal(detail.schedules[0].revisions[0].updatedAt, null);
  assert.equal(detail.schedules[0].startDate, '2025-01-01');
  assert.equal(detail.schedules[0].endDate, '2025-01-03');
  assert.equal(detail.schedules[0].revisions[0].endDate, '2025-01-03');
  assert.equal(detail.schedules[0].revisions[0].effectiveDate, timestamp);
  schedule.endDate = null;
  schedule.revisions[0].endDate = null;
  const nullDates = (await service.detail(admin, { beatPlanId: 1 })).beatPlan.schedules[0];
  assert.equal(nullDates.endDate, null);
  assert.equal(nullDates.revisions[0].endDate, null);
  timeZone = 'Asia/Kolkata';
  assert.equal((await service.list(admin, {})).beatPlans[0].createdAt, '2025-01-01 05:30');
  assert.equal((await service.list(app, {})).beatPlans[0].createdAt, timestamp);
  const appSchedule = (await service.detail(app, { beatPlanId: 1 })).beatPlan.schedules[0];
  assert.equal(appSchedule.createdAt, String(timestamp));
  assert.equal(appSchedule.startDate, timestamp);
  assert.equal(calls, 4);
  assert.equal(plan.createdAt, timestamp);
});

test('admin detail batches customers by schedule and preserves empty schedules', async () => {
  const plan = BeatPlan.build({ id: 1, hostId: 7, name: 'Route', assignedUserId: 2,
    createdByUserId: 1, timeZone: 'UTC', createdAt: 1 });
  const schedules = [2, 3, 4].map((id) => BeatPlanSchedule.build({ id, hostId: 7, beatPlanId: 1,
    startDate: 1, recurrenceType: 'INTERVAL', intervalDays: 15, createdAt: 1 }));
  const transaction = {};
  const calls = [];
  const repo = {
    transaction: (work) => work(transaction),
    findPlan: async () => plan,
    listSchedules: async () => schedules,
    userNames: async () => [{ id: 1, name: 'Admin' }],
    planCustomers: async () => [],
    scheduleCustomers: async (hostId, planId, tx) => {
      calls.push({ hostId, planId, tx });
      return [{ scheduleId: '2', id: 10, customerName: 'A' },
        { scheduleId: '2', id: 11, customerName: 'B' },
        { scheduleId: '3', id: 10, customerName: 'A' }];
    },
  };
  const service = new BeatPlanService(repo, async () => ({ timeZone: 'UTC' }));
  const admin = { id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
  const app = { id: 2, hostId: 7, scope: 'app', isAdmin: false };
  const detail = (await service.detail(admin, { beatPlanId: 1 })).beatPlan;
  assert.deepEqual(detail.schedules.map((schedule) => schedule.customers), [
    [{ id: 10, customerName: 'A' }, { id: 11, customerName: 'B' }],
    [{ id: 10, customerName: 'A' }], [],
  ]);
  assert.deepEqual(calls, [{ hostId: 7, planId: 1, tx: transaction }]);
  const appDetail = (await service.detail(app, { beatPlanId: 1 })).beatPlan;
  assert.equal(Object.hasOwn(appDetail.schedules[0], 'customers'), false);
  assert.equal(calls.length, 1);
  schedules.length = 0;
  assert.deepEqual((await service.detail(admin, { beatPlanId: 1 })).beatPlan.schedules, []);
  assert.equal(calls.length, 1);
});

test('admin list batches schedule counts for the current page and returns zero when absent', async () => {
  const plans = [2, 3, 1].map((assignedUserId, index) => BeatPlan.build({ id: index + 1, hostId: 7, name: 'Route',
    assignedUserId, createdByUserId: 1, timeZone: 'UTC', createdAt: 1 }));
  let rows = plans;
  const countCalls = [];
  const userCalls = [];
  const repo = {
    listPlans: async () => ({ rows, count: 8 }),
    planCustomers: async () => [],
    userNames: async (hostId, ids) => {
      userCalls.push({ hostId, ids });
      return [{ id: 1, name: 'Admin' }, { id: 2, name: 'Employee' }, { id: 3, name: 'Other' }];
    },
    scheduleCounts: async (hostId, ids) => {
      countCalls.push({ hostId, ids });
      return [{ beatPlanId: '3', scheduleCount: '4' }, { beatPlanId: '1', scheduleCount: '2' }];
    },
  };
  const service = new BeatPlanService(repo, async () => ({ timeZone: 'UTC' }));
  const admin = { id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
  const result = await service.list(admin, { page: 2, limit: 3 });
  assert.deepEqual(result.beatPlans.map((plan) => plan.assignedUserName), ['Employee', 'Other', 'Admin']);
  assert.deepEqual(userCalls, [{ hostId: 7, ids: [1, 2, 3] }]);
  assert.deepEqual(result.beatPlans.map((plan) => plan.scheduleCount), [2, 0, 4]);
  assert.deepEqual(countCalls, [{ hostId: 7, ids: [1, 2, 3] }]);
  assert.deepEqual(result.pagination, { page: 2, limit: 3, total: 8, totalPages: 3 });
  rows = [];
  assert.deepEqual((await service.list(admin, {})).beatPlans, []);
  assert.equal(countCalls.length, 1);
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
        if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/create')) assert.ok(body.schedules[0].remarks);
        if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/schedules/add')) assert.ok(body.schedule.remarks);
        if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/schedules/update')) assert.ok(body.remarks);
        assert.equal(Object.hasOwn(body, 'hostId'), false);
        assert.equal(Object.hasOwn(body, 'createdBy'), false);
      }
    }
  }
});

test('standalone Beat Plan collection covers routes with collection-scoped authentication and raw JSON', () => {
  const collection = JSON.parse(fs.readFileSync('Beat_Plan.postman_collection.json', 'utf8'));
  const variables = new Map(collection.variable.map(({ key, value }) => [key, value]));
  for (const key of ['BASE_URL', 'ADMIN_TOKEN', 'TOKEN', 'ADMIN_CSRF_TOKEN', 'ADMIN_CSRF_COOKIE_NAME']) {
    assert.ok(variables.has(key));
  }
  for (const [scope, paths, tokenKey] of [
    ['admin', adminPaths, 'ADMIN_TOKEN'],
    ['app', appPaths, 'TOKEN'],
  ]) {
    const folder = collection.item.find((item) => item.name.toLowerCase() === scope);
    const found = folder.item.map(({ request }) => request.url.raw.split('/beat-plans')[1]);
    assert.deepEqual([...new Set(found)].sort(), [...paths].sort());
    for (const { request } of folder.item) {
      assert.equal(request.method, 'POST');
      assert.equal(request.header.find((header) => header.key === 'Authorization').value, `Bearer {{${tokenKey}}}`);
      assert.equal(request.header.find((header) => header.key === 'Content-Type').value, 'application/json');
      assert.equal(request.body.mode, 'raw');
      assert.equal(request.body.options.raw.language, 'json');
      const body = JSON.parse(request.body.raw);
      if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/create')) assert.ok(body.schedules[0].remarks);
      if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/schedules/add')) assert.ok(body.schedule.remarks);
      if (scope === 'admin' && request.url.raw.endsWith('/beat-plans/schedules/update')) assert.ok(body.remarks);
      assert.equal(Object.hasOwn(body, 'hostId'), false);
      assert.equal(Object.hasOwn(body, 'createdBy'), false);
    }
    const headers = {};
    const values = { [tokenKey]: 'collection-token', ADMIN_CSRF_TOKEN: 'csrf', ADMIN_CSRF_COOKIE_NAME: 'custom-csrf' };
    const script = folder.event.find((event) => event.listen === 'prerequest').script.exec.join('\n');
    vm.runInNewContext(script, {
      pm: {
        collectionVariables: { get: (key) => values[key] },
        request: { headers: { upsert: ({ key, value }) => { headers[key] = value; } } },
      },
    });
    assert.equal(headers.Authorization, 'Bearer collection-token');
    if (scope === 'admin') {
      assert.equal(headers['x-csrf-token'], 'csrf');
      assert.equal(headers.Cookie, 'custom-csrf=csrf');
    }
  }
  const admin = collection.item.find((item) => item.name === 'Admin');
  const toggles = admin.item.filter(({ request }) => request.url.raw.endsWith('/schedules/set-enabled'));
  assert.deepEqual(toggles.map(({ request }) => JSON.parse(request.body.raw).isEnabled), [true, false]);
});

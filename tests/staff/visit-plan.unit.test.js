const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_visit_plan_unit_test';
const visitPlanService = require('../../src/modules/staff/services/visit-plan.service').default;
const applicationDb = require('../../src/models').sequelize;
const visitNotificationModule = require('../../src/modules/notifications/visit/visitNotificationService');
const visitNotifications = visitNotificationModule.default;
const { VisitNotificationService } = visitNotificationModule;
test.before(() => {
  test.mock.method(applicationDb, 'query', async () => { throw new Error('Unexpected shared database query'); });
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  test.mock.method(repository, 'beatTimeZones', async () => []);
  test.mock.method(repository, 'beatTimeZone', async () => ({ timeZone: 'UTC' }));
});
test.after(() => applicationDb.close());

test('Visit Plan scheduled date is parsed strictly in host timezone', () => {
  const service = visitPlanService;
  const parsed = service.parseScheduledDate('2026-11-27', 'Asia/Kolkata');
  assert.equal(typeof parsed, 'number');
  assert.ok(parsed > 0);
  assert.throws(() => service.parseScheduledDate('2026-02-30', 'Asia/Kolkata'));
});

test('Visit Plan scheduled time validates 24-hour HH:mm format', () => {
  assert.equal(visitPlanService.validateTime('10:30'), '10:30');
  assert.equal(visitPlanService.validateTime(null), null);
  assert.throws(() => visitPlanService.validateTime('25:30'));
});

test('Visit notifications use visible visit actions and skip self-assignment', async () => {
  const sent = [];
  const logs = [];
  const service = new VisitNotificationService(
    {
      findUser: async (hostId, userId, _transaction, requireFieldAppUser = true) => {
        if (hostId !== 7) return null;
        if (userId === 22 && requireFieldAppUser) return { id: userId };
        if (userId === 9 && !requireFieldAppUser) return { id: userId, name: 'Alex Admin' };
        return null;
      },
    },
    {
      findActiveDevicesByUser: async () => [
        { id: 1, deviceId: 'device-1', fcmToken: 'token-1' },
        { id: 2, deviceId: 'device-2', fcmToken: ' token-1 ' },
      ],
    },
    {
      send: async (request) => {
        sent.push(request);
        return { success: true, provider: 'FIREBASE', messageId: 'message-1' };
      },
    },
    { savePushNotification: async (payload) => logs.push(payload) }
  );
  const visit = {
    id: 501, hostId: 7, assignedUserId: 22, customerId: 125,
    customerName: 'Acme Retail',
    scheduledDate: 1795669200,
    scheduledDateFormatted: '27 Nov 2026',
    scheduledTime: '10:30',
  };

  await service.notifyVisitScheduled(visit, 9);
  await service.notifyVisitRescheduled({ ...visit, scheduledTime: null }, 9);
  await service.notifyVisitScheduled(visit, 10);
  await service.notifyVisitScheduled(visit, 22);

  assert.equal(sent.length, 3);
  assert.equal(logs.length, 3);
  assert.equal(sent[0].payload.data.notificationType, 'VISIT');
  assert.equal(sent[0].payload.data.action, 'OPEN_VISIT');
  assert.equal(sent[0].payload.data.event, 'VISIT_SCHEDULED');
  assert.equal(sent[0].payload.data.visitId, '501');
  assert.equal(sent[0].payload.data.customerName, 'Acme Retail');
  assert.equal(sent[0].payload.data.assignedByName, 'Alex Admin');
  assert.equal(sent[0].payload.data.scheduledDate, '1795669200');
  assert.equal(sent[0].payload.data.scheduledDateFormatted, '27 Nov 2026');
  assert.equal(sent[0].payload.data.body, 'A visit for Acme Retail is scheduled for 27 Nov 2026 at 10:30 by Alex Admin.');
  assert.equal(sent[1].payload.data.event, 'VISIT_RESCHEDULED');
  assert.equal(sent[1].payload.data.body, 'A visit for Acme Retail has been rescheduled to 27 Nov 2026 by Alex Admin.');
  assert.equal(sent[2].payload.data.body, 'A visit for Acme Retail is scheduled for 27 Nov 2026 at 10:30.');
  assert.equal('assignedByName' in sent[2].payload.data, false);
  assert.equal(logs[0].userId, 22);
  assert.equal(logs[0].status, 'SENT');
});

test('A same-host customerId takes precedence over a mismatched or invalid local ID', async (t) => {
  const db = require('../../src/models').default;
  const findById = t.mock.method(db.Customer, 'findOne', async () => ({ id: 125, localId: null }));
  const findByLocalId = t.mock.method(db.Customer, 'findAll', async () => []);
  for (const customerLocalId of ['wrong-local-id', 123, null]) {
    const customer = await visitPlanService.resolveCustomer(1, { customerId: 125, customerLocalId });
    assert.equal(customer.id, 125);
  }
  assert.deepEqual(findById.mock.calls[0].arguments[0].where, { id: 125, hostId: 1, isDeleted: 0 });
  assert.equal(findByLocalId.mock.callCount(), 0);
});

test('Local ID resolves a customer when the server ID is absent, invalid or not found', async (t) => {
  const db = require('../../src/models').default;
  const findById = t.mock.method(db.Customer, 'findOne', async () => null);
  const findByLocalId = t.mock.method(db.Customer, 'findAll', async () => [{ id: 125, localId: 'device-id' }]);
  for (const customerId of [undefined, -1, 999]) {
    const customer = await visitPlanService.resolveCustomer(1, { customerId, customerLocalId: ' device-id ' });
    assert.equal(customer.id, 125);
  }
  assert.equal(findById.mock.callCount(), 1);
  assert.deepEqual(findById.mock.calls[0].arguments[0].where, { id: 999, hostId: 1, isDeleted: 0 });
  assert.deepEqual(findByLocalId.mock.calls[0].arguments[0].where, {
    hostId: 1, localId: 'device-id', isDeleted: 0,
  });
  assert.equal(findByLocalId.mock.calls[0].arguments[0].limit, 2);
});

test('Customer resolution rejects missing, malformed, unknown and ambiguous fallbacks', async (t) => {
  const db = require('../../src/models').default;
  t.mock.method(db.Customer, 'findOne', async () => null);
  t.mock.method(db.Customer, 'findAll', async (options) =>
    options.where.localId === 'duplicate' ? [{ id: 1 }, { id: 2 }] : []
  );
  await assert.rejects(visitPlanService.resolveCustomer(1, {}), { statusCode: 400 });
  await assert.rejects(visitPlanService.resolveCustomer(1, { customerId: -1 }), { statusCode: 400 });
  await assert.rejects(visitPlanService.resolveCustomer(1, { customerId: 999, customerLocalId: 123 }), { statusCode: 400 });
  await assert.rejects(visitPlanService.resolveCustomer(1, { customerId: 999 }), { statusCode: 404, code: 'CUSTOMER_NOT_FOUND' });
  await assert.rejects(visitPlanService.resolveCustomer(1, { customerLocalId: 'unknown' }), { statusCode: 404, code: 'CUSTOMER_NOT_FOUND' });
  await assert.rejects(visitPlanService.resolveCustomer(1, { customerLocalId: 'duplicate' }), { statusCode: 409, code: 'CUSTOMER_LOCAL_ID_AMBIGUOUS' });
});

test('Visit Plan application access allows every authenticated app user', () => {
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 9, hostId: 1, isAdminUser: 0, isFieldAppUser: 0 })
  );
});

test('Visit Plan application access allows admin and field-app users', () => {
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 1, hostId: 1, isAdminUser: 1, isFieldAppUser: 0 })
  );
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 2, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 })
  );
});

test('Ambiguous implicit check-in does not update or create history', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const HostSettings = require('../../src/models').HostSettings;
  const originals = {
    findEligibleForCheckIn: repository.findEligibleForCheckIn,
    updateVisit: repository.updateVisit,
    historyCreate: repository.historyCreate,
    hostSettingsFindAll: HostSettings.findAll,
  };
  let updates = 0;
  let histories = 0;
  repository.findEligibleForCheckIn = async () => [{ id: 501 }, { id: 502 }];
  repository.updateVisit = async () => { updates += 1; };
  repository.historyCreate = async () => { histories += 1; };
  HostSettings.findAll = async () => [];
  try {
    await visitPlanService.onExistingVisitCheckIn(
      1,
      { id: 700, customerId: 125, userId: 42, checkInTime: 1795795200 },
      42,
      {}
    );
    assert.equal(updates, 0);
    assert.equal(histories, 0);
  } finally {
    Object.assign(repository, originals);
    const HostSettings = require('../../src/models').HostSettings;
    HostSettings.findAll = originals.hostSettingsFindAll;
  }
});

test('Explicit check-in rejects a plan linked to another customer or officer', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalFind = repository.findById;
  const originalUpdate = repository.updateVisit;
  let updates = 0;
  repository.findById = async () => ({
    id: 501,
    customerId: 126,
    assignedUserId: 42,
    status: 'SCHEDULED',
  });
  repository.updateVisit = async () => { updates += 1; };
  try {
    await visitPlanService.onExistingVisitCheckIn(
      1,
      { id: 700, customerId: 125, userId: 42, checkInTime: 1795795200, visitPlanId: 501 },
      42,
      {}
    );
    assert.equal(updates, 0);
  } finally {
    repository.findById = originalFind;
    repository.updateVisit = originalUpdate;
  }
});

test('Explicit sync check-in marks the matching plan in progress', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const db = require('../../src/models').default;
  const originals = {
    findById: repository.findById,
    updateVisit: repository.updateVisit,
    historyCreate: repository.historyCreate,
    historyFindOne: db.VisitPlanHistory.findOne,
  };
  let update;
  repository.findById = async () => ({
    id: 501,
    customerId: '125',
    assignedUserId: '42',
    status: 'SCHEDULED',
    checkInVisitId: null,
  });
  repository.updateVisit = async (_plan, payload) => { update = payload; };
  repository.historyCreate = async () => {};
  db.VisitPlanHistory.findOne = async () => null;
  try {
    await visitPlanService.onExistingVisitCheckIn(
      1,
      { id: 700, customerId: 125, userId: 42, checkInTime: 1795795200, visitPlanId: 501 },
      42,
      {}
    );
    assert.equal(update.status, 'IN_PROGRESS');
    assert.equal(update.checkInVisitId, 700);
    assert.equal(update.checkInAt, 1795795200);
  } finally {
    repository.findById = originals.findById;
    repository.updateVisit = originals.updateVisit;
    repository.historyCreate = originals.historyCreate;
    db.VisitPlanHistory.findOne = originals.historyFindOne;
  }
});

test('Completion retry with an already completed plan does not add duplicate history', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const db = require('../../src/models').default;
  const originalFindLinked = repository.findCheckInLinkedPlan;
  const originalHistory = db.VisitPlanHistory.findOne;
  const originalUpdate = repository.updateVisit;
  const originalHistoryCreate = repository.historyCreate;
  let updates = 0;
  let histories = 0;
  repository.findCheckInLinkedPlan = async () => ({
    id: 501,
    customerId: 125,
    status: 'COMPLETED',
  });
  repository.updateVisit = async () => { updates += 1; };
  repository.historyCreate = async () => { histories += 1; };
  db.VisitPlanHistory.findOne = async () => ({ id: 900 });
  try {
    await visitPlanService.onExistingVisitCompletion(
      1,
      { id: 700, checkOutTime: 1795802400 },
      42,
      {}
    );
    assert.equal(updates, 0);
    assert.equal(histories, 0);
  } finally {
    repository.findCheckInLinkedPlan = originalFindLinked;
    repository.updateVisit = originalUpdate;
    repository.historyCreate = originalHistoryCreate;
    db.VisitPlanHistory.findOne = originalHistory;
  }
});

test('Explicit sync checkout completes a matching scheduled plan without a prior linked check-in', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const db = require('../../src/models').default;
  const originals = {
    findById: repository.findById,
    findCheckInLinkedPlan: repository.findCheckInLinkedPlan,
    updateVisit: repository.updateVisit,
    historyCreate: repository.historyCreate,
    historyFindOne: db.VisitPlanHistory.findOne,
  };
  const updates = [];
  const histories = [];
  repository.findById = async () => ({
    id: 501,
    customerId: '125',
    assignedUserId: '42',
    status: 'SCHEDULED',
    checkInVisitId: '700',
  });
  repository.findCheckInLinkedPlan = async () => {
    assert.fail('Explicit plan ID should be used instead of check-in linkage');
  };
  repository.updateVisit = async (_plan, payload) => { updates.push(payload); };
  repository.historyCreate = async (payload) => { histories.push(payload); };
  db.VisitPlanHistory.findOne = async () => null;
  try {
    await visitPlanService.onExistingVisitCompletion(
      1,
      { id: 700, customerId: 125, userId: 42, checkOutTime: 1795802400, visitPlanId: 501 },
      42,
      {}
    );
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, 'COMPLETED');
    assert.equal(updates[0].completedAt, 1795802400);
    assert.equal(histories.length, 1);
    assert.equal(histories[0].visitId, 501);

    repository.findById = async () => ({
      id: 501,
      customerId: 126,
      assignedUserId: 42,
      status: 'SCHEDULED',
      checkInVisitId: null,
    });
    await visitPlanService.onExistingVisitCompletion(
      1,
      { id: 701, customerId: 125, userId: 42, checkOutTime: 1795802400, visitPlanId: 501 },
      42,
      {}
    );
    assert.equal(updates.length, 1);
    assert.equal(histories.length, 1);
  } finally {
    repository.findById = originals.findById;
    repository.findCheckInLinkedPlan = originals.findCheckInLinkedPlan;
    repository.updateVisit = originals.updateVisit;
    repository.historyCreate = originals.historyCreate;
    db.VisitPlanHistory.findOne = originals.historyFindOne;
  }
});

test('Visit Plan migration includes tenant and referential integrity constraints', () => {
  const fs = require('node:fs');
  const migration = fs.readFileSync(
    'src/migrations/20261126151530-create-visit-plan-tables.js',
    'utf8'
  );
  assert.match(migration, /model: 'wd_hosts'/);
  assert.match(migration, /model: 'wd_customers'/);
  assert.match(migration, /model: 'wd_users'/);
  assert.match(migration, /model: 'wd_visits'/);
  assert.match(migration, /onDelete: 'RESTRICT'/);
});

test('Every authenticated app user passes Visit Plan access validation', () => {
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 9, hostId: 1, isAdminUser: 0, isFieldAppUser: 0 })
  );
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 10, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 })
  );
  assert.doesNotThrow(() =>
    visitPlanService.requireAppAccess({ id: 11, hostId: 1, isAdminUser: 1, isFieldAppUser: 0 })
  );
});

test('Field officer cannot access a customer assigned only to another user', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  const originalAssignments = repository.findCustomerAssignments;
  repository.findUser = async () => ({
    id: 42,
    hostId: 1,
    isDeleted: 0,
    accountStatus: 'ACTIVE',
    isFieldAppUser: 1,
  });
  repository.findCustomerAssignments = async () => [{ userId: 43 }];
  try {
    await assert.rejects(
      () =>
        visitPlanService.validateAssignedUser(
          1,
          42,
          { id: 42, hostId: 1, isFieldAppUser: 1, isAdminUser: 0 },
          125,
          {}
        ),
      (error) => error.statusCode === 403
    );
  } finally {
    repository.findUser = originalUser;
    repository.findCustomerAssignments = originalAssignments;
  }
});

test('Field officer can assign a visit to another eligible same-host employee', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  const originalAssignments = repository.findCustomerAssignments;
  repository.findUser = async (_hostId, userId) => ({
    id: userId,
    hostId: 1,
    isDeleted: 0,
    accountStatus: 'ACTIVE',
    isFieldAppUser: 1,
  });
  repository.findCustomerAssignments = async () => [{ userId: 42 }];
  try {
    const resolved = await visitPlanService.validateAssignedUser(
      1,
      43,
      { id: 42, hostId: 1, isFieldAppUser: 1, isAdminUser: 0 },
      125,
      {}
    );
    assert.equal(resolved, 43);
  } finally {
    repository.findUser = originalUser;
    repository.findCustomerAssignments = originalAssignments;
  }
});

test('Field officer can schedule for an assigned customer', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  const originalAssignments = repository.findCustomerAssignments;
  repository.findUser = async () => ({
    id: 42,
    hostId: 1,
    isDeleted: 0,
    accountStatus: 'ACTIVE',
    isFieldAppUser: 1,
  });
  repository.findCustomerAssignments = async () => [{ userId: 42 }];
  try {
    const resolved = await visitPlanService.validateAssignedUser(
      1,
      42,
      { id: 42, hostId: 1, isFieldAppUser: 1, isAdminUser: 0 },
      125,
      {}
    );
    assert.equal(resolved, 42);
  } finally {
    repository.findUser = originalUser;
    repository.findCustomerAssignments = originalAssignments;
  }
});

test('Admin can schedule for a customer and assign a same-host field officer', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  const originalAssignments = repository.findCustomerAssignments;
  repository.findUser = async (_hostId, userId) => ({
    id: userId,
    hostId: 1,
    isDeleted: 0,
    accountStatus: 'ACTIVE',
    isFieldAppUser: 1,
  });
  repository.findCustomerAssignments = async () => [];
  try {
    const resolved = await visitPlanService.validateAssignedUser(
      1,
      42,
      { id: 1, hostId: 1, isFieldAppUser: 0, isAdminUser: 1 },
      125,
      {}
    );
    assert.equal(resolved, 42);
  } finally {
    repository.findUser = originalUser;
    repository.findCustomerAssignments = originalAssignments;
  }
});

test('Cross-host assigned employee is rejected', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  repository.findUser = async () => null;
  try {
    await assert.rejects(
      () =>
        visitPlanService.validateAssignedUser(
          1,
          43,
          { id: 1, hostId: 1, isFieldAppUser: 0, isAdminUser: 1 },
          125,
          {}
        ),
      (error) => error.statusCode === 400
    );
  } finally {
    repository.findUser = originalUser;
  }
});

test('Inactive, deleted, or app-disabled employee is rejected', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalUser = repository.findUser;
  repository.findUser = async () => ({
    id: 43,
    hostId: 1,
    isDeleted: 0,
    accountStatus: 'INACTIVE',
    isFieldAppUser: 1,
  });
  try {
    await assert.rejects(
      () =>
        visitPlanService.validateAssignedUser(
          1,
          43,
          { id: 1, hostId: 1, isFieldAppUser: 0, isAdminUser: 1 },
          125,
          {}
        ),
      (error) => error.statusCode === 400
    );
  } finally {
    repository.findUser = originalUser;
  }
});

test('Overdue boundary helpers derive date-only and timed deadlines', () => {
  const zone = 'Asia/Kolkata';
  const today = visitPlanService.parseScheduledDate('2026-11-26', zone);
  const yesterday = visitPlanService.parseScheduledDate('2026-11-25', zone);

  assert.ok(yesterday < today);
  assert.equal(
    visitPlanService.isOverdue({
      scheduledDate: yesterday,
      scheduledTime: null,
      status: 'SCHEDULED',
    }, today + 86400, 'Asia/Kolkata'),
    true
  );
  assert.equal(
    visitPlanService.isOverdue({
      scheduledDate: today,
      scheduledTime: null,
      status: 'IN_PROGRESS',
    }, today + 86399, 'Asia/Kolkata'),
    false
  );
  assert.equal(
    visitPlanService.isOverdue({
      scheduledDate: today,
      scheduledTime: '10:30',
      status: 'SCHEDULED',
    }, today + (10 * 3600) + (29 * 60), 'Asia/Kolkata'),
    false
  );
  assert.equal(
    visitPlanService.isOverdue({
      scheduledDate: today,
      scheduledTime: '10:30',
      status: 'IN_PROGRESS',
    }, today + (10 * 3600) + (31 * 60), 'Asia/Kolkata'),
    true
  );
  assert.equal(
    visitPlanService.isOverdue({
      scheduledDate: yesterday,
      scheduledTime: '10:30',
      status: 'COMPLETED',
    }, today + 86400, 'Asia/Kolkata'),
    false
  );
});

test('Today response exposes visits and preserves pagination and timezone', async (t) => {
  const db = require('../../src/models').default;
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const controller = require('../../src/modules/staff/controllers/visit-plan.controller').default;
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  const findAndCount = t.mock.method(repository, 'findAndCount', async () => ({
    rows: [{ toJSON: () => ({ id: 5, assignedUserId: 42, status: 'SCHEDULED' }) }],
    count: 1,
  }));
  const request = { user: { id: 42, hostId: 1, isFieldAppUser: 1 }, body: { page: 1, limit: 20 } };
  let response;
  const res = { json: (payload) => { response = payload; } };
  const next = (error) => { throw error; };

  await controller.today(request, res, next);
  assert.equal(response.success, true);
  assert.equal(response.message, 'Today visits retrieved successfully');
  assert.equal(response.data.visits.length, 1);
  assert.equal(response.data.visits[0].id, 5);
  assert.equal(response.data.visits[0].overdue, false);
  assert.equal(response.data.visits[0].hostTimeZone, response.data.hostTimeZone);
  assert.deepEqual(response.data.pagination, { total: 1, page: 1, limit: 20, totalPages: 1 });
  assert.equal('data' in response.data, false);

  findAndCount.mock.mockImplementation(async () => ({ rows: [], count: 0 }));
  await controller.today(request, res, next);
  assert.deepEqual(response.data.visits, []);
  assert.equal(response.data.pagination.total, 0);
});

test('Admin visit lists expose creator names without changing app creator IDs', async (t) => {
  const fixture = assignmentFixture(t);
  const admin = { ...assignmentAdmin, apiScope: 'admin' };
  const app = { ...assignmentAdmin, apiScope: 'app' };
  const rows = [
    { toJSON: () => ({ id: 1, createdBy: 7, creator: { name: 'Creator' }, scheduledDate: 1796178600, status: 'SCHEDULED' }) },
    { toJSON: () => ({ id: 2, createdBy: null, creator: null, scheduledDate: 1796178600, status: 'SCHEDULED' }) },
    { toJSON: () => ({ id: 3, createdBy: 8, creator: null, scheduledDate: 1796178600, status: 'SCHEDULED' }) },
    { beatPlanId: 11, toJSON: () => ({ id: 4, createdBy: null, creator: null,
      beatPlan: { timeZone: 'UTC' }, scheduledDate: 1796178600, status: 'SCHEDULED' }) },
    { beatPlanId: 11, toJSON: () => ({ id: 5, createdBy: 7, creator: { name: 'Creator' },
      beatPlan: { timeZone: 'UTC', name: 'North Route' }, scheduledDate: 1796178600, status: 'SCHEDULED' }) },
  ];
  const query = t.mock.method(fixture.plans, 'findAndCount', async (...args) => ({
    rows: args[6] ? rows : rows.map((row) => ({
      beatPlanId: row.beatPlanId,
      toJSON: () => { const data = row.toJSON(); delete data.creator; return data; },
    })),
    count: rows.length,
  }));
  for (const action of [
    (actor) => visitPlanService.list(actor, {}, 'today'),
    (actor) => visitPlanService.list(actor, {}, 'upcoming'),
    (actor) => visitPlanService.overdue(actor, {}),
    (actor) => visitPlanService.plans(actor, {}),
  ]) {
    const result = await action(admin);
    assert.deepEqual(result.visits.map((visit) => visit.createdBy),
      ['Creator', 'SYSTEM', null, 'Beat Plan', 'Beat Plan: North Route']);
    assert.ok(result.visits.every((visit) => !Object.hasOwn(visit, 'creator')));
    assert.equal(query.mock.calls.at(-1).arguments[6], true);
  }
  for (const action of [
    (actor) => visitPlanService.list(actor, {}, 'today'),
    (actor) => visitPlanService.list(actor, {}, 'upcoming'),
    (actor) => visitPlanService.overdue(actor, {}),
  ]) {
    const result = await action(app);
    assert.deepEqual(result.visits.map((visit) => visit.createdBy), [7, null, 8, null, 7]);
    assert.equal(query.mock.calls.at(-1).arguments[6], false);
  }
});

test('Today passes its global ordering and pagination to the database query', async (t) => {
  const db = require('../../src/models').default;
  const { Op } = require('sequelize');
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  const query = t.mock.method(db.VisitPlan, 'findAndCountAll', async () => ({ rows: [], count: 0 }));

  await visitPlanService.list(
    { id: 42, hostId: 1, isFieldAppUser: 1 },
    { page: 2, limit: 2, assignedUserId: 42, status: ['SCHEDULED', 'IN_PROGRESS'], search: 'Store' },
    'today'
  );

  const options = query.mock.calls[0].arguments[0];
  assert.equal(options.where.hostId, 1);
  assert.equal(options.where.isDeleted, 0);
  assert.equal(options.where.assignedUserId, 42);
  assert.deepEqual(options.where.status[Op.in], ['SCHEDULED', 'IN_PROGRESS']);
  assert.equal(options.where['$customer.customerName$'][Op.like], '%Store%');
  assert.ok(Number.isInteger(options.where.scheduledDate));
  assert.equal(options.limit, 2);
  assert.equal(options.offset, 2);
  assert.equal(options.order[0][0].val, 'CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END');
  assert.equal(options.order[0][1], 'ASC');
  assert.deepEqual(options.order.slice(1), [
    ['scheduledDate', 'ASC'], ['scheduledTime', 'ASC'], ['createdAt', 'ASC'], ['id', 'ASC'],
  ]);
  const sql = db.sequelize.getQueryInterface().queryGenerator.selectQuery(
    db.VisitPlan.tableName,
    { attributes: ['id', 'scheduledTime', 'scheduledDate', 'createdAt'], order: options.order, limit: options.limit, offset: options.offset },
    db.VisitPlan
  );
  assert.match(sql, /ORDER BY CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END ASC, `VisitPlan`\.`scheduledDate` ASC, `VisitPlan`\.`scheduledTime` ASC, `VisitPlan`\.`createdAt` ASC, `VisitPlan`\.`id` ASC LIMIT 2, 2;/);
});

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && error.code !== 'MODULE_NOT_FOUND') throw error;
}

test('Today SQL orders timed and date-only visits across pages with stable tie-breakers', {
  skip: !DatabaseSync ? 'Requires Node.js with node:sqlite for an isolated in-memory SQL test' : false,
}, async (t) => {
  const db = require('../../src/models').default;
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec('CREATE TABLE wd_customer_visit_plans (id INTEGER PRIMARY KEY, scheduledDate INTEGER NOT NULL, scheduledTime TEXT, createdAt INTEGER NOT NULL)');
  const insert = memory.prepare('INSERT INTO wd_customer_visit_plans VALUES (?, ?, ?, ?)');
  for (const [id, time, createdAt] of [
    [14, null, 2], [4, '11:30', 2], [1, '08:00', 1], [3, '11:30', 1],
    [11, null, 1], [2, '11:30', 1], [10, null, 1], [5, '10:00', 1],
  ]) {
    insert.run(id, 1, time, createdAt);
  }
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  t.mock.method(db.VisitPlan, 'findAndCountAll', async (options) => {
    const sql = db.sequelize.getQueryInterface().queryGenerator.selectQuery(
      db.VisitPlan.tableName,
      {
        attributes: ['id', 'scheduledTime', 'scheduledDate', 'createdAt'],
        order: options.order,
        limit: options.limit,
        offset: options.offset,
      },
      db.VisitPlan
    );
    return {
      count: 8,
      rows: memory.prepare(sql).all().map((row) => ({ toJSON: () => ({ ...row }) })),
    };
  });

  const pages = [];
  for (let page = 1; page <= 4; page++) {
    const result = await visitPlanService.list(
      { id: 42, hostId: 1, isFieldAppUser: 1 },
      { page, limit: 2, assignedUserId: 42 },
      'today'
    );
    assert.deepEqual(result.pagination, { total: 8, page, limit: 2, totalPages: 4 });
    pages.push(result.visits.map((visit) => visit.id));
  }
  assert.deepEqual(pages, [[1, 5], [2, 3], [4, 10], [11, 14]]);
});

test('Today formats visit dates and timestamps using host settings without changing other fields', async (t) => {
  const db = require('../../src/models').default;
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const controller = require('../../src/modules/staff/controllers/visit-plan.controller').default;
  t.mock.method(db.HostSettings, 'findAll', async () => [
    { settingName: 'timezone', settingValue: 'America/New_York' },
    { settingName: 'dateFormat', settingValue: 'YYYY/MM/DD' },
    { settingName: 'dateTimeFormat', settingValue: 'YYYY/MM/DD HH:mm' },
  ]);
  t.mock.method(repository, 'findAndCount', async () => ({
    rows: [{ toJSON: () => ({
      id: 5,
      assignedUserId: '42',
      scheduledDate: '1795669200',
      scheduledTime: '10:30',
      checkInAt: '1795673700',
      completedAt: null,
      createdAt: 1795673700,
      updatedAt: null,
    }) }],
    count: 1,
  }));
  let response;
  await controller.today(
    { user: { id: 42, hostId: 1, isFieldAppUser: 1 }, body: {} },
    { json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  const visit = response.data.visits[0];
  assert.equal(visit.scheduledDate, 1795669200);
  assert.equal(visit.scheduledDateFormatted, '2026/11/26');
  assert.equal(visit.createdAt, '2026/11/26 01:15');
  assert.equal(visit.checkInAt, '2026/11/26 01:15');
  assert.equal(visit.updatedAt, null);
  assert.equal(visit.completedAt, null);
  assert.equal(visit.scheduledTime, '10:30');
  assert.equal(visit.assignedUserId, '42');
  assert.equal(response.data.hostTimeZone, 'America/New_York');
});

test('Upcoming and overdue responses use visits and host-formatted dates', async (t) => {
  const db = require('../../src/models').default;
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const controller = require('../../src/modules/staff/controllers/visit-plan.controller').default;
  t.mock.method(db.HostSettings, 'findAll', async () => [
    { settingName: 'timezone', settingValue: 'America/New_York' },
    { settingName: 'dateFormat', settingValue: 'YYYY/MM/DD' },
    { settingName: 'dateTimeFormat', settingValue: 'YYYY/MM/DD HH:mm' },
  ]);
  t.mock.method(repository, 'findAndCount', async () => ({
    rows: [{ toJSON: () => ({ id: 5, scheduledDate: '1795669200', createdAt: 1795673700 }) }],
    count: 1,
  }));
  let response;
  for (const endpoint of ['upcoming', 'overdue']) {
    await controller[endpoint](
      { user: { id: 42, hostId: 1, isFieldAppUser: 1 }, body: {} },
      { json: (payload) => { response = payload; } },
      (error) => { throw error; }
    );
    assert.equal(response.data.visits[0].scheduledDate, 1795669200);
    assert.equal(response.data.visits[0].scheduledDateFormatted, '2026/11/26');
    assert.equal(response.data.visits[0].createdAt, '2026/11/26 01:15');
    assert.equal(response.data.visits[0].overdue, endpoint === 'overdue');
    assert.equal('data' in response.data, false);
  }
});

test('Empty upcoming and overdue responses retain visits and pagination', async (t) => {
  const db = require('../../src/models').default;
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const controller = require('../../src/modules/staff/controllers/visit-plan.controller').default;
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  t.mock.method(repository, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const endpoint of ['upcoming', 'overdue']) {
    let response;
    await controller[endpoint](
      { user: { id: 42, hostId: 1, isFieldAppUser: 1 }, body: { page: 2, limit: 10 } },
      { json: (payload) => { response = payload; } },
      (error) => { throw error; }
    );
    assert.deepEqual(response.data.visits, []);
    assert.deepEqual(response.data.pagination, { total: 0, page: 2, limit: 10, totalPages: 0 });
  }
});

test('Visit sorting expression puts timed visits before date-only visits deterministically', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(
    'src/modules/staff/services/visit-plan.service.ts',
    'utf8'
  );
  assert.match(source, /CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END/);
  assert.match(source, /'scheduledDate', 'ASC'/);
  assert.match(source, /'scheduledTime', 'ASC'/);
  assert.match(source, /'createdAt', 'ASC'/);
  assert.match(source, /'id', 'ASC'/);
});

test('Other app users follow existing customer assignment visibility', async () => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const originalAssignments = repository.findCustomerAssignments;
  repository.findCustomerAssignments = async () => [{ userId: 43 }];
  try {
    await assert.rejects(
      () =>
        visitPlanService.ensureCustomerAccessible(
          { id: 42, hostId: 1, isFieldAppUser: 0, isAdminUser: 0 },
          125
        ),
      (error) => error.statusCode === 403
    );
  } finally {
    repository.findCustomerAssignments = originalAssignments;
  }
});

test('Reschedule retains creator and records the acting user', async () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(
    'src/modules/staff/services/visit-plan.service.ts',
    'utf8'
  );
  assert.match(source, /createdByUserId: user\.id/);
  assert.match(source, /performedBy: user\.id/);
  assert.doesNotMatch(source, /createdByUserId:\s*plan\.assignedUserId/);
});

test('Assigned field employee is used for list visibility', () => {
  const source = require('node:fs').readFileSync(
    'src/modules/staff/services/visit-plan.service.ts',
    'utf8'
  );
  assert.match(source, /where\.assignedUserId = user\.id/);
  assert.match(source, /createdByUserId: user\.id/);
  assert.match(source, /assignedUserId/);
});

function assignmentFixture(t, initialAssignments = [42, 7, 8], hostSettings = []) {
  const db = require('../../src/models').default;
  const plans = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const customers = require('../../src/modules/master/repositories/customer.repository').default;
  let state = {
    assignments: [...initialAssignments],
    plans: [],
    history: [],
  };
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const permissions = new Set(['SCHEDULE_VISIT', 'RESCHEDULE_VISIT', 'CUSTOMER_ASSIGNMENT']);
  const eligibility = require('../../src/modules/auth/services/assignment-eligibility.service').default;
  const notifications = {
    scheduled: t.mock.method(visitNotifications, 'notifyVisitScheduled', async () => {}),
    rescheduled: t.mock.method(visitNotifications, 'notifyVisitRescheduled', async () => {}),
  };
  const permissionChecks = t.mock.method(eligibility, 'isUserEligible', async (payload) => {
    assert.equal(payload.hostId, 1);
    assert.equal(payload.transaction, transaction);
    return payload.actorId === payload.targetUserId || permissions.has(payload.action);
  });
  t.mock.method(db.sequelize, 'transaction', async (callback) => {
    const staged = structuredClone(state);
    transaction.state = staged;
    transaction.customerLocked = false;
    const result = await callback(transaction);
    state = staged;
    return result;
  });
  t.mock.method(db.HostSettings, 'findAll', async () => hostSettings);
  t.mock.method(plans, 'resolveCustomer', async (hostId, customerId) =>
    hostId === 1 && customerId === 125
      ? {
          id: 125,
          localId: 'customer-125',
          customerName: 'Acme Retail',
          toJSON: () => ({ id: 125, localId: 'customer-125', customerName: 'Acme Retail' }),
        }
      : null
  );
  t.mock.method(plans, 'findCustomerAssignments', async (_hostId, _customerId, tx, lock) => {
    if (lock) assert.equal(tx.customerLocked, true);
    return (tx ? tx.state : state).assignments.map((userId) => ({ userId }));
  });
  t.mock.method(plans, 'findUser', async (hostId, userId) =>
    hostId === 1 && [42, 43].includes(userId)
      ? { id: userId, hostId: 1, isDeleted: 0, accountStatus: 'ACTIVE', isFieldAppUser: 1 }
      : null
  );
  t.mock.method(plans, 'findDuplicate', async () => null);
  t.mock.method(plans, 'create', async (payload, tx) => {
    const plan = { ...payload, id: 501 };
    tx.state.plans.push(plan);
    return { ...plan, toJSON: () => ({ ...plan, createdBy: plan.createdByUserId }) };
  });
  t.mock.method(plans, 'historyCreate', async (payload, tx) => {
    tx.state.history.push({ ...payload });
  });
  t.mock.method(plans, 'findById', async (hostId, visitId, tx) => {
    const plan = (tx ? tx.state : state).plans.find((row) => row.hostId === hostId && row.id === visitId);
    return plan && Object.defineProperty(plan, 'toJSON', {
      value: () => ({ ...plan, createdBy: plan.createdByUserId, toJSON: undefined }),
      configurable: true,
    });
  });
  t.mock.method(plans, 'updateVisit', async (plan, payload) => Object.assign(plan, payload));
  t.mock.method(customers, 'lockCustomerForAssignment', async (hostId, customerId, tx) => {
    assert.equal(tx, transaction);
    tx.customerLocked = true;
    return hostId === 1 && customerId === 125 ? { id: customerId } : null;
  });
  t.mock.method(customers, 'getCustomerUserAssignments', async (_payload, tx) => {
    assert.equal(tx, transaction);
    return tx.state.assignments.map((userId) => ({ userId }));
  });
  t.mock.method(customers, 'saveCustomerUserAssignments', async (payload, tx) => {
    assert.equal(tx, transaction);
    tx.state.assignments.push(...payload.userIds);
  });
  return { plans, permissions, permissionChecks, notifications, transaction, getState: () => state };
}

const assignmentAdmin = {
  id: 7, hostId: 1, isAdminUser: 1, isFieldAppUser: 0, userAccess: { allowedUserIds: null },
};
const adminContext = { isAdminUser: true, isTeamLeader: false, allowedUsers: [] };
const scheduleInput = {
  customerId: 125,
  customerLocalId: 'customer-125',
  assignedUserId: 43,
  scheduledDate: '2026-11-27',
};

test('Schedule stores the authenticated creator instead of request-supplied IDs', async (t) => {
  const fixture = assignmentFixture(t);
  for (const actor of [
    { ...assignmentAdmin, apiScope: 'admin' },
    { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1, apiScope: 'app' },
  ]) {
    const result = await visitPlanService.schedule(actor, {
      ...scheduleInput, createdBy: 99, createdByUserId: 99,
    });
    const plan = fixture.getState().plans.at(-1);
    assert.equal(plan.createdByUserId, actor.id);
    assert.equal(Object.hasOwn(plan, 'createdBy'), false);
    assert.equal(result.createdByUserId, actor.id);
    assert.equal(result.createdBy, actor.id);
  }
});

test('Visit Plan creator migration renames the column and preserves guards on retries and rollback', async () => {
  const migration = require('../../src/migrations/20261226160000-rename-visit-plan-creator');
  const columns = { createdBy: { type: 'BIGINT(20)', allowNull: true } };
  const body = (column) => 'BEGIN IF (NEW.beatPlanId IS NULL) <> (NEW.beatPlanOccurrenceId IS NULL) OR ' +
    `(NEW.beatPlanId IS NULL AND NEW.${column} IS NULL) THEN ` +
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid Visit Plan creator or Beat references'; END IF; END";
  const triggers = new Map([
    ['trg_visit_creator_insert', { EVENT_OBJECT_TABLE: 'wd_customer_visit_plans', ACTION_TIMING: 'BEFORE',
      EVENT_MANIPULATION: 'INSERT', ACTION_STATEMENT: body('createdBy') }],
    ['trg_visit_creator_update', { EVENT_OBJECT_TABLE: 'wd_customer_visit_plans', ACTION_TIMING: 'BEFORE',
      EVENT_MANIPULATION: 'UPDATE', ACTION_STATEMENT: body('createdBy') }],
  ]);
  let renames = 0;
  let failRename = true;
  const qi = {
    describeTable: async () => columns,
    sequelize: { query: async (sql, options) => {
      if (sql.startsWith('SELECT ')) return triggers.has(options.replacements.name) ? [triggers.get(options.replacements.name)] : [];
      if (sql.startsWith('DROP TRIGGER')) triggers.delete(sql.match(/`([^`]+)`/)[1]);
      else if (sql.startsWith('CREATE TRIGGER')) {
        const [, name, event, statement] = sql.match(/CREATE TRIGGER `([^`]+)` BEFORE (INSERT|UPDATE) ON `wd_customer_visit_plans` FOR EACH ROW (.*)/);
        triggers.set(name, { EVENT_OBJECT_TABLE: 'wd_customer_visit_plans', ACTION_TIMING: 'BEFORE',
          EVENT_MANIPULATION: event, ACTION_STATEMENT: statement });
      } else {
        if (failRename) throw new Error('injected rename failure');
        const [, from, to] = sql.match(/CHANGE COLUMN `([^`]+)` `([^`]+)` BIGINT NULL AFTER `createdAt`/);
        columns[to] = columns[from];
        delete columns[from];
        renames += 1;
      }
    } },
  };
  await assert.rejects(migration.up(qi), /injected rename failure/);
  assert.ok([...triggers.values()].every((trigger) => trigger.ACTION_STATEMENT === body('createdBy')));
  failRename = false;
  await migration.up(qi);
  await migration.up(qi);
  assert.ok([...triggers.values()].every((trigger) => trigger.ACTION_STATEMENT === body('createdByUserId')));
  await migration.down(qi);
  await migration.down(qi);
  assert.equal(renames, 2);
  assert.ok([...triggers.values()].every((trigger) => trigger.ACTION_STATEMENT === body('createdBy')));
  columns.createdByUserId = { type: 'BIGINT', allowNull: true };
  await assert.rejects(migration.up(qi), /Both Visit Plan creator columns/);
});

const permissionActor = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
const moveInput = { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved', idempotencyKey: 'move-key', expectedRevision: 0 };

test('Admin visit writes enforce the leader scope for existing and new assignees', async (t) => {
  const fixture = assignmentFixture(t);
  const leader = { id: 7, hostId: 1, apiScope: 'admin', isTeamLeader: true, userAccess: { allowedUserIds: [43] } };
  await assert.rejects(visitPlanService.schedule(leader, { ...scheduleInput, assignedUserId: 42 }), { statusCode: 403 });
  assert.equal(fixture.getState().plans.length, 0);
  await visitPlanService.schedule(leader, scheduleInput);
  await assert.rejects(
    visitPlanService.reschedule(leader, { ...moveInput, idempotencyKey: undefined, assignedUserId: 42 }),
    { statusCode: 403 }
  );
  assert.equal(fixture.getState().plans[0].assignedUserId, 43);
  const restricted = { ...leader, userAccess: { allowedUserIds: [42] } };
  await assert.rejects(visitPlanService.details(restricted, { visitId: 501 }), { statusCode: 403 });
  await assert.rejects(visitPlanService.cancel(restricted, { visitId: 501, remarks: 'Cancel' }), { statusCode: 403 });
  await assert.rejects(
    visitPlanService.reschedule(restricted, { ...moveInput, idempotencyKey: undefined, assignedUserId: 42 }),
    { statusCode: 403 }
  );
  assert.equal(fixture.getState().plans[0].status, 'SCHEDULED');
});

test('Admin visit schedule retries cannot return a visit after its assignee leaves scope', async (t) => {
  const fixture = assignmentFixture(t);
  const body = { ...scheduleInput, idempotencyKey: 'visit-scope-retry' };
  t.mock.method(fixture.plans, 'findIdempotent', async (_hostId, key, tx) => {
    const plan = (tx ? tx.state : fixture.getState()).plans.find((item) => item.idempotencyKey === key);
    return plan && { ...plan, toJSON: () => ({ ...plan }) };
  });
  const leader = { id: 7, hostId: 1, apiScope: 'admin', isTeamLeader: true, userAccess: { allowedUserIds: [43] } };
  await visitPlanService.schedule(leader, body);
  fixture.getState().plans[0].isDeleted = 0;
  await assert.rejects(
    visitPlanService.schedule({ ...leader, userAccess: { allowedUserIds: [] } }, body),
    { statusCode: 403 }
  );
});

test('Admin reschedule retries cannot expose a result for a removed assignee', async (t) => {
  const fixture = assignmentFixture(t);
  let operation;
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => operation ?? null);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async (value) => { operation = value; });
  const leader = { id: 7, hostId: 1, apiScope: 'admin', isTeamLeader: true, userAccess: { allowedUserIds: [43] } };
  await visitPlanService.schedule(leader, scheduleInput);
  await visitPlanService.reschedule(leader, moveInput);
  operation.result = JSON.stringify({ ...JSON.parse(operation.result), assignedUserId: 42 });
  await assert.rejects(visitPlanService.reschedule(leader, moveInput), { statusCode: 403 });
});

async function prepareMoveFixture(t, assignedUserId = 43, assignments) {
  const fixture = assignmentFixture(t, assignments);
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => null);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async () => {});
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId });
  fixture.getState().plans[0].rescheduleRevision = 0;
  return fixture;
}

for (const method of ['reschedule', 'rescheduleV2']) {
  test(`${method} preserves a generated Visit Plan's Beat references`, async (t) => {
    const fixture = await prepareMoveFixture(t);
    Object.assign(fixture.getState().plans[0], { beatPlanId: 100, beatPlanOccurrenceId: 102 });
    await visitPlanService[method](permissionActor, {
      ...moveInput,
      assignedUserId: 43,
      ...(method === 'reschedule' ? { idempotencyKey: undefined } : {}),
    });
    const plan = fixture.getState().plans[0];
    assert.equal(plan.beatPlanId, 100);
    assert.equal(plan.beatPlanOccurrenceId, 102);
    assert.equal(plan.rescheduleRevision, 1);
  });
}

test('Self scheduling needs no rules, including for a non-field-app actor', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.permissions.clear();
  fixture.plans.findUser.mock.mockImplementation(async (_hostId, userId, _tx, requireFieldAppUser) => {
    assert.equal(requireFieldAppUser, false);
    return { id: userId, hostId: 1, accountStatus: 'ACTIVE', isDeleted: 0, isFieldAppUser: 0 };
  });
  await visitPlanService.schedule({ ...permissionActor, isFieldAppUser: 0 }, { ...scheduleInput, assignedUserId: 42 });
  assert.equal(fixture.getState().plans[0].assignedUserId, 42);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.deepEqual(fixture.permissionChecks.mock.calls.map((call) => call.arguments[0].action), ['SCHEDULE_VISIT']);
});

test('Schedule permission uses authenticated scope and is independent of customer assignment', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.permissions.clear();
  await assert.rejects(visitPlanService.schedule(permissionActor, scheduleInput), { statusCode: 403, code: 'TEAM_ASSIGNMENT_FORBIDDEN' });
  fixture.permissions.add('SCHEDULE_VISIT');
  await assert.rejects(visitPlanService.schedule(permissionActor, {
    ...scheduleInput, hostId: 2, userId: 43, actorId: 43,
  }), { statusCode: 403, code: 'TEAM_ASSIGNMENT_FORBIDDEN' });
  assert.deepEqual(fixture.getState().plans, []);
  assert.deepEqual(fixture.getState().history, []);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  fixture.permissions.add('CUSTOMER_ASSIGNMENT');
  await visitPlanService.schedule(permissionActor, scheduleInput);
  assert.equal(fixture.getState().plans[0].assignedUserId, 43);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8, 43]);
  assert.ok(fixture.permissionChecks.mock.calls.every((call) => call.arguments[0].actorId === 42));
});

test('Visit schedule and reschedule pushes go to other assignees after commit only', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.notifications.scheduled.mock.mockImplementation(async (visit, actorUserId) => {
    assert.equal(fixture.getState().plans.length, 1);
    assert.equal(fixture.getState().history.length, 1);
    assert.equal(visit.id, 501);
    assert.equal(visit.assignedUserId, 43);
    assert.equal(visit.customerName, 'Acme Retail');
    assert.equal(typeof visit.scheduledDateFormatted, 'string');
    assert.equal(actorUserId, assignmentAdmin.id);
  });
  fixture.notifications.rescheduled.mock.mockImplementation(async (visit, actorUserId) => {
    assert.equal(fixture.getState().history.length, 3);
    assert.equal(visit.assignedUserId, 43);
    assert.equal(visit.customerName, 'Acme Retail');
    assert.equal(actorUserId, assignmentAdmin.id);
  });

  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  assert.equal(fixture.notifications.scheduled.mock.callCount(), 1);

  await visitPlanService.reschedule(
    { id: 43, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 },
    { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved by assignee' }
  );
  assert.equal(fixture.notifications.rescheduled.mock.callCount(), 0);

  await visitPlanService.reschedule(
    assignmentAdmin,
    { visitId: 501, scheduledDate: '2026-11-29', remarks: 'Moved by admin' }
  );
  assert.equal(fixture.notifications.rescheduled.mock.callCount(), 1);

  let operation = null;
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => operation);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async (payload) => {
    operation = { ...payload };
  });
  fixture.notifications.rescheduled.mock.mockImplementation(async (visit, actorUserId) => {
    assert.equal(fixture.getState().history.length, 4);
    assert.equal(visit.assignedUserId, 43);
    assert.equal(visit.customerName, 'Acme Retail');
    assert.equal(typeof visit.scheduledDateFormatted, 'string');
    assert.equal(visit.scheduledTime, '12:00');
    assert.equal(actorUserId, assignmentAdmin.id);
  });
  const rescheduleV2Body = {
    visitId: 501,
    assignedUserId: 43,
    scheduledDate: '2026-11-30',
    scheduledTime: '12:00',
    remarks: 'Moved with revision check',
    idempotencyKey: 'visit-v2-501',
    expectedRevision: fixture.getState().plans[0].rescheduleRevision,
  };
  await visitPlanService.rescheduleV2(assignmentAdmin, rescheduleV2Body);
  assert.equal(fixture.notifications.rescheduled.mock.callCount(), 2);
  await visitPlanService.rescheduleV2(assignmentAdmin, rescheduleV2Body);
  assert.equal(fixture.notifications.rescheduled.mock.callCount(), 2);
});

for (const assignments of [[], [42, 43]]) {
  test(`Scheduling skips customer permission when assignments are ${assignments.length ? 'already present' : 'open'}`, async (t) => {
    const fixture = assignmentFixture(t, assignments);
    fixture.permissions.delete('CUSTOMER_ASSIGNMENT');
    await visitPlanService.schedule(permissionActor, scheduleInput);
    assert.deepEqual(fixture.getState().assignments, assignments);
    assert.deepEqual(fixture.permissionChecks.mock.calls.map((call) => call.arguments[0].action), ['SCHEDULE_VISIT']);
  });
}

for (const method of ['reschedule', 'rescheduleV2']) {
  test(`${method}: unchanged other-user assignees still require reschedule permission`, async (t) => {
    const fixture = await prepareMoveFixture(t);
    fixture.permissions.delete('RESCHEDULE_VISIT');
    const body = method === 'reschedule' ? moveInput : { ...moveInput, assignedUserId: 43 };
    await assert.rejects(visitPlanService[method](permissionActor, body), { statusCode: 403, code: 'TEAM_ASSIGNMENT_FORBIDDEN' });
    assert.equal(fixture.getState().plans[0].rescheduleRevision, 0);
    assert.equal(fixture.getState().history.length, 1);
    fixture.permissions.add('RESCHEDULE_VISIT');
    fixture.permissions.delete('CUSTOMER_ASSIGNMENT');
    await visitPlanService[method](permissionActor, body);
    assert.equal(fixture.getState().plans[0].rescheduleRevision, 1);
    assert.ok(fixture.permissionChecks.mock.calls.every((call) => call.arguments[0].action === 'RESCHEDULE_VISIT'));
  });

  test(`${method}: new assignees need both independent permissions before any writes`, async (t) => {
    const fixture = await prepareMoveFixture(t, 42);
    fixture.permissions.clear();
    fixture.permissions.add('CUSTOMER_ASSIGNMENT');
    await assert.rejects(visitPlanService[method](permissionActor, { ...moveInput, assignedUserId: 43 }), { statusCode: 403 });
    fixture.permissions.clear();
    fixture.permissions.add('RESCHEDULE_VISIT');
    await assert.rejects(visitPlanService[method](permissionActor, { ...moveInput, assignedUserId: 43 }), { statusCode: 403 });
    assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
    assert.equal(fixture.getState().plans[0].assignedUserId, 42);
    assert.equal(fixture.getState().history.length, 1);
    fixture.permissions.add('CUSTOMER_ASSIGNMENT');
    await visitPlanService[method](permissionActor, { ...moveInput, assignedUserId: 43 });
    assert.equal(fixture.getState().plans[0].assignedUserId, 43);
    assert.deepEqual(fixture.getState().assignments, [42, 7, 8, 43]);
  });

  for (const assignedUserId of [42, 43]) {
    test(`${method}: retaining or changing to self needs no team rules (previous assignee ${assignedUserId})`, async (t) => {
      const fixture = await prepareMoveFixture(t, assignedUserId);
      fixture.permissions.clear();
      await visitPlanService[method](permissionActor, { ...moveInput, assignedUserId: 42 });
      assert.equal(fixture.getState().plans[0].assignedUserId, 42);
      assert.equal(fixture.getState().history[1].performedBy, 42);
      assert.ok(fixture.permissionChecks.mock.calls.every((call) => call.arguments[0].targetUserId === 42));
    });
  }

  test(`${method}: self eligibility cannot bypass customer access or host isolation`, async (t) => {
    const fixture = await prepareMoveFixture(t);
    fixture.permissions.clear();
    await assert.rejects(visitPlanService[method]({ ...permissionActor, id: 44 }, { ...moveInput, assignedUserId: 44 }), { statusCode: 403 });
    await assert.rejects(visitPlanService[method]({ ...permissionActor, hostId: 2 }, { ...moveInput, assignedUserId: 42 }), { statusCode: 404 });
    await assert.rejects(visitPlanService[method](permissionActor, { ...moveInput, assignedUserId: 99 }), { statusCode: 400 });
    assert.equal(fixture.getState().history.length, 1);
    assert.equal(fixture.permissionChecks.mock.callCount(), 0);
  });

  test(`${method}: successful replays remain valid after permission revocation`, async (t) => {
    const fixture = await prepareMoveFixture(t);
    let operation;
    fixture.plans.findRescheduleOperation.mock.mockImplementation(async () => operation ?? null);
    fixture.plans.createRescheduleOperation.mock.mockImplementation(async (payload) => { operation = payload; });
    const body = { ...moveInput, assignedUserId: 43 };
    const first = await visitPlanService[method](permissionActor, body);
    delete fixture.getState().plans[0].toJSON;
    const checks = fixture.permissionChecks.mock.callCount();
    fixture.permissions.clear();
    assert.deepEqual(await visitPlanService[method](permissionActor, body), JSON.parse(JSON.stringify(first)));
    assert.equal(fixture.permissionChecks.mock.callCount(), checks);
    assert.equal(fixture.getState().history.length, 2);
  });
}

test('Host Admin override skips team checks but preserves existing customer restrictions', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.permissions.clear();
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  await visitPlanService.reschedule(assignmentAdmin, { ...moveInput, assignedUserId: 42, idempotencyKey: undefined });
  assert.equal(fixture.permissionChecks.mock.callCount(), 0);
  delete fixture.getState().plans[0].toJSON;
  await assert.rejects(visitPlanService.schedule({ ...assignmentAdmin, id: 99 }, scheduleInput), { statusCode: 403 });
});

test('Customer auto-assignment authorizes self only at the locked insertion point', async (t) => {
  const fixture = assignmentFixture(t, [43]);
  fixture.permissions.clear();
  await require('../../src/models').default.sequelize.transaction(async (transaction) => {
    await visitPlanService.assignVisitUserToCustomer(permissionActor, 125, 42, transaction);
  });
  assert.deepEqual(fixture.getState().assignments, [43, 42]);
  assert.deepEqual(fixture.permissionChecks.mock.calls.map((call) => call.arguments[0].action), ['CUSTOMER_ASSIGNMENT']);
});

test('V2 revision rejection preserves its recorded outcome without running mutation permissions', async (t) => {
  const fixture = await prepareMoveFixture(t);
  fixture.permissions.clear();
  const result = await visitPlanService.rescheduleV2(permissionActor, { ...moveInput, assignedUserId: 43, expectedRevision: 1 });
  assert.equal(result.outcome, 'rejected');
  assert.equal(result.reason, 'REVISION_CONFLICT');
  assert.equal(fixture.plans.createRescheduleOperation.mock.callCount(), 1);
  assert.equal(fixture.permissionChecks.mock.callCount(), 0);
  assert.equal(fixture.getState().plans[0].rescheduleRevision, 0);
});

test('Schedule replay remains valid after team permission revocation without repeating assignments', async (t) => {
  const fixture = assignmentFixture(t);
  let original;
  t.mock.method(fixture.plans, 'findIdempotent', async () => original ? {
    ...original, isDeleted: 0, toJSON: () => ({ ...original }),
  } : null);
  const body = { ...scheduleInput, idempotencyKey: 'self-bound-schedule' };
  await visitPlanService.schedule(permissionActor, body);
  original = fixture.getState().plans[0];
  const checks = fixture.permissionChecks.mock.callCount();
  fixture.permissions.clear();
  const replay = await visitPlanService.schedule(permissionActor, body);
  assert.equal(replay.id, original.id);
  assert.equal(replay.createdByUserId, permissionActor.id);
  assert.equal(fixture.permissionChecks.mock.callCount(), checks);
  assert.equal(fixture.getState().history.length, 1);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8, 43]);
});

test('Visit Plan Postman requests retain authenticated write contracts in both collections', () => {
  const fs = require('node:fs');
  for (const [file, appName] of [
    ['Workdesk24_API_v3.postman_collection.json', 'App'],
    ['docs/WorkDesk24.postman_collection.json', 'App Routes'],
  ]) {
    const collection = JSON.parse(fs.readFileSync(file, 'utf8'));
    const routes = collection.item.find((item) => item.name === appName).item.find((item) => item.name === 'Visit Plans').item;
    for (const name of ['Schedule Visit', 'Reschedule Visit', 'Prepare Reschedule V2', 'Execute Reschedule V2']) {
      const { request } = routes.find((item) => item.name === name);
      assert.equal(request.method, 'POST');
      assert.equal(request.header.find((header) => header.key === 'Authorization').value, 'Bearer {{TOKEN}}');
      const payload = JSON.parse(request.body.raw);
      assert.equal(Object.hasOwn(payload, 'hostId'), false);
      assert.equal(Object.hasOwn(payload, 'userId'), false);
      if (name === 'Execute Reschedule V2') {
        assert.equal(typeof payload.expectedRevision, 'number');
        assert.ok(payload.idempotencyKey && payload.assignedUserId && payload.remarks);
      }
    }
  }
});

test('Keyed reschedule replays its saved result and rejects a different payload', async (t) => {
  const fixture = assignmentFixture(t);
  const user = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(user, scheduleInput);
  let operation = null;
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => operation);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async (payload) => {
    operation = { ...payload };
  });
  const body = {
    visitId: 501, scheduledDate: '2026-11-28', scheduledTime: '',
    assignedUserId: 43, remarks: 'Moved', idempotencyKey: 'operation-1',
  };
  const first = await visitPlanService.reschedule(user, body);
  const retry = await visitPlanService.reschedule(user, {
    ...body, visitId: '501', assignedUserId: '43', scheduledTime: null,
  });
  assert.deepEqual(retry, JSON.parse(JSON.stringify(first)));
  assert.equal(fixture.notifications.rescheduled.mock.callCount(), 1);
  assert.equal(fixture.getState().history.filter((event) => event.eventType === 'VISIT_RESCHEDULED').length, 1);
  await assert.rejects(
    visitPlanService.reschedule(user, { ...body, remarks: 'Different' }),
    { statusCode: 409, code: 'RESCHEDULE_IDEMPOTENCY_CONFLICT' }
  );
  fixture.getState().assignments = [7];
  await assert.rejects(visitPlanService.reschedule(user, body), { statusCode: 403 });
});

test('Reschedule operation migration creates an owner-scoped unique key', async () => {
  const migration = require('../../src/migrations/20261127080000-create-visit-plan-reschedule-operations');
  const Sequelize = require('sequelize');
  const calls = [];
  await migration.up({
    createTable: async (name, columns) => calls.push({ name, columns }),
    addIndex: async (name, columns, options) => calls.push({ name, columns, options }),
  }, Sequelize);
  assert.equal(calls[0].name, 'wd_visit_plan_reschedule_operations');
  assert.equal(calls[0].columns.requestHash.allowNull, false);
  assert.equal(calls[0].columns.result.allowNull, false);
  assert.deepEqual(calls[1].columns, ['hostId', 'userId', 'keyHash']);
  assert.equal(calls[1].options.unique, true);
});

test('Reschedule operation model matches the existing migration without extra lifecycle columns', () => {
  const model = require('../../src/models').VisitPlanRescheduleOperation;
  const attributes = model.getAttributes();
  assert.equal(model.getTableName(), 'wd_visit_plan_reschedule_operations');
  assert.equal(model.options.timestamps, false);
  assert.deepEqual(Object.keys(attributes).sort(), [
    'id', 'hostId', 'userId', 'visitId', 'keyHash', 'requestHash', 'result', 'createdAt',
  ].sort());
  for (const [column, table] of [
    ['hostId', 'wd_hosts'], ['userId', 'wd_users'], ['visitId', 'wd_customer_visit_plans'],
  ]) {
    assert.deepEqual(attributes[column].references, { model: table, key: 'id' });
    assert.equal(attributes[column].onDelete, 'RESTRICT');
    assert.equal(attributes[column].onUpdate, 'CASCADE');
  }
  assert.equal(attributes.result.type.toSql(), 'LONGTEXT');
  const index = model.options.indexes.find((entry) => entry.name === 'visit_plan_reschedule_owner_key');
  assert.deepEqual(index.fields, ['hostId', 'userId', 'keyHash']);
  assert.equal(index.unique, true);
});

test('Reschedule operation lookup uses the model with owner scoping and transaction locking', async (t) => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const db = require('../../src/models').default;
  const saved = { visitId: 501, requestHash: 'request-hash', result: '{"outcome":"confirmed"}' };
  const lookup = t.mock.method(db.VisitPlanRescheduleOperation, 'findOne', async () => saved);
  const rawQuery = t.mock.method(db.sequelize, 'query', async () => {
    assert.fail('Repository must use the operation model');
  });
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  assert.equal(await repository.findRescheduleOperation(1, 42, 'key-hash', transaction), saved);
  assert.deepEqual(lookup.mock.calls[0].arguments[0], {
    where: { hostId: 1, userId: 42, keyHash: 'key-hash' },
    attributes: ['visitId', 'requestHash', 'result'],
    transaction,
    lock: 'UPDATE',
    raw: true,
  });
  await repository.findRescheduleOperation(2, 43, 'other-key');
  assert.deepEqual(lookup.mock.calls[1].arguments[0].where, {
    hostId: 2, userId: 43, keyHash: 'other-key',
  });
  assert.equal(lookup.mock.calls[1].arguments[0].lock, undefined);
  assert.equal(lookup.mock.calls[1].arguments[0].transaction, undefined);
  lookup.mock.mockImplementation(async () => null);
  assert.equal(await repository.findRescheduleOperation(1, 42, 'missing'), null);
  assert.equal(rawQuery.mock.callCount(), 0);
});

test('Reschedule operation insertion uses the model and preserves transaction failures', async (t) => {
  const repository = require('../../src/modules/staff/repositories/visit-plan.repository').default;
  const db = require('../../src/models').default;
  const payload = {
    hostId: 1, userId: 42, visitId: 501, keyHash: 'key-hash', requestHash: 'request-hash',
    result: '{"outcome":"confirmed"}', createdAt: 1795795200,
  };
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const insert = t.mock.method(db.VisitPlanRescheduleOperation, 'create', async () => payload);
  const rawQuery = t.mock.method(db.sequelize, 'query', async () => {
    assert.fail('Repository must use the operation model');
  });
  await repository.createRescheduleOperation(payload, transaction);
  assert.deepEqual(insert.mock.calls[0].arguments, [payload, { transaction }]);
  const failure = new Error('injected persistence failure');
  insert.mock.mockImplementation(async () => { throw failure; });
  await assert.rejects(repository.createRescheduleOperation(payload, transaction), (error) => error === failure);
  assert.equal(rawQuery.mock.callCount(), 0);
});

test('Failure to record a keyed reschedule rolls back its mutation and history', async (t) => {
  const fixture = assignmentFixture(t);
  const user = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(user, scheduleInput);
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => null);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async () => { throw new Error('injected'); });
  await assert.rejects(visitPlanService.reschedule(user, {
    visitId: 501, scheduledDate: '2026-11-28', scheduledTime: '',
    assignedUserId: 43, remarks: 'Moved', idempotencyKey: 'operation-1',
  }));
  assert.equal(fixture.getState().history.filter((event) => event.eventType === 'VISIT_RESCHEDULED').length, 0);
  assert.equal(fixture.getState().plans[0].remarks, null);
});

test('Versioned reschedule acknowledges replay and persists stale-version rejection', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], [
    { settingName: 'timezone', settingValue: 'America/New_York' },
    { settingName: 'dateFormat', settingValue: 'MM/DD/YYYY' },
  ]);
  const user = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(user, scheduleInput);
  fixture.getState().plans[0].rescheduleRevision = 0;
  const operations = new Map();
  t.mock.method(fixture.plans, 'findRescheduleOperation', async (hostId, userId, keyHash) =>
    operations.get(`${hostId}:${userId}:${keyHash}`) ?? null
  );
  t.mock.method(fixture.plans, 'createRescheduleOperation', async (payload) => {
    operations.set(`${payload.hostId}:${payload.userId}:${payload.keyHash}`, { ...payload });
  });
  const body = {
    visitId: 501, scheduledDate: '2026-11-28', scheduledTime: '',
    assignedUserId: 43, remarks: 'Moved', idempotencyKey: 'first', expectedRevision: 0,
  };
  const first = await visitPlanService.rescheduleV2(user, body);
  assert.equal(first.outcome, 'confirmed');
  assert.equal(first.key, 'first');
  assert.equal(first.request.expectedRevision, 0);
  assert.equal(first.applied.revision, 1);
  assert.equal(first.applied.scheduledDate, body.scheduledDate);
  assert.equal(first.visit.scheduledDate, body.scheduledDate);
  delete fixture.getState().plans[0].toJSON;
  assert.deepEqual(await visitPlanService.rescheduleV2(user, body), JSON.parse(JSON.stringify(first)));
  delete fixture.getState().plans[0].toJSON;
  const other = { ...user, id: 7, isAdminUser: 1, isFieldAppUser: 0 };
  const stale = await visitPlanService.rescheduleV2(other, { ...body, idempotencyKey: 'second' });
  assert.equal(stale.outcome, 'rejected');
  assert.equal(stale.reason, 'REVISION_CONFLICT');
  delete fixture.getState().plans[0].toJSON;
  assert.deepEqual(await visitPlanService.rescheduleV2(other, { ...body, idempotencyKey: 'second' }), stale);
  delete fixture.getState().plans[0].toJSON;
  assert.equal(fixture.getState().history.filter((event) => event.eventType === 'VISIT_RESCHEDULED').length, 1);
  await assert.rejects(visitPlanService.rescheduleV2(user, { ...body, remarks: 'Changed' }), {
    statusCode: 409, code: 'RESCHEDULE_IDEMPOTENCY_CONFLICT',
  });
});

test('Versioned operation persistence failure rolls back visit, assignment and history', async (t) => {
  const fixture = assignmentFixture(t);
  const user = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(user, { ...scheduleInput, assignedUserId: 42 });
  fixture.getState().plans[0].rescheduleRevision = 0;
  const originalAssignments = [...fixture.getState().assignments];
  t.mock.method(fixture.plans, 'findRescheduleOperation', async () => null);
  t.mock.method(fixture.plans, 'createRescheduleOperation', async () => { throw new Error('injected'); });
  await assert.rejects(visitPlanService.rescheduleV2(user, {
    visitId: 501, scheduledDate: '2026-11-28', scheduledTime: '',
    assignedUserId: 43, remarks: 'Moved', idempotencyKey: 'key', expectedRevision: 0,
  }));
  assert.equal(fixture.getState().plans[0].rescheduleRevision, 0);
  assert.deepEqual(fixture.getState().assignments, originalAssignments);
  assert.equal(fixture.getState().history.filter((event) => event.eventType === 'VISIT_RESCHEDULED').length, 0);
});

test('Reschedule revision migration uses a non-null zero baseline', async () => {
  const migration = require('../../src/migrations/20261127090000-add-visit-plan-reschedule-revision');
  const calls = [];
  await migration.up({ addColumn: async (...args) => calls.push(args) }, require('sequelize'));
  assert.equal(calls[0][0], 'wd_customer_visit_plans');
  assert.equal(calls[0][1], 'rescheduleRevision');
  assert.equal(calls[0][2].allowNull, false);
  assert.equal(calls[0][2].defaultValue, 0);
});

const newYorkSettings = [
  { settingName: 'timezone', settingValue: 'America/New_York' },
  { settingName: 'dateFormat', settingValue: 'YYYY/MM/DD' },
  { settingName: 'dateTimeFormat', settingValue: 'YYYY/MM/DD HH:mm' },
];

test('Schedule and reschedule format response copies without changing stored timestamps', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], newYorkSettings);
  const scheduled = await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, scheduledTime: '10:30' });
  assert.equal(scheduled.scheduledDate, '2026/11/27');
  assert.equal(scheduled.scheduledTime, '10:30');
  assert.match(scheduled.createdAt, /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  assert.equal(typeof fixture.getState().plans[0].scheduledDate, 'number');
  assert.equal(typeof fixture.getState().plans[0].createdAt, 'number');

  const rescheduled = await visitPlanService.reschedule(
    assignmentAdmin,
    { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );
  assert.equal(rescheduled.scheduledDate, '2026/11/28');
  assert.equal(rescheduled.scheduledTime, null);
  assert.equal(rescheduled.createdBy, 7);
  assert.equal(typeof fixture.getState().plans[0].scheduledDate, 'number');
  assert.equal(typeof fixture.getState().history[1].oldScheduledDate, 'number');
});

test('Cancel formats timestamps while stored visit and history remain numeric', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], newYorkSettings);
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  const cancelled = await visitPlanService.cancel(assignmentAdmin, { visitId: 501, remarks: 'Cancelled' });
  assert.equal(cancelled.scheduledDate, '2026/11/27');
  assert.match(cancelled.cancelledAt, /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  assert.equal(typeof fixture.getState().plans[0].cancelledAt, 'number');
  assert.equal(typeof fixture.getState().history[1].eventAt, 'number');
});

test('Both idempotent schedule retry paths return formatted timestamps', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], newYorkSettings);
  const existing = {
    customerId: 125,
    createdByUserId: assignmentAdmin.id,
    isDeleted: 0,
    toJSON: () => ({ id: 501, customerId: 125, scheduledDate: '1795669200', createdAt: 1795673700 }),
  };
  let lookupCount = 0;
  let conflict = false;
  t.mock.method(fixture.plans, 'findIdempotent', async () => {
    lookupCount += 1;
    return conflict && lookupCount === 1 ? null : existing;
  });
  t.mock.method(fixture.plans, 'create', async () => {
    throw new (require('sequelize').UniqueConstraintError)();
  });
  for (conflict of [false, true]) {
    lookupCount = 0;
    const body = conflict ? { ...scheduleInput, idempotencyKey: 'key' } : { idempotencyKey: 'key' };
    existing.idempotencyRequestHash = visitPlanService.scheduleRequestHash(body);
    const response = await visitPlanService.schedule(assignmentAdmin, body);
    assert.equal(response.scheduledDate, '2026/11/26');
    assert.equal(response.createdAt, '2026/11/26 01:15');
    assert.equal(lookupCount, conflict ? 2 : 1);
  }
  assert.deepEqual(fixture.getState().plans, []);
  assert.equal(fixture.notifications.scheduled.mock.callCount(), 0);
});

test('Customer history formats nested events and returns visits with pagination', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], newYorkSettings);
  t.mock.method(fixture.plans, 'resolveCustomer', async () => ({
    id: 125,
    localId: 'customer-125',
    toJSON: () => ({ id: 125, createdAt: 1795673700 }),
  }));
  const rawVisit = { id: 501, scheduledDate: '1795669200', scheduledTime: '10:30', createdAt: 1795673700 };
  const rawEvent = {
    visitId: 501,
    oldScheduledDate: '1795669200',
    newScheduledDate: 1795755600,
    oldScheduledTime: '10:30',
    newScheduledTime: null,
    eventAt: '1795673700',
  };
  t.mock.method(fixture.plans, 'findAndCount', async () => ({
    rows: [{ toJSON: () => ({ ...rawVisit }) }],
    count: 1,
  }));
  t.mock.method(fixture.plans, 'getHistoryForVisitIds', async () => [{
    visitId: 501,
    toJSON: () => ({ ...rawEvent }),
  }]);
  const result = await visitPlanService.customerHistory(assignmentAdmin, { customerId: 125, page: 1, limit: 10 });
  assert.equal(result.customer.id, 125);
  assert.equal(result.customer.createdAt, '2026/11/26 01:15');
  assert.equal(result.visits[0].scheduledDate, '2026/11/26');
  assert.equal(result.visits[0].history[0].oldScheduledDate, '2026/11/26');
  assert.equal(result.visits[0].history[0].newScheduledDate, '2026/11/27');
  assert.equal(result.visits[0].history[0].eventAt, '2026/11/26 01:15');
  assert.equal(result.visits[0].history[0].oldScheduledTime, '10:30');
  assert.equal(result.visits[0].history[0].newScheduledTime, null);
  assert.deepEqual(result.pagination, { total: 1, page: 1, limit: 10, totalPages: 1 });
  assert.equal('data' in result, false);
  assert.equal(rawVisit.scheduledDate, '1795669200');
  assert.equal(rawEvent.eventAt, '1795673700');
});

test('Details formats the visit, linked check-in and event history', async (t) => {
  const fixture = assignmentFixture(t, [42, 7, 8], newYorkSettings);
  const plan = {
    id: 501, customerId: 125, assignedUserId: 42, checkInVisitId: 800,
    toJSON: () => ({ id: 501, scheduledDate: '1795669200' }),
  };
  t.mock.method(fixture.plans, 'findById', async () => plan);
  t.mock.method(fixture.plans, 'findAndCount', async () => ({
    rows: [{ toJSON: () => ({ id: 501, scheduledDate: '1795669200', customer: { id: 125 }, assignedUser: { id: 42 } }) }],
    count: 1,
  }));
  t.mock.method(fixture.plans, 'getHistory', async () => [{
    toJSON: () => ({ eventAt: 1795673700, oldScheduledDate: '1795669200', newScheduledDate: null }),
  }]);
  t.mock.method(fixture.plans, 'findCheckInVisit', async () => ({
    toJSON: () => ({ id: 800, checkInTime: '1795673700', checkOutTime: null, checkInLatitude: '28.61000000' }),
  }));
  const result = await visitPlanService.details(assignmentAdmin, { visitId: 501 });
  assert.equal(result.visit.scheduledDate, 1795669200);
  assert.equal(result.visit.scheduledDateFormatted, '2026/11/26');
  assert.equal(result.history[0].eventAt, '2026/11/26 01:15');
  assert.equal(result.history[0].oldScheduledDate, '2026/11/26');
  assert.equal(result.history[0].newScheduledDate, null);
  assert.equal(result.checkInVisit.checkInTime, '2026/11/26 01:15');
  assert.equal(result.checkInVisit.checkOutTime, null);
  assert.equal(result.checkInVisit.checkInLatitude, '28.61000000');
  assert.equal(result.customer.id, 125);
  assert.equal(result.assignedUser.id, 42);
});

test('Manual Visit Plan details and customer history retain the existing response fields', async (t) => {
  const fixture = assignmentFixture(t);
  const db = require('../../src/models');
  const plan = db.VisitPlan.build({
    id: 501, hostId: 1, customerId: 125, assignedUserId: 42, scheduledDate: 1795669200,
    status: 'SCHEDULED', createdBy: 1, createdAt: 1795673700, isDeleted: 0,
    beatPlanId: null, beatPlanOccurrenceId: null,
  });
  const event = db.VisitPlanHistory.build({
    hostId: 1, visitId: 501, customerId: 125, eventType: 'VISIT_SCHEDULED',
    performedBy: 1, actorType: 'USER', eventAt: 1795673700, createdAt: 1795673700, isDeleted: 0,
  });
  t.mock.method(fixture.plans, 'findById', async () => plan);
  t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [plan], count: 1 }));
  t.mock.method(fixture.plans, 'getHistory', async () => [event]);
  t.mock.method(fixture.plans, 'getHistoryForVisitIds', async () => [event]);
  t.mock.method(fixture.plans, 'resolveCustomer', async () => ({ id: 125, toJSON: () => ({ id: 125 }) }));

  const details = await visitPlanService.details(assignmentAdmin, { visitId: 501 });
  const history = await visitPlanService.customerHistory(assignmentAdmin, { customerId: 125 });
  for (const visit of [details.visit, history.visits[0]]) {
    assert.equal('beatPlanId' in visit, false);
    assert.equal('beatPlanOccurrenceId' in visit, false);
    assert.equal(visit.id, 501);
  }
  for (const entry of [details.history[0], history.visits[0].history[0]]) {
    assert.equal('actorType' in entry, false);
    assert.equal(entry.performedBy, 1);
  }
});

test('Details allows the assigned field officer when the stored assignee ID is a string', async (t) => {
  const fixture = assignmentFixture(t, [42, 43]);
  const controller = require('../../src/modules/staff/controllers/visit-plan.controller').default;
  const plan = {
    id: 501, hostId: 1, customerId: 125, assignedUserId: '43',
    toJSON: () => ({ id: 501, assignedUserId: '43' }),
  };
  t.mock.method(fixture.plans, 'findById', async (hostId, visitId) =>
    hostId === 1 && visitId === 501 ? plan : null
  );
  t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  t.mock.method(fixture.plans, 'getHistory', async () => []);
  const officer = { id: 43, hostId: 1, isFieldAppUser: 1 };
  let response;
  await controller.details(
    { user: officer, body: { visitId: 501 } },
    { json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  assert.equal(response.data.visit.assignedUserId, '43');
  plan.assignedUserId = 43;
  assert.equal((await visitPlanService.details(officer, { visitId: 501 })).visit.id, 501);
  plan.assignedUserId = '43';
  await assert.rejects(visitPlanService.details({ ...officer, id: 42 }, { visitId: 501 }), { statusCode: 403 });
  await assert.rejects(visitPlanService.details({ ...officer, hostId: 2 }, { visitId: 501 }), { statusCode: 404 });
  plan.assignedUserId = '43invalid';
  await assert.rejects(visitPlanService.details(officer, { visitId: 501 }), { statusCode: 403 });
  plan.assignedUserId = '43';
  fixture.getState().assignments.splice(1, 1);
  await assert.rejects(visitPlanService.details(officer, { visitId: 501 }), {
    statusCode: 403,
    code: 'CUSTOMER_NOT_ASSIGNED_TO_FIELD_OFFICER',
  });
});

test('Cancel allows only the assigned field officer when the stored assignee ID is a string', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  fixture.getState().plans[0].assignedUserId = '43';
  const officer = { id: 43, hostId: 1, isFieldAppUser: 1 };
  const body = { visitId: 501, remarks: 'Cancelled' };
  await assert.rejects(visitPlanService.cancel({ ...officer, id: 42 }, body), { statusCode: 403 });
  await assert.rejects(visitPlanService.cancel({ ...officer, hostId: 2 }, body), { statusCode: 404 });
  fixture.getState().assignments = [42, 7, 8];
  await assert.rejects(visitPlanService.cancel(officer, body), { statusCode: 403 });
  fixture.getState().assignments.push(43);
  const result = await visitPlanService.cancel(officer, body);
  assert.equal(result.status, 'CANCELLED');
  assert.equal(fixture.getState().history[1].performedBy, 43);
});

test('Open customer remains open after scheduling, reassignment, and history access', async (t) => {
  const fixture = assignmentFixture(t, []);
  const scheduler = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  const assignee = { ...scheduler, id: 43 };
  const other = { ...scheduler, id: 44 };
  t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  t.mock.method(fixture.plans, 'getHistoryForVisitIds', async () => []);

  await visitPlanService.schedule(scheduler, scheduleInput);
  assert.deepEqual(fixture.getState().assignments, []);
  await visitPlanService.customerHistory(other, { customerId: 125 });
  await visitPlanService.reschedule(
    assignee,
    { visitId: 501, assignedUserId: 42, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );
  assert.deepEqual(fixture.getState().assignments, []);
  assert.equal(fixture.getState().plans[0].assignedUserId, 42);
  assert.equal(fixture.getState().plans[0].createdByUserId, 42);
  assert.equal(fixture.getState().history[1].performedBy, 43);
  await visitPlanService.customerHistory(other, { customerId: 125 });
});

test('A field officer assigned to the customer can reschedule another employee visit', async (t) => {
  const fixture = assignmentFixture(t);
  const scheduler = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(scheduler, scheduleInput);

  await visitPlanService.reschedule(
    scheduler,
    { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );

  const state = fixture.getState();
  assert.equal(state.plans[0].assignedUserId, 43);
  assert.equal(state.plans[0].createdByUserId, 42);
  assert.equal(state.history[1].performedBy, 42);
  assert.deepEqual(state.assignments, [42, 7, 8, 43]);
});

test('Any field officer can reschedule a visit for an open customer', async (t) => {
  const fixture = assignmentFixture(t, []);
  await visitPlanService.schedule(
    { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 },
    scheduleInput
  );
  await visitPlanService.reschedule(
    { id: 44, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 },
    { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );
  assert.deepEqual(fixture.getState().assignments, []);
  assert.equal(fixture.getState().history[1].performedBy, 44);
});

test('Rescheduling rejects an unassigned field officer and a different host', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  const body = { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved' };
  await assert.rejects(
    visitPlanService.reschedule({ id: 44, hostId: 1, isFieldAppUser: 1 }, body),
    { statusCode: 403 }
  );
  await assert.rejects(
    visitPlanService.reschedule({ id: 42, hostId: 2, isFieldAppUser: 1 }, body),
    { statusCode: 404 }
  );
  assert.equal(fixture.getState().history.length, 1);
});

test('Restricted customers deny unassigned users, including admins, across visit operations', async (t) => {
  const fixture = assignmentFixture(t);
  const other = { id: 44, hostId: 1, isAdminUser: 0, isFieldAppUser: 0 };
  const unassignedAdmin = { ...other, isAdminUser: 1 };
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 42 });
  for (const user of [other, unassignedAdmin]) {
    await assert.rejects(visitPlanService.schedule(user, scheduleInput), { statusCode: 403 });
    await assert.rejects(visitPlanService.customerHistory(user, { customerId: 125 }), { statusCode: 403 });
    await assert.rejects(visitPlanService.details(user, { visitId: 501 }), { statusCode: 403 });
    await assert.rejects(
      visitPlanService.cancel(user, { visitId: 501, remarks: 'Cancelled' }),
      { statusCode: 403 }
    );
    await assert.rejects(
      visitPlanService.reschedule(user, { visitId: 501, scheduledDate: '2026-11-28', remarks: 'Moved' }),
      { statusCode: 403 }
    );
  }
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.equal(fixture.getState().history.length, 1);
});

test('Admin visit lists use optional nested filters and keep pagination top-level', async (t) => {
  const { Op } = require('sequelize');
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));

  for (const path of ['/today', '/upcoming', '/overdue']) {
    const handler = router.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
    for (const filters of [undefined, {}, { assignedUserId: 43, search: ' Store ', status: ['SCHEDULED'] }]) {
      let response;
      await handler({
        user: assignmentAdmin, context: adminContext,
        body: { page: 2, limit: 5, assignedUserId: 99, search: 'Ignored', status: 'INVALID', filters },
      }, { json(payload) { response = payload; } }, (error) => { throw error; });
      const [hostId, where, page, limit] = query.mock.calls.at(-1).arguments;
      assert.equal(hostId, 1);
      assert.equal(page, 2);
      assert.equal(limit, 5);
      assert.equal(where.assignedUserId, filters?.assignedUserId);
      assert.deepEqual(where['$customer.customerName$'], filters?.search ? { [Op.like]: '%Store%' } : undefined);
      if (path === '/overdue') {
        assert.deepEqual(where.status, { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] });
        assert.deepEqual(where[Op.and], filters?.status ? [{ status: { [Op.in]: ['SCHEDULED'] } }] : undefined);
      } else {
        assert.deepEqual(where.status, filters?.status ? { [Op.in]: ['SCHEDULED'] } : undefined);
      }
      assert.deepEqual(response.data.pagination, { total: 0, page: 2, limit: 5, totalPages: 0 });
    }
  }
});

test('Admin visit lists reject malformed filters before querying', async (t) => {
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const path of ['/today', '/upcoming', '/overdue']) {
    const handler = router.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
    for (const filters of [
      null, [], 'invalid', { assignedUserId: -1 }, { search: 42 },
      { status: 42 }, { status: 'INVALID' }, { status: ['SCHEDULED', 'INVALID'] },
    ]) {
      let error;
      await handler({ user: assignmentAdmin, context: adminContext, body: { filters } }, {
        json() { assert.fail('Invalid filters must not succeed'); },
      }, (caught) => { error = caught; });
      assert.equal(error?.statusCode, 400);
    }
  }
  assert.equal(query.mock.callCount(), 0);
});

test('App visit lists retain top-level filtering and ignore nested filters', async (t) => {
  const { Op } = require('sequelize');
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/app/visits.routes').default;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const path of ['/today', '/upcoming', '/overdue']) {
    const handler = router.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
    for (const filters of [null, { assignedUserId: 99, search: 'Ignored', status: 'INVALID' }]) {
      await handler({
        user: assignmentAdmin, context: adminContext,
        body: { assignedUserId: 43, search: ' Store ', status: 'SCHEDULED', filters },
      }, { json() {} }, (error) => { throw error; });
      const where = query.mock.calls.at(-1).arguments[1];
      assert.equal(where.assignedUserId, 43);
      assert.deepEqual(where['$customer.customerName$'], { [Op.like]: '%Store%' });
      assert.deepEqual(where.status, path === '/overdue'
        ? { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] }
        : 'SCHEDULED');
      if (path === '/overdue') assert.equal(where[Op.and], undefined);
    }
  }
});

test('Admin overdue status narrows active visits without including completed or cancelled visits', async (t) => {
  const { Op } = require('sequelize');
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/overdue').route.stack[0].handle;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const status of ['IN_PROGRESS', ['SCHEDULED', 'IN_PROGRESS'], 'COMPLETED', ['CANCELLED'], []]) {
    await handler({
      user: assignmentAdmin, context: adminContext, body: { filters: { status } },
    }, { json() {} }, (error) => { throw error; });
    const where = query.mock.calls.at(-1).arguments[1];
    assert.deepEqual(where.status, { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] });
    const expected = Array.isArray(status)
      ? status.length ? [{ status: { [Op.in]: status } }] : undefined
      : [{ status }];
    assert.deepEqual(where[Op.and], expected);
  }
});

test('Admin plans filters statuses and labels while retaining the list response shape', async (t) => {
  const { Op } = require('sequelize');
  const moment = require('moment-timezone');
  const fixture = assignmentFixture(t, [42], [{ settingName: 'timezone', settingValue: 'UTC' }]);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  const now = Date.parse('2026-12-02T10:00:00Z');
  t.mock.method(moment, 'now', () => now);
  const today = moment.tz(now, 'UTC').startOf('day').unix();
  const planRows = [
    { scheduledDate: today, scheduledTime: '10:30', status: 'SCHEDULED' },
    { scheduledDate: today + 86400, scheduledTime: null, status: 'COMPLETED' },
    { scheduledDate: today - 86400, scheduledTime: null, status: 'IN_PROGRESS' },
    { scheduledDate: today - 86400, scheduledTime: null, status: 'CANCELLED' },
    { scheduledDate: today, scheduledTime: '09:00', status: 'SCHEDULED' },
  ].map((plan, index) => ({
    id: index + 1,
    ...plan,
    toJSON() { return { ...this }; },
  }));
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: planRows, count: planRows.length }));
  let response;
  await handler({
    user: assignmentAdmin, context: adminContext,
    body: { page: 1, limit: 10 },
  }, { json(payload) { response = payload; } }, (error) => { throw error; });

  assert.deepEqual(response.data.visits.map((visit) => visit.label), [
    'TODAY', 'UPCOMING', 'OVERDUE', null, 'OVERDUE',
  ]);
  assert.equal(response.data.visits[0].status, 'SCHEDULED');
  assert.equal(response.data.visits[3].overdue, false);
  assert.deepEqual(response.data.pagination, { total: 5, page: 1, limit: 10, totalPages: 1 });
  assert.equal(response.data.hostTimeZone, 'UTC');
  assert.equal(query.mock.calls[0].arguments[1].status, undefined);

  for (const [status, expected] of [
    ['PENDING', 'SCHEDULED'],
    [['PENDING', 'COMPLETED'], { [Op.in]: ['SCHEDULED', 'COMPLETED'] }],
  ]) {
    await handler({
      user: assignmentAdmin, context: adminContext,
      body: { filters: { status, label: 'OVERDUE' } },
    }, { json() {} }, (error) => { throw error; });
    const where = query.mock.calls.at(-1).arguments[1];
    assert.deepEqual(where.status, expected);
    assert.deepEqual(where[Op.and], [{ status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } }]);
    assert.ok(where[Op.or]);
  }
});

test('Admin plans reject invalid status and label filters before querying', async (t) => {
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const filters of [
    { status: 'SCHEDULED' },
    { status: ['PENDING', 'INVALID'] },
    { status: ['ALL'] },
    { label: 'TOMORROW' },
    { label: ['TODAY'] },
  ]) {
    let error;
    await handler({ user: assignmentAdmin, context: adminContext, body: { filters } }, {
      json() { assert.fail('Invalid filters must not succeed'); },
    }, (caught) => { error = caught; });
    assert.equal(error?.statusCode, 400);
  }
  assert.equal(query.mock.callCount(), 0);
});

test('Admin plans TODAY filters the whole local day without restricting scheduled time', async (t) => {
  const { Op } = require('sequelize');
  const moment = require('moment-timezone');
  const fixture = assignmentFixture(t, [42], [{ settingName: 'timezone', settingValue: 'Asia/Kolkata' }]);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  t.mock.method(moment, 'now', () => Date.parse('2026-12-02T16:00:00+05:30'));
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  await handler({ user: assignmentAdmin, context: adminContext, body: { filters: { label: 'TODAY' } } },
    { json() {} }, (error) => { throw error; });
  assert.deepEqual(query.mock.calls[0].arguments[1][Op.and], [{
    scheduledDate: moment.tz('2026-12-02', 'YYYY-MM-DD', 'Asia/Kolkata').unix(),
  }]);
});

test('Admin plans ALL status applies no status filter and preserves overdue semantics', async (t) => {
  const { Op } = require('sequelize');
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const filters of [{ status: 'ALL' }, {}]) {
    await handler({ user: assignmentAdmin, context: adminContext, body: { filters } }, { json() {} }, (error) => { throw error; });
  }
  assert.equal(query.mock.calls[0].arguments[1].status, undefined);
  assert.deepEqual(query.mock.calls[0].arguments[1], query.mock.calls[1].arguments[1]);
  await handler({ user: assignmentAdmin, context: adminContext, body: { filters: { status: 'ALL', label: 'OVERDUE' } } },
    { json() {} }, (error) => { throw error; });
  assert.deepEqual(query.mock.calls[2].arguments[1].status, { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] });
});

test('Admin plans ALL label applies no label filter and preserves status filtering', async (t) => {
  const fixture = assignmentFixture(t);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  for (const filters of [
    { status: 'PENDING', label: 'ALL' },
    { status: 'PENDING' },
    { status: 'ALL', label: 'ALL' },
    {},
  ]) {
    await handler({ user: assignmentAdmin, context: adminContext, body: { filters } }, { json() {} }, (error) => { throw error; });
  }
  assert.deepEqual(query.mock.calls[0].arguments[1], query.mock.calls[1].arguments[1]);
  assert.equal(query.mock.calls[0].arguments[1].status, 'SCHEDULED');
  assert.deepEqual(query.mock.calls[2].arguments[1], query.mock.calls[3].arguments[1]);
});

test('Admin plans filter by user, customer and inclusive host-local date bounds', async (t) => {
  const { Op } = require('sequelize');
  const moment = require('moment-timezone');
  const fixture = assignmentFixture(t, [42], [{ settingName: 'timezone', settingValue: 'Asia/Kolkata' }]);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/plans').route.stack[0].handle;
  t.mock.method(moment, 'now', () => Date.parse('2026-12-02T10:00:00+05:30'));
  const query = t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  await handler({
    user: assignmentAdmin, context: adminContext,
    body: {
      filters: {
        userId: 42,
        customerId: 125,
        fromDate: '2026-12-01',
        tillDate: '2026-12-31',
      },
    },
  }, { json() {} }, (error) => { throw error; });

  const where = query.mock.calls[0].arguments[1];
  const fromDate = moment.tz('2026-12-01', 'YYYY-MM-DD', true, 'Asia/Kolkata').startOf('day').unix();
  const tillDateExclusive = moment.tz('2027-01-01', 'YYYY-MM-DD', true, 'Asia/Kolkata').startOf('day').unix();
  assert.equal(where.assignedUserId, 42);
  assert.equal(where.customerId, 125);
  assert.deepEqual(where[Op.and], [{
    scheduledDate: { [Op.gte]: fromDate, [Op.lt]: tillDateExclusive },
  }]);

  for (const filters of [
    { userId: 0 },
    { customerId: 'invalid' },
    { fromDate: '2026-02-30' },
    { tillDate: '2026/12/31' },
    { fromDate: '2026-12-31', tillDate: '2026-12-01' },
    { userId: 42, assignedUserId: 43 },
  ]) {
    let error;
    await handler({ user: assignmentAdmin, context: adminContext, body: { filters } }, {
      json() { assert.fail('Invalid filters must not succeed'); },
    }, (caught) => { error = caught; });
    assert.equal(error?.statusCode, 400);
  }
  assert.equal(query.mock.callCount(), 1);
});

function visitDashboardFixture(t, timeZone = 'Asia/Kolkata', now = '2026-12-02T10:00:00+05:30') {
  const moment = require('moment-timezone');
  const { cache } = require('../../src/shared/cache');
  const db = require('../../src/models');
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE wd_customer_visit_plans (
      hostId INTEGER, assignedUserId INTEGER, customerId INTEGER,
      scheduledDate INTEGER, scheduledTime TEXT, status TEXT, isDeleted INTEGER
    );
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, profileImageUrl TEXT, isDeleted INTEGER);
    CREATE TABLE wd_teams (id INTEGER, hostId INTEGER, isDeleted INTEGER, isEnabled INTEGER);
    CREATE TABLE wd_team_members (hostId INTEGER, teamId INTEGER, userId INTEGER, isEnabled INTEGER);
    INSERT INTO wd_users VALUES
      (501, 1, 'Rahul', NULL, 0), (502, 1, 'Amit', 'amit.jpg', 0),
      (501, 2, 'Other tenant', 'private.jpg', 0);
    INSERT INTO wd_teams VALUES (10, 1, 0, 1), (20, 1, 0, 0), (30, 1, 1, 1), (40, 2, 0, 1);
    INSERT INTO wd_team_members VALUES
      (1, 10, 501, 1), (1, 10, 501, 1), (1, 10, 502, 0),
      (2, 10, 502, 1), (1, 20, 502, 1), (1, 30, 502, 1), (2, 40, 501, 1);
  `);
  t.mock.method(moment, 'now', () => Date.parse(now));
  t.mock.method(db.HostSettings, 'findAll', async () => [
    { settingName: 'timezone', settingValue: timeZone },
    { settingName: 'dateFormat', settingValue: 'DD/MM/YYYY' },
  ]);
  const cacheCalls = t.mock.method(cache, 'getOrSetWithLock', async (_key, factory) => factory());
  const query = t.mock.method(db.sequelize, 'query', async (sql, options) => {
    const names = new Set([...sql.matchAll(/:(\w+)/g)].map((match) => match[1]));
    const parameters = Object.fromEntries([...names].map((name) => [name, options.replacements[name]]));
    return memory.prepare(sql).all(parameters);
  });
  const insert = memory.prepare('INSERT INTO wd_customer_visit_plans VALUES (?, ?, ?, ?, ?, ?, ?)');
  const add = (userId, date, status, time = null, customerId = 125, hostId = 1, isDeleted = 0) =>
    insert.run(hostId, userId, customerId, moment.tz(date, 'YYYY-MM-DD', timeZone).unix(), time, status, isDeleted);
  const user = { ...assignmentAdmin, apiScope: 'admin' };
  const body = { hostId: 1, filters: { startDate: '2026-12-01', endDate: '2026-12-31' } };
  return { memory, add, user, body, query, cacheCalls };
}

test('Visit dashboard aggregates real SQL metrics, inclusive dates and the admin response contract', {
  skip: !DatabaseSync,
}, async (t) => {
  const fixture = visitDashboardFixture(t);
  const { add } = fixture;
  add(501, '2026-12-01', 'SCHEDULED');
  add(501, '2026-12-02', 'COMPLETED');
  add(501, '2026-12-02', 'IN_PROGRESS', '09:00');
  add(501, '2026-12-02', 'SCHEDULED', '11:00');
  add(501, '2026-12-03', 'SCHEDULED');
  add(501, '2026-12-31', 'SCHEDULED');
  add(502, '2026-12-01', 'COMPLETED');
  add(502, '2026-12-02', 'SCHEDULED');
  add(502, '2026-12-02', 'SCHEDULED', '09:00');
  add(502, '2026-12-03', 'IN_PROGRESS');
  for (const date of ['2026-11-30', '2027-01-01']) add(501, date, 'SCHEDULED');
  add(501, '2026-12-02', 'CANCELLED');
  add(501, '2026-12-02', 'SCHEDULED', null, 125, 1, 1);
  add(501, '2026-12-02', 'SCHEDULED', null, 125, 2);

  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/dashboard').route.stack[0].handle;
  let response;
  await handler({ user: fixture.user, context: adminContext, body: fixture.body }, {
    json(payload) { response = payload; },
  }, (error) => { throw error; });
  assert.deepEqual(response, {
    success: true,
    message: 'Visit dashboard data fetched successfully',
    data: {
      overallStats: {
        dateRange: { startDate: '2026-12-01', endDate: '2026-12-31' },
        planned: 8, cancelled: 1, completed: 2, inProgress: 2, pending: 6, overdue: 3, upcoming: 2,
        completionPercentage: 20,
      },
      todayPerformance: {
        date: '2026-12-02', planned: 6, cancelled: 1, completed: 1, inProgress: 1, pending: 3,
        completionPercentage: 16.67,
      },
      employeeSummary: {
        total: 2,
        items: [
          { userId: 502, employeeName: 'Amit', profileImage: 'amit.jpg',
            planned: 4, cancelled: 0, completed: 1, inProgress: 1, pending: 2, overdue: 1, upcoming: 0,
            completionPercentage: 25 },
          { userId: 501, employeeName: 'Rahul', profileImage: null,
            planned: 6, cancelled: 1, completed: 1, inProgress: 1, pending: 4, overdue: 2, upcoming: 2,
            completionPercentage: 16.67 },
        ],
      },
    },
  });
  assert.equal(fixture.query.mock.callCount(), 1);
  assert.equal(fixture.cacheCalls.mock.calls[0].arguments[2], 30);
  const appRouter = require('../../src/routes/v1/app/visits.routes').default;
  assert.equal(appRouter.stack.some((layer) => layer.route?.path === '/dashboard'), false);
});

test('Visit dashboard intersects team/user/customer filters without duplicate or cross-host memberships', {
  skip: !DatabaseSync,
}, async (t) => {
  const { add, user, body, cacheCalls } = visitDashboardFixture(t);
  add(501, '2026-12-02', 'SCHEDULED');
  add(501, '2026-12-03', 'COMPLETED', null, 126);
  add(502, '2026-12-02', 'SCHEDULED');
  const read = (filters) => visitPlanService.dashboard(user, { ...body, filters: { ...body.filters, ...filters } });
  const all = await read({});
  assert.equal(all.overallStats.planned, 2);
  const team = await read({ teamId: 10 });
  assert.equal(team.overallStats.planned, 1);
  assert.equal(team.todayPerformance.planned, 1);
  assert.equal(team.employeeSummary.total, 1);
  const customer = await read({ teamId: 10, userId: 501, customerId: 126 });
  assert.equal(customer.overallStats.planned, 0);
  assert.equal(customer.overallStats.completed, 1);
  assert.equal(customer.todayPerformance.planned, 0);
  for (const filters of [
    { teamId: 10, userId: 502 }, { teamId: 20 }, { teamId: 30 }, { teamId: 40 },
    { userId: 999 }, { customerId: 999 }, { teamId: 999 },
  ]) {
    const empty = await read(filters);
    assert.equal(empty.overallStats.planned, 0);
    assert.equal(empty.overallStats.completionPercentage, 0);
    assert.equal(empty.todayPerformance.planned, 0);
    assert.deepEqual(empty.employeeSummary, { total: 0, items: [] });
  }
  const keys = cacheCalls.mock.calls.map((call) => call.arguments[0]);
  assert.equal(new Set(keys).size, keys.length);
});

test('Visit dashboard supports unbounded overall date filters while keeping today stats and cancelled counts', {
  skip: !DatabaseSync,
}, async (t) => {
  const { add, user, body } = visitDashboardFixture(t);
  add(501, '2026-11-30', 'SCHEDULED');
  add(501, '2026-12-02', 'CANCELLED');
  add(501, '2026-12-03', 'COMPLETED');
  add(501, '2027-01-01', 'SCHEDULED');

  const allTime = await visitPlanService.dashboard(user, { ...body, filters: {} });
  assert.deepEqual(allTime.overallStats, {
    dateRange: { startDate: null, endDate: null },
    planned: 2, cancelled: 1, completed: 1, inProgress: 0, pending: 2, overdue: 1, upcoming: 1,
    completionPercentage: 33.33,
  });
  assert.deepEqual(allTime.todayPerformance, {
    date: '2026-12-02', planned: 1, cancelled: 1, completed: 0, inProgress: 0, pending: 0,
    completionPercentage: 0,
  });
  assert.equal(allTime.employeeSummary.items[0].cancelled, 1);

  const fromStart = await visitPlanService.dashboard(user, {
    ...body, filters: { startDate: '2026-12-03' },
  });
  assert.deepEqual(fromStart.overallStats.dateRange, { startDate: '2026-12-03', endDate: null });
  assert.equal(fromStart.overallStats.planned, 1);
  assert.equal(fromStart.overallStats.cancelled, 0);

  const throughEnd = await visitPlanService.dashboard(user, {
    ...body, filters: { endDate: '2026-12-02' },
  });
  assert.deepEqual(throughEnd.overallStats.dateRange, { startDate: null, endDate: '2026-12-02' });
  assert.equal(throughEnd.overallStats.planned, 1);
  assert.equal(throughEnd.overallStats.cancelled, 1);
});

test('Visit dashboard today uses host timezone outside the requested range and handles date-only deadlines', {
  skip: !DatabaseSync,
}, async (t) => {
  const { add, user, body, query } = visitDashboardFixture(t, 'America/New_York', '2026-12-02T02:00:00Z');
  add(501, '2026-12-01', 'SCHEDULED');
  add(501, '2026-12-01', 'SCHEDULED', '20:59');
  add(501, '2026-12-01', 'IN_PROGRESS', '21:00');
  const result = await visitPlanService.dashboard(user, {
    ...body, filters: { startDate: '2026-11-01', endDate: '2026-11-30', teamId: null, userId: null, customerId: null },
  });
  assert.equal(result.overallStats.planned, 0);
  assert.deepEqual(result.employeeSummary, { total: 0, items: [] });
  assert.deepEqual(result.todayPerformance, {
    date: '2026-12-01', planned: 3, cancelled: 0, completed: 0, inProgress: 1, pending: 2,
    completionPercentage: 0,
  });
  const range = query.mock.calls[0].arguments[1].replacements;
  assert.equal(range.endUnix - range.startUnix, (30 * 24 + 1) * 3600);
  const december = await visitPlanService.dashboard(user, body);
  assert.equal(december.overallStats.overdue, 1);
  assert.equal(december.overallStats.upcoming, 0);
});

test('Visit dashboard validates authenticated host, admin scope, dates and optional IDs before aggregates', async (t) => {
  const fixture = assignmentFixture(t);
  const aggregate = t.mock.method(fixture.plans, 'dashboard', async () => []);
  const user = { ...assignmentAdmin, apiScope: 'admin' };
  const body = { hostId: 1, filters: { startDate: '2026-12-01', endDate: '2026-12-31' } };
  for (const payload of [
    {}, { ...body, hostId: '1' }, { ...body, hostId: true },
    ...[undefined, null, [], { startDate: '2026-02-30', endDate: '2026-12-31' },
      { startDate: '2026-12-31', endDate: '2026-12-01' },
      { startDate: '01/12/2026', endDate: '2026-12-31' }].map((filters) => ({ ...body, filters })),
    ...['teamId', 'userId', 'customerId'].flatMap((key) =>
      [-1, 1.5, '1', true, Number.MAX_SAFE_INTEGER + 1].map((value) =>
        ({ ...body, filters: { ...body.filters, [key]: value } }))),
  ]) {
    await assert.rejects(visitPlanService.dashboard(user, payload), { statusCode: 400 });
  }
  await assert.rejects(visitPlanService.dashboard(user, { ...body, hostId: 2 }), { statusCode: 403 });
  for (const actor of [
    { ...user, apiScope: 'app' }, { ...user, apiScope: undefined }, { ...user, isAdminUser: 0 },
  ]) {
    await assert.rejects(visitPlanService.dashboard(actor, body), { statusCode: 403 });
  }
  assert.equal(aggregate.mock.callCount(), 0);
});

test('Visit dashboard caches identical requests without sharing tenants, filters or time boundaries', {
  skip: !DatabaseSync,
}, async (t) => {
  const { add, user, body, cacheCalls, query } = visitDashboardFixture(t);
  const moment = require('moment-timezone');
  const entries = new Map();
  cacheCalls.mock.mockImplementation(async (key, factory) => {
    if (!entries.has(key)) entries.set(key, await factory());
    return entries.get(key);
  });
  add(501, '2026-12-02', 'SCHEDULED', '10:00');
  add(501, '2026-12-02', 'COMPLETED', null, 125, 2);
  add(501, '2026-12-02', 'COMPLETED', null, 125, 2);
  const first = await visitPlanService.dashboard(user, body);
  assert.deepEqual(await visitPlanService.dashboard(user, body), first);
  assert.equal(first.overallStats.overdue, 0);
  assert.equal(query.mock.callCount(), 1);
  const filtered = await visitPlanService.dashboard(user, {
    ...body, filters: { ...body.filters, customerId: 999 },
  });
  assert.equal(filtered.overallStats.planned, 0);
  const otherTenant = await visitPlanService.dashboard(
    { ...user, hostId: 2 }, { ...body, hostId: 2 }
  );
  assert.equal(otherTenant.overallStats.planned, 0);
  assert.equal(otherTenant.overallStats.completed, 2);
  moment.now.mock.mockImplementation(() => Date.parse('2026-12-02T10:01:00+05:30'));
  const later = await visitPlanService.dashboard(user, body);
  assert.equal(later.overallStats.overdue, 1);
  assert.equal(query.mock.callCount(), 4);
});

test('Visit dashboard excludes deleted users while retaining missing employee profiles', {
  skip: !DatabaseSync,
}, async (t) => {
  const { memory, add, user, body } = visitDashboardFixture(t);
  const empty = await visitPlanService.dashboard(user, body);
  assert.deepEqual(empty, {
    overallStats: {
      dateRange: { startDate: '2026-12-01', endDate: '2026-12-31' },
      planned: 0, cancelled: 0, completed: 0, inProgress: 0, pending: 0, overdue: 0, upcoming: 0,
      completionPercentage: 0,
    },
    todayPerformance: {
      date: '2026-12-02', planned: 0, cancelled: 0, completed: 0, inProgress: 0, pending: 0,
      completionPercentage: 0,
    },
    employeeSummary: { total: 0, items: [] },
  });
  memory.exec("INSERT INTO wd_users VALUES (503, 1, 'Deleted', 'deleted.jpg', 1)");
  add(501, '2026-12-02', 'SCHEDULED');
  add(503, '2026-12-02', 'COMPLETED');
  add(503, '2026-12-02', 'CANCELLED');
  add(504, '2026-12-02', 'COMPLETED');
  const historical = await visitPlanService.dashboard(user, body);
  assert.equal(historical.overallStats.planned, 1);
  assert.equal(historical.overallStats.completed, 1);
  assert.equal(historical.overallStats.cancelled, 0);
  assert.equal(historical.todayPerformance.planned, 2);
  assert.equal(historical.todayPerformance.completed, 1);
  assert.equal(historical.todayPerformance.cancelled, 0);
  assert.equal(historical.employeeSummary.total, 2);
  assert.equal(historical.employeeSummary.items[0].employeeName, null);
  assert.equal(historical.employeeSummary.items[0].profileImage, null);
  assert.equal(historical.employeeSummary.items[0].userId, 504);
  assert.equal(historical.employeeSummary.items[1].userId, 501);
  const deletedUser = await visitPlanService.dashboard(user, {
    ...body, filters: { ...body.filters, userId: 503 },
  });
  assert.equal(deletedUser.overallStats.completed, 0);
  assert.equal(deletedUser.todayPerformance.planned, 0);
  assert.deepEqual(deletedUser.employeeSummary, { total: 0, items: [] });
});

test('Visit dashboard forwards database failures instead of returning empty success', async (t) => {
  const fixture = assignmentFixture(t);
  const { cache } = require('../../src/shared/cache');
  t.mock.method(cache, 'getOrSetWithLock', async (_key, factory) => factory());
  const failure = new Error('Dashboard query failed');
  t.mock.method(fixture.plans, 'dashboard', async () => { throw failure; });
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/dashboard').route.stack[0].handle;
  let error;
  await handler({
    user: assignmentAdmin, context: adminContext,
    body: { hostId: 1, filters: { startDate: '2026-12-01', endDate: '2026-12-31' } },
  }, { json() { assert.fail('Failed dashboard query must not succeed'); } }, (caught) => { error = caught; });
  assert.equal(error, failure);
});

test('Admin visit routes manage restricted customers without assigning the admin', async (t) => {
  const fixture = assignmentFixture(t, [42]);
  const router = require('../../src/routes/v1/admin/visits.routes').default;
  const admin = { ...assignmentAdmin, id: 99 };
  t.mock.method(fixture.plans, 'findAndCount', async (hostId) => {
    assert.equal(hostId, 1);
    return { rows: [], count: 0 };
  });
  t.mock.method(fixture.plans, 'getHistory', async () => []);
  t.mock.method(fixture.plans, 'getHistoryForVisitIds', async () => []);

  for (const [path, body, status] of [
    ['/schedule', scheduleInput, 201],
    ['/today', {}, 200],
    ['/upcoming', {}, 200],
    ['/overdue', {}, 200],
    ['/customerHistory', { customerId: 125 }, 200],
    ['/details', { visitId: 501 }, 200],
    ['/reschedule', { ...moveInput, idempotencyKey: undefined }, 200],
    ['/cancel', { visitId: 501, remarks: 'Cancelled by admin' }, 200],
  ]) {
    const handler = router.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
    let response;
    let responseStatus = 200;
    const res = {
      status(code) { responseStatus = code; return this; },
      json(data) { response = data; return this; },
    };
    await handler({ user: admin, context: adminContext, body }, res, (error) => { throw error; });
    assert.equal(responseStatus, status, path);
    assert.equal(response.success, true, path);
    assert.equal(typeof response.message, 'string', path);
    assert.ok(response.data, path);
  }
  const state = fixture.getState();
  assert.deepEqual(state.assignments, [42, 43]);
  assert.equal(state.plans[0].createdByUserId, 99);
  assert.equal(state.plans[0].status, 'CANCELLED');
  assert.deepEqual(state.history.map((event) => event.performedBy), [99, 99, 99]);
});

test('App schedule retains customer restrictions for admins and ignores body admin scope', async (t) => {
  const fixture = assignmentFixture(t, [42]);
  const router = require('../../src/routes/v1/app/visits.routes').default;
  const handler = router.stack.find((layer) => layer.route?.path === '/schedule').route.stack[0].handle;
  const req = {
    user: { ...assignmentAdmin, id: 99 },
    body: { ...scheduleInput, apiScope: 'admin' },
  };
  let error;
  await handler(req, {
    status() { assert.fail('Restricted app request must not succeed'); },
    json() { assert.fail('Restricted app request must not succeed'); },
  }, (caught) => { error = caught; });
  assert.equal(error?.statusCode, 403);
  assert.equal(error.message, 'Customer is not accessible to this app user');
  assert.deepEqual(fixture.getState().assignments, [42]);
  assert.equal(fixture.getState().plans.length, 0);
});

test('Admin scope preserves tenant and assignee validation and requires an admin role', async (t) => {
  const fixture = assignmentFixture(t, [42]);
  const admin = { ...assignmentAdmin, id: 99, apiScope: 'admin' };
  await visitPlanService.schedule(admin, scheduleInput);

  const otherHost = { ...admin, hostId: 2 };
  await assert.rejects(visitPlanService.schedule(otherHost, { customerId: 125 }), { statusCode: 404 });
  await assert.rejects(visitPlanService.customerHistory(otherHost, { customerId: 125 }), { statusCode: 404 });
  await assert.rejects(visitPlanService.details(otherHost, { visitId: 501 }), { statusCode: 404 });
  await assert.rejects(
    visitPlanService.reschedule(otherHost, { ...moveInput, idempotencyKey: undefined }),
    { statusCode: 404 }
  );
  await assert.rejects(visitPlanService.cancel(otherHost, { visitId: 501, remarks: 'Cancel' }), { statusCode: 404 });
  await assert.rejects(
    visitPlanService.schedule({ ...admin, isAdminUser: 0 }, scheduleInput),
    { statusCode: 403 }
  );
  t.mock.method(fixture.plans, 'findUser', async () => ({
    id: 43, hostId: 2, isDeleted: 0, accountStatus: 'ACTIVE', isFieldAppUser: 1,
  }));
  await assert.rejects(visitPlanService.schedule(admin, scheduleInput), {
    statusCode: 400, code: 'ASSIGNED_USER_INELIGIBLE',
  });
  assert.equal(fixture.getState().plans.length, 1);
  assert.equal(fixture.getState().history.length, 1);
});

test('An idempotent schedule retry checks the caller can still access the customer', async (t) => {
  const fixture = assignmentFixture(t);
  const plan = { id: 501, customerId: 125, createdByUserId: 44, isDeleted: 0,
    toJSON: () => ({ id: 501, customerId: 125 }) };
  t.mock.method(fixture.plans, 'findIdempotent', async () => plan);
  const body = { idempotencyKey: 'existing-key' };
  plan.idempotencyRequestHash = visitPlanService.scheduleRequestHash(body);

  await assert.rejects(
    visitPlanService.schedule({ id: 44, hostId: 1, isAdminUser: 1 }, body),
    { statusCode: 403 }
  );
  plan.createdByUserId = assignmentAdmin.id;
  assert.deepEqual(await visitPlanService.schedule(assignmentAdmin, body), { id: 501, customerId: 125 });
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
});

test('Schedule keys bind the original payload and creator, including cancelled and deleted plans', async (t) => {
  const fixture = assignmentFixture(t);
  const body = { ...scheduleInput, idempotencyKey: 'bound-key' };
  let original;
  t.mock.method(fixture.plans, 'findIdempotent', async () => original && ({
    ...original,
    isDeleted: original.isDeleted ?? 0,
    toJSON: () => ({ ...original }),
  }));
  await visitPlanService.schedule(assignmentAdmin, body);
  original = fixture.getState().plans[0];
  const retry = await visitPlanService.schedule(assignmentAdmin, body);
  assert.equal(retry.id, original.id);
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, { ...body, remarks: 'changed' }),
    { statusCode: 409, code: 'SCHEDULE_IDEMPOTENCY_CONFLICT' });
  await assert.rejects(visitPlanService.schedule({ ...assignmentAdmin, id: 44 }, body),
    { statusCode: 409, code: 'SCHEDULE_IDEMPOTENCY_CONFLICT' });
  original.status = 'CANCELLED';
  assert.equal((await visitPlanService.schedule(assignmentAdmin, body)).status, 'CANCELLED');
  original.isDeleted = 1;
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, body),
    { statusCode: 409, code: 'SCHEDULE_IDEMPOTENCY_CONFLICT' });
  original.isDeleted = 0;
  original.idempotencyRequestHash = null;
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, body),
    { statusCode: 409, code: 'SCHEDULE_IDEMPOTENCY_CONFLICT' });
});

test('Schedule request fingerprint is not serialized in Visit Plan responses', () => {
  const db = require('../../src/models').default;
  const plan = db.VisitPlan.build({ idempotencyRequestHash: 'private-hash' });
  assert.equal(plan.idempotencyRequestHash, 'private-hash');
  assert.equal(Object.hasOwn(plan.toJSON(), 'idempotencyRequestHash'), false);
});

test('A unique-key collision rejects a concurrent winner with a different payload', async (t) => {
  const fixture = assignmentFixture(t);
  const body = { ...scheduleInput, idempotencyKey: 'race-key' };
  const existing = {
    customerId: 125,
    createdByUserId: assignmentAdmin.id,
    isDeleted: 0,
    idempotencyRequestHash: visitPlanService.scheduleRequestHash({ ...body, remarks: 'other' }),
    toJSON: () => ({ id: 501 }),
  };
  let lookups = 0;
  t.mock.method(fixture.plans, 'findIdempotent', async () => ++lookups === 1 ? null : existing);
  t.mock.method(fixture.plans, 'create', async () => {
    throw new (require('sequelize').UniqueConstraintError)();
  });
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, body),
    { statusCode: 409, code: 'SCHEDULE_IDEMPOTENCY_CONFLICT' });
  assert.equal(lookups, 2);
  assert.deepEqual(fixture.getState().plans, []);
});

test('Schedule and customer history use the same local ID fallback', async (t) => {
  const fixture = assignmentFixture(t);
  const findByLocalId = t.mock.method(fixture.plans, 'findCustomersByLocalId', async (hostId, localId) => {
    assert.equal(hostId, 1);
    assert.equal(localId, 'customer-125');
    return [{ id: 125, localId, toJSON: () => ({ id: 125, localId }) }];
  });
  t.mock.method(fixture.plans, 'findAndCount', async () => ({ rows: [], count: 0 }));
  t.mock.method(fixture.plans, 'getHistoryForVisitIds', async () => []);
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, customerId: 999 });
  const history = await visitPlanService.customerHistory(
    assignmentAdmin,
    { customerId: 999, customerLocalId: 'customer-125' }
  );
  assert.equal(fixture.getState().plans[0].customerId, 125);
  assert.equal(history.customer.id, 125);
  assert.deepEqual(history.visits, []);
  assert.equal(findByLocalId.mock.callCount(), 2);
});

test('Scheduling adds the assignee, retains prior assignments, and records the creator', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  const state = fixture.getState();
  assert.deepEqual(state.assignments, [42, 7, 8, 43]);
  assert.equal(state.plans[0].assignedUserId, 43);
  assert.equal(state.plans[0].createdByUserId, 7);
  assert.equal(state.history[0].performedBy, 7);
  const officer = { id: 43, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.ensureCustomerAccessible(officer, 125, { state });
  await visitPlanService.ensureCustomerAccessible({ ...officer, id: 42 }, 125, { state });
  await assert.rejects(
    visitPlanService.ensureCustomerAccessible({ ...officer, id: 44 }, 125, { state }),
    (error) => error.statusCode === 403
  );
  const where = {};
  visitPlanService.applyUserVisibility(officer, where);
  assert.equal(where.assignedUserId, state.plans[0].assignedUserId);
});

test('An assigned field officer can schedule for another employee', async (t) => {
  const fixture = assignmentFixture(t);
  const officer = { id: 42, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await visitPlanService.schedule(officer, scheduleInput);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8, 43]);
  assert.equal(fixture.getState().plans[0].createdByUserId, 42);
  assert.equal(fixture.getState().plans[0].assignedUserId, 43);
});

test('An unauthorized customer cannot be assigned through scheduling', async (t) => {
  const fixture = assignmentFixture(t);
  const officer = { id: 44, hostId: 1, isAdminUser: 0, isFieldAppUser: 1 };
  await assert.rejects(visitPlanService.schedule(officer, scheduleInput), (error) => error.statusCode === 403);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.deepEqual(fixture.getState().plans, []);
});

test('Scheduling does not duplicate an existing customer assignment', async (t) => {
  const fixture = assignmentFixture(t, [42, 43, 7]);
  await visitPlanService.schedule(assignmentAdmin, scheduleInput);
  assert.deepEqual(fixture.getState().assignments, [42, 43, 7]);
});

test('Rescheduling adds a new assignee and keeps the original creator and assignments', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 42 });
  await visitPlanService.reschedule(
    { ...assignmentAdmin, id: 8 },
    { visitId: 501, assignedUserId: 43, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );
  const state = fixture.getState();
  assert.deepEqual(state.assignments, [42, 7, 8, 43]);
  assert.equal(state.plans[0].assignedUserId, 43);
  assert.equal(state.plans[0].createdByUserId, 7);
  assert.equal(state.history[1].performedBy, 8);
});

test('Rescheduling with the same assignee does not add another customer assignment', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 42 });
  await visitPlanService.reschedule(
    assignmentAdmin,
    { visitId: 501, assignedUserId: 42, scheduledDate: '2026-11-28', remarks: 'Moved' }
  );
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
});

test('Schedule failure rolls back the new assignment', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.plans.create = async () => { throw new Error('visit write failed'); };
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, scheduleInput), /visit write failed/);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.deepEqual(fixture.getState().plans, []);
});

test('Schedule history failure rolls back the new assignment and visit', async (t) => {
  const fixture = assignmentFixture(t);
  fixture.plans.historyCreate = async () => { throw new Error('history write failed'); };
  await assert.rejects(visitPlanService.schedule(assignmentAdmin, scheduleInput), /history write failed/);
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.deepEqual(fixture.getState().plans, []);
});

test('Reschedule history failure rolls back the new assignment and visit update', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 42 });
  fixture.plans.historyCreate = async () => { throw new Error('history write failed'); };
  await assert.rejects(
    visitPlanService.reschedule(
      assignmentAdmin,
      { visitId: 501, assignedUserId: 43, scheduledDate: '2026-11-28', remarks: 'Moved' }
    ),
    /history write failed/
  );
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.equal(fixture.getState().plans[0].assignedUserId, 42);
  assert.equal(fixture.getState().history.length, 1);
});

test('Cross-host employee does not create an assignment or visit', async (t) => {
  const fixture = assignmentFixture(t);
  await assert.rejects(
    visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 99 }),
    (error) => error.statusCode === 400
  );
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.deepEqual(fixture.getState().plans, []);
});

test('Cross-host reschedule assignee does not change the visit or assignments', async (t) => {
  const fixture = assignmentFixture(t);
  await visitPlanService.schedule(assignmentAdmin, { ...scheduleInput, assignedUserId: 42 });
  await assert.rejects(
    visitPlanService.reschedule(
      assignmentAdmin,
      { visitId: 501, assignedUserId: 99, scheduledDate: '2026-11-28', remarks: 'Moved' }
    ),
    (error) => error.statusCode === 400
  );
  assert.deepEqual(fixture.getState().assignments, [42, 7, 8]);
  assert.equal(fixture.getState().plans[0].assignedUserId, 42);
});

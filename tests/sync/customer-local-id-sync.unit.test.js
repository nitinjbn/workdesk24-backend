require('ts-node/register/transpile-only');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_sync_unit_test';

const assert = require('node:assert/strict');
const test = require('node:test');
const { sequelize, BeatPlan, Customer, Order, User, Visit, UserDailySummary, Payment, Feedback, Image } = require('../../src/models');
const { Op } = require('sequelize');
const moment = require('moment-timezone');
const { CONFIG } = require('../../src/config/constants');
const { OrderProductRepository } = require('../../src/modules/sync/repositories/order-product.repository');
const { SyncService } = require('../../src/modules/sync/services/sync.service');
const visitPlanService = require('../../src/modules/staff/services/visit-plan.service').default;

test('daily summary refresh counts app-created customers by creator and reporting day without incrementing on replay', async (t) => {
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const reportDate = moment.tz('2026-12-15', CONFIG.REPORTING.TIMEZONE).startOf('day').unix();
  const nextDate = moment.unix(reportDate).tz(CONFIG.REPORTING.TIMEZONE).add(1, 'day').unix();
  let totalCustomersCreated = 0;
  const summary = UserDailySummary.build({ id: 91 });
  t.mock.method(summary, 'update', async (values) => {
    if (values.totalCustomersCreated !== undefined) totalCustomersCreated = values.totalCustomersCreated;
    return summary;
  });
  t.mock.method(UserDailySummary, 'findOne', async ({ where }) => {
    if (where.id === 91) return summary;
    assert.equal(where.hostId, 1);
    assert.equal(where.userId, 7);
    assert.equal(where.reportDate, reportDate);
    return summary;
  });
  for (const model of [Visit, Order, Payment, Feedback, Image]) {
    t.mock.method(model, 'findAll', async () => []);
  }
  const customerRows = [
    { hostId: 1, createdByUserId: 7, createdByUserType: 'USER', createdAt: reportDate, isDeleted: 0 },
    { hostId: 1, createdByUserId: 7, createdByUserType: 'USER', createdAt: nextDate - 1, isDeleted: 0 },
    { hostId: 2, createdByUserId: 7, createdByUserType: 'USER', createdAt: reportDate, isDeleted: 0 },
    { hostId: 1, createdByUserId: 8, createdByUserType: 'USER', createdAt: reportDate, isDeleted: 0 },
    { hostId: 1, createdByUserId: 7, createdByUserType: 'ADMIN', createdAt: reportDate, isDeleted: 0 },
    { hostId: 1, createdByUserId: 7, createdByUserType: 'USER', createdAt: nextDate, isDeleted: 0 },
    { hostId: 1, createdByUserId: 7, createdByUserType: 'USER', createdAt: reportDate, isDeleted: 1 },
  ];
  t.mock.method(Customer, 'findAll', async ({ where, transaction, lock }) => {
    assert.equal(transaction, tx);
    assert.equal(lock, 'UPDATE');
    assert.equal(where.createdByUserType, 'USER');
    assert.equal(where.createdAt[Op.gte], reportDate);
    assert.equal(where.createdAt[Op.lt], nextDate);
    return customerRows.filter((row) =>
      row.hostId === where.hostId && row.createdByUserId === where.createdByUserId &&
      row.createdByUserType === where.createdByUserType && row.isDeleted === where.isDeleted &&
      row.createdAt >= where.createdAt[Op.gte] && row.createdAt < where.createdAt[Op.lt]);
  });
  const service = new SyncService();
  await service.refreshUserDailySummary(1, 7, reportDate, tx);
  assert.equal(totalCustomersCreated, 2);
  await service.syncUserDailySummary({
    hostId: 1, userId: 7, attendanceTime: reportDate + 3600,
    attendanceStatus: 'PRESENT', workingHours: 0,
  }, tx);
  assert.equal(totalCustomersCreated, 2);
  await service.refreshUserDailySummary(1, 7, reportDate, tx);
  assert.equal(totalCustomersCreated, 2);
});

test('customer totals wait for attendance when the daily summary is missing', async (t) => {
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  const lookup = t.mock.method(Customer, 'findAll', async () => assert.fail('No summary to update'));
  await new SyncService().refreshUserDailySummary(1, 7, 100, { LOCK: { UPDATE: 'UPDATE' } });
  assert.equal(lookup.mock.callCount(), 0);
});

test('shared sync data resolves customer local IDs and rejects unknown local IDs', async (t) => {
  const transaction = {};
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  const customerLookup = t.mock.method(Customer, 'findOne', async ({ where, transaction: tx }) => {
    assert.equal(tx, transaction);
    assert.equal(where.hostId, 1);
    assert.equal(where.isDeleted, 0);
    return where.localId === 'customer-local-1' ? Customer.build({ id: 53 }) : null;
  });

  const persisted = [];
  const repository = {
    getSequelize: () => sequelize,
    findOne: async () => null,
    create: async (values) => {
      persisted.push(values);
      return { id: persisted.length, toJSON: () => ({ ...values, id: persisted.length }) };
    },
  };
  const callbackCustomerIds = [];
  const service = new SyncService();
  const result = await service.syncData(
    repository,
    7,
    [
      { hostId: 1, localId: 'payment-1', customerId: 'customer-local-1' },
      { hostId: 1, localId: 'payment-2', customerId: '53' },
      { hostId: 1, localId: 'payment-3', customerId: 'unknown-customer' },
    ],
    async (_record, _transaction, _previousRecord, sourceRecord) => {
      callbackCustomerIds.push(sourceRecord.customerId);
    }
  );

  assert.deepEqual(persisted.map((record) => record.customerId), [53, 53]);
  assert.deepEqual(callbackCustomerIds, [53, 53]);
  assert.equal(customerLookup.mock.callCount(), 2);
  assert.equal(result.success.length, 2);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /Customer localId "unknown-customer" was not found/);
});

test('visit sync forwards only visitPlanId to both plan status updates', async (t) => {
  const transaction = {};
  t.mock.method(User, 'findOne', async () => ({ hostId: 1 }));
  const checkIns = [];
  const completions = [];
  t.mock.method(visitPlanService, 'onExistingVisitCheckIn', async (_hostId, visit) => {
    checkIns.push(visit);
  });
  t.mock.method(visitPlanService, 'onExistingVisitCompletion', async (_hostId, visit) => {
    completions.push(visit);
  });

  const service = new SyncService();
  service.syncData = async (_repository, _userId, records, afterPersist) => {
    const sourceRecord = { ...records[0] };
    const persistedRecord = { ...sourceRecord, id: 700, hostId: 1, userId: 7 };
    await afterPersist(persistedRecord, transaction, undefined, sourceRecord);
    return { success: [], failed: [], updated: [] };
  };
  service.syncVisitSummaryForVisit = async () => {};
  service.syncDailySummaryForActivity = async () => {};
  service.logActivity = async () => {};
  service.upsertUserLastLocationFromRecord = async () => {};

  await service.syncVisits(7, [{
    localId: 'visit-local-1',
    customerId: 53,
    visitPlanId: 501,
    checkInTime: 1795795200,
    checkOutTime: 1795802400,
  }]);

  assert.equal(checkIns[0].visitPlanId, 501);
  assert.equal(completions[0].visitPlanId, 501);
});

test('visit sync persists visitPlanId on check-in and keeps it when checkout omits it', async (t) => {
  const transaction = {};
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  t.mock.method(User, 'findOne', async () => ({ hostId: 1 }));
  let saved;
  t.mock.method(Visit, 'findOne', async ({ where }) =>
    saved && (where.localId === saved.localId || where.id === saved.id) ? saved : null
  );
  t.mock.method(Visit, 'create', async (values) => {
    saved = Visit.build({ ...values, id: 700 });
    t.mock.method(saved, 'update', async (changes) => {
      saved.set(changes);
      return saved;
    });
    return saved;
  });
  const forwardedIds = [];
  t.mock.method(visitPlanService, 'onExistingVisitCheckIn', async (_hostId, visit) => {
    forwardedIds.push(visit.visitPlanId);
  });
  t.mock.method(visitPlanService, 'onExistingVisitCompletion', async (_hostId, visit) => {
    forwardedIds.push(visit.visitPlanId);
  });
  const service = new SyncService();
  service.syncVisitSummaryForVisit = async () => {};
  service.syncDailySummaryForActivity = async () => {};
  service.logActivity = async () => {};
  service.upsertUserLastLocationFromRecord = async () => {};
  service.scheduleVisitLocationJobs = async () => {};
  service.invalidateDashboardOverview = async () => {};

  const checkIn = await service.syncVisits(7, [{
    localId: 'v1', customerId: 53, customerName: 'Customer', visitPlanId: 501, checkInTime: 100,
  }]);
  assert.equal(checkIn.success.length, 1, JSON.stringify(checkIn));
  assert.equal(saved.toJSON().visitPlanId, 501);
  const checkOut = await service.syncVisits(7, [{
    localId: 'v1', customerId: 53, checkInTime: 100, checkOutTime: 110,
  }]);
  assert.equal(checkOut.updated.length, 1, JSON.stringify(checkOut));
  assert.equal(saved.toJSON().visitPlanId, 501);
  assert.deepEqual(forwardedIds, [501, undefined, undefined]);

  const regular = await service.syncVisits(7, [{
    localId: 'v2', customerId: 53, customerName: 'Customer', checkInTime: 120,
  }]);
  assert.equal(regular.success.length, 1, JSON.stringify(regular));
  assert.equal(saved.toJSON().visitPlanId ?? null, null);
});

test('visit sync saves a host-owned beatPlanId and preserves it when omitted or null', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  t.mock.method(User, 'findOne', async () => ({ hostId: 1 }));
  const lookup = t.mock.method(BeatPlan, 'findOne', async ({ where, transaction: tx }) => {
    assert.equal(tx, transaction);
    assert.equal(where.hostId, 1);
    return where.id === 5 ? { id: 5 } : null;
  });
  let saved;
  t.mock.method(Visit, 'findOne', async ({ where }) => saved && (
    where.localId === saved.localId || where.id === saved.id
  ) ? {
      id: saved.id,
      toJSON: () => ({ ...saved }),
      update: async (values) => { saved = { ...saved, ...values }; },
    } : null);
  t.mock.method(Visit, 'create', async (values) => {
    saved = { ...values, id: 700 };
    return { id: 700, toJSON: () => ({ ...saved }) };
  });
  t.mock.method(visitPlanService, 'onExistingVisitCheckIn', async () => {});
  t.mock.method(visitPlanService, 'onExistingVisitCompletion', async () => {});
  const service = new SyncService();
  service.syncVisitSummaryForVisit = async () => {};
  service.syncDailySummaryForActivity = async () => {};
  service.logActivity = async () => {};
  service.upsertUserLastLocationFromRecord = async () => {};
  service.scheduleVisitLocationJobs = async () => {};
  service.invalidateDashboardOverview = async () => {};

  const created = await service.syncVisits(7, [{
    hostId: 99, userId: 88, localId: 'v1', customerId: 53, beatPlanId: 5, checkInTime: 100,
  }]);
  assert.equal(created.success.length, 1);
  assert.equal(saved.hostId, 1);
  assert.equal(saved.userId, 7);
  assert.equal(saved.beatPlanId, 5);
  for (const payload of [
    { visitPlanId: 501, checkOutTime: 110 },
    { beatPlanId: null, checkOutTime: 120 },
  ]) {
    const result = await service.syncVisits(7, [{ localId: 'v1', customerId: 53, ...payload }]);
    assert.equal(result.updated.length, 1, JSON.stringify(result));
    assert.equal(saved.beatPlanId, 5);
  }
  assert.equal(lookup.mock.callCount(), 1);
  const regular = await service.syncVisits(7, [{
    localId: 'v2', customerId: 53, visitPlanId: 501, checkInTime: 130,
  }]);
  assert.equal(regular.success.length, 1, JSON.stringify(regular));
  assert.equal(saved.beatPlanId, undefined);
  assert.equal(lookup.mock.callCount(), 1);
});

test('visit sync rejects invalid and cross-host beat plans per record', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  t.mock.method(User, 'findOne', async () => ({ hostId: 1 }));
  t.mock.method(BeatPlan, 'findOne', async ({ where }) => {
    assert.equal(where.hostId, 1);
    return null;
  });
  t.mock.method(Visit, 'findOne', async () => null);
  t.mock.method(Visit, 'create', async (values) => ({
    id: 700, toJSON: () => ({ ...values, id: 700 }),
  }));
  const service = new SyncService();
  const result = await service.syncVisits(7, [
    { localId: 'bad', beatPlanId: -1 },
    { localId: 'other-host', hostId: 99, beatPlanId: 5 },
  ]);
  assert.equal(result.failed.length, 2);
  assert.match(result.failed[0].error, /positive integer/);
  assert.match(result.failed[1].error, /Beat Plan not found/);
  assert.equal(result.success.length, 0);
});

test('order sync reuses the order customer ID for product rows', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  const customerLookup = t.mock.method(Customer, 'findOne', async () => Customer.build({ id: 53 }));
  t.mock.method(Order, 'findOne', async () => null);
  const createOrder = t.mock.method(Order, 'create', async (values) =>
    Order.build({ ...values, id: 104 })
  );

  let savedProducts;
  t.mock.method(
    OrderProductRepository.prototype,
    'replaceForOrder',
    async (_orderId, _userId, products) => {
      savedProducts = products;
    }
  );

  const service = new SyncService();
  service.generateNextOrderNumber = async () => 'ORD-1';
  service.syncVisitSummaryForActivity = async () => {};
  service.syncDailySummaryForActivity = async () => {};
  service.logActivity = async () => {};
  service.upsertUserLastLocationFromRecord = async () => {};
  service.invalidateDashboardOverview = async () => {};

  const result = await service.syncOrders(7, [
    {
      hostId: 1,
      localId: 'order-local-1',
      visitId: 82,
      customerId: 'customer-local-1',
      products: [{
        productId: 12,
        productName: 'Product',
        quantity: 1,
        customerId: 'different-product-customer-local-id',
      }],
    },
  ]);

  assert.equal(result.failed.length, 0, JSON.stringify(result));
  assert.equal(createOrder.mock.calls[0].arguments[0].customerId, 53);
  assert.equal(savedProducts[0].customerId, 53);
  assert.equal(customerLookup.mock.callCount(), 1);
  assert.equal(result.success.length, 1);
  assert.equal(result.failed.length, 0);
});

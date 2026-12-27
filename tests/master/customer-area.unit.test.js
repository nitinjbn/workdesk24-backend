require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Area, Customer, CustomerType, UserDailySummary, sequelize } = require('../../src/models');
const customerController = require('../../src/modules/master/controllers/customer.controller').default;
const syncController = require('../../src/modules/sync/controllers/sync.controller').default;
const customerRepository = require('../../src/modules/master/repositories/customer.repository').default;
const migration = require('../../src/migrations/20261210190000-add-customer-area');
const dailySummaryMigration = require('../../src/migrations/20261215220000-add-total-customers-created-to-daily-summary');
const creatorMigration = require('../../src/migrations/20261226110000-add-customer-type-creator');
const { Op } = require('sequelize');
const moment = require('moment-timezone');
const { CONFIG } = require('../../src/config/constants');

async function request(controller, action, body, hostId = 1) {
  let response;
  await controller[action](
    { body, user: { id: 2, hostId } },
    { json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  return response;
}

test('customer mobile validation detects every combination of Indian mobile formats', async (t) => {
  const formats = ['8826019950', '+918826019950', '08826019950'];
  let storedMobile;
  const find = t.mock.method(Customer, 'findOne', async ({ where }) =>
    where.mobile[Op.in].includes(storedMobile) ? { id: 4 } : null);

  for (const saved of formats) {
    storedMobile = saved;
    for (const submitted of formats) {
      await assert.rejects(
        request(customerController, 'validateMobile', { hostId: 1, mobile: submitted }),
        {
          statusCode: 400,
          code: 'DUPLICATE_MOBILE_NUMBER',
          message: 'The mobile number is already in use. Please use a different mobile number.',
        }
      );
    }
  }
  assert.equal(find.mock.callCount(), 9);
  assert.deepEqual(find.mock.calls[0].arguments[0], {
    attributes: ['id'],
    where: { hostId: 1, mobile: { [Op.in]: formats }, isDeleted: 0 },
  });
});

test('customer mobile validation preserves host, deletion, and non-Indian matching', async (t) => {
  const customers = [
    { hostId: 2, mobile: '+918826019950', isDeleted: 0 },
    { hostId: 1, mobile: '08826019950', isDeleted: 1 },
    { hostId: 1, mobile: '+12025550123', isDeleted: 0 },
  ];
  const find = t.mock.method(Customer, 'findOne', async ({ where }) =>
    customers.find((customer) =>
      customer.hostId === where.hostId && customer.isDeleted === where.isDeleted &&
      where.mobile[Op.in].includes(customer.mobile)
    ) || null);

  assert.deepEqual(
    await request(customerController, 'validateMobile', { hostId: '1', mobile: '8826019950' }),
    { success: true, message: 'Mobile number is available.', data: { exists: false } }
  );
  await assert.rejects(
    request(customerController, 'validateMobile', { hostId: 1, mobile: '+12025550123' }),
    { statusCode: 400, code: 'DUPLICATE_MOBILE_NUMBER' }
  );
  assert.deepEqual(find.mock.calls[1].arguments[0].where.mobile[Op.in], ['+12025550123']);
});

test('customer mobile validation rejects invalid requests and other hosts before querying', async (t) => {
  const find = t.mock.method(Customer, 'findOne', async () => null);
  for (const [body, message] of [
    [{ mobile: '9876543210' }, 'hostId is required.'],
    [{ hostId: null, mobile: '9876543210' }, 'hostId is required.'],
    [{ hostId: 0, mobile: '9876543210' }, 'hostId must be a positive integer.'],
    [{ hostId: 'abc', mobile: '9876543210' }, 'hostId must be a positive integer.'],
    [{ hostId: 1.5, mobile: '9876543210' }, 'hostId must be a positive integer.'],
    [{ hostId: 1 }, 'Mobile number is required.'],
    [{ hostId: 1, mobile: null }, 'Mobile number is required.'],
    [{ hostId: 1, mobile: '' }, 'Mobile number is required.'],
    [{ hostId: 1, mobile: '   ' }, 'Mobile number is required.'],
    [{ hostId: 1, mobile: 9876543210 }, 'Mobile number must be a string.'],
    [{ hostId: 1, mobile: '1'.repeat(21) }, 'Mobile number must not exceed 20 characters.'],
    [[], 'Request body must be an object.'],
  ]) {
    await assert.rejects(request(customerController, 'validateMobile', body), {
      statusCode: 400, code: 'VALIDATION_ERROR', message,
    });
  }
  await assert.rejects(
    request(customerController, 'validateMobile', { hostId: 2, mobile: '9876543210' }),
    { statusCode: 403 }
  );
  assert.equal(find.mock.callCount(), 0);
});

test('customer mobile validation propagates database errors', async (t) => {
  const error = new Error('Database unavailable');
  t.mock.method(Customer, 'findOne', async () => { throw error; });
  await assert.rejects(
    request(customerController, 'validateMobile', { hostId: 1, mobile: '9876543210' }),
    error
  );
});

function mockCustomerWrites(t) {
  t.mock.method(sequelize, 'transaction', async (work) => work({ LOCK: { UPDATE: 'UPDATE' } }));
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  const area = t.mock.method(Area, 'findOne', async ({ where }) =>
    Number(where.hostId) === 1 && where.id === 9 && where.isDeleted === 0 ? { id: 9 } : null);
  const create = t.mock.method(Customer, 'create', async (values) => ({
    id: 4, get: () => ({ id: 4, ...values }),
  }));
  const update = t.mock.method(Customer, 'update', async () => [1]);
  t.mock.method(customerRepository, 'getCustomerById', async () => ({ data: {} }));
  t.mock.method(customerRepository, 'saveCustomerUserAssignments', async () => []);
  t.mock.method(customerRepository, 'getCustomerUserAssignments', async () => []);
  return { area, create, update };
}

test('admin and app create save an optional tenant-scoped area', async (t) => {
  const { area, create } = mockCustomerWrites(t);
  const body = { hostId: 1, customerName: 'Customer', areaId: 9 };
  await request(customerController, 'createCustomer', body);
  await request(syncController, 'createCustomer', body);
  await request(customerController, 'createCustomer', { hostId: 1, customerName: 'Without area' });

  assert.deepEqual(area.mock.calls[0].arguments[0].where, { hostId: 1, id: 9, isDeleted: 0 });
  assert.equal(area.mock.callCount(), 2);
  assert.deepEqual(create.mock.calls.map((call) => call.arguments[0].areaId), [9, 9, undefined]);
  assert.equal(create.mock.calls[1].arguments[0].createdByUserType, 'USER');
});

test('admin customer creation records the authenticated creator instead of a client value', async (t) => {
  const { create } = mockCustomerWrites(t);
  const result = await request(customerController, 'createCustomer', {
    hostId: 1, customerName: 'Customer', createdByUserId: 999,
  });
  assert.equal(create.mock.calls[0].arguments[0].createdByUserId, 2);
  assert.equal(create.mock.calls[0].arguments[0].createdByUserType, 'ADMIN');
  assert.equal(result.data.createdByUserId, 2);
});

test('customer type creation records the authenticated creator instead of a client value', async (t) => {
  t.mock.method(customerRepository, 'getCustomerTypes', async () => ({ data: [] }));
  let created;
  t.mock.method(CustomerType, 'create', async (values) => {
    created = CustomerType.build({ ...values, id: 5 });
    return created;
  });
  let result;
  await customerController.addCustomerType(
    { body: { hostId: 1, customerType: 'Retailer', createdByUserId: 999 }, user: { id: '2', hostId: 1 } },
    { json: (payload) => { result = payload; } },
    (error) => { throw error; }
  );
  assert.equal(created.getDataValue('createdByUserId'), 2);
  assert.equal(result.data.customerTypeId, 5);
});

test('customer creation endpoints require a valid authenticated creator', async () => {
  for (const action of ['createCustomer', 'addCustomerType']) {
    await assert.rejects(customerController[action](
      { body: { hostId: 1, customerName: 'Customer', customerType: 'Retailer' } },
      {},
      (error) => { throw error; }
    ), { code: 'AUTH_REQUIRED' });
  }
});

test('customer type creator migration is retry-safe and leaves existing records unknown', async () => {
  const columns = {};
  const qi = {
    describeTable: async () => columns,
    addColumn: async (table, name, definition) => {
      assert.equal(table, 'wd_customer_types');
      assert.equal(name, 'createdByUserId');
      columns[name] = definition;
    },
  };
  await creatorMigration.up(qi);
  await creatorMigration.up(qi);
  assert.equal(columns.createdByUserId.allowNull, true);
  assert.equal(columns.createdByUserId.after, 'createdAt');
  assert.deepEqual(columns.createdByUserId.references, { model: 'wd_users', key: 'id' });
  await assert.rejects(creatorMigration.down(), /creator audit data/);
});

test('admin update changes, clears, or preserves the area', async (t) => {
  const { area, update } = mockCustomerWrites(t);
  const body = { hostId: 1, customerId: 4, customerName: 'Customer' };
  await request(customerController, 'updateCustomer', { ...body, areaId: 9 });
  await request(customerController, 'updateCustomer', { ...body, areaId: null });
  await request(customerController, 'updateCustomer', body);

  assert.equal(area.mock.callCount(), 1);
  assert.equal(update.mock.calls[0].arguments[0].areaId, 9);
  assert.equal(update.mock.calls[1].arguments[0].areaId, null);
  assert.equal(Object.hasOwn(update.mock.calls[2].arguments[0], 'areaId'), false);
});

test('invalid, deleted, foreign-host areas and foreign host requests do not write', async (t) => {
  const { create, update } = mockCustomerWrites(t);
  const body = { hostId: 1, customerName: 'Customer' };
  for (const areaId of [0, -1, 1.5, '9', true, 10]) {
    await assert.rejects(request(customerController, 'createCustomer', { ...body, areaId }),
      { code: 'VALIDATION_ERROR' });
    await assert.rejects(request(syncController, 'createCustomer', { ...body, areaId }),
      { code: 'VALIDATION_ERROR' });
    await assert.rejects(request(customerController, 'updateCustomer', {
      ...body, customerId: 4, areaId,
    }), { code: 'VALIDATION_ERROR' });
  }
  await assert.rejects(request(syncController, 'createCustomer', { ...body, hostId: 2, areaId: 9 }),
    { code: 'ACCESS_DENIED' });
  await assert.rejects(request(customerController, 'updateCustomer', {
    ...body, hostId: 2, customerId: 4, areaId: null,
  }), { code: 'ACCESS_DENIED' });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
});

test('customer area migration creates a nullable, host-scoped foreign key and tolerates manual setup', async () => {
  const calls = [];
  let columnExists = false;
  let indexExists = false;
  let constraintExists = false;
  const queryInterface = {
    describeTable: async () => columnExists ? { areaId: {} } : {},
    addColumn: async (...args) => { calls.push(['column', ...args]); columnExists = true; },
    showIndex: async () => indexExists ? [{ name: 'idx_customers_host_area' }] : [],
    addIndex: async (...args) => { calls.push(['index', ...args]); indexExists = true; },
    addConstraint: async (...args) => { calls.push(['constraint', ...args]); constraintExists = true; },
    sequelize: { query: async () => [constraintExists ? [{ CONSTRAINT_NAME: 'fk_customers_host_area' }] : []] },
  };
  await migration.up(queryInterface, { BIGINT: 'BIGINT' });
  await migration.up(queryInterface, { BIGINT: 'BIGINT' });
  assert.equal(calls.length, 3);
  assert.equal(calls[0][3].allowNull, true);
  assert.deepEqual(calls[1][2], ['hostId', 'areaId']);
  assert.deepEqual(calls[2][2].references, { table: 'wd_areas', fields: ['hostId', 'id'] });
});

test('app customer creation recalculates the creator count in the same transaction', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  const writes = [];
  t.mock.method(UserDailySummary, 'findOne', async (options) => {
    assert.equal(options.where.hostId, 1);
    assert.equal(options.where.userId, 2);
    assert.equal(options.where.isDeleted, 0);
    assert.equal(options.transaction, transaction);
    assert.equal(options.lock, 'UPDATE');
    return { update: async (values, options) => {
      assert.equal(options.transaction, transaction);
      writes.push(values);
    } };
  });
  let createdAt;
  t.mock.method(Customer, 'create', async (values, options) => {
    createdAt = values.createdAt;
    assert.equal(options.transaction, transaction);
    return { id: 4, get: () => ({ id: 4, ...values }) };
  });
  t.mock.method(Customer, 'count', async ({ where, transaction: tx }) => {
    assert.equal(tx, transaction);
    assert.equal(where.hostId, 1);
    assert.equal(where.createdByUserId, 2);
    assert.equal(where.createdByUserType, 'USER');
    assert.equal(where.isDeleted, 0);
    const day = moment.unix(createdAt).tz(CONFIG.REPORTING.TIMEZONE).startOf('day');
    assert.equal(where.createdAt[Op.gte], day.unix());
    assert.equal(where.createdAt[Op.lt], day.add(1, 'day').unix());
    return 3;
  });
  const body = { hostId: 1, customerName: 'App customer' };
  await request(syncController, 'createCustomer', body);
  await request(syncController, 'createCustomer', body);
  assert.deepEqual(writes.map((write) => write.totalCustomersCreated), [3, 3]);
});

test('a summary write failure rolls back app customer creation and is returned as an error', async (t) => {
  let rolledBack = false;
  t.mock.method(sequelize, 'transaction', async (work) => {
    try { return await work({ LOCK: { UPDATE: 'UPDATE' } }); }
    catch (error) { rolledBack = true; throw error; }
  });
  t.mock.method(UserDailySummary, 'findOne', async () => ({
    update: async () => { throw new Error('summary update failed'); },
  }));
  t.mock.method(Customer, 'create', async () => ({ id: 4 }));
  t.mock.method(Customer, 'count', async () => 1);
  await assert.rejects(request(syncController, 'createCustomer', {
    hostId: 1, customerName: 'App customer',
  }), /summary update failed/);
  assert.equal(rolledBack, true);
});

test('daily customer counter migration is retry-safe and defaults existing summaries to zero', async () => {
  const columns = {};
  const qi = {
    describeTable: async () => columns,
    addColumn: async (_table, name, definition) => { columns[name] = definition; },
    removeColumn: async (_table, name) => { delete columns[name]; },
  };
  await dailySummaryMigration.up(qi, require('sequelize'));
  await dailySummaryMigration.up(qi, require('sequelize'));
  assert.equal(columns.totalCustomersCreated.defaultValue, 0);
  assert.equal(columns.totalCustomersCreated.allowNull, false);
  await dailySummaryMigration.down(qi);
  assert.deepEqual(columns, {});
});

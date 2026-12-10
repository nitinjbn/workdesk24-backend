require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Area, Customer } = require('../../src/models');
const customerController = require('../../src/modules/master/controllers/customer.controller').default;
const syncController = require('../../src/modules/sync/controllers/sync.controller').default;
const customerRepository = require('../../src/modules/master/repositories/customer.repository').default;
const migration = require('../../src/migrations/20261210190000-add-customer-area');

async function request(controller, action, body, hostId = 1) {
  let response;
  await controller[action](
    { body, user: { id: 2, hostId } },
    { json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  return response;
}

function mockCustomerWrites(t) {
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

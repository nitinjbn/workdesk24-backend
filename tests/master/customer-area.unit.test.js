require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Area, Customer, CustomerType, HostSettings, UserDailySummary, sequelize } = require('../../src/models');
const CustomerUserAssignment = require('../../src/models/schemas/CustomerUserAssignment').default;
const customerController = require('../../src/modules/master/controllers/customer.controller').default;
const syncController = require('../../src/modules/sync/controllers/sync.controller').default;
const customerRepository = require('../../src/modules/master/repositories/customer.repository').default;
const migration = require('../../src/migrations/20261210190000-add-customer-area');
const dailySummaryMigration = require('../../src/migrations/20261215220000-add-total-customers-created-to-daily-summary');
const creatorMigration = require('../../src/migrations/20261226110000-add-customer-type-creator');
const otherAreaMigration = require('../../src/migrations/20261228100000-add-customer-other-area-name');
const distanceMigration = require('../../src/migrations/20261228110000-add-customer-distance-meters');
const customerLocalIdMigration = require('../../src/migrations/20261228120000-unique-customer-host-local-id');
const { Op, UniqueConstraintError } = require('sequelize');
const moment = require('moment-timezone');
const { CONFIG } = require('../../src/config/constants');

async function request(controller, action, body, hostId = 1, countryIsoCode, onStatus = () => {}) {
  let response;
  const res = {
    status: (status) => { onStatus(status); return res; },
    json: (payload) => { response = payload; },
  };
  await controller[action](
    { body, user: { id: 2, hostId, countryIsoCode } },
    res,
    (error) => { throw error; }
  );
  return response;
}

test('customer mobile validation detects every combination of Indian mobile formats', async (t) => {
  const formats = ['8826019950', '+918826019950', '08826019950'];
  let storedMobile;
  t.mock.method(HostSettings, 'findAll', async () => []);
  const find = t.mock.method(Customer, 'findOne', async ({ where }) =>
    where.id === 4 ? { customerId: 4 } :
      where.mobile[Op.in].includes(storedMobile) ? { id: 4 } : null);

  for (const saved of formats) {
    storedMobile = saved;
    for (const submitted of formats) {
      const result = await request(customerController, 'validateMobile', {
        hostId: 1, mobile: submitted,
      }, 1, undefined, (status) => assert.equal(status, 400));
      assert.equal(result.code, 'DUPLICATE_MOBILE_NUMBER');
      assert.equal(result.message, 'The mobile number is already in use. Please use a different mobile number.');
      assert.deepEqual(result.data, { exists: true, customer: { customerId: 4, assignedUsers: [] } });
    }
  }
  assert.equal(find.mock.callCount(), 18);
  assert.deepEqual(find.mock.calls[0].arguments[0], {
    attributes: ['id'],
    where: { hostId: 1, mobile: { [Op.in]: formats }, isDeleted: 0 },
    order: [['id', 'ASC']],
  });
});

test('customer mobile validation preserves host, deletion, and non-Indian matching', async (t) => {
  const customers = [
    { hostId: 2, mobile: '+918826019950', isDeleted: 0 },
    { hostId: 1, mobile: '08826019950', isDeleted: 1 },
    { id: 4, hostId: 1, mobile: '+12025550123', isDeleted: 0 },
  ];
  t.mock.method(HostSettings, 'findAll', async () => []);
  const find = t.mock.method(Customer, 'findOne', async ({ where }) => where.id === 4
    ? { customerId: 4 } :
    customers.find((customer) =>
      customer.hostId === where.hostId && customer.isDeleted === where.isDeleted &&
      where.mobile[Op.in].includes(customer.mobile)
    ) || null);

  assert.deepEqual(
    await request(customerController, 'validateMobile', { hostId: '1', mobile: '8826019950' }),
    { success: true, message: 'Mobile number is available.', data: { exists: false } }
  );
  const duplicate = await request(customerController, 'validateMobile', {
    hostId: 1, mobile: '+12025550123',
  }, 1, 'US', (status) => assert.equal(status, 400));
  assert.equal(duplicate.code, 'DUPLICATE_MOBILE_NUMBER');
  assert.deepEqual(find.mock.calls[1].arguments[0].where.mobile[Op.in], ['+12025550123']);
});

test('customer mobile validation applies equivalent formats only for India', async (t) => {
  const find = t.mock.method(Customer, 'findOne', async () => null);
  for (const [country, mobile, variants] of [
    ['US', '2025550123', ['2025550123']],
    ['US', '+12025550123', ['+12025550123']],
    ['DE', '015123456789', ['015123456789']],
    ['DE', '+4915123456789', ['+4915123456789']],
    ['IN', '8826019950', ['8826019950', '+918826019950', '08826019950']],
    [null, '8826019950', ['8826019950', '+918826019950', '08826019950']],
  ]) {
    const result = await request(customerController, 'validateMobile', {
      hostId: 1, mobile, countryIsoCode: 'US',
    }, 1, country);
    assert.deepEqual(result.data, { exists: false });
    assert.deepEqual(find.mock.calls.at(-1).arguments[0].where.mobile[Op.in], variants);
  }
});

test('customer mobile validation rejects invalid numbers and unsupported user countries', async (t) => {
  const find = t.mock.method(Customer, 'findOne', async () => null);
  for (const [mobile, country, message] of [
    ['123', 'IN', 'Mobile number is not possible.'],
    ['01123456789', 'IN', 'Only mobile numbers are allowed.'],
    ['+12025550123', 'IN', 'Mobile number does not match the user country.'],
    ['8826019950', 'ZZ', 'User countryIsoCode is not supported.'],
  ]) {
    await assert.rejects(
      request(customerController, 'validateMobile', { hostId: 1, mobile }, 1, country),
      { statusCode: 400, code: 'VALIDATION_ERROR', message }
    );
  }
  assert.equal(find.mock.callCount(), 0);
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

test('app and admin mobile routes apply country-specific duplicate matching', async (t) => {
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const cookieParser = require('cookie-parser');
  const { once } = require('node:events');
  const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
  const appRoutes = require('../../src/routes/v1/app').default;
  const adminRoutes = require('../../src/routes/v1/admin').default;
  const { errorHandler } = require('../../src/shared/middleware/error-handler.middleware');
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'customer-mobile-test-secret';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(userRepository, 'findById', async (id) => ({
    id, hostId: 1, accountStatus: 'ACTIVE', countryIsoCode: id === 3 || id === 5 ? 'IN' : 'US',
    isAdminUser: id === 3 || id === 4 ? 1 : 0, isFieldAppUser: 1,
  }));
  t.mock.method(HostSettings, 'findAll', async () => []);
  const assignments = t.mock.method(CustomerUserAssignment, 'findAll', async () => [{ userId: 2 }]);
  let matchState = { isEnabled: 1, approvalStatus: 'APPROVED' };
  const find = t.mock.method(Customer, 'findOne', async ({ where }) => where.id === 4 ? ({
    customerId: 4, customerName: 'Example customer', areaName: 'Central',
    customerMedia: [{ mediaId: 3 }], customerAttribute: [{ value: 'Example' }],
    customerUserAssignments: [{ userId: 2, user: { name: 'Example employee' } }],
  }) :
    ['+12025550123', '08826019950'].some((mobile) => where.mobile[Op.in].includes(mobile))
      ? { id: 4, ...matchState } : null);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1/app', appRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const token = jwt.sign({ userId: 2, tokenType: 'access' }, process.env.JWT_SECRET);
  async function post(body, authorization = `Bearer ${token}`, scope = 'app', action = 'validateMobile') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/${scope}/customers/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', authorization,
        'x-csrf-token': 'test-csrf', cookie: 'wd24_admin_csrf=test-csrf',
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  assert.equal((await post({ hostId: 1, mobile: '2025550123' }, '')).status, 401);
  assert.equal((await post({ hostId: 2, mobile: '2025550123' })).status, 403);
  const duplicate = await post({ hostId: 1, mobile: '+12025550123' });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.code, 'DUPLICATE_MOBILE_NUMBER');
  const available = await post({ hostId: 1, mobile: '2025550123' });
  assert.equal(available.status, 200);
  assert.deepEqual(available.body.data, { exists: false });
  assert.deepEqual(find.mock.calls[0].arguments[0].where, {
    hostId: 1, isDeleted: 0, mobile: { [Op.in]: ['+12025550123'] },
  });

  const indianAppToken = jwt.sign({ userId: 5, tokenType: 'access' }, process.env.JWT_SECRET);
  const indianAdminToken = jwt.sign({ userId: 3, tokenType: 'access' }, process.env.JWT_SECRET);
  const adminDuplicate = await post({ hostId: 1, mobile: '8826019950' }, `Bearer ${indianAdminToken}`, 'admin');
  const details = await post({ hostId: 1, customerId: 4 }, `Bearer ${indianAdminToken}`, 'admin', 'getCustomerDetails');
  assert.equal(details.status, 200);
  assert.equal(adminDuplicate.status, 400);
  assert.deepEqual(adminDuplicate.body.data, { exists: true, ...details.body.data });
  assert.deepEqual(duplicate.body.data, adminDuplicate.body.data);
  for (const state of [
    { isEnabled: 1, approvalStatus: 'APPROVED' },
    { isEnabled: 0, approvalStatus: 'APPROVED' },
    { isEnabled: 1, approvalStatus: 'REJECTED' },
  ]) {
    matchState = state;
    const appDuplicate = await post({ hostId: 1, mobile: '+918826019950' }, `Bearer ${indianAppToken}`);
    assert.equal(appDuplicate.status, 400);
    assert.equal(appDuplicate.body.code, 'DUPLICATE_MOBILE_NUMBER');
    assert.deepEqual(appDuplicate.body.data, adminDuplicate.body.data);
  }
  assert.equal(assignments.mock.callCount(), 0);
  const usAdminToken = jwt.sign({ userId: 4, tokenType: 'access' }, process.env.JWT_SECRET);
  const adminAvailable = await post({ hostId: 1, mobile: '2025550123' }, `Bearer ${usAdminToken}`, 'admin');
  assert.equal(adminAvailable.status, 200);
  assert.deepEqual(adminAvailable.body.data, { exists: false });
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

test('app customer creation stores only the first 20 mobile characters', async (t) => {
  const { create } = mockCustomerWrites(t);
  const body = { hostId: 1, customerName: 'Customer' };
  for (const mobile of [
    '1234567890\n1234567890\nextra details',
    '12345678901234567890',
    '12345',
    null,
    '😀'.repeat(21),
  ]) {
    await request(syncController, 'createCustomer', { ...body, mobile });
  }
  await request(customerController, 'createCustomer', { ...body, mobile: '123456789012345678901' });
  assert.deepEqual(create.mock.calls.map((call) => call.arguments[0].mobile), [
    '1234567890\n123456789',
    '12345678901234567890',
    '12345',
    null,
    '😀'.repeat(20),
    '123456789012345678901',
  ]);
});

test('app customer retry returns the existing host customer without repeating related writes', async (t) => {
  const { create } = mockCustomerWrites(t);
  create.mock.mockImplementation(async () => { throw new UniqueConstraintError(); });
  const lookup = t.mock.method(Customer, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { hostId: 1, localId: 'local-1', isDeleted: 0 });
    return { id: 45 };
  });
  const media = t.mock.method(customerRepository, 'saveCustomerMedia', async () => {});
  const response = await request(syncController, 'createCustomer', {
    hostId: 1, localId: 'local-1', customerName: 'Customer',
    customerMedia: [{ mediaUrl: 'image' }], assignedUserIds: [2],
  });
  assert.deepEqual(response, {
    success: true, message: 'Customer created successfully', data: { customerId: 45 },
  });
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(media.mock.callCount(), 0);
  assert.equal(customerRepository.saveCustomerUserAssignments.mock.callCount(), 0);
});

test('app customer creation commits related records once and retries return the same ID', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  let saved = null;
  t.mock.method(Customer, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { hostId: 1, localId: 'local-1', isDeleted: 0 });
    return saved;
  });
  const create = t.mock.method(Customer, 'create', async (_values, options) => {
    assert.equal(options.transaction, transaction);
    if (saved) throw new UniqueConstraintError();
    saved = { id: 45 };
    return { id: 45, get: () => saved };
  });
  const writes = [];
  for (const method of ['saveCustomerMedia', 'updateCustomerMedia', 'saveCustomerAttributes', 'saveCustomerUserAssignments']) {
    t.mock.method(customerRepository, method, async (_values, tx) => {
      assert.equal(tx, transaction);
      writes.push(method);
    });
  }
  const body = {
    hostId: 1, localId: 'local-1', customerName: 'Customer',
    customerMedia: [{ mediaUrl: 'image' }, { mediaId: 8 }],
    customerAttribute: [{ attributeName: 'Type', attributeValue: 'A' }],
    assignedUserIds: [2],
  };
  const first = await request(syncController, 'createCustomer', body);
  assert.equal(Customer.findOne.mock.callCount(), 0);
  const retry = await request(syncController, 'createCustomer', body);
  assert.deepEqual(first, retry);
  assert.deepEqual(first.data, { customerId: 45 });
  assert.equal(create.mock.callCount(), 2);
  assert.equal(Customer.findOne.mock.callCount(), 1);
  assert.deepEqual(writes, ['saveCustomerMedia', 'updateCustomerMedia', 'saveCustomerAttributes', 'saveCustomerUserAssignments']);
});

test('app customer retry after a competing create returns the committed customer', async (t) => {
  let rolledBack = false;
  t.mock.method(sequelize, 'transaction', async (work) => {
    try { return await work({ LOCK: { UPDATE: 'UPDATE' } }); }
    catch (error) { rolledBack = true; throw error; }
  });
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  let lookups = 0;
  t.mock.method(Customer, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { hostId: 1, localId: 'local-1', isDeleted: 0 });
    lookups += 1;
    return { id: 45 };
  });
  t.mock.method(Customer, 'create', async () => { throw new UniqueConstraintError(); });
  const response = await request(syncController, 'createCustomer', {
    hostId: 1, localId: 'local-1', customerName: 'Customer',
  });
  assert.equal(rolledBack, true);
  assert.equal(lookups, 1);
  assert.deepEqual(response.data, { customerId: 45 });
});

test('app customer create propagates unique conflicts without an active customer in the host', async (t) => {
  t.mock.method(sequelize, 'transaction', async (work) => work({ LOCK: { UPDATE: 'UPDATE' } }));
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  const lookup = t.mock.method(Customer, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { hostId: 1, localId: 'local-1', isDeleted: 0 });
    return null;
  });
  const conflict = new UniqueConstraintError();
  t.mock.method(Customer, 'create', async () => { throw conflict; });
  await assert.rejects(request(syncController, 'createCustomer', {
    hostId: 1, localId: 'local-1', customerName: 'Customer',
  }), (error) => error === conflict);
  assert.equal(lookup.mock.callCount(), 1);
});

test('app customer related writes share the creation transaction and failures roll it back', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  let rolledBack = false;
  t.mock.method(sequelize, 'transaction', async (work) => {
    try { return await work(transaction); } catch (error) { rolledBack = true; throw error; }
  });
  t.mock.method(UserDailySummary, 'findOne', async () => null);
  t.mock.method(Customer, 'findOne', async () => null);
  t.mock.method(Customer, 'create', async (_values, options) => {
    assert.equal(options.transaction, transaction);
    return { id: 4, get: () => ({ id: 4 }) };
  });
  const conflict = new UniqueConstraintError();
  t.mock.method(customerRepository, 'saveCustomerMedia', async (_values, tx) => {
    assert.equal(tx, transaction);
    throw conflict;
  });
  await assert.rejects(request(syncController, 'createCustomer', {
    hostId: 1, localId: 'local-1', customerName: 'Customer',
    customerMedia: [{ mediaUrl: 'image' }],
  }), (error) => error === conflict);
  assert.equal(rolledBack, true);
  assert.equal(Customer.findOne.mock.callCount(), 0);
});

test('app customer creation saves the optional other area independently of areaId', async (t) => {
  const { create } = mockCustomerWrites(t);
  const body = { hostId: 1, customerName: 'Customer' };
  const response = await request(syncController, 'createCustomer', {
    ...body, areaId: 9, otherAreaName: '  Other locality  ',
  });
  await request(syncController, 'createCustomer', { ...body, otherAreaName: 'A'.repeat(150) });
  await request(syncController, 'createCustomer', { ...body, otherAreaName: null });
  await request(syncController, 'createCustomer', body);

  assert.deepEqual(response.data, { customerId: 4 });
  assert.equal(create.mock.calls[0].arguments[0].areaId, 9);
  assert.deepEqual(create.mock.calls.map((call) => call.arguments[0].otherAreaName), [
    'Other locality', 'A'.repeat(150), null, undefined,
  ]);
});

test('app customer creation rejects invalid other area names without writing', async (t) => {
  const { create } = mockCustomerWrites(t);
  for (const otherAreaName of ['', '   ', 'A'.repeat(151), 42, {}, []]) {
    await assert.rejects(request(syncController, 'createCustomer', {
      hostId: 1, customerName: 'Customer', otherAreaName,
    }), { code: 'VALIDATION_ERROR' });
  }
  assert.equal(create.mock.callCount(), 0);
});

test('app customer creation saves optional distanceMeters including zero and the six-digit limit', async (t) => {
  const { create } = mockCustomerWrites(t);
  const body = { hostId: 1, customerName: 'Customer' };
  for (const distanceMeters of [0, 1, 999999, null]) {
    const response = await request(syncController, 'createCustomer', { ...body, distanceMeters });
    assert.deepEqual(response.data, { customerId: 4 });
  }
  await request(syncController, 'createCustomer', body);
  assert.deepEqual(create.mock.calls.map((call) => call.arguments[0].distanceMeters), [
    0, 1, 999999, null, undefined,
  ]);
});

test('app customer creation rejects invalid distanceMeters without writing', async (t) => {
  const { create } = mockCustomerWrites(t);
  for (const distanceMeters of [-1, 1000000, 1.5, '100', true, {}, NaN, Infinity]) {
    await assert.rejects(request(syncController, 'createCustomer', {
      hostId: 1, customerName: 'Customer', distanceMeters,
    }), { code: 'VALIDATION_ERROR' });
  }
  assert.equal(create.mock.callCount(), 0);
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

test('other area name migration adds a nullable customer column only once', async () => {
  const calls = [];
  let exists = false;
  const queryInterface = {
    describeTable: async (table) => {
      assert.equal(table, 'wd_customers');
      return exists ? { otherAreaName: {} } : {};
    },
    addColumn: async (...args) => { calls.push(args); exists = true; },
  };
  await otherAreaMigration.up(queryInterface);
  await otherAreaMigration.up(queryInterface);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'wd_customers');
  assert.equal(calls[0][1], 'otherAreaName');
  assert.equal(calls[0][2].type.options.length, 150);
  assert.equal(calls[0][2].allowNull, true);
  assert.equal(Customer.rawAttributes.otherAreaName.type.options.length, 150);
  await assert.rejects(otherAreaMigration.down(), /Cannot automatically remove/);
});

test('customer distance migration adds a nullable integer only once', async () => {
  const calls = [];
  let exists = false;
  const queryInterface = {
    describeTable: async (table) => {
      assert.equal(table, 'wd_customers');
      return exists ? { distanceMeters: {} } : {};
    },
    addColumn: async (...args) => { calls.push(args); exists = true; },
  };
  await distanceMigration.up(queryInterface);
  await distanceMigration.up(queryInterface);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'wd_customers');
  assert.equal(calls[0][1], 'distanceMeters');
  assert.equal(calls[0][2].type.key, 'INTEGER');
  assert.equal(calls[0][2].allowNull, true);
  assert.equal(calls[0][2].defaultValue, null);
  assert.equal(Customer.rawAttributes.distanceMeters.type.key, 'INTEGER');
  await assert.rejects(distanceMigration.down(), /Cannot automatically remove/);
});

test('customer localId migration adds a tenant unique index and rejects existing duplicates', async () => {
  let indexes = [];
  let duplicates = [];
  const calls = [];
  const queryInterface = {
    showIndex: async () => indexes,
    sequelize: { query: async () => duplicates },
    addIndex: async (...args) => { calls.push(args); indexes = [{ name: 'uq_customers_host_local_id' }]; },
  };
  duplicates = [{ hostId: 1 }];
  await assert.rejects(customerLocalIdMigration.up(queryInterface), /Duplicate customer localIds/);
  assert.equal(calls.length, 0);
  duplicates = [];
  await customerLocalIdMigration.up(queryInterface);
  await customerLocalIdMigration.up(queryInterface);
  assert.deepEqual(calls, [[
    'wd_customers', ['hostId', 'localId'], { name: 'uq_customers_host_local_id', unique: true },
  ]]);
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

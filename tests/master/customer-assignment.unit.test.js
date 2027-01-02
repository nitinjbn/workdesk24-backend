require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const hostSettings = require('../../src/shared/utils/host-settings.util');

const { CustomerService } = require('../../src/modules/master/services/customer.service');
const customerController =
  require('../../src/modules/master/controllers/customer.controller').default;
const { Customer } = require('../../src/models');
const CustomerUserAssignment = require('../../src/models/schemas/CustomerUserAssignment').default;
const customerRepository =
  require('../../src/modules/master/repositories/customer.repository').default;

test('customer assignment diff separates new and removed users', () => {
  const service = new CustomerService();

  const result = service.resolveCustomerUserAssignmentChanges([1, 2, 3], [2, 3, 4, 5]);

  assert.deepEqual(result, {
    toInsert: [4, 5],
    toDelete: [1],
  });
});

test('transactional assignment uses a tenant-scoped customer lock and a current read', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const customerLock = t.mock.method(Customer, 'findOne', async () => ({ id: 8 }));
  const assignmentRead = t.mock.method(CustomerUserAssignment, 'findAll', async () => [{ userId: 8 }]);
  const assignmentWrite = t.mock.method(CustomerUserAssignment, 'bulkCreate', async () => []);

  await new CustomerService().assignUserIfCustomerRestricted(3, 8, 7, transaction);

  assert.deepEqual(customerLock.mock.calls[0].arguments[0].where, { id: 8, hostId: 3, isDeleted: 0 });
  assert.equal(customerLock.mock.calls[0].arguments[0].lock, 'UPDATE');
  assert.deepEqual(assignmentRead.mock.calls[0].arguments[0].where, { hostId: 3, customerId: 8, isDeleted: 0 });
  assert.equal(assignmentRead.mock.calls[0].arguments[0].lock, 'UPDATE');
  assert.equal(assignmentRead.mock.calls[0].arguments[0].transaction, transaction);
  assert.equal(assignmentWrite.mock.calls[0].arguments[1].transaction, transaction);
  assert.equal(assignmentWrite.mock.calls[0].arguments[0][0].userId, 7);
});

test('visit assignment leaves an open customer unassigned', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(Customer, 'findOne', async () => ({ id: 8 }));
  t.mock.method(CustomerUserAssignment, 'findAll', async () => []);
  const assignmentWrite = t.mock.method(CustomerUserAssignment, 'bulkCreate', async () => []);

  await new CustomerService().assignUserIfCustomerRestricted(3, 8, 7, transaction);

  assert.equal(assignmentWrite.mock.callCount(), 0);
});

test('paginated customers select customer type and area with host-scoped left joins', async () => {
  const originalCount = Customer.count;
  const originalQuery = Customer.sequelize.query;
  let selectSql;

  Customer.count = async () => 0;
  Customer.sequelize.query = async (sql) => {
    selectSql = sql;
    return [];
  };

  try {
    await customerRepository.getCustomers({ hostId: 1, page: 1, limit: 10 });
  } finally {
    Customer.count = originalCount;
    Customer.sequelize.query = originalQuery;
  }

  assert.match(selectSql, /JOIN `wd_customer_types` AS `customerTypeDetails`/);
  assert.match(selectSql, /`customerTypeDetails`\.`customerTypeName`/);
  assert.match(selectSql, /`Customer`\.`areaId`/);
  assert.match(selectSql, /`areaDetails`\.`name` AS `areaName`/);
  assert.match(selectSql, /LEFT OUTER JOIN `wd_areas` AS `areaDetails` ON `Customer`\.`areaId` = `areaDetails`\.`id` AND `areaDetails`\.`hostId` = 1/);
  assert.match(selectSql, /`createdByUser`\.`name` AS `createdByUserName`/);
  assert.match(selectSql, /LEFT OUTER JOIN `wd_users` AS `createdByUser` ON `Customer`\.`createdByUserId` = `createdByUser`\.`id`/);
  assert.match(
    selectSql,
    /ORDER BY `Customer`\.`createdAt` DESC, `Customer`\.`updatedAt` DESC/
  );
  assert.doesNotMatch(selectSql, /FROM \(SELECT/);
});

test('customer list filters createdAt by YYYY-MM-DD days in the host time zone', async (t) => {
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => ({
    timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
  }));
  const find = t.mock.method(Customer, 'findAll', async () => []);
  const list = (createdAt) => new CustomerService().getCustomers({ hostId: 1, filter: { createdAt } }, { hostId: 1 });

  await list({ from: '2027-01-01', to: '2027-01-02' });
  await list({ to: '2027-01-01' });

  const [range, upTo] = find.mock.calls.map((call) => call.arguments[0].where.createdAt);
  assert.equal(range[Op.gte], Date.parse('2027-01-01T00:00:00+05:30') / 1000);
  assert.equal(range[Op.lte], Date.parse('2027-01-02T23:59:59+05:30') / 1000);
  assert.equal(upTo[Op.gte], undefined);
  assert.equal(upTo[Op.lte], Date.parse('2027-01-01T23:59:59+05:30') / 1000);

  for (const invalid of ['2027-01-01', { from: '01-01-2027' }, { from: '2027-02-30' },
    { from: '2027-01-02', to: '2027-01-01' }, { fromDate: '2027-01-01' }]) {
    await assert.rejects(list(invalid), { code: 'VALIDATION_ERROR' });
  }
  assert.equal(find.mock.callCount(), 2);
});

test('customer list serializes assigned users', async () => {
  const originalFindAll = Customer.findAll;
  const customer = Customer.build({ id: 1, hostId: 1, customerName: 'Test customer', areaId: 9 });
  customer.setDataValue('areaName', 'Central');
  customer.setDataValue('createdByUserName', 'Creator');
  const noArea = Customer.build({ id: 2, hostId: 1, customerName: 'No area', areaId: null });
  noArea.setDataValue('areaName', null);
  noArea.setDataValue('createdByUserName', null);
  customer.setDataValue('customerUserAssignments', [
    { userId: 7, user: { id: 7, name: 'Test user', employeeCode: 'E007' } },
  ]);
  Customer.findAll = async () => [customer, noArea];

  let result;
  try {
    result = await customerRepository.getCustomers({ hostId: 1 });
  } finally {
    Customer.findAll = originalFindAll;
  }

  const [serializedCustomer, serializedNoArea] = JSON.parse(JSON.stringify(result.data));
  assert.equal(serializedCustomer.areaId, 9);
  assert.equal(serializedCustomer.areaName, 'Central');
  assert.equal(serializedCustomer.createdByUserName, 'Creator');
  assert.equal(serializedNoArea.areaId, null);
  assert.equal(serializedNoArea.areaName, null);
  assert.equal(serializedNoArea.createdByUserName, null);
  assert.deepEqual(serializedCustomer.assignedUsers, [
    { userId: 7, employeeName: 'Test user', employeeCode: 'E007' },
  ]);
  assert.equal('customerUserAssignments' in serializedCustomer, false);
});

test('customer download selects creator name without applying pagination', async (t) => {
  const select = t.mock.method(Customer.sequelize, 'query', async () => []);
  const count = t.mock.method(Customer, 'count', async () => 0);

  const result = await customerRepository.getCustomers({
    hostId: 7, page: 2, limit: 10, download: true, filter: { approvalStatus: 'PENDING' },
  });

  assert.deepEqual(result, { data: [] });
  assert.equal(count.mock.callCount(), 0);
  const [sql] = select.mock.calls[0].arguments;
  assert.match(sql, /`createdByUser`\.`name` AS `createdByUserName`/);
  assert.match(sql, /LEFT OUTER JOIN `wd_users` AS `createdByUser`/);
  assert.match(sql, /`Customer`\.`hostId` = 7/);
  assert.match(sql, /`Customer`\.`approvalStatus` = 'PENDING'/);
  assert.doesNotMatch(sql, /\bLIMIT\b/);
});

async function requestCustomerNames(body, hostId = 7) {
  let response;
  await customerController.getAllCustomers(
    { body, user: { hostId } },
    { json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  return response.data;
}

test('report filter selects only the customer lookup fields without a count or limit by default', async (t) => {
  const customer = Customer.build({ id: 8, customerName: 'Acme', email: 'not-returned@example.com' });
  customer.setDataValue('customerType', 'Retailer');
  const select = t.mock.method(Customer.sequelize, 'query', async () => [customer]);
  const count = t.mock.method(Customer, 'count', async () => 1);

  assert.deepEqual(await requestCustomerNames({}), {
    customers: [{ id: 8, customerName: 'Acme', customerCode: null, customerType: 'Retailer' }],
  });
  assert.equal(count.mock.callCount(), 0);
  assert.equal(select.mock.callCount(), 1);
  const [sql] = select.mock.calls[0].arguments;
  assert.match(sql, /^SELECT `Customer`\.`id`, `Customer`\.`customerName`, `Customer`\.`customerCode`, `customerTypeDetails`\.`customerTypeName` AS `customerType` FROM /);
  assert.match(sql, /LEFT OUTER JOIN `wd_customer_types` AS `customerTypeDetails`/);
  assert.doesNotMatch(sql, /`wd_areas`/);
  assert.match(sql, /WHERE `Customer`\.`hostId` = 7 AND `Customer`\.`isDeleted` = 0/);
  assert.match(sql, /ORDER BY `Customer`\.`customerName` ASC, `Customer`\.`id` ASC/);
  assert.doesNotMatch(sql, /\bLIMIT\b/);
});

test('report filter applies limit and offset only when pagination is requested', async (t) => {
  const customer = Customer.build({ id: 9, customerName: 'Beta', customerCode: 'B9' });
  customer.setDataValue('customerType', null);
  const select = t.mock.method(Customer.sequelize, 'query', async () => [customer]);
  const count = t.mock.method(Customer, 'count', async () => 3);

  const result = await requestCustomerNames({ page: 2, limit: 2 });
  assert.deepEqual(result.customers, [
    { id: 9, customerName: 'Beta', customerCode: 'B9', customerType: null },
  ]);
  assert.deepEqual(result.pagination, {
    total: 3, page: 2, limit: 2, totalPages: 2,
    hasNextPage: false, hasPreviousPage: true, nextPage: null, previousPage: 1,
  });
  assert.equal(count.mock.callCount(), 1);
  assert.match(select.mock.calls[0].arguments[0], /LIMIT 2, 2/);
});

test('customer details select area with a tenant-scoped left join', async (t) => {
  const customer = Customer.build({ id: 8, hostId: 7, customerName: 'Acme', areaId: 9 });
  customer.setDataValue('areaName', 'Central');
  const noArea = Customer.build({ id: 10, hostId: 7, customerName: 'Beta', areaId: null });
  noArea.setDataValue('areaName', null);
  const find = t.mock.method(Customer, 'findOne', async ({ where }) =>
    where.id === 8 ? customer : noArea);

  const result = await customerRepository.getCustomerById({ hostId: 7, customerId: 8 });
  assert.equal(result.data.areaId, 9);
  assert.equal(result.data.areaName, 'Central');
  const options = find.mock.calls[0].arguments[0];
  assert.deepEqual(options.where, { id: 8, hostId: 7, isDeleted: 0 });
  Customer._expandAttributes(options);
  Customer._validateIncludedElements(options);
  const sql = Customer.sequelize.getQueryInterface().queryGenerator.selectQuery(
    Customer.getTableName(), options, Customer
  );
  assert.match(sql, /`areaDetails`\.`name` AS `areaName`/);
  assert.match(sql, /LEFT OUTER JOIN `wd_areas` AS `areaDetails` ON `Customer`\.`areaId` = `areaDetails`\.`id` AND `areaDetails`\.`hostId` = 7/);
  const withoutArea = await customerRepository.getCustomerById({ hostId: 7, customerId: 10 });
  assert.equal(withoutArea.data.areaId, null);
  assert.equal(withoutArea.data.areaName, null);
});

test('getAllCustomers filters by a single approval status or a list of statuses', async (t) => {
  const { Op } = require('sequelize');
  const queries = [];
  t.mock.method(Customer, 'findAll', async (query) => {
    queries.push(query);
    return [];
  });

  assert.deepEqual(await requestCustomerNames({ filters: { approvalStatus: 'APPROVED' } }), {
    customers: [],
  });
  assert.deepEqual(await requestCustomerNames({
    filters: { approvalStatus: ['PENDING', 'APPROVED'] },
  }), { customers: [] });
  assert.equal(queries[0].where.approvalStatus, 'APPROVED');
  assert.deepEqual(queries[1].where.approvalStatus, {
    [Op.in]: ['PENDING', 'APPROVED'],
  });
  assert.deepEqual(queries.map((query) => query.where.hostId), [7, 7]);
});

test('getAllCustomers rejects unsupported approval statuses before querying', async (t) => {
  const select = t.mock.method(Customer, 'findAll', async () => []);
  for (const filters of [
    { approvalStatus: 'UNKNOWN' },
    { approvalStatus: ['PENDING', 'UNKNOWN'] },
    { approvalStatus: 42 },
    null,
  ]) {
    await assert.rejects(requestCustomerNames({ filters }), {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  }
  assert.equal(select.mock.callCount(), 0);
});

test('report filter accepts matching numeric or string host IDs and rejects a different host', async (t) => {
  const select = t.mock.method(Customer.sequelize, 'query', async () => []);
  assert.deepEqual(await requestCustomerNames({ hostId: 7 }, '7'), { customers: [] });
  assert.deepEqual(await requestCustomerNames({ hostId: '7' }), { customers: [] });
  await assert.rejects(requestCustomerNames({ hostId: 8 }, '7'), {
    code: 'ACCESS_DENIED',
    statusCode: 403,
  });
  assert.equal(select.mock.callCount(), 2);
});

test('report filter rejects invalid pagination before querying', async (t) => {
  const select = t.mock.method(Customer.sequelize, 'query', async () => []);
  for (const body of [{ page: 1 }, { limit: 1 }, { page: 1, limit: 101 }, { page: 0, limit: 1 }]) {
    await assert.rejects(requestCustomerNames(body), { code: 'VALIDATION_ERROR', statusCode: 400 });
  }
  assert.equal(select.mock.callCount(), 0);
});

require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');

const { Customer } = require('../../src/models');
const { CustomerRepository } = require('../../src/modules/sync/repositories/customers.repository');

test('sync customers include unassigned customers or those assigned to the user', async () => {
  const originalQuery = Customer.sequelize.query;
  let selectSql;

  Customer.sequelize.query = async (sql) => {
    selectSql = sql;
    return [];
  };

  try {
    await new CustomerRepository().getCustomers({ hostId: 3, userId: 7 });
  } finally {
    Customer.sequelize.query = originalQuery;
  }

  assert.match(
    selectSql,
    /LEFT OUTER JOIN `wd_customer_user_assignments` AS `customerUserAssignments`/
  );
  assert.match(selectSql, /`customerUserAssignments`\.`hostId` = 3/);
  assert.match(selectSql, /`customerUserAssignments`\.`isDeleted` = 0/);
  assert.match(selectSql, /`customerUserAssignments`\.`id` IS NULL/);
  assert.match(selectSql, /`customerUserAssignments`\.`userId` = 7/);
  assert.match(selectSql, /`Customer`\.`areaId`/);
  assert.match(selectSql, /`Customer`\.`otherAreaName`/);
  assert.match(selectSql, /`Customer`\.`distanceMeters`/);
  assert.match(selectSql, /`areaDetails`\.`name` AS `areaName`/);
  assert.match(selectSql, /LEFT OUTER JOIN `wd_areas` AS `areaDetails` ON `Customer`\.`areaId` = `areaDetails`\.`id` AND `areaDetails`\.`hostId` = 3/);
  assert.match(
    selectSql,
    /`customerUserAssignments`\.`id` IS NULL OR `customerUserAssignments`\.`userId` = 7/
  );
});

test('sync customers return numeric area IDs and area names without changing customer data', async (t) => {
  const rows = [
    { customerId: 1, areaId: '9', areaName: 'Central', otherAreaName: 'Other locality', distanceMeters: 0, customerAttribute: [] },
    { customerId: 2, areaId: null, areaName: null, otherAreaName: null, distanceMeters: null, customerAttribute: [] },
    { customerId: 3, areaId: 11, areaName: null, customerAttribute: [] },
  ];
  t.mock.method(Customer, 'findAll', async () => rows.map((row) => ({ toJSON: () => ({ ...row }) })));
  const customers = await new CustomerRepository().getCustomers({ hostId: 3, userId: 7 });

  assert.deepEqual(customers, [
    { customerId: 1, areaId: 9, areaName: 'Central', otherAreaName: 'Other locality', distanceMeters: 0, customerAttribute: [] },
    { customerId: 2, areaId: null, areaName: null, otherAreaName: null, distanceMeters: null, customerAttribute: [] },
    { customerId: 3, areaId: 11, areaName: null, customerAttribute: [] },
  ]);
});

test('sync customers reject area IDs that cannot be represented safely', async (t) => {
  t.mock.method(Customer, 'findAll', async () => [
    { toJSON: () => ({ areaId: '9007199254740993', customerAttribute: [] }) },
  ]);
  await assert.rejects(
    new CustomerRepository().getCustomers({ hostId: 3, userId: 7 }),
    /areaId cannot be represented as a safe positive integer/
  );
});

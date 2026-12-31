require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../../src/models');
const controller = require('../../src/modules/master/controllers/user.controller').default;
const repository = require('../../src/modules/master/repositories/users-report.repository').default;
const validator = require('../../src/modules/master/helpers/user.validator').default;
const migration = require('../../src/migrations/20261226100000-add-user-designation-creator');
const fixMigration = require('../../src/migrations/20261226120000-fix-user-designation-creator-name');

test.after(() => models.sequelize.close());

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('creation endpoints persist the authenticated creator and ignore client values', async (context) => {
  context.mock.method(validator, 'checkCreateAppUserEligibility', async () => {});
  context.mock.method(controller, 'validateMobile', async () => ({
    isValid: true, countryCode: '+1', e164: '+15555550123',
  }));
  context.mock.method(controller, 'validateEmail', async () => ({
    isValid: true, email: 'employee@example.com',
  }));
  context.mock.method(repository, 'getDesignations', async () => ({ data: [] }));
  context.mock.method(repository, 'createUserSettings', async () => []);
  let savedUser;
  let savedDesignation;
  context.mock.method(models.User, 'create', async (data) => {
    savedUser = models.User.build({ ...data, id: 8 });
    return savedUser;
  });
  context.mock.method(models.Designation, 'create', async (data) => {
    savedDesignation = models.Designation.build({ ...data, id: 9 });
    return savedDesignation;
  });

  const user = { id: '7', hostId: 41 };
  const userResponse = response();
  await controller.createAppUser({
    user,
    body: {
      hostId: 41, name: 'Employee', email: 'employee@example.com',
      mobile: '+15555550123', countryIsoCode: 'US', createdByUserId: 999, createByUserId: 998, settings: {},
    },
  }, userResponse, (error) => { throw error; });
  assert.equal(userResponse.statusCode, 200);
  assert.equal(userResponse.body.data.userId, 8);
  assert.equal(savedUser.getDataValue('createdByUserId'), 7);

  const designationResponse = response();
  await controller.addDesignation({
    user,
    body: { hostId: 41, designation: 'Manager', createdByUserId: 999, createByUserId: 998 },
  }, designationResponse, (error) => { throw error; });
  assert.equal(designationResponse.statusCode, 200);
  assert.equal(savedDesignation.getDataValue('createdByUserId'), 7);
  assert.equal(designationResponse.body.data.createdByUserId, 7);
});

test('creation endpoints reject requests without an authenticated creator', async () => {
  for (const method of ['createAppUser', 'addDesignation']) {
    const res = response();
    await controller[method]({ body: { hostId: 41, designation: 'Manager' } }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
  }
});

test('creator migration can resume after partially applied DDL without inventing historical creators', async () => {
  const tables = { wd_users: {}, wd_designations: {} };
  let interrupted = true;
  const queryInterface = {
    async describeTable(table) { return tables[table]; },
    async addColumn(table, column, definition) {
      if (table === 'wd_designations' && interrupted) {
        interrupted = false;
        throw new Error('Interrupted DDL');
      }
      assert.equal(column, 'createdByUserId');
      assert.equal(definition.allowNull, true);
      assert.equal(definition.after, 'createdAt');
      assert.equal(definition.references.model, 'wd_users');
      assert.equal(definition.onDelete, 'SET NULL');
      tables[table][column] = definition;
    },
  };
  await assert.rejects(migration.up(queryInterface), /Interrupted DDL/);
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.ok(tables.wd_users.createdByUserId);
  assert.ok(tables.wd_designations.createdByUserId);
  await assert.rejects(migration.down(), /creator audit data/);
});

test('user and designation selects use the actual creator column name', () => {
  for (const model of [models.User, models.Designation]) {
    const sql = models.sequelize.getQueryInterface().queryGenerator.selectQuery(
      model.getTableName(), { attributes: Object.keys(model.getAttributes()) }, model
    );
    assert.match(sql, /`createdByUserId`/);
    assert.doesNotMatch(sql, /`createByUserId`/);
  }
});

test('follow-up migration preserves legacy creator data and accepts manually added columns', async () => {
  const legacy = { type: 'BIGINT', allowNull: true, value: 7 };
  const tables = {
    wd_users: { createdByUserId: { type: 'BIGINT' } },
    wd_designations: { createByUserId: legacy },
  };
  const queryInterface = {
    async describeTable(table) { return tables[table]; },
    async addColumn() { throw new Error('Unexpected column addition'); },
    async renameColumn(table, from, to) {
      tables[table][to] = tables[table][from];
      delete tables[table][from];
    },
  };
  await fixMigration.up(queryInterface);
  await fixMigration.up(queryInterface);
  assert.equal(tables.wd_designations.createdByUserId.value, 7);
  tables.wd_users.createByUserId = legacy;
  await assert.rejects(fixMigration.up(queryInterface), /Both creator columns exist in wd_users/);
});

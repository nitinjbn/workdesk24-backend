require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../../src/migrations/20261222120000-add-user-team-leader');

test('migration adds the flag and lookup index once without removing existing values', async () => {
  const columns = {};
  const indexes = [];
  const queryInterface = {
    async describeTable(table) {
      assert.equal(table, 'wd_users');
      return columns;
    },
    async addColumn(table, name, definition) {
      assert.equal(table, 'wd_users');
      assert.equal(name, 'isTeamLeader');
      assert.equal(definition.allowNull, false);
      assert.equal(definition.defaultValue, 0);
      columns[name] = definition;
    },
    async showIndex() { return indexes; },
    async addIndex(table, fields, options) {
      assert.equal(table, 'wd_users');
      assert.deepEqual(fields, ['hostId', 'reportingManagerId', 'isDeleted']);
      indexes.push({ name: options.name });
    },
  };
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.equal(Object.keys(columns).length, 1);
  assert.equal(indexes.length, 1);
  await assert.rejects(migration.down(), /Cannot automatically remove/);
});

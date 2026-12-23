require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../../src/migrations/20261223100000-add-team-leader-to-wd-teams');

test('migration adds the nullable user reference and lookup index once', async () => {
  const columns = {};
  const indexes = [];
  const queryInterface = {
    async describeTable(table) {
      assert.equal(table, 'wd_teams');
      return columns;
    },
    async addColumn(table, name, definition) {
      assert.equal(table, 'wd_teams');
      assert.equal(name, 'teamLeaderId');
      assert.equal(definition.allowNull, true);
      assert.deepEqual(definition.references, { model: 'wd_users', key: 'id' });
      assert.equal(definition.onDelete, 'SET NULL');
      columns[name] = definition;
    },
    async showIndex() { return indexes; },
    async addIndex(table, fields, options) {
      assert.equal(table, 'wd_teams');
      assert.deepEqual(fields, ['hostId', 'teamLeaderId']);
      indexes.push({ name: options.name });
    },
  };
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.equal(Object.keys(columns).length, 1);
  assert.equal(indexes.length, 1);
  await assert.rejects(migration.down(), /Cannot automatically remove/);
});

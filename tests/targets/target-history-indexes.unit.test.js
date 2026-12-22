require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../../src/migrations/20261221180000-active-target-history-indexes');

function harness() {
  const states = {
    wd_employee_target_revisions: {
      columns: {},
      indexes: [{ name: 'uq_target_revision_start', unique: true, fields: ['hostId', 'targetId', 'effectiveFrom'] }],
    },
    wd_employee_target_assignments: {
      columns: {},
      indexes: [{ name: 'uq_target_assignment_start', unique: true, fields: ['hostId', 'targetId', 'userId', 'effectiveFrom'] }],
    },
  };
  const events = [];
  let duplicate = false;
  const qi = {
    sequelize: {
      async query(sql, options = {}) {
        if (sql.startsWith('SELECT 1 FROM')) return duplicate ? [{}] : [];
        if (sql.includes('information_schema.COLUMNS')) {
          return states[options.replacements.table].columns.activeEffectiveFrom
            ? [{ dataType: 'bigint', extra: 'STORED GENERATED', expression: '(case when (`isDeleted` = 0) then `effectiveFrom` else NULL end)' }]
            : [];
        }
        const table = sql.match(/^ALTER TABLE `([^`]+)`/)?.[1];
        if (table) {
          assert.match(sql, /CASE WHEN `isDeleted` = 0 THEN `effectiveFrom` ELSE NULL END/);
          states[table].columns.activeEffectiveFrom = {};
          events.push(`column:${table}`);
          return [];
        }
        throw new Error('Unexpected mocked query');
      },
    },
    async describeTable(table) { return states[table].columns; },
    async showIndex(table) {
      return states[table].indexes.map((index) => ({
        ...index, fields: index.fields.map((attribute) => ({ attribute })),
      }));
    },
    async addIndex(table, fields, options) {
      states[table].indexes.push({ name: options.name, unique: options.unique, fields });
      events.push(`add:${options.name}`);
    },
    async removeIndex(table, name) {
      states[table].indexes = states[table].indexes.filter((index) => index.name !== name);
      events.push(`remove:${name}`);
    },
  };
  return { qi, states, events, setDuplicate: () => { duplicate = true; } };
}

test('mocked index plan adds both active-only indexes before removing old indexes and is restartable', async () => {
  const h = harness();
  await migration.up(h.qi);
  const lastAdd = Math.max(...h.events.map((event, index) => event.startsWith('add:') ? index : -1));
  const firstRemove = h.events.findIndex((event) => event.startsWith('remove:'));
  assert.ok(lastAdd < firstRemove);
  assert.deepEqual(h.states.wd_employee_target_revisions.indexes.map((index) => index.name), ['uq_target_revision_active_start']);
  assert.deepEqual(h.states.wd_employee_target_assignments.indexes.map((index) => index.name), ['uq_target_assignment_active_start']);
  const eventCount = h.events.length;
  await migration.up(h.qi);
  assert.equal(h.events.length, eventCount);
});

test('active-only assignment index replaces the original host-target-user unique index', async () => {
  const h = harness();
  h.states.wd_employee_target_assignments.indexes.push({
    name: 'uq_target_assignments_host_target_user',
    unique: true,
    fields: ['hostId', 'targetId', 'userId'],
  });
  await migration.up(h.qi);
  assert.deepEqual(h.states.wd_employee_target_assignments.indexes.map((index) => index.name),
    ['uq_target_assignment_active_start']);
  assert.ok(h.events.indexOf('add:uq_target_assignment_active_start') <
    h.events.indexOf('remove:uq_target_assignments_host_target_user'));
});

test('mocked index plan stops before DDL when duplicate active starts exist', async () => {
  const h = harness();
  h.setDuplicate();
  await assert.rejects(migration.up(h.qi), /Duplicate active history starts/);
  assert.deepEqual(h.events, []);
});

test('mocked index plan refuses to drop an unexpected legacy index', async () => {
  const h = harness();
  h.states.wd_employee_target_assignments.indexes[0].fields = ['hostId', 'targetId'];
  await assert.rejects(migration.up(h.qi), /Unexpected uq_target_assignment_start/);
  assert.deepEqual(h.events, []);
});

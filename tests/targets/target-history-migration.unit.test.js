require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const moment = require('moment-timezone');
const { QueryTypes } = require('sequelize');
const migration = require('../../src/migrations/20261221170000-add-employee-target-history');
const creatorMigration = require('../../src/migrations/20261226090000-rename-target-creator');
const { EmployeeTargetRevision, EmployeeTargetAssignment, EmployeeTarget } = require('../../src/models');

function harness(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE wd_employee_targets (
      id INTEGER PRIMARY KEY, hostId INTEGER, targetPeriod TEXT, startDate INTEGER,
      startMonth INTEGER, timeZone TEXT, totalOrders REAL, totalOrderAmount REAL,
      totalVisits REAL, totalNewCustomers REAL, createdBy INTEGER, createdAt INTEGER,
      updatedAt INTEGER, isDeleted INTEGER
    );
    CREATE TABLE wd_employee_target_assignments (
      id INTEGER PRIMARY KEY, hostId INTEGER, targetId INTEGER, userId INTEGER,
      createdAt INTEGER, updatedAt INTEGER, isDeleted INTEGER, deletedAt INTEGER
    );
    CREATE UNIQUE INDEX uq_target_assignments_host_target_user
      ON wd_employee_target_assignments (hostId, targetId, userId);
    CREATE INDEX idx_target_assignments_host_user
      ON wd_employee_target_assignments (hostId, userId, isDeleted);
  `);
  let constraint = false;
  const qi = {
    sequelize: {
      async query(sql, options = {}) {
        if (sql.includes('information_schema.TABLE_CONSTRAINTS')) {
          return [constraint ? [{ CONSTRAINT_NAME: 'fk_target_revisions_target' }] : [], {}];
        }
        if (sql.startsWith('ALTER TABLE wd_employee_target_revisions ADD CONSTRAINT')) {
          assert.match(sql, /FOREIGN KEY \(hostId, targetId\) REFERENCES wd_employee_targets \(hostId, id\)/);
          constraint = true;
          return [[], {}];
        }
        const statement = db.prepare(sql);
        const args = options.replacements ? [options.replacements] : [];
        if (options.type === QueryTypes.SELECT) return statement.all(...args).map((row) => ({ ...row }));
        statement.run(...args);
        return [[], {}];
      },
      async transaction(work) {
        db.exec('BEGIN');
        try {
          const result = await work({});
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    },
    async showAllTables() {
      return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    },
    async createTable(table, columns) {
      const definitions = Object.entries(columns).map(([name, column]) => {
        if (column.primaryKey) return `${name} INTEGER PRIMARY KEY`;
        return `${name} ${column.type.toString()} ${column.allowNull === false ? 'NOT NULL' : ''}
          ${column.defaultValue != null ? `DEFAULT ${column.defaultValue}` : ''}`;
      });
      db.exec(`CREATE TABLE ${table} (${definitions.join(',')})`);
    },
    async describeTable(table) {
      return Object.fromEntries(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => [row.name, row]));
    },
    async addColumn(table, column) { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER`); },
    async renameColumn(table, from, to) { db.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`); },
    async showIndex(table) { return db.prepare(`PRAGMA index_list(${table})`).all().map((row) => ({ name: row.name })); },
    async addIndex(table, fields, options) {
      db.exec(`CREATE ${options.unique ? 'UNIQUE' : ''} INDEX ${options.name} ON ${table} (${fields.join(',')})`);
    },
    async removeIndex(_table, name) { db.exec(`DROP INDEX ${name}`); },
  };
  return { db, qi };
}

test('migration backfills non-deleted target revisions and preserves unknown assignment history', async (t) => {
  const { db, qi } = harness(t);
  const dailyStart = moment.tz('2026-03-08', 'America/New_York').unix();
  const monthlyStart = moment.tz('2026-12-01', 'Asia/Kolkata').unix();
  const insert = db.prepare('INSERT INTO wd_employee_targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 7, 'DAILY', dailyStart, null, 'America/New_York', 1, 2.5, 3, 4, 8, 10, 11, 0);
  insert.run(2, 7, 'MONTHLY', null, monthlyStart, 'Asia/Kolkata', 5, 6, 7, 8, 8, 12, null, 0);
  insert.run(3, 7, 'DAILY', dailyStart, null, 'America/New_York', 9, 9, 9, 9, 8, 10, null, 1);
  db.exec(`INSERT INTO wd_employee_target_assignments VALUES
    (1, 7, 1, 21, 100, NULL, 0, NULL), (2, 7, 2, 22, 200, 300, 1, 300)`);

  await migration.up(qi);
  const rows = db.prepare('SELECT * FROM wd_employee_target_revisions ORDER BY targetId').all();
  assert.deepEqual(rows.map((row) => [row.targetId, row.effectiveFrom, row.effectiveTo, row.totalOrders, row.totalOrderAmount]), [
    [1, dailyStart, null, 1, 2.5], [2, monthlyStart, null, 5, 6],
  ]);
  const assignments = db.prepare('SELECT * FROM wd_employee_target_assignments ORDER BY id').all();
  assert.deepEqual(assignments.map((row) => [row.effectiveFrom, row.effectiveTo, row.isDeleted, row.deletedAt]), [
    [null, null, 0, null], [null, null, 1, 300],
  ]);

  db.exec('UPDATE wd_employee_targets SET totalOrders = 99 WHERE id = 1');
  await migration.up(qi);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wd_employee_target_revisions').get().count, 2);
  assert.equal(db.prepare('SELECT totalOrders FROM wd_employee_target_revisions WHERE targetId = 1').get().totalOrders, 1);
  assert.deepEqual(db.prepare('SELECT * FROM wd_employee_target_assignments ORDER BY id').all(), assignments);
});

test('creator migration preserves data, resumes after interruption, and supports history backfill and rollback', async (t) => {
  const { db, qi } = harness(t);
  const start = moment.tz('2026-03-08', 'America/New_York').unix();
  const insert = db.prepare('INSERT INTO wd_employee_targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 7, 'DAILY', start, null, 'America/New_York', 1, 2, 3, 4, 8, 10, null, 0);
  await migration.up(qi);
  const addIndex = qi.addIndex;
  let interrupted = false;
  t.mock.method(qi, 'addIndex', async (...args) => {
    if (!interrupted) {
      interrupted = true;
      throw new Error('interrupted creator index');
    }
    return addIndex(...args);
  });
  await assert.rejects(creatorMigration.up(qi), /interrupted creator index/);
  await creatorMigration.up(qi);
  await creatorMigration.up(qi);
  assert.equal(db.prepare('SELECT createdByUserId FROM wd_employee_targets WHERE id = 1').get().createdByUserId, 8);
  assert.ok((await qi.showIndex('wd_employee_targets')).some((index) => index.name === 'idx_employee_targets_host_creator'));
  insert.run(2, 7, 'DAILY', start, null, 'America/New_York', 1, 2, 3, 4, 9, 10, null, 0);
  await migration.up(qi);
  assert.equal(db.prepare('SELECT createdBy FROM wd_employee_target_revisions WHERE targetId = 2').get().createdBy, 9);
  await creatorMigration.down(qi);
  await creatorMigration.down(qi);
  assert.equal(db.prepare('SELECT createdBy FROM wd_employee_targets WHERE id = 1').get().createdBy, 8);
  assert.equal((await qi.showIndex('wd_employee_targets')).some((index) => index.name === 'idx_employee_targets_host_creator'), false);
});

test('migration validates stored local period boundaries before DDL', async (t) => {
  const { db, qi } = harness(t);
  const start = moment.tz('2026-12-01', 'Asia/Kolkata').unix();
  db.prepare('INSERT INTO wd_employee_targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(1, 7, 'MONTHLY', null, start + 3600, 'Asia/Kolkata', 1, 2, 3, 4, 8, 10, null, 0);
  await assert.rejects(migration.up(qi), /invalid period start or timezone/);
  assert.equal((await qi.showAllTables()).includes('wd_employee_target_revisions'), false);
});

test('migration resumes after interrupted schema changes', async (t) => {
  const { db, qi } = harness(t);
  const start = moment.tz('2026-03-08', 'America/New_York').unix();
  db.prepare('INSERT INTO wd_employee_targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(1, 7, 'DAILY', start, null, 'America/New_York', 1, 2, 3, 4, 8, 10, null, 0);
  const original = qi.addColumn;
  let interrupted = false;
  t.mock.method(qi, 'addColumn', async (table, column) => {
    if (column === 'effectiveTo' && !interrupted) {
      interrupted = true;
      throw new Error('interrupted');
    }
    return original(table, column);
  });
  await assert.rejects(migration.up(qi), /interrupted/);
  await migration.up(qi);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wd_employee_target_revisions').get().count, 1);
});

test('assignment index permits distinct starts but rejects duplicate known starts', async (t) => {
  const { db, qi } = harness(t);
  await migration.up(qi);
  db.exec(`INSERT INTO wd_employee_target_assignments (id, hostId, targetId, userId, effectiveFrom)
    VALUES (1, 7, 1, 21, 100), (2, 7, 1, 21, 200)`);
  assert.throws(() => db.exec(`INSERT INTO wd_employee_target_assignments
    (id, hostId, targetId, userId, effectiveFrom) VALUES (3, 7, 1, 21, 100)`), /UNIQUE/);
  await assert.rejects(migration.down(), /losing history/);
});

test('revision model is exported with target associations and nullable compatibility fields', () => {
  assert.equal(EmployeeTarget.associations.revisions.target, EmployeeTargetRevision);
  assert.equal(EmployeeTargetRevision.associations.target.target, EmployeeTarget);
  assert.equal(EmployeeTargetRevision.getAttributes().effectiveFrom.allowNull, false);
  assert.equal(EmployeeTargetAssignment.getAttributes().effectiveFrom.allowNull, true);
});

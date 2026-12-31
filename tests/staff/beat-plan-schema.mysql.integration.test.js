const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Sequelize = require('sequelize');
const migration = require('../../src/migrations/20261206100000-create-beat-plan-tables');
const visitMigration = require('../../src/migrations/20261126151530-create-visit-plan-tables');

test('fresh unmodified migration chain runs on MySQL', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET || !process.env.BEAT_TEST_FRESH_CHAIN
    ? 'Set BEAT_TEST_MYSQL_SOCKET and BEAT_TEST_FRESH_CHAIN to run the fresh chain' : false,
}, async () => {
  const database = `wd_beat_chain_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const directory = path.resolve(__dirname, '../../src/migrations');
    for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.js')).sort()) {
      try {
        await require(path.join(directory, file)).up(db.getQueryInterface(), Sequelize);
      } catch (error) {
        throw new Error(`Fresh migration chain failed at ${file}: ${error.message}`, { cause: error });
      }
    }
  } finally {
    if (db) await db.close();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

test('unmodified Visit Plan migration runs on MySQL', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET || !process.env.BEAT_TEST_FRESH_CHAIN
    ? 'Set BEAT_TEST_MYSQL_SOCKET and BEAT_TEST_FRESH_CHAIN to run the legacy migration' : false,
}, async () => {
  const database = `wd_visit_chain_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const qi = db.getQueryInterface();
    for (const table of ['wd_hosts', 'wd_users', 'wd_customers', 'wd_visits']) {
      await qi.createTable(table, { id: { type: Sequelize.BIGINT, primaryKey: true } }, { engine: 'InnoDB' });
    }
    await visitMigration.up(qi, Sequelize);
  } finally {
    if (db) await db.close();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

test('rollback preserves original Visit Plan foreign keys and their supporting indexes', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires BEAT_TEST_MYSQL_SOCKET for an isolated MySQL instance' : false,
}, async () => {
  const database = `wd_beat_rollback_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const qi = db.getQueryInterface();
    for (const table of ['wd_hosts', 'wd_users', 'wd_customers', 'wd_visits']) {
      await qi.createTable(table, { id: { type: Sequelize.BIGINT, primaryKey: true } }, { engine: 'InnoDB' });
    }
    // The unmodified migration creates both complete tables before its first, overlong index fails.
    await assert.rejects(visitMigration.up(qi, Sequelize),
      /Identifier name 'wd_customer_visit_plans_host_id_customer_id_scheduled_date_status' is too long/);
    await db.query('INSERT INTO wd_hosts VALUES (7)');
    await db.query('INSERT INTO wd_users VALUES (1)');
    await db.query('INSERT INTO wd_customers VALUES (10), (11)');
    await db.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt)
      VALUES (1, 7, 10, 1, 1000, 'SCHEDULED', 1, 1000)`);
    await db.query(`INSERT INTO wd_customer_visit_plan_history
      (id, hostId, visitId, customerId, eventType, performedBy, eventAt, createdAt)
      VALUES (1, 7, 1, 10, 'VISIT_SCHEDULED', 1, 1000, 1000)`);
    const [manualVisit] = await db.query('SELECT * FROM wd_customer_visit_plans WHERE id = 1');
    const [manualHistory] = await db.query('SELECT * FROM wd_customer_visit_plan_history WHERE id = 1');
    const indexSnapshot = async (table) => (await qi.showIndex(table))
      .map((index) => ({ name: index.name, unique: index.unique, fields: index.fields.map((field) => field.attribute) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const foreignKeySnapshot = async () => {
      const [rows] = await db.query(`SELECT k.TABLE_NAME, k.CONSTRAINT_NAME, k.COLUMN_NAME,
        k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, k.ORDINAL_POSITION, r.UPDATE_RULE, r.DELETE_RULE
        FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
        ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME
        AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
        WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME IN ('wd_customer_visit_plans', 'wd_customer_visit_plan_history')
        AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`);
      return rows;
    };
    const beforeIndexes = await indexSnapshot('wd_customer_visit_plans');
    const beforeHistoryIndexes = await indexSnapshot('wd_customer_visit_plan_history');
    const beforeForeignKeys = await foreignKeySnapshot();
    assert.ok(beforeIndexes.some((index) => index.name === 'hostId' && index.fields[0] === 'hostId'));
    assert.equal(beforeForeignKeys.length, 9);

    await migration.up(qi, Sequelize);
    const migratedIndexes = await indexSnapshot('wd_customer_visit_plans');
    assert.equal(migratedIndexes.some((index) => index.name === 'hostId'), false);
    assert.ok(migratedIndexes.some((index) => index.name === 'idx_visit_beat_plan'));
    const migratedHistoryIndexes = await indexSnapshot('wd_customer_visit_plan_history');
    const migratedForeignKeys = await foreignKeySnapshot();
    assert.deepEqual(migratedForeignKeys.filter((key) => key.CONSTRAINT_NAME !== 'fk_visit_beat_occurrence'), beforeForeignKeys);
    for (const key of beforeForeignKeys) {
      const indexes = key.TABLE_NAME === 'wd_customer_visit_plans' ? migratedIndexes : migratedHistoryIndexes;
      assert.ok(indexes.some((index) => index.fields[0] === key.COLUMN_NAME), `${key.CONSTRAINT_NAME} has a supporting index`);
    }
    await db.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt)
      VALUES (3, 7, 10, 1, 1500, 'SCHEDULED', 1, 1000)`);
    const [newManual] = await db.query('SELECT beatPlanId, beatPlanOccurrenceId FROM wd_customer_visit_plans WHERE id = 3');
    assert.deepEqual(newManual[0], { beatPlanId: null, beatPlanOccurrenceId: null });
    await db.query(`INSERT INTO wd_beat_plans
      (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (100, 7, 'Route', 1, 1, 'UTC', 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, dayOfWeek, startDate, createdAt)
      VALUES (101, 7, 100, 'WEEKLY', 1, 1000, 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_occurrences
      (id, hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome, createdAt)
      VALUES (102, 7, 100, 101, 2000, 'GENERATED', 1000)`);
    await db.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt, beatPlanId, beatPlanOccurrenceId)
      VALUES (2, 7, 11, 1, 2000, 'SCHEDULED', 1, 1000, 100, 102)`);
    await db.query('UPDATE wd_customer_visit_plans SET scheduledDate = 3000 WHERE id = 2');
    const [rescheduled] = await db.query('SELECT beatPlanId, beatPlanOccurrenceId FROM wd_customer_visit_plans WHERE id = 2');
    assert.equal(Number(rescheduled[0].beatPlanId), 100);
    assert.equal(Number(rescheduled[0].beatPlanOccurrenceId), 102);
    const visitFields = '(hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt, beatPlanId, beatPlanOccurrenceId)';
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 10, 1, 2000, 'SCHEDULED', 1, 1000, 100, NULL)`), /Check constraint/);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 10, 1, 2000, 'SCHEDULED', 1, 1000, NULL, 102)`), /Check constraint/);

    const tables = ['wd_customer_visit_plans', 'wd_customer_visit_plan_history', 'wd_beat_plans',
      'wd_beat_plan_schedules', 'wd_beat_plan_customers', 'wd_beat_plan_occurrences'];
    const schemaSnapshot = async () => {
      const result = [];
      for (const table of tables) {
        const [rows] = await db.query(`SHOW CREATE TABLE \`${table}\``);
        result.push(rows[0]['Create Table']);
      }
      const [triggers] = await db.query("SELECT TRIGGER_NAME, ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME");
      return { result, triggers };
    };
    const beforeGuard = await schemaSnapshot();
    assert.equal(beforeGuard.triggers.length, 2);
    await assert.rejects(migration.down(qi, Sequelize), /contains records/);
    assert.deepEqual(await schemaSnapshot(), beforeGuard);
    const [generated] = await db.query('SELECT id FROM wd_customer_visit_plans WHERE id = 2 AND beatPlanOccurrenceId = 102');
    assert.equal(generated.length, 1);

    await db.query('DELETE FROM wd_customer_visit_plans WHERE id = 2');
    await db.query('DELETE FROM wd_beat_plan_occurrences WHERE id = 102');
    await db.query('DELETE FROM wd_beat_plan_schedules WHERE id = 101');
    await db.query('DELETE FROM wd_beat_plans WHERE id = 100');
    await migration.down(qi, Sequelize);
    const [afterVisit] = await db.query('SELECT * FROM wd_customer_visit_plans WHERE id = 1');
    const [afterNewManual] = await db.query('SELECT id FROM wd_customer_visit_plans WHERE id = 3');
    const [afterHistory] = await db.query('SELECT * FROM wd_customer_visit_plan_history WHERE id = 1');
    assert.deepEqual(afterVisit, manualVisit);
    assert.equal(afterNewManual.length, 1);
    assert.deepEqual(afterHistory, manualHistory);
    assert.deepEqual(await foreignKeySnapshot(), beforeForeignKeys);
    assert.deepEqual(await indexSnapshot('wd_customer_visit_plans'), beforeIndexes);
    assert.deepEqual(await indexSnapshot('wd_customer_visit_plan_history'), beforeHistoryIndexes);
    const remainingTables = await qi.showAllTables();
    for (const table of tables.slice(2)) assert.equal(remainingTables.includes(table), false);
    const visitColumns = await qi.describeTable('wd_customer_visit_plans');
    assert.equal(visitColumns.beatPlanId, undefined);
    assert.equal(visitColumns.beatPlanOccurrenceId, undefined);
    const historyColumns = await qi.describeTable('wd_customer_visit_plan_history');
    assert.equal(historyColumns.actorType, undefined);
    assert.equal(historyColumns.performedBy.allowNull, false);
    const [triggers] = await db.query("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME LIKE 'trg_visit_history_actor_%'");
    assert.equal(triggers.length, 0);
    const [beatConstraints] = await db.query("SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME IN ('fk_visit_beat_occurrence', 'chk_visit_beat_refs')");
    assert.equal(beatConstraints.length, 0);

    await qi.addIndex('wd_customer_visit_plans', ['hostId', 'assignedUserId', 'scheduledDate']);
    await qi.addIndex('wd_customer_visit_plans', ['hostId', 'status']);
    await qi.addIndex('wd_customer_visit_plans', ['hostId', 'idempotencyKey'], { unique: true });
    await qi.addIndex('wd_customer_visit_plan_history', ['hostId', 'visitId', 'eventAt']);
    await qi.addIndex('wd_customer_visit_plan_history', ['hostId', 'customerId', 'eventAt']);
    const explicitVisitIndexes = await indexSnapshot('wd_customer_visit_plans');
    const explicitHistoryIndexes = await indexSnapshot('wd_customer_visit_plan_history');
    await migration.up(qi, Sequelize);
    assert.ok((await indexSnapshot('wd_customer_visit_plans')).some((index) => index.name === 'hostId'));
    await migration.down(qi, Sequelize);
    assert.deepEqual(await indexSnapshot('wd_customer_visit_plans'), explicitVisitIndexes);
    assert.deepEqual(await indexSnapshot('wd_customer_visit_plan_history'), explicitHistoryIndexes);
    assert.deepEqual(await foreignKeySnapshot(), beforeForeignKeys);
  } finally {
    if (db) await db.close();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

test('Beat Plan migration preserves legacy data, enforces integrity and rolls back safely', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires BEAT_TEST_MYSQL_SOCKET for an isolated MySQL instance' : false,
}, async () => {
  const database = `wd_beat_test_${randomUUID().replaceAll('-', '')}`;
  const options = {
    dialect: 'mysql',
    dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET },
    logging: false,
  };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const qi = db.getQueryInterface();
    for (const table of ['wd_hosts', 'wd_users', 'wd_customers', 'wd_visits']) {
      await qi.createTable(table, {
        id: { type: Sequelize.BIGINT, primaryKey: true },
        ...(table === 'wd_hosts' ? {} : { hostId: { type: Sequelize.BIGINT, allowNull: false } }),
      }, { engine: 'InnoDB' });
    }
    await db.query('INSERT INTO wd_hosts (id) VALUES (7), (8)');
    await db.query('INSERT INTO wd_users (id, hostId) VALUES (1, 7), (2, 8)');
    await db.query('INSERT INTO wd_customers (id, hostId) VALUES (10, 7), (11, 7), (20, 8)');
    // Minimal legacy-schema fixture; the unmodified migration chain is tested separately.
    await qi.createTable('wd_customer_visit_plans', {
      id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: { type: Sequelize.BIGINT, allowNull: false },
      customerId: { type: Sequelize.BIGINT, allowNull: false },
      assignedUserId: { type: Sequelize.BIGINT, allowNull: false },
      scheduledDate: { type: Sequelize.BIGINT, allowNull: false },
      status: { type: Sequelize.STRING(20), allowNull: false },
      createdBy: { type: Sequelize.BIGINT, allowNull: false },
      createdAt: { type: Sequelize.BIGINT, allowNull: false },
      isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
    }, { engine: 'InnoDB' });
    await qi.createTable('wd_customer_visit_plan_history', {
      id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: { type: Sequelize.BIGINT, allowNull: false },
      visitId: { type: Sequelize.BIGINT, allowNull: false },
      customerId: { type: Sequelize.BIGINT, allowNull: false },
      eventType: { type: Sequelize.STRING(30), allowNull: false },
      performedBy: {
        type: Sequelize.BIGINT, allowNull: false, references: { model: 'wd_users', key: 'id' },
        onUpdate: 'CASCADE', onDelete: 'RESTRICT',
      },
      eventAt: { type: Sequelize.BIGINT, allowNull: false },
      createdAt: { type: Sequelize.BIGINT, allowNull: false },
      updatedAt: { type: Sequelize.BIGINT, allowNull: true },
      isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: Sequelize.BIGINT, allowNull: true },
    }, { engine: 'InnoDB' });
    await db.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt)
      VALUES (1, 7, 10, 1, 1000, 'SCHEDULED', 1, 1000)`);
    await db.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, performedBy, eventAt, createdAt)
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', 1, 1000, 1000)`);
    const historyForeignKeys = await qi.getForeignKeyReferencesForTable('wd_customer_visit_plan_history');
    const performerForeignKey = historyForeignKeys.find((key) => key.columnName === 'performedBy');
    assert.ok(performerForeignKey);
    await qi.removeConstraint('wd_customer_visit_plan_history', performerForeignKey.constraintName);
    await assert.rejects(migration.up(qi, Sequelize), /requires a non-nullifying performedBy foreign key/);
    assert.equal((await qi.describeTable('wd_customer_visit_plan_history')).performedBy.allowNull, false);
    await qi.addConstraint('wd_customer_visit_plan_history', {
      fields: ['performedBy'], type: 'foreign key', name: performerForeignKey.constraintName,
      references: { table: 'wd_users', field: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT',
    });

    const originalAddConstraint = qi.addConstraint.bind(qi);
    let interrupted = false;
    qi.addConstraint = async (table, constraint) => {
      if (!interrupted && constraint.name === 'fk_visit_beat_occurrence') {
        interrupted = true;
        throw new Error('simulated interrupted migration');
      }
      return originalAddConstraint(table, constraint);
    };
    await assert.rejects(migration.up(qi, Sequelize), /simulated interrupted migration/);
    qi.addConstraint = originalAddConstraint;
    await db.query(`CREATE TRIGGER trg_visit_history_actor_insert BEFORE INSERT ON wd_customer_visit_plan_history
      FOR EACH ROW SET NEW.eventAt = NEW.eventAt`);
    await assert.rejects(migration.up(qi, Sequelize), /does not match the Visit Plan history actor guard/);
    await assert.rejects(migration.down(qi, Sequelize), /does not match the Visit Plan history actor guard/);
    await db.query('DROP TRIGGER trg_visit_history_actor_insert');
    await qi.changeColumn('wd_customer_visit_plan_history', 'performedBy', { type: Sequelize.BIGINT, allowNull: true });
    await db.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, performedBy, actorType, eventAt, createdAt)
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', NULL, 'USER', 1000, 1000)`);
    await assert.rejects(migration.up(qi, Sequelize), /inconsistent actor attribution/);
    const [invalidRows] = await db.query("SELECT id FROM wd_customer_visit_plan_history WHERE actorType = 'USER' AND performedBy IS NULL");
    assert.equal(invalidRows.length, 1, 'migration must not rewrite invalid pre-existing history');
    await db.query("DELETE FROM wd_customer_visit_plan_history WHERE actorType = 'USER' AND performedBy IS NULL");
    await db.query('DROP TRIGGER trg_visit_history_actor_insert');
    await db.query('DROP TRIGGER trg_visit_history_actor_update');
    const originalQuery = db.query.bind(db);
    db.query = async (sql, ...args) => {
      if (sql.startsWith('CREATE TRIGGER `trg_visit_history_actor_update`')) {
        throw new Error('simulated interrupted trigger creation');
      }
      return originalQuery(sql, ...args);
    };
    try {
      await assert.rejects(migration.up(qi, Sequelize), /simulated interrupted trigger creation/);
    } finally {
      db.query = originalQuery;
    }
    await migration.up(qi, Sequelize);
    await migration.up(qi, Sequelize);

    const [manual] = await db.query('SELECT beatPlanId, beatPlanOccurrenceId FROM wd_customer_visit_plans WHERE id = 1');
    assert.deepEqual(manual[0], { beatPlanId: null, beatPlanOccurrenceId: null });
    const [oldHistory] = await db.query('SELECT performedBy, actorType FROM wd_customer_visit_plan_history WHERE visitId = 1');
    assert.equal(Number(oldHistory[0].performedBy), 1);
    assert.equal(oldHistory[0].actorType, 'USER');
    const [legacyIndexes] = await db.query(
      "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wd_users' AND COLUMN_NAME = 'hostId'"
    );
    assert.equal(legacyIndexes.length, 0, 'migration must not change existing parent indexes');

    await db.query(`INSERT INTO wd_beat_plans
      (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (100, 7, 'Route', 1, 1, 'Asia/Kolkata', 1000),
        (200, 8, 'Other', 2, 2, 'UTC', 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, dayOfWeek, startDate, createdAt)
      VALUES (101, 7, 100, 'WEEKLY', 7, 1000, 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, intervalDays, startDate, createdAt)
      VALUES (103, 7, 100, 'INTERVAL', 15, 1000, 1000)`);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedules
      (hostId, beatPlanId, recurrenceType, dayOfWeek, startDate, createdAt)
      VALUES (8, 100, 'WEEKLY', 1, 1000, 1000)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedules
      (hostId, beatPlanId, recurrenceType, dayOfWeek, startDate, createdAt)
      VALUES (7, 100, 'WEEKLY', 0, 1000, 1000)`), /Check constraint/);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedules
      (hostId, beatPlanId, recurrenceType, intervalDays, startDate, createdAt)
      VALUES (7, 100, 'INTERVAL', 0, 1000, 1000)`), /Check constraint/);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_customers
      (hostId, beatPlanId, scheduleId, customerId, createdAt)
      VALUES (8, 200, 101, 20, 1000)`), Sequelize.ForeignKeyConstraintError);
    await db.query(`INSERT INTO wd_beat_plan_occurrences
      (id, hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome, createdAt)
      VALUES (102, 7, 100, 101, 2000, 'GENERATED', 1000)`);
    await db.query('UPDATE wd_beat_plan_occurrences SET isDeleted = 1 WHERE id = 102');
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_occurrences
      (hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome, isDeleted, createdAt)
      VALUES (7, 100, 101, 2000, 'SKIPPED', 1, 1000)`), Sequelize.UniqueConstraintError);

    const visit = `(hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt, beatPlanId, beatPlanOccurrenceId)`;
    await db.query(`INSERT INTO wd_customer_visit_plans ${visit} VALUES (7, 10, 1, 2000, 'CANCELLED', 1, 1000, 100, 102)`);
    await db.query('UPDATE wd_customer_visit_plans SET isDeleted = 1 WHERE beatPlanOccurrenceId = 102');
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visit}
      VALUES (7, 10, 1, 2000, 'SCHEDULED', 1, 1000, 100, 102)`), Sequelize.UniqueConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visit}
      VALUES (8, 20, 2, 2000, 'SCHEDULED', 2, 1000, 200, 102)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visit}
      VALUES (7, 11, 1, 2000, 'SCHEDULED', 1, 1000, 100, NULL)`), /Check constraint/);
    await db.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, performedBy, actorType, eventAt, createdAt)
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', NULL, 'SYSTEM', 1000, 1000)`);
    const historyValues = `(hostId, visitId, customerId, eventType, performedBy, actorType, eventAt, createdAt)`;
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plan_history ${historyValues}
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', NULL, 'USER', 1000, 1000)`), /Invalid Visit Plan history actor/);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plan_history ${historyValues}
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', 1, 'SYSTEM', 1000, 1000)`), /Invalid Visit Plan history actor/);
    await assert.rejects(db.query("UPDATE wd_customer_visit_plan_history SET performedBy = NULL WHERE actorType = 'USER'"),
      /Invalid Visit Plan history actor/);
    await assert.rejects(db.query("UPDATE wd_customer_visit_plan_history SET performedBy = 1 WHERE actorType = 'SYSTEM'"),
      /Invalid Visit Plan history actor/);
    const History = require('../../src/models/schemas/VisitPlanHistory').initVisitPlanHistory(db);
    await assert.rejects(History.create({
      hostId: 7, visitId: 1, customerId: 10, eventType: 'VISIT_SCHEDULED',
      performedBy: null, actorType: 'USER', eventAt: 1000, createdAt: 1000,
    }, { validate: false }), /Invalid Visit Plan history actor/);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, performedBy, eventAt, createdAt)
      VALUES (7, 1, 10, 'VISIT_SCHEDULED', 999, 1000, 1000)`), Sequelize.ForeignKeyConstraintError);

    await qi.addIndex('wd_users', ['hostId', 'id'], { unique: true, name: 'fixture_user_host_id' });
    await qi.addIndex('wd_customers', ['hostId', 'id'], { unique: true, name: 'fixture_customer_host_id' });
    await migration.up(qi, Sequelize);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plans
      (hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (7, 'Wrong host', 2, 1, 'UTC', 1000)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_customers
      (hostId, beatPlanId, scheduleId, customerId, createdAt)
      VALUES (7, 100, 101, 20, 1000)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(migration.down(qi, Sequelize), /contains records/);

    await db.query('DELETE FROM wd_customer_visit_plans WHERE beatPlanOccurrenceId IS NOT NULL');
    await db.query('DELETE FROM wd_beat_plan_occurrences');
    await db.query('DELETE FROM wd_beat_plan_schedules');
    await db.query('DELETE FROM wd_beat_plans');
    await assert.rejects(migration.down(qi, Sequelize), /system history exists/);
    await db.query("DELETE FROM wd_customer_visit_plan_history WHERE actorType = 'SYSTEM'");
    await migration.down(qi, Sequelize);
    const [remaining] = await db.query('SELECT id FROM wd_customer_visit_plans');
    assert.equal(remaining.length, 1);
    assert.equal(Number(remaining[0].id), 1);
    const restoredHistory = await qi.describeTable('wd_customer_visit_plan_history');
    assert.equal(restoredHistory.performedBy.allowNull, false);
    assert.equal(restoredHistory.actorType, undefined);
    const [triggers] = await db.query("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME LIKE 'trg_visit_history_actor_%'");
    assert.equal(triggers.length, 0);
    assert.equal((await qi.describeTable('wd_customer_visit_plans')).beatPlanId, undefined);
  } finally {
    if (db) await db.close();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

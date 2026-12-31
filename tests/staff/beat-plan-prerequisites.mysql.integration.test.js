const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const visitMigration = require('../../src/migrations/20261126151530-create-visit-plan-tables');
const hashMigration = require('../../src/migrations/20261126220000-add-visit-plan-request-hash');
const revisionMigration = require('../../src/migrations/20261127090000-add-visit-plan-reschedule-revision');
const phase1 = require('../../src/migrations/20261206100000-create-beat-plan-tables');
const phase2a = require('../../src/migrations/20261206110000-add-beat-plan-prerequisites');

test('Phase 2A preserves manual visits and enforces attribution and schedule revisions', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires BEAT_TEST_MYSQL_SOCKET for isolated MySQL' : false,
}, async () => {
  const database = `wd_beat_2a_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  let created = false;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const qi = db.getQueryInterface();
    for (const table of ['wd_hosts', 'wd_users', 'wd_customers', 'wd_visits']) {
      await qi.createTable(table, {
        id: { type: Sequelize.BIGINT, primaryKey: true },
        ...(table === 'wd_hosts' ? {} : { hostId: { type: Sequelize.BIGINT, allowNull: false } }),
      }, { engine: 'InnoDB' });
    }
    await assert.rejects(visitMigration.up(qi, Sequelize),
      /Identifier name 'wd_customer_visit_plans_host_id_customer_id_scheduled_date_status' is too long/);
    await hashMigration.up(qi, Sequelize);
    await revisionMigration.up(qi, Sequelize);
    await db.query('INSERT INTO wd_hosts VALUES (7), (8)');
    await db.query('INSERT INTO wd_users VALUES (1, 7), (2, 8), (3, 7)');
    await db.query('INSERT INTO wd_customers VALUES (10, 7), (11, 7), (12, 7), (13, 7)');
    await db.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt)
      VALUES (1, 7, 10, 1, 1000, 'SCHEDULED', 3, 1000)`);
    await db.query(`INSERT INTO wd_customer_visit_plan_history
      (id, hostId, visitId, customerId, eventType, performedBy, eventAt, createdAt)
      VALUES (1, 7, 1, 10, 'VISIT_SCHEDULED', 3, 1000, 1000)`);
    await phase1.up(qi, Sequelize);
    await db.query(`INSERT INTO wd_beat_plans
      (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (100, 7, 'Route', 1, 1, 'UTC', 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, intervalDays, startDate, endDate, scheduledTime, createdAt)
      VALUES (101, 7, 100, 'INTERVAL', 15, 1000, 5000, '10:30', 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_occurrences
      (id, hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome, createdAt)
      VALUES (102, 7, 100, 101, 2000, 'GENERATED', 1000)`);

    const foreignKey = async () => (await db.query(
      `SELECT k.CONSTRAINT_NAME, r.UPDATE_RULE, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
         AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = 'wd_customer_visit_plans'
         AND k.COLUMN_NAME = 'createdBy' AND k.REFERENCED_TABLE_NAME = 'wd_users'`
    ))[0];
    const beforeForeignKey = await foreignKey();
    const [beforeVisit] = await db.query('SELECT * FROM wd_customer_visit_plans WHERE id = 1');
    const [beforeHistory] = await db.query('SELECT * FROM wd_customer_visit_plan_history WHERE id = 1');
    await phase2a.up(qi, Sequelize);
    await assert.rejects(phase2a.up(qi, Sequelize), /revision table already exists/);
    assert.deepEqual(await foreignKey(), beforeForeignKey);
    const [afterVisit] = await db.query('SELECT * FROM wd_customer_visit_plans WHERE id = 1');
    const [afterHistory] = await db.query('SELECT * FROM wd_customer_visit_plan_history WHERE id = 1');
    assert.deepEqual(afterVisit, beforeVisit);
    assert.deepEqual(afterHistory, beforeHistory);

    const [initial] = await db.query('SELECT * FROM wd_beat_plan_schedule_revisions WHERE scheduleId = 101');
    assert.equal(initial.length, 1);
    assert.equal(Number(initial[0].effectiveDate), 1000);
    assert.equal(Number(initial[0].intervalDays), 15);
    assert.equal(initial[0].scheduledTime, '10:30');
    assert.equal(initial[0].createdBy, null);
    assert.equal(initial[0].isInitial, 1);
    await db.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, dayOfWeek, startDate, createdAt)
      VALUES (103, 7, 100, 'WEEKLY', 7, 3000, 1000)`);
    const [newInitial] = await db.query('SELECT * FROM wd_beat_plan_schedule_revisions WHERE scheduleId = 103');
    assert.equal(newInitial.length, 1);
    assert.equal(Number(newInitial[0].dayOfWeek), 7);
    assert.equal(Number(newInitial[0].effectiveDate), 3000);
    await assert.rejects(db.query('UPDATE wd_beat_plan_schedules SET startDate = 4000 WHERE id = 103'),
      /schedule startDate is immutable/);
    await db.query("UPDATE wd_beat_plan_schedules SET scheduledTime = '11:00' WHERE id = 103");
    const fields = '(hostId, beatPlanId, scheduleId, effectiveDate, recurrenceType, dayOfWeek, createdBy, isInitial, createdAt)';
    await db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields} VALUES (7, 100, 103, 4000, 'WEEKLY', 1, 1, NULL, 1000)`);
    await db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields} VALUES (7, 100, 103, 4000, 'WEEKLY', 2, 1, NULL, 1000)`);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields}
      VALUES (7, 100, 103, 4000, 'WEEKLY', 1, NULL, NULL, 1000)`), /Non-initial revision requires a creator/);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields}
      VALUES (7, 100, 103, 4000, 'WEEKLY', 1, 1, 1, 1000)`), Sequelize.UniqueConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields}
      VALUES (8, 100, 103, 4000, 'WEEKLY', 1, 2, NULL, 1000)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_beat_plan_schedule_revisions ${fields}
      VALUES (7, 100, 103, 4000, 'WEEKLY', 0, 1, NULL, 1000)`), /Check constraint/);

    const visitFields = '(hostId, customerId, assignedUserId, scheduledDate, status, createdBy, createdAt, beatPlanId, beatPlanOccurrenceId)';
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 11, 1, 2000, 'SCHEDULED', NULL, 1000, NULL, NULL)`), /Invalid Visit Plan creator/);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 11, 1, 2000, 'SCHEDULED', 999, 1000, NULL, NULL)`), Sequelize.ForeignKeyConstraintError);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 11, 1, 2000, 'SCHEDULED', NULL, 1000, 100, NULL)`), /Invalid Visit Plan creator/);
    await db.query(`INSERT INTO wd_customer_visit_plans ${visitFields}
      VALUES (7, 11, 1, 2000, 'SCHEDULED', NULL, 1000, 100, 102)`);
    const VisitPlan = require('../../src/models/schemas/VisitPlan').initVisitPlan(db);
    const generated = await VisitPlan.create({
      hostId: 7, customerId: 12, assignedUserId: 1, scheduledDate: 2000, createdAt: 1000,
      createdBy: null, beatPlanId: 100, beatPlanOccurrenceId: 102,
    });
    await generated.update({ scheduledDate: 2500 });
    assert.equal(Number(generated.beatPlanId), 100);
    assert.equal(Number(generated.beatPlanOccurrenceId), 102);
    const manual = await VisitPlan.create({
      hostId: 7, customerId: 13, assignedUserId: 1, scheduledDate: 2000, createdAt: 1000, createdBy: 1,
    });
    await manual.update({ scheduledDate: 2500 });
    await manual.reload();
    assert.equal(manual.beatPlanId, null);
    assert.equal(manual.beatPlanOccurrenceId, null);
    await assert.rejects(VisitPlan.create({
      hostId: 7, customerId: 13, assignedUserId: 1, scheduledDate: 2000, createdAt: 1000, createdBy: null,
    }, { validate: false }), /Invalid Visit Plan creator/);
    await assert.rejects(db.query('UPDATE wd_customer_visit_plans SET createdBy = NULL WHERE id = 1'), /Invalid Visit Plan creator/);
    await db.query('UPDATE wd_users SET id = 4 WHERE id = 3');
    const [cascade] = await db.query('SELECT createdBy FROM wd_customer_visit_plans WHERE id = 1');
    assert.equal(Number(cascade[0].createdBy), 4);
    await assert.rejects(db.query('DELETE FROM wd_users WHERE id = 4'), Sequelize.ForeignKeyConstraintError);

    const historyFields = '(hostId, visitId, customerId, eventType, actorType, performedBy, eventAt, createdAt)';
    await db.query(`INSERT INTO wd_customer_visit_plan_history ${historyFields}
      VALUES (7, 1, 10, 'VISIT_BEAT_RECONCILED', 'SYSTEM', NULL, 1000, 1000)`);
    await db.query(`INSERT INTO wd_customer_visit_plan_history ${historyFields}
      VALUES (7, 1, 10, 'VISIT_BEAT_RECONCILED', 'USER', 1, 1000, 1000)`);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plan_history ${historyFields}
      VALUES (7, 1, 10, 'VISIT_BEAT_RECONCILED', 'USER', NULL, 1000, 1000)`), /Invalid Visit Plan history actor/);
    await assert.rejects(db.query(`INSERT INTO wd_customer_visit_plan_history ${historyFields}
      VALUES (7, 1, 10, 'VISIT_BEAT_RECONCILED', 'SYSTEM', 1, 1000, 1000)`), /Invalid Visit Plan history actor/);
    await assert.rejects(phase2a.down(qi, Sequelize), /Visit Plans have no creator/);
    const [remainingTriggers] = await db.query(
      "SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME LIKE 'trg_beat_schedule_initial_revision'"
    );
    assert.equal(remainingTriggers.length, 1);
  } finally {
    if (db) await db.close();
    try {
      if (created) await connection.query(`DROP DATABASE \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

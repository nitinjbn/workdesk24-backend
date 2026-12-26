const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const moment = require('moment-timezone');
const visitMigration = require('../../src/migrations/20261126151530-create-visit-plan-tables');
const hashMigration = require('../../src/migrations/20261126220000-add-visit-plan-request-hash');
const revisionMigration = require('../../src/migrations/20261127090000-add-visit-plan-reschedule-revision');
const phase1 = require('../../src/migrations/20261206100000-create-beat-plan-tables');
const phase2a = require('../../src/migrations/20261206110000-add-beat-plan-prerequisites');
const remarksMigration = require('../../src/migrations/20261206120000-add-beat-schedule-remarks');
const areaMigration = require('../../src/migrations/20261209100000-create-area-management-tables');
const beatAreaMigration = require('../../src/migrations/20261209120000-add-beat-plan-areas');
const scheduleAreaMigration = require('../../src/migrations/20261209130000-scope-beat-plan-areas-to-schedules');
const creatorMigration = require('../../src/migrations/20261226150000-rename-beat-plan-creator');
const visitCreatorMigration = require('../../src/migrations/20261226160000-rename-visit-plan-creator');
const areaCreatorMigration = require('../../src/migrations/20261226170000-rename-area-creator');

test('generation is atomic, retryable and idempotent on an isolated database', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const database = `wd_beat_3_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let fixture;
  let applicationDb;
  let created = false;
  const originalDateNow = Date.now;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    fixture = new Sequelize.Sequelize(database, 'root', '', options);
    await fixture.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await fixture.query(`CREATE TABLE wd_customers (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL,
      isDeleted TINYINT NOT NULL DEFAULT 0, customerName VARCHAR(255), localId VARCHAR(100)) ENGINE=InnoDB`);
    await fixture.query('CREATE TABLE wd_visits (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL) ENGINE=InnoDB');
    await fixture.query(`CREATE TABLE wd_customer_user_assignments (
      id BIGINT PRIMARY KEY AUTO_INCREMENT, hostId BIGINT NOT NULL, customerId BIGINT NOT NULL,
      userId BIGINT NOT NULL, createdAt BIGINT NOT NULL, updatedAt BIGINT NULL,
      isDeleted TINYINT NOT NULL DEFAULT 0, deletedAt BIGINT NULL) ENGINE=InnoDB`);
    const qi = fixture.getQueryInterface();
    await assert.rejects(visitMigration.up(qi, Sequelize), /Identifier name .* is too long/);
    await hashMigration.up(qi, Sequelize);
    await revisionMigration.up(qi, Sequelize);
    await phase1.up(qi, Sequelize);
    await phase2a.up(qi, Sequelize);
    await remarksMigration.up(qi, Sequelize);
    await areaMigration.up(qi, Sequelize);
    await beatAreaMigration.up(qi, Sequelize);
    await scheduleAreaMigration.up(qi, Sequelize);
    await fixture.query('INSERT INTO wd_hosts VALUES (7)');
    await fixture.query('INSERT INTO wd_users (id, hostId) VALUES (1, 7), (2, 7)');
    await fixture.query("INSERT INTO wd_customers (id, hostId, customerName) VALUES (10, 7, 'A'), (11, 7, 'B'), (12, 7, 'C'), (13, 7, 'D')");
    await fixture.query('INSERT INTO wd_customer_user_assignments (hostId, customerId, userId, createdAt) VALUES (7, 10, 1, 1)');
    const today = moment.tz('America/New_York').startOf('day');
    Date.now = () => today.clone().hour(9).valueOf();
    const now = Math.floor(Date.now() / 1000);
    const start = today.clone().subtract(7, 'days').unix();
    await fixture.query(`INSERT INTO wd_beat_plans
      (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (100, 7, 'Route', 2, 1, 'America/New_York', ?)`, { replacements: [now] });
    await fixture.query(`INSERT INTO wd_beat_plan_schedules
      (id, hostId, beatPlanId, recurrenceType, intervalDays, startDate, scheduledTime, remarks, createdAt)
      VALUES (101, 7, 100, 'INTERVAL', 7, ?, '10:30', 'Original', ?)`, { replacements: [start, now] });
    await fixture.query(`INSERT INTO wd_beat_plan_customers (hostId, beatPlanId, scheduleId, customerId, createdAt)
      VALUES (7, 100, 101, 10, ?), (7, 100, 101, 11, ?)`, { replacements: [now, now] });
    await creatorMigration.up(qi);
    await visitCreatorMigration.up(qi);
    await areaCreatorMigration.up(qi);

    process.env.NODE_ENV = 'test';
    process.env.DB_USER = 'root';
    process.env.DB_PASSWORD = '';
    process.env.DB_NAME_TEST = database;
    process.env.DB_HOST = 'localhost';
    const models = require('../../src/models');
    applicationDb = models.sequelize;
    applicationDb.connectionManager.config.dialectOptions = { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET };
    const { BeatPlanGenerationService } = require('../../src/modules/staff/services/beat-plan-generation.service');
    const repo = require('../../src/modules/staff/repositories/beat-plan-generation.repository').default;
    const customerService = require('../../src/modules/master/services/customer.service').default;
    const notifications = [];
    let fail = true;
    let notificationFailure = false;
    const service = new BeatPlanGenerationService(repo, {
      async assignUserIfCustomerRestricted(hostId, customerId, userId, transaction) {
        await customerService.assignUserIfCustomerRestricted(hostId, customerId, userId, transaction);
        if (fail && customerId === 11) throw new Error('injected generation failure');
      },
    }, {
      async notifyVisitScheduled(visit, actorId) {
        if (notificationFailure) throw new Error('injected notification failure');
        notifications.push({ visit, actorId });
      },
    }, async () => ({ dateFormat: 'YYYY-MM-DD', timeZone: 'UTC' }));

    await assert.rejects(service.generatePlan(7, 100), /injected generation failure/);
    for (const table of ['wd_beat_plan_occurrences', 'wd_customer_visit_plans', 'wd_customer_visit_plan_history']) {
      const [rows] = await fixture.query(`SELECT COUNT(*) AS count FROM \`${table}\``);
      assert.equal(Number(rows[0].count), 0);
    }
    const [assignmentsAfterFailure] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_user_assignments');
    assert.equal(Number(assignmentsAfterFailure[0].count), 1);
    assert.equal(notifications.length, 0);
    fail = false;
    await Promise.all([service.generatePlan(7, 100), service.generatePlan(7, 100)]);
    const [occurrences] = await fixture.query('SELECT occurrenceDate FROM wd_beat_plan_occurrences ORDER BY occurrenceDate');
    assert.deepEqual(occurrences.map((row) => Number(row.occurrenceDate)),
      [0, 7, 14, 21, 28].map((offset) => today.clone().add(offset, 'days').startOf('day').unix()));
    const [visits] = await fixture.query('SELECT id, createdByUserId, beatPlanId, beatPlanOccurrenceId, remarks FROM wd_customer_visit_plans ORDER BY id');
    assert.equal(visits.length, 10);
    assert.ok(visits.every((visit) => visit.createdByUserId === null && Number(visit.beatPlanId) === 100 && visit.beatPlanOccurrenceId));
    assert.ok(visits.every((visit) => visit.remarks === 'Original'));
    const [history] = await fixture.query('SELECT actorType, performedBy FROM wd_customer_visit_plan_history');
    assert.equal(history.length, 10);
    assert.ok(history.every((event) => event.actorType === 'SYSTEM' && event.performedBy === null));
    assert.equal(notifications.length, 10);
    assert.ok(notifications.every((item) => item.actorId === null));
    const [assignments] = await fixture.query('SELECT customerId, userId FROM wd_customer_user_assignments ORDER BY id');
    assert.deepEqual(assignments.map((row) => [Number(row.customerId), Number(row.userId)]), [[10, 1], [10, 2]]);
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'CANCELLED' WHERE id = ?", { replacements: [visits[0].id] });
    await fixture.query('UPDATE wd_customer_visit_plans SET isDeleted = 1 WHERE id = ?', { replacements: [visits[1].id] });
    await service.generatePlan(7, 100);
    const [counts] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plans');
    assert.equal(Number(counts[0].count), 10);
    assert.equal(notifications.length, 10);
    await fixture.query("UPDATE wd_beat_plans SET status = 'PAUSED' WHERE id = 100");
    await service.generatePlan(7, 100);
    assert.equal(notifications.length, 10);
    await fixture.query(`INSERT INTO wd_beat_plan_customers (hostId, beatPlanId, scheduleId, customerId, createdAt)
      VALUES (7, 100, 101, 12, ?)`, { replacements: [now] });
    await fixture.query("UPDATE wd_beat_plans SET status = 'ACTIVE', generationNotBefore = ? WHERE id = 100",
      { replacements: [today.clone().add(14, 'days').startOf('day').unix()] });
    notificationFailure = true;
    await service.generatePlan(7, 100);
    const [newVisits] = await fixture.query('SELECT scheduledDate FROM wd_customer_visit_plans WHERE customerId = 12 ORDER BY scheduledDate');
    assert.deepEqual(newVisits.map((visit) => Number(visit.scheduledDate)),
      [14, 21, 28].map((offset) => today.clone().add(offset, 'days').startOf('day').unix()));
    assert.equal(notifications.length, 10);
    await fixture.query('UPDATE wd_beat_plans SET generationNotBefore = NULL WHERE id = 100');
    await fixture.query("UPDATE wd_beat_plan_schedules SET remarks = 'Latest' WHERE id = 101");
    await fixture.query(`INSERT INTO wd_beat_plan_customers (hostId, beatPlanId, scheduleId, customerId, createdAt)
      VALUES (7, 100, 101, 13, ?)`, { replacements: [now] });
    Date.now = () => today.clone().hour(12).valueOf();
    await service.generateAll();
    const [laterVisits] = await fixture.query('SELECT scheduledDate, remarks FROM wd_customer_visit_plans WHERE customerId = 13 ORDER BY scheduledDate');
    assert.ok(laterVisits.every((visit) => visit.remarks === 'Latest'));
    const [originalRemarks] = await fixture.query('SELECT remarks FROM wd_customer_visit_plans WHERE id = ?', { replacements: [visits[0].id] });
    assert.equal(originalRemarks[0].remarks, 'Original');
    assert.deepEqual(laterVisits.map((visit) => Number(visit.scheduledDate)),
      [7, 14, 21, 28].map((offset) => today.clone().add(offset, 'days').startOf('day').unix()));
    Date.now = () => today.clone().add(7, 'days').hour(9).valueOf();
    await service.generateAll();
    const [rollingVisit] = await fixture.query(
      'SELECT remarks FROM wd_customer_visit_plans WHERE customerId = 10 AND scheduledDate = ?',
      { replacements: [today.clone().add(35, 'days').startOf('day').unix()] }
    );
    assert.equal(rollingVisit.length, 1);
    assert.equal(rollingVisit[0].remarks, 'Latest');
  } finally {
    Date.now = originalDateNow;
    if (applicationDb) await applicationDb.close();
    if (fixture) await fixture.close();
    try {
      if (created) await connection.query(`DROP DATABASE \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

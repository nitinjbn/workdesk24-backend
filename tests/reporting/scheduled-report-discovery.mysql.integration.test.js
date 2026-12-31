require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const catalogMigration = require('../../src/migrations/20270101090000-create-scheduled-report-catalog');
const executionMigration = require('../../src/migrations/20270101091000-create-scheduled-report-executions');

test('isolated MySQL: discovery is atomic, tenant-scoped and safe under concurrency', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_discovery_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id) VALUES (7),(8),(9)');
    await db.query('INSERT INTO wd_users (id,hostId) VALUES (10,7),(11,8)');
    await catalogMigration.up(db.getQueryInterface());
    await executionMigration.up(db.getQueryInterface());
    await executionMigration.up(db.getQueryInterface());
    await db.query(
      "INSERT INTO wd_scheduled_report_types (reportType,templateName,languageCode,senderType,isEnabled,createdAt) " +
      "VALUES ('BUSINESS_SUMMARY','daily_business_report','en_US','HOST',1,1)," +
      "('VISITS','visits_report','en_US','WORKDESK24',1,1)"
    );
    const occurrence = 1767290400;
    await db.query(
      'INSERT INTO wd_report_schedules (id,hostId,reportType,frequency,scheduleTime,timeZone,reportFilters,isEnabled,nextRunAt,createdByUserId,createdAt) ' +
      "VALUES (1,7,'BUSINESS_SUMMARY','DAILY','18:00','UTC',JSON_OBJECT(),1,:occurrence,10,1)," +
      "(2,8,'BUSINESS_SUMMARY','DAILY','18:00','UTC',JSON_OBJECT(),1,:occurrence,11,1)," +
      "(3,7,'VISITS','DAILY','18:00','UTC',JSON_OBJECT(),1,:occurrence,10,1)",
      { replacements: { occurrence } }
    );
    await db.query(
      'INSERT INTO wd_report_schedule_recipients (id,hostId,scheduleId,recipientUserId,recipientPhone,isEnabled,createdAt) ' +
      "VALUES (1,7,1,10,'+12025550123',1,1),(2,7,1,NULL,'+12025550124',1,1),(3,7,1,NULL,'+12025550125',0,1)"
    );
    await assert.rejects(db.query(
      "INSERT INTO wd_report_schedule_recipients (hostId,scheduleId,recipientPhone,isEnabled,createdAt) VALUES (8,1,'+12025550123',1,1)"
    ));

    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { ScheduledReportDiscoveryRepository } = require('../../src/modules/reporting/repositories/scheduled-report-discovery.repository');
    const repo = new ScheduledReportDiscoveryRepository();
    assert.deepEqual((await repo.dueScheduleKeys(occurrence, 100)).map((row) => Number(row.id)), [1, 2]);
    assert.equal(await repo.discoverOne(8, 1, occurrence), false);
    const attempts = await Promise.all(Array.from({ length: 8 }, () => repo.discoverOne(7, 1, occurrence)));
    assert.equal(attempts.filter(Boolean).length, 1);
    const [executions] = await db.query('SELECT * FROM wd_report_executions ORDER BY recipientId');
    assert.equal(executions.length, 2);
    assert.deepEqual(executions.map((row) => Number(row.recipientId)), [1, 2]);
    assert.ok(executions.every((row) => Number(row.hostId) === 7 && Number(row.scheduledFor) === occurrence));
    assert.ok(executions.every((row) => row.status === 'PENDING' && Number(row.senderHostId) === 7));
    const [schedules] = await db.query('SELECT lastRunAt,nextRunAt FROM wd_report_schedules WHERE id=1');
    assert.equal(Number(schedules[0].lastRunAt), occurrence);
    assert.equal(Number(schedules[0].nextRunAt), occurrence + 86400);
    assert.equal(await repo.discoverOne(8, 2, occurrence), true);
    const [empty] = await db.query('SELECT lastRunAt FROM wd_report_schedules WHERE id=2');
    assert.equal(Number(empty[0].lastRunAt), occurrence);

    await db.query('INSERT INTO wd_scheduled_report_settings (id,platformHostId,createdAt) VALUES (1,9,1)');
    await db.query("INSERT INTO wd_report_schedule_recipients (id,hostId,scheduleId,recipientPhone,isEnabled,createdAt) VALUES (4,7,3,'+12025550126',1,1)");
    assert.deepEqual(await repo.dueScheduleKeys(occurrence, 100, ['BUSINESS_SUMMARY']), []);
    assert.equal(await repo.discoverOne(7, 3, occurrence, ['BUSINESS_SUMMARY']), false);
    assert.equal(await repo.discoverOne(7, 3, occurrence), true);
    await db.query("UPDATE wd_scheduled_report_types SET templateName='changed_report' WHERE reportType='VISITS'");
    const [platform] = await db.query('SELECT senderHostId,templateName FROM wd_report_executions WHERE scheduleId=3');
    assert.equal(Number(platform[0].senderHostId), 9);
    assert.equal(platform[0].templateName, 'visits_report');

    await db.query('UPDATE wd_report_schedules SET nextRunAt=:occurrence WHERE id=1', { replacements: { occurrence } });
    await assert.rejects(repo.discoverOne(7, 1, occurrence));
    const [rolledBack] = await db.query('SELECT nextRunAt FROM wd_report_schedules WHERE id=1');
    assert.equal(Number(rolledBack[0].nextRunAt), occurrence);
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

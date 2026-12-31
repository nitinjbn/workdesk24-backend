require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const catalogMigration = require('../../src/migrations/20270101090000-create-scheduled-report-catalog');
const executionMigration = require('../../src/migrations/20270101091000-create-scheduled-report-executions');
const whatsappMigration = require('../../src/migrations/20261231160000-create-whatsapp-tables');
const senderMigration = require('../../src/migrations/20270101092000-add-whatsapp-sender-host');

test('isolated MySQL: execution claims fence expired workers and preserve each failed attempt', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_claim_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id) VALUES (7)');
    await db.query('INSERT INTO wd_users (id,hostId) VALUES (10,7)');
    await whatsappMigration.up(db.getQueryInterface());
    await senderMigration.up(db.getQueryInterface());
    await catalogMigration.up(db.getQueryInterface());
    await executionMigration.up(db.getQueryInterface());
    await db.query("INSERT INTO wd_scheduled_report_types (reportType,templateName,languageCode,senderType,isEnabled,createdAt) VALUES ('BUSINESS_SUMMARY','daily_business_report','en_US','HOST',1,1)");
    const now = 1767290400;
    await db.query(
      'INSERT INTO wd_report_schedules (id,hostId,reportType,frequency,scheduleTime,timeZone,reportFilters,isEnabled,nextRunAt,createdByUserId,createdAt) ' +
      "VALUES (1,7,'BUSINESS_SUMMARY','DAILY','18:00','UTC',JSON_OBJECT(),1,:now,10,1)",
      { replacements: { now } }
    );
    await db.query("INSERT INTO wd_report_schedule_recipients (id,hostId,scheduleId,recipientPhone,isEnabled,createdAt) VALUES (1,7,1,'+12025550123',1,1)");
    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { ScheduledReportDiscoveryRepository } = require('../../src/modules/reporting/repositories/scheduled-report-discovery.repository');
    const { ScheduledReportExecutionRepository } = require('../../src/modules/reporting/repositories/scheduled-report-execution.repository');
    await new ScheduledReportDiscoveryRepository().discoverOne(7, 1, now);
    const repo = new ScheduledReportExecutionRepository();
    await db.query('UPDATE wd_report_schedule_recipients SET isEnabled=0 WHERE id=1');
    assert.equal(await repo.claimNext(now + 1, 60, 3), null);
    await db.query('UPDATE wd_report_schedule_recipients SET isEnabled=1 WHERE id=1');
    const claims = await Promise.all(Array.from({ length: 8 }, () => repo.claimNext(now + 1, 60, 3)));
    const first = claims.find(Boolean);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(first.attemptCount, 1);
    await db.query('UPDATE wd_report_schedule_recipients SET isEnabled=0 WHERE id=1');
    await assert.rejects(db.transaction((transaction) => repo.lockForSend({
      hostId: 7, executionId: first.id, workerId: first.workerId, senderHostId: 7,
      recipientPhone: '+12025550123', recipientUserId: null, templateName: 'daily_business_report',
      languageCode: 'en_US', now: now + 2, leaseSeconds: 60,
    }, transaction)), /no longer eligible/);
    await db.query('UPDATE wd_report_schedule_recipients SET isEnabled=1 WHERE id=1');
    assert.equal(await repo.storeMessage(first, 'first report', now + 2, 60), true);
    const second = await repo.claimNext(now + 61, 60, 3);
    assert.equal(second.attemptCount, 2);
    assert.notEqual(first.workerId, second.workerId);
    assert.equal(await repo.storeMessage(first, 'stale report', now + 62, 60), false);
    assert.equal(await repo.failProcessing(first, 'stale failure', now + 62, null), false);
    assert.equal(await repo.failProcessing(second, 'generation failed', now + 62, now + 120), true);
    const listing = await repo.list(7, { page: 1, limit: 20, sort: 'DESC', status: 'FAILED', scheduleId: 1 });
    assert.equal(listing.pagination.total, 1);
    assert.equal((await repo.list(8, { page: 1, limit: 20, sort: 'DESC' })).pagination.total, 0);
    assert.equal((await repo.get(7, first.id)).attempts.length, 2);
    await assert.rejects(repo.get(8, first.id), /not found/);
    await assert.rejects(repo.queueRetry(8, first.id, now + 90), /not found/);
    await repo.queueRetry(7, first.id, now + 90);
    assert.equal(await repo.claimNext(now + 89, 60, 3), null);
    const third = await repo.claimNext(now + 90, 60, 3);
    assert.equal(third.attemptCount, 3);
    assert.equal(await repo.failProcessing(third, 'generation failed again', now + 121, null), true);
    assert.equal(await repo.claimNext(now + 122, 60, 3), null);
    const [attempts] = await db.query('SELECT attemptNumber,status,errorMessage FROM wd_report_execution_attempts ORDER BY attemptNumber');
    assert.deepEqual(attempts.map((row) => [row.attemptNumber, row.status]), [[1, 'FAILED'], [2, 'FAILED'], [3, 'FAILED']]);
    assert.equal(attempts[0].errorMessage, 'Processing lease expired.');
    const [executions] = await db.query('SELECT messageText,status,attemptCount FROM wd_report_executions');
    assert.equal(executions[0].messageText, 'first report');
    assert.equal(executions[0].status, 'FAILED');
    assert.equal(Number(executions[0].attemptCount), 3);
    await assert.rejects(repo.queueRetry(7, first.id, now + 130), /not eligible/);
    await db.query("UPDATE wd_report_executions SET status='UNKNOWN',attemptCount=1 WHERE id=:id", { replacements: { id: first.id } });
    await assert.rejects(repo.queueRetry(7, first.id, now + 130), /not eligible/);
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

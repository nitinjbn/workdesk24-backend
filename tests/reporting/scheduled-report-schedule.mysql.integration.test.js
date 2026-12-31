require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const catalogMigration = require('../../src/migrations/20270101090000-create-scheduled-report-catalog');
const executionMigration = require('../../src/migrations/20270101091000-create-scheduled-report-executions');

test('isolated MySQL: schedule and recipient management is atomic and host-isolated', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_schedule_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id) VALUES (7),(8)');
    await db.query('INSERT INTO wd_users (id,hostId) VALUES (10,7),(11,8)');
    await catalogMigration.up(db.getQueryInterface());
    await executionMigration.up(db.getQueryInterface());
    await db.query("INSERT INTO wd_scheduled_report_types (reportType,templateName,languageCode,senderType,isEnabled,createdAt) VALUES ('BUSINESS_SUMMARY','daily_business_report','en_US','HOST',1,1)");

    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { ScheduledReportScheduleRepository } = require('../../src/modules/reporting/repositories/scheduled-report-schedule.repository');
    const { ScheduledReportScheduleService } = require('../../src/modules/reporting/services/scheduled-report-schedule.service');
    const service = new ScheduledReportScheduleService(new ScheduledReportScheduleRepository());
    const now = 1767290000;
    const input = {
      reportType: 'BUSINESS_SUMMARY', frequency: 'DAILY', scheduleTime: '18:00', timeZone: 'UTC',
      isEnabled: true, recipients: [{ recipientUserId: 10, recipientPhone: '+12025550123' }],
    };
    await assert.rejects(service.save(7, 10, { ...input, recipients: [{ recipientUserId: 11, recipientPhone: '+12025550123' }] }, now), /not found/);
    assert.equal((await service.list(7, {})).pagination.total, 0);
    const { scheduleId } = await service.save(7, 10, input, now);
    const result = await service.get(7, { id: scheduleId });
    const recipientId = Number(result.recipients[0].id);
    assert.equal(Number(result.schedule.hostId), 7);
    assert.equal(Number(result.recipients[0].recipientUserId), 10);
    assert.equal((await service.list(7, {})).pagination.total, 1);
    assert.equal((await service.list(8, {})).pagination.total, 0);
    await assert.rejects(service.get(8, { id: scheduleId }), /not found/);
    await assert.rejects(service.remove(8, { id: scheduleId }, now), /not found/);
    await assert.rejects(service.save(7, 10, {
      ...input, id: scheduleId, scheduleTime: '19:00',
      recipients: [{ id: recipientId, recipientUserId: 11, recipientPhone: '+12025550123' }],
    }, now), /not found/);
    assert.equal((await service.get(7, { id: scheduleId })).schedule.scheduleTime, '18:00');
    await service.saveRecipient(7, { scheduleId, recipient: { recipientPhone: '+12025550124' } }, now);
    assert.equal((await service.get(7, { id: scheduleId })).recipients.length, 2);
    assert.equal(Number((await service.list(7, {})).schedules[0].recipientCount), 2);
    await service.updateRecipient(7, { scheduleId, recipientId, isEnabled: false }, false, now);
    assert.equal(Number((await service.get(7, { id: scheduleId })).recipients[0].isEnabled), 0);
    await service.updateStatus(7, { id: scheduleId, isEnabled: false }, now);
    assert.equal((await service.list(7, { isEnabled: false })).pagination.total, 1);
    await service.updateStatus(7, { id: scheduleId, isEnabled: true }, now + 86400);
    assert.ok(Number((await service.get(7, { id: scheduleId })).schedule.nextRunAt) > now + 86400);
    await service.updateRecipient(7, { scheduleId, recipientId }, true, now);
    assert.equal((await service.get(7, { id: scheduleId })).recipients.length, 1);
    await service.remove(7, { id: scheduleId }, now);
    await assert.rejects(service.get(7, { id: scheduleId }), /not found/);
    const [persisted] = await db.query('SELECT isDeleted FROM wd_report_schedules WHERE id=:scheduleId', { replacements: { scheduleId } });
    assert.equal(Number(persisted[0].isDeleted), 1);
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

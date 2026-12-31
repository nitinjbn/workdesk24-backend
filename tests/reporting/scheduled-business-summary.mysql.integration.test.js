require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');

test('isolated MySQL: business summary uses occurrence boundaries and excludes other hosts and deleted records', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_summary_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, companyName VARCHAR(100) NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_attendance (hostId BIGINT, userId BIGINT, attendanceStatus VARCHAR(20), attendanceTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_visits (hostId BIGINT, checkInTime BIGINT, checkOutTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_customers (hostId BIGINT, createdByUserId BIGINT NULL, createdAt BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_orders (hostId BIGINT, totalAmount DECIMAL(10,2), orderTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    const start = 1767225600;
    const end = 1767290400;
    const replacements = { start, end };
    await db.query("INSERT INTO wd_hosts (id,companyName) VALUES (7,'Example Company'),(8,'Other Company')");
    await db.query(
      "INSERT INTO wd_attendance VALUES (7,10,'Present',:start,0),(7,10,'Present',:end,0)," +
      "(7,11,'Present',:end,0),(7,12,'Absent',:start,0),(7,13,'Present',:start,1),(8,14,'Present',:start,0)",
      { replacements }
    );
    await db.query(
      'INSERT INTO wd_visits VALUES (7,:start - 100,:start,0),(7,:start,:end,0),(7,:start,NULL,0),' +
      '(7,:start,:end + 1,0),(7,:start,:start,1),(8,:start,:start,0)',
      { replacements }
    );
    await db.query(
      'INSERT INTO wd_customers VALUES (7,NULL,:start,0),(7,10,:end,0),(7,10,:end + 1,0),(7,10,:start,1),(8,10,:start,0)',
      { replacements }
    );
    await db.query(
      'INSERT INTO wd_orders VALUES (7,100.10,:start,0),(7,2.20,:end,0),(7,999.00,:end + 1,0),' +
      '(7,999.00,:start,1),(8,999.00,:start,0)',
      { replacements }
    );
    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { ScheduledBusinessSummaryRepository } = require('../../src/modules/reporting/repositories/scheduled-business-summary.repository');
    const { ScheduledBusinessSummaryService } = require('../../src/modules/reporting/services/scheduled-business-summary.service');
    const service = new ScheduledBusinessSummaryService(new ScheduledBusinessSummaryRepository());
    const report = await service.generate({ hostId: 7, reportPeriodStart: start, reportPeriodEnd: end, timeZone: 'UTC' });
    assert.deepEqual(report.parameters, {
      company_name: 'Example Company', report_date: '01 Jan 2026', employees_present: '2',
      visits_completed: '2', new_customers: '2', orders_taken: '2', order_amount: '102.30',
    });
    await assert.rejects(service.generate({ hostId: 9, reportPeriodStart: start, reportPeriodEnd: end, timeZone: 'UTC' }), /not found/);
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

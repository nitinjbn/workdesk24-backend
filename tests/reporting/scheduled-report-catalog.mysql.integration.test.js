require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const migration = require('../../src/migrations/20270101090000-create-scheduled-report-catalog');

test('isolated MySQL: catalog and sender settings persist and validate hosts', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_catalog_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id,isDeleted) VALUES (7,0),(8,1)');
    await migration.up(db.getQueryInterface());
    await migration.up(db.getQueryInterface());

    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { ScheduledReportCatalogRepository } = require('../../src/modules/reporting/repositories/scheduled-report-catalog.repository');
    const repo = new ScheduledReportCatalogRepository();
    const base = { reportType: 'BUSINESS_SUMMARY', templateName: 'daily_business_report', languageCode: 'en_US', senderType: 'WORKDESK24', isEnabled: true };
    await repo.save(base);
    await repo.save({ ...base, templateName: 'changed_template', isEnabled: false });
    await repo.save({ ...base, reportType: 'ATTENDANCE', isEnabled: true });
    assert.equal((await repo.list(false)).length, 2);
    assert.deepEqual((await repo.list(true)).map((row) => row.reportType), ['ATTENDANCE']);
    assert.equal((await repo.list(false)).find((row) => row.reportType === 'BUSINESS_SUMMARY').templateName, 'changed_template');
    assert.equal(await repo.settings(), null);
    await assert.rejects(repo.savePlatformHost(8), /not found/);
    await assert.rejects(repo.savePlatformHost(999), /not found/);
    await repo.savePlatformHost(7);
    assert.equal(Number((await repo.settings()).platformHostId), 7);
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

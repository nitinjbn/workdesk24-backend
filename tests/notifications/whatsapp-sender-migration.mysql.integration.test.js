require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const initialMigration = require('../../src/migrations/20261231160000-create-whatsapp-tables');
const senderMigration = require('../../src/migrations/20270101092000-add-whatsapp-sender-host');

test('isolated MySQL: sender migration backfills existing messages and enforces sender configuration ownership', {
  skip: !process.env.WHATSAPP_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.WHATSAPP_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `whatsapp_sender_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id) VALUES (7),(8)');
    await initialMigration.up(db.getQueryInterface());
    await db.query(
      'INSERT INTO wd_whatsapp_configurations (id,hostId,businessAccountId,phoneNumberId,displayPhoneNumber,accessTokenEncrypted,apiVersion,connectionStatus,createdAt) ' +
      "VALUES (1,7,'11','21','+12025550123','test','v23.0','CONNECTED',1)," +
      "(2,8,'12','22','+12025550124','test','v23.0','CONNECTED',1)"
    );
    await db.query(
      'INSERT INTO wd_whatsapp_templates (id,hostId,configurationId,metaTemplateId,templateName,languageCode,components,metaStatus,createdAt) ' +
      "VALUES (1,7,1,'31','report','en_US',JSON_ARRAY(),'APPROVED',1)," +
      "(2,8,2,'32','report','en_US',JSON_ARRAY(),'APPROVED',1)"
    );
    await db.query(
      'INSERT INTO wd_whatsapp_transactions (id,hostId,configurationId,phoneNumberId,templateId,recipientPhone,messageType,purpose,messageBody,status,createdAt) ' +
      "VALUES (1,7,1,'21',1,'+12025550123','TEMPLATE','test',JSON_OBJECT(),'SENT',1)"
    );
    await senderMigration.up(db.getQueryInterface());
    await senderMigration.up(db.getQueryInterface());
    const [existing] = await db.query('SELECT hostId,senderHostId FROM wd_whatsapp_transactions WHERE id=1');
    assert.equal(Number(existing[0].hostId), 7);
    assert.equal(Number(existing[0].senderHostId), 7);
    const insert = (senderHostId, configurationId, templateId) => db.query(
      'INSERT INTO wd_whatsapp_transactions (hostId,senderHostId,configurationId,phoneNumberId,templateId,recipientPhone,messageType,purpose,messageBody,status,createdAt) ' +
      "VALUES (7,:senderHostId,:configurationId,'22',:templateId,'+12025550123','TEMPLATE','test',JSON_OBJECT(),'PENDING',1)",
      { replacements: { senderHostId, configurationId, templateId } }
    );
    await insert(8, 2, 2);
    await assert.rejects(insert(7, 2, 2));
    await assert.rejects(insert(8, 2, 1));
    await assert.rejects(db.query(
      "INSERT INTO wd_whatsapp_transactions (hostId,configurationId,phoneNumberId,recipientPhone,messageType,purpose,messageBody,status,createdAt) VALUES (7,1,'21','+12025550123','TEMPLATE','test',JSON_OBJECT(),'PENDING',1)"
    ));
  } finally {
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

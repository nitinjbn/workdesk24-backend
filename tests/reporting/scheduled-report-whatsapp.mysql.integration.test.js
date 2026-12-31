require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const moment = require('moment-timezone');
const Sequelize = require('sequelize');
const catalogMigration = require('../../src/migrations/20270101090000-create-scheduled-report-catalog');
const executionMigration = require('../../src/migrations/20270101091000-create-scheduled-report-executions');
const whatsappMigration = require('../../src/migrations/20261231160000-create-whatsapp-tables');
const senderMigration = require('../../src/migrations/20270101092000-add-whatsapp-sender-host');
const snapshotMigration = require('../../src/migrations/20270101093000-add-scheduled-report-message-parameters');

test('isolated MySQL: scheduled WhatsApp sends are fenced, tenant-owned and synchronized by webhooks', {
  skip: !process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.SCHEDULED_REPORT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `report_whatsapp_test_${randomUUID().replaceAll('-', '')}`;
  const previous = { enabled: process.env.WHATSAPP_ENABLED, key: process.env.WHATSAPP_ENCRYPTION_KEY };
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY, companyName VARCHAR(100) NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_attendance (hostId BIGINT, userId BIGINT, attendanceStatus VARCHAR(20), attendanceTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_visits (hostId BIGINT, checkOutTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_customers (hostId BIGINT, createdAt BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE wd_orders (hostId BIGINT, totalAmount DECIMAL(10,2), orderTime BIGINT, isDeleted TINYINT NOT NULL DEFAULT 0)');
    await db.query("INSERT INTO wd_hosts (id,companyName) VALUES (7,'Example'),(8,'Platform')");
    await db.query('INSERT INTO wd_users (id,hostId) VALUES (10,7)');
    await whatsappMigration.up(db.getQueryInterface());
    await catalogMigration.up(db.getQueryInterface());
    await executionMigration.up(db.getQueryInterface());
    await senderMigration.up(db.getQueryInterface());
    await snapshotMigration.up(db.getQueryInterface());
    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { WhatsAppRepository } = require('../../src/modules/notifications/repositories/whatsapp.repository');
    const { WhatsAppService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp.service');
    const { WhatsAppWebhookService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.service');
    const { ScheduledReportDiscoveryRepository } = require('../../src/modules/reporting/repositories/scheduled-report-discovery.repository');
    const { ScheduledReportExecutionRepository } = require('../../src/modules/reporting/repositories/scheduled-report-execution.repository');
    const { ScheduledReportWorkerService } = require('../../src/modules/reporting/services/scheduled-report-worker.service');
    const { ScheduledReportDiscoveryService } = require('../../src/modules/reporting/services/scheduled-report-discovery.service');
    const { ScheduledBusinessSummaryService } = require('../../src/modules/reporting/services/scheduled-business-summary.service');
    const { WhatsAppMetaError } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-meta.client');
    process.env.WHATSAPP_ENABLED = 'true';
    process.env.WHATSAPP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    let sends = 0;
    const meta = {
      async getObject() { return { id: '111' }; },
      async getPhoneNumbers() { return [{ id: '222' }]; },
      async getTemplates() {
        return [{ id: '333', name: 'daily_business_report', language: 'en_US', category: 'UTILITY',
          status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{company_name}}' }] }];
      },
      async sendMessage() { sends += 1; return `wamid.report${sends}`; },
    };
    const whatsappRepo = new WhatsAppRepository();
    const whatsapp = new WhatsAppService(whatsappRepo, meta);
    const config = { businessAccountId: '111', phoneNumberId: '222',
      displayPhoneNumber: '+12025550123', accessToken: 'test-secret', apiVersion: 'v23.0' };
    await whatsapp.saveConfiguration(8, config);
    await whatsapp.testConfiguration(8);
    await whatsapp.saveConfiguration(8, { ...config, accessToken: undefined, isEnabled: true });
    await whatsapp.syncTemplates(8);
    const template = (await whatsapp.listTemplates(8, {}))[0];
    await whatsapp.updateTemplate(8, { templateId: template.id, isEnabled: true });
    await db.query("INSERT INTO wd_scheduled_report_types (reportType,templateName,languageCode,senderType,isEnabled,createdAt) VALUES ('BUSINESS_SUMMARY','daily_business_report','en_US','WORKDESK24',1,1)");
    await db.query('INSERT INTO wd_scheduled_report_settings (id,platformHostId,createdAt) VALUES (1,8,1)');
    const now = Math.floor(Date.now() / 1000);
    await db.query("INSERT INTO wd_attendance VALUES (7,10,'Present',:now,0)", { replacements: { now } });
    await db.query('INSERT INTO wd_visits VALUES (7,:now,0)', { replacements: { now } });
    await db.query('INSERT INTO wd_customers VALUES (7,:now,0)', { replacements: { now } });
    await db.query('INSERT INTO wd_orders VALUES (7,123.00,:now,0)', { replacements: { now } });
    await db.query(
      'INSERT INTO wd_report_schedules (id,hostId,reportType,frequency,scheduleTime,timeZone,reportFilters,isEnabled,nextRunAt,createdByUserId,createdAt) ' +
      "VALUES (1,7,'BUSINESS_SUMMARY','DAILY','18:00','UTC',JSON_OBJECT(),1,:now,10,1)",
      { replacements: { now } }
    );
    await db.query("INSERT INTO wd_report_schedule_recipients (id,hostId,scheduleId,recipientUserId,recipientPhone,isEnabled,createdAt) VALUES (1,7,1,10,'+12025550123',1,1)");
    await new ScheduledReportDiscoveryRepository().discoverOne(7, 1, now);
    const executionRepo = new ScheduledReportExecutionRepository();
    const execution = await executionRepo.claimNext(now, 300, 3);
    assert.equal(await executionRepo.storeMessage(execution, 'Generated report', now, 300), true);
    const request = {
      hostId: 7, senderHostId: 8, executionId: execution.id, workerId: execution.workerId, leaseSeconds: 300,
      recipientPhone: '+12025550123', recipientUserId: 10, templateName: 'daily_business_report',
      languageCode: 'en_US', parameters: { company_name: 'Example' }, previousTransactionId: null,
    };
    await assert.rejects(whatsapp.sendScheduledReport({ ...request, recipientPhone: '+12025550124' }), /does not match/);
    assert.equal(sends, 0);
    const results = await Promise.allSettled([whatsapp.sendScheduledReport(request), whatsapp.sendScheduledReport(request)]);
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
    assert.equal(sends, 1);
    const transactionId = results.find((item) => item.status === 'fulfilled').value.transactionId;
    const [linked] = await db.query('SELECT hostId,senderHostId,status FROM wd_whatsapp_transactions WHERE id=:transactionId', { replacements: { transactionId } });
    assert.equal(Number(linked[0].hostId), 7);
    assert.equal(Number(linked[0].senderHostId), 8);
    assert.equal(linked[0].status, 'SENT');
    const [sent] = await db.query('SELECT status,whatsappTransactionId FROM wd_report_executions WHERE id=:id', { replacements: { id: execution.id } });
    assert.equal(sent[0].status, 'SENT');
    assert.equal(Number(sent[0].whatsappTransactionId), transactionId);
    await assert.rejects(whatsapp.retryMessage(7, transactionId), /report executions/);
    await assert.rejects(whatsapp.sendTemplateMessage(8, {
      recipientPhone: '+12025550123', templateName: 'daily_business_report', languageCode: 'en_US',
      parameters: { company_name: 'Example' }, purpose: 'SCHEDULED_REPORT', referenceType: 'REPORT_EXECUTION', referenceId: execution.id,
    }), /report worker/);

    const webhook = new WhatsAppWebhookService(whatsappRepo);
    const event = (status, timestamp, messageId = 'wamid.report1') => ({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '222' },
        statuses: [{ id: messageId, status, timestamp: String(timestamp) }] } }] }],
    });
    await webhook.accept(event('read', now + 30));
    await webhook.accept(event('read', now + 30));
    await webhook.accept(event('failed', now + 10));
    await webhook.accept(event('delivered', now + 20));
    await webhook.processPending();
    const [finished] = await db.query('SELECT status,sentAt,deliveredAt,readAt,failedAt FROM wd_report_executions WHERE id=:id', { replacements: { id: execution.id } });
    assert.equal(finished[0].status, 'READ');
    assert.equal(Number(finished[0].deliveredAt), now + 20);
    assert.equal(Number(finished[0].readAt), now + 30);
    const [attempts] = await db.query('SELECT status,whatsappTransactionId FROM wd_report_execution_attempts WHERE executionId=:id', { replacements: { id: execution.id } });
    assert.equal(attempts[0].status, 'READ');
    assert.equal(Number(attempts[0].whatsappTransactionId), transactionId);

    await db.query('UPDATE wd_report_schedules SET nextRunAt=:next WHERE id=1', { replacements: { next: now + 1 } });
    await new ScheduledReportDiscoveryRepository().discoverOne(7, 1, now + 1);
    const uncertain = await executionRepo.claimNext(now + 1, 300, 3);
    assert.ok(uncertain);
    meta.sendMessage = async () => { sends += 1; throw new Error('Simulated network timeout'); };
    const uncertainResult = await whatsapp.sendScheduledReport({
      ...request, executionId: uncertain.id, workerId: uncertain.workerId,
    });
    assert.equal(uncertainResult.outcome, 'unknown');
    assert.equal(await executionRepo.recoverStaleSending(now + 299, 300), false);
    assert.equal(await executionRepo.recoverStaleSending(now + 301, 300), true);
    const [unknown] = await db.query('SELECT status,nextRetryAt FROM wd_report_executions WHERE id=:id', { replacements: { id: uncertain.id } });
    assert.equal(unknown[0].status, 'UNKNOWN');
    assert.equal(unknown[0].nextRetryAt, null);
    assert.equal(await executionRepo.claimNext(now + 1000, 300, 3), null);
    const [uncertainAttempt] = await db.query('SELECT status FROM wd_report_execution_attempts WHERE executionId=:id', { replacements: { id: uncertain.id } });
    assert.equal(uncertainAttempt[0].status, 'UNKNOWN');

    await whatsappRepo.updateTransaction(7, uncertainResult.transactionId, { status: 'SENT', metaMessageId: 'wamid.late', sentAt: now + 302 });
    const [reconciled] = await db.query('SELECT status FROM wd_report_executions WHERE id=:id', { replacements: { id: uncertain.id } });
    assert.equal(reconciled[0].status, 'SENT');
    assert.equal(await executionRepo.claimNext(now + 1000, 300, 3), null);
    assert.equal(sends, 2);

    await db.query('UPDATE wd_report_schedules SET nextRunAt=:next WHERE id=1', { replacements: { next: now + 2 } });
    await new ScheduledReportDiscoveryRepository().discoverOne(7, 1, now + 2);
    const retryExecution = await executionRepo.claimNext(now + 2, 300, 3);
    meta.sendMessage = async () => { sends += 1; return `wamid.report${sends}`; };
    const firstSend = await whatsapp.sendScheduledReport({
      ...request, executionId: retryExecution.id, workerId: retryExecution.workerId,
    });
    await webhook.accept(event('failed', now + 5, 'wamid.report3'));
    await webhook.processPending();
    const [failed] = await db.query('SELECT status,nextRetryAt FROM wd_report_executions WHERE id=:id', { replacements: { id: retryExecution.id } });
    assert.equal(failed[0].status, 'FAILED');
    await db.query('UPDATE wd_report_executions SET nextRetryAt=:time WHERE id=:id', { replacements: { time: now + 45, id: retryExecution.id } });
    await webhook.accept(event('failed', now + 6, 'wamid.report3'));
    await webhook.processPending();
    const [failureAgain] = await db.query('SELECT nextRetryAt FROM wd_report_executions WHERE id=:id', { replacements: { id: retryExecution.id } });
    assert.equal(Number(failureAgain[0].nextRetryAt), now + 45);
    const retryClaim = await executionRepo.claimNext(now + 45, 300, 3);
    assert.equal(retryClaim.attemptCount, 2);
    await webhook.accept(event('failed', now + 7, 'wamid.report3'));
    await webhook.processPending();
    const [stillProcessing] = await db.query('SELECT status,workerId FROM wd_report_executions WHERE id=:id', { replacements: { id: retryExecution.id } });
    assert.equal(stillProcessing[0].status, 'PROCESSING');
    assert.equal(stillProcessing[0].workerId, retryClaim.workerId);
    const secondSend = await whatsapp.sendScheduledReport({
      ...request, executionId: retryClaim.id, workerId: retryClaim.workerId, previousTransactionId: firstSend.transactionId,
    });
    await webhook.accept(event('delivered', now + 8, 'wamid.report3'));
    await webhook.processPending();
    const [latest] = await db.query('SELECT status,whatsappTransactionId FROM wd_report_executions WHERE id=:id', { replacements: { id: retryExecution.id } });
    assert.equal(latest[0].status, 'SENT');
    assert.equal(Number(latest[0].whatsappTransactionId), secondSend.transactionId);
    const [history] = await db.query('SELECT status FROM wd_report_execution_attempts WHERE executionId=:id ORDER BY attemptNumber', { replacements: { id: retryExecution.id } });
    assert.deepEqual(history.map((item) => item.status), ['DELIVERED', 'SENT']);

    await db.query('UPDATE wd_report_schedules SET nextRunAt=:next WHERE id=1', { replacements: { next: now + 3 } });
    await new ScheduledReportDiscoveryRepository().discoverOne(7, 1, now + 3);
    const cancellationExecution = await executionRepo.claimNext(now + 3, 300, 3);
    const cancellationSend = await whatsapp.sendScheduledReport({
      ...request, executionId: cancellationExecution.id, workerId: cancellationExecution.workerId,
    });
    await webhook.accept(event('failed', now + 8, 'wamid.report5'));
    await webhook.processPending();
    const [cancellationFailure] = await db.query('SELECT nextRetryAt FROM wd_report_executions WHERE id=:id', { replacements: { id: cancellationExecution.id } });
    const cancellationClaim = await executionRepo.claimNext(Number(cancellationFailure[0].nextRetryAt), 300, 3);
    await webhook.accept(event('delivered', now + 9, 'wamid.report5'));
    await webhook.processPending();
    await assert.rejects(whatsapp.sendScheduledReport({
      ...request, executionId: cancellationClaim.id, workerId: cancellationClaim.workerId,
      previousTransactionId: cancellationSend.transactionId,
    }), /no longer eligible/);
    const [cancelledHistory] = await db.query('SELECT status FROM wd_report_execution_attempts WHERE executionId=:id ORDER BY attemptNumber', { replacements: { id: cancellationExecution.id } });
    assert.deepEqual(cancelledHistory.map((item) => item.status), ['DELIVERED', 'FAILED']);
    assert.equal(sends, 5);

    meta.getTemplates = async () => [{
      id: '334', name: 'full_business_report', language: 'en_US', category: 'UTILITY', status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hi {{company_name}}, {{report_date}}: {{employees_present}} {{visits_completed}} {{new_customers}} {{orders_taken}} {{order_amount}}' }],
    }];
    await whatsapp.syncTemplates(8);
    const fullTemplate = (await whatsapp.listTemplates(8, { templateName: 'full_business_report' }))[0];
    await whatsapp.updateTemplate(8, { templateId: fullTemplate.id, isEnabled: true });
    await db.query("UPDATE wd_scheduled_report_types SET templateName='full_business_report' WHERE reportType='BUSINESS_SUMMARY'");
    await db.query('UPDATE wd_report_schedules SET nextRunAt=:next WHERE id=1', { replacements: { next: now + 4 } });
    let generationCount = 0;
    const parameters = { company_name: 'Example', report_date: moment.unix(now + 4).utc().format('DD MMM YYYY'),
      employees_present: '1', visits_completed: '1', new_customers: '1', orders_taken: '1', order_amount: '123.00' };
    const realGenerator = new ScheduledBusinessSummaryService();
    const generator = { async generate(input) { generationCount += 1; return realGenerator.generate(input); } };
    let clock = now + 10;
    const worker = new ScheduledReportWorkerService(executionRepo, generator, whatsapp,
      new ScheduledReportDiscoveryService(new ScheduledReportDiscoveryRepository()), () => clock);
    meta.sendMessage = async () => { sends += 1; throw new WhatsAppMetaError('Rejected', 'definite', 400); };
    assert.equal((await worker.run()).processed, 1);
    const [workerFailed] = await db.query("SELECT id,status,messageText,messageParameters,nextRetryAt FROM wd_report_executions WHERE templateName='full_business_report'");
    assert.equal(workerFailed[0].status, 'FAILED');
    assert.match(workerFailed[0].messageText, /Total order amount: 123.00/);
    assert.deepEqual(workerFailed[0].messageParameters, parameters);
    let submittedBody;
    meta.sendMessage = async (_api, _phone, body) => { sends += 1; submittedBody = body; return 'wamid.worker'; };
    clock = Number(workerFailed[0].nextRetryAt);
    assert.equal((await worker.run()).processed, 1);
    assert.equal(generationCount, 1);
    assert.deepEqual(submittedBody.template.components[0].parameters.map((item) => item.text), Object.values(parameters));
    const [workerSent] = await db.query('SELECT status,attemptCount FROM wd_report_executions WHERE id=:id', { replacements: { id: workerFailed[0].id } });
    assert.equal(workerSent[0].status, 'SENT');
    assert.equal(Number(workerSent[0].attemptCount), 2);
  } finally {
    if (previous.enabled === undefined) delete process.env.WHATSAPP_ENABLED; else process.env.WHATSAPP_ENABLED = previous.enabled;
    if (previous.key === undefined) delete process.env.WHATSAPP_ENCRYPTION_KEY; else process.env.WHATSAPP_ENCRYPTION_KEY = previous.key;
    if (db) await db.close();
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.close();
  }
});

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
const areaStartDateMigration = require('../../src/migrations/20261210180000-allow-area-beat-plan-start-date-updates');
const creatorMigration = require('../../src/migrations/20261226150000-rename-beat-plan-creator');
const visitCreatorMigration = require('../../src/migrations/20261226160000-rename-visit-plan-creator');
const areaCreatorMigration = require('../../src/migrations/20261226170000-rename-area-creator');

test('management APIs isolate tenants and users, persist revisions and serialize membership changes', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const database = `wd_beat_2b_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let fixture;
  let applicationDb;
  let created = false;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    fixture = new Sequelize.Sequelize(database, 'root', '', options);
    await fixture.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, name VARCHAR(100), isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await fixture.query(`CREATE TABLE wd_customers (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0,
      customerName VARCHAR(255), customerCode VARCHAR(255), localId VARCHAR(100), mobile VARCHAR(30)) ENGINE=InnoDB`);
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
    await areaStartDateMigration.up(qi);
    assert.equal((await qi.describeTable('wd_beat_plan_schedules')).remarks.type.toUpperCase(), 'TEXT');
    await remarksMigration.down(qi);
    assert.equal((await qi.describeTable('wd_beat_plan_schedules')).remarks, undefined);
    await remarksMigration.up(qi, Sequelize);
    await fixture.query('INSERT INTO wd_hosts VALUES (7), (8)');
    await fixture.query("INSERT INTO wd_users (id, hostId, name) VALUES (1, 7, 'Admin'), (2, 7, 'Employee'), (3, 7, 'Other'), (4, 8, 'Other host')");
    await fixture.query("INSERT INTO wd_beat_plans (hostId, name, assignedUserId, createdBy, timeZone, createdAt) VALUES (7, 'Legacy', 2, 1, 'UTC', 1)");
    await creatorMigration.up(qi);
    await creatorMigration.up(qi);
    await visitCreatorMigration.up(qi);
    await fixture.query("INSERT INTO wd_areas (id, hostId, name, createdBy, createdAt) VALUES (999, 7, 'Legacy area', 1, 1)");
    await areaCreatorMigration.up(qi);
    await areaCreatorMigration.up(qi);
    const [legacyAreas] = await fixture.query('SELECT createdByUserId FROM wd_areas WHERE id = 999');
    assert.equal(Number(legacyAreas[0].createdByUserId), 1);
    await assert.rejects(fixture.query('UPDATE wd_areas SET createdByUserId = 999 WHERE id = 999'));
    await fixture.query('DELETE FROM wd_areas WHERE id = 999');
    const [legacyPlans] = await fixture.query('SELECT id, createdByUserId FROM wd_beat_plans');
    assert.equal(Number(legacyPlans[0].createdByUserId), 1);
    await assert.rejects(fixture.query('UPDATE wd_beat_plans SET createdByUserId = 999 WHERE id = ?', { replacements: [legacyPlans[0].id] }));
    await fixture.query('DELETE FROM wd_beat_plans WHERE id = ?', { replacements: [legacyPlans[0].id] });
    await fixture.query(`INSERT INTO wd_customers (id, hostId, customerName) VALUES
      (10, 7, 'A'), (11, 7, 'B'), (12, 7, 'C'), (13, 7, 'D'), (14, 8, 'Other'), (15, 7, 'E')`);
    await fixture.query('INSERT INTO wd_customer_user_assignments (hostId, customerId, userId, createdAt) VALUES (7, 10, 1, 1)');

    process.env.NODE_ENV = 'test';
    process.env.DB_USER = 'root';
    process.env.DB_PASSWORD = '';
    process.env.DB_NAME_TEST = database;
    process.env.DB_HOST = 'localhost';
    const models = require('../../src/models');
    applicationDb = models.sequelize;
    applicationDb.connectionManager.config.dialectOptions = { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET };
    const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
    const { BeatPlanGenerationService } = require('../../src/modules/staff/services/beat-plan-generation.service');
    const repo = require('../../src/modules/staff/repositories/beat-plan.repository').default;
    const customerService = require('../../src/modules/master/services/customer.service').default;
    let failCustomer = null;
    let successfulAssignmentsBeforeFailure = 0;
    const notifications = [];
    const generation = new BeatPlanGenerationService(undefined, {
      async assignUserIfCustomerRestricted(hostId, customerId, userId, transaction) {
        await customerService.assignUserIfCustomerRestricted(hostId, customerId, userId, transaction);
        if (customerId === failCustomer && successfulAssignmentsBeforeFailure-- <= 0) {
          throw new Error('injected generation failure');
        }
      },
    }, {
      async notifyVisitScheduled(visit, actorId) {
        const [rows] = await fixture.query('SELECT id FROM wd_customer_visit_plans WHERE id = ?', { replacements: [visit.id] });
        assert.equal(rows.length, 1, 'notification must follow commit');
        notifications.push({ visit, actorId });
      },
      async notifyVisitRescheduled() {},
    }, async () => ({ dateFormat: 'YYYY-MM-DD', timeZone: 'Asia/Kolkata' }));
    const service = new BeatPlanService(repo, async () => ({
      timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm',
    }), generation);
    const admin = { id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
    const anotherAdmin = { id: 3, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
    const employee = { id: 2, hostId: 7, scope: 'app', isAdmin: false };
    const otherEmployee = { id: 3, hostId: 7, scope: 'app', isAdmin: false };
    const nonAdmin = { id: 3, hostId: 7, scope: 'admin', isAdmin: false };
    const otherTenant = { id: 4, hostId: 8, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
    const startDate = moment.tz('Asia/Kolkata').add(3, 'days').format('YYYY-MM-DD');
    const effectiveDate = moment.tz('Asia/Kolkata').add(4, 'days').format('YYYY-MM-DD');
    const schedule = (customerId) => ({ recurrenceType: 'INTERVAL', intervalDays: 15, startDate, customerIds: [customerId] });

    await assert.rejects(service.create(employee, { name: 'No', assignedUserId: 2, schedules: [schedule(10)] }), /Admin access required/);
    await assert.rejects(service.list(nonAdmin, {}), /Admin access required/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 4, schedules: [schedule(10)] }), /Employee not found/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [schedule(14)] }), /customers were not found/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { recurrenceType: 'WEEKLY', dayOfWeek: 0, startDate, customerIds: [10] },
    ] }), /WEEKLY requires/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { ...schedule(10), startDate: '2026-02-30' },
    ] }), /Invalid startDate/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { ...schedule(10), scheduledTime: '25:30' },
    ] }), /scheduledTime/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { ...schedule(10), remarks: 12 },
    ] }), /remarks must be a string or null/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { ...schedule(10), remarks: '😀'.repeat(16384) },
    ] }), /65535 UTF-8 bytes/);
    await assert.rejects(service.create(admin, { name: 'No', assignedUserId: 2, schedules: [
      { ...schedule(10), customerIds: [10, 10] },
    ] }), /customerIds must be unique/);
    await assert.rejects(service.create(admin, { name: 'Rollback', assignedUserId: 2, schedules: [schedule(10), schedule(10)] }), /another active schedule/);
    const [rolledBack] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plans');
    assert.equal(Number(rolledBack[0].count), 0);

    failCustomer = 11;
    await assert.rejects(service.create(admin, {
      name: 'Failed generation', assignedUserId: 2, schedules: [schedule(10), schedule(11)],
    }), /injected generation failure/);
    for (const table of ['wd_beat_plans', 'wd_beat_plan_schedules', 'wd_beat_plan_schedule_revisions',
      'wd_beat_plan_customers', 'wd_beat_plan_occurrences', 'wd_customer_visit_plans', 'wd_customer_visit_plan_history']) {
      const [rows] = await fixture.query(`SELECT COUNT(*) AS count FROM \`${table}\``);
      assert.equal(Number(rows[0].count), 0, table);
    }
    const [assignmentsAfterFailure] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_user_assignments');
    assert.equal(Number(assignmentsAfterFailure[0].count), 1);
    assert.equal(notifications.length, 0);
    failCustomer = null;
    const { beatPlan } = await service.create(admin, { hostId: 8, createdBy: 4, createdByUserId: 4, name: 'Route', assignedUserId: 2,
      schedules: [{ ...schedule(10), remarks: '  First instructions  ' }, { ...schedule(11), remarks: 'Second instructions' }] });
    assert.deepEqual(beatPlan.schedules.map((item) => item.remarks), ['First instructions', 'Second instructions']);
    assert.ok(beatPlan.schedules.every((item) => !Object.hasOwn(item, 'dataValues')));
    const planId = Number(beatPlan.id);
    const scheduleId = Number(beatPlan.schedules[0].id);
    const secondId = Number(beatPlan.schedules[1].id);
    assert.equal(Number(beatPlan.hostId), 7);
    assert.equal(Number(beatPlan.createdBy), 1);
    assert.equal(Number(beatPlan.createdByUserId), 1);
    assert.equal(beatPlan.timeZone, 'Asia/Kolkata');
    const [initialVisits] = await fixture.query(`SELECT o.scheduleId, o.occurrenceDate, p.customerId, p.createdByUserId, p.remarks
      FROM wd_beat_plan_occurrences o JOIN wd_customer_visit_plans p ON p.beatPlanOccurrenceId = o.id
      WHERE o.beatPlanId = ? ORDER BY o.scheduleId, o.occurrenceDate`, { replacements: [planId] });
    const expectedDates = [0, 15].map((offset) => moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').add(offset, 'days').unix());
    assert.deepEqual(initialVisits.map((visit) => [Number(visit.scheduleId), Number(visit.customerId), Number(visit.occurrenceDate)]),
      [[scheduleId, 10, expectedDates[0]], [scheduleId, 10, expectedDates[1]],
        [secondId, 11, expectedDates[0]], [secondId, 11, expectedDates[1]]]);
    assert.ok(initialVisits.every((visit) => visit.createdByUserId === null));
    assert.deepEqual(initialVisits.map((visit) => visit.remarks),
      ['First instructions', 'First instructions', 'Second instructions', 'Second instructions']);
    assert.equal(notifications.length, 4);
    assert.ok(notifications.every((item) => item.actorId === null));
    await Promise.all([generation.generatePlan(7, planId), generation.generatePlan(7, planId)]);
    const [repeated] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plans WHERE beatPlanId = ?', { replacements: [planId] });
    assert.equal(Number(repeated[0].count), 4);
    assert.equal(notifications.length, 4);
    assert.equal((await service.list(employee, { filters: { assignedUserId: 3 } })).beatPlans.length, 1);
    assert.equal(Number((await service.list(employee, {})).beatPlans[0].createdBy), 1);
    const adminPlans = await service.list(admin, {});
    assert.equal(adminPlans.beatPlans.length, 1);
    assert.equal(adminPlans.beatPlans[0].createdBy, 'Admin');
    assert.equal(Number(adminPlans.beatPlans[0].assignedUserId), 2);
    assert.equal(adminPlans.beatPlans[0].assignedUserName, 'Employee');
    assert.equal(adminPlans.beatPlans[0].scheduleCount, 2);
    assert.deepEqual(await repo.scheduleCounts(8, [planId]), []);
    assert.equal(adminPlans.beatPlans[0].createdAt,
      moment.unix(Number(beatPlan.createdAt)).tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss'));
    assert.equal(Object.hasOwn(adminPlans.beatPlans[0], 'creator'), false);
    assert.equal((await service.list(otherEmployee, {})).beatPlans.length, 0);
    await assert.rejects(service.detail(otherEmployee, { beatPlanId: planId }), /not found/);
    await assert.rejects(service.detail(otherTenant, { beatPlanId: planId }), /not found/);
    await assert.rejects(service.customersList(otherEmployee, { beatPlanId: planId, scheduleId }), /not found/);
    await assert.rejects(service.customersRemove(employee, { beatPlanId: planId, scheduleId, customerIds: [10] }), /Admin access required/);
    const detail = await service.detail(employee, { beatPlanId: planId });
    assert.equal(Number(detail.beatPlan.createdBy), 1);
    assert.equal(Object.hasOwn(detail.beatPlan, 'assignedUserName'), false);
    assert.deepEqual(detail.beatPlan.schedules.map((item) => item.remarks), ['First instructions', 'Second instructions']);
    const adminDetail = await service.detail(admin, { beatPlanId: planId });
    assert.equal(adminDetail.beatPlan.createdBy, 'Admin');
    assert.equal(Number(adminDetail.beatPlan.assignedUserId), 2);
    assert.equal(adminDetail.beatPlan.assignedUserName, 'Employee');
    assert.equal(adminDetail.beatPlan.schedules[0].createdAt,
      moment.unix(Number(detail.beatPlan.schedules[0].createdAt)).tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss'));
    assert.equal(adminDetail.beatPlan.schedules[0].revisions[0].createdAt,
      moment.unix(Number(detail.beatPlan.schedules[0].revisions[0].createdAt)).tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss'));
    assert.equal(adminDetail.beatPlan.schedules[0].startDate, startDate);
    assert.equal(adminDetail.beatPlan.schedules[0].endDate, null);
    assert.equal(Number(detail.beatPlan.schedules[0].startDate),
      moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').unix());
    assert.deepEqual(adminDetail.beatPlan.schedules.map((schedule) =>
      schedule.customers.map((customer) => ({ ...customer, id: Number(customer.id) }))),
    [[{ id: 10, customerName: 'A' }], [{ id: 11, customerName: 'B' }]]);
    assert.equal(Object.hasOwn(detail.beatPlan.schedules[0], 'customers'), false);
    assert.deepEqual(adminDetail.beatPlan.schedules.map((item) => item.remarks),
      ['First instructions', 'Second instructions']);
    await fixture.query('UPDATE wd_customers SET isDeleted = 1 WHERE id = 10');
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].customers, []);
    await fixture.query('UPDATE wd_customers SET isDeleted = 0 WHERE id = 10');
    await fixture.query('UPDATE wd_beat_plan_customers SET isEnabled = 0 WHERE scheduleId = ? AND customerId = 10', { replacements: [scheduleId] });
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].customers, []);
    await fixture.query('UPDATE wd_beat_plan_customers SET isEnabled = 1 WHERE scheduleId = ? AND customerId = 10', { replacements: [scheduleId] });
    await fixture.query('UPDATE wd_beat_plan_customers SET isDeleted = 1 WHERE scheduleId = ? AND customerId = 10', { replacements: [scheduleId] });
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].customers, []);
    await fixture.query('UPDATE wd_beat_plan_customers SET isDeleted = 0 WHERE scheduleId = ? AND customerId = 10', { replacements: [scheduleId] });
    await fixture.query('INSERT INTO wd_beat_plan_customers (hostId, beatPlanId, scheduleId, customerId, createdAt) VALUES (7, ?, ?, 14, 1)',
      { replacements: [planId, scheduleId] });
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].customers
      .map((customer) => Number(customer.id)), [10]);
    await fixture.query('DELETE FROM wd_beat_plan_customers WHERE beatPlanId = ? AND scheduleId = ? AND customerId = 14',
      { replacements: [planId, scheduleId] });
    await fixture.query('UPDATE wd_users SET isDeleted = 1 WHERE id = 1');
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.createdBy, 'Admin');
    await fixture.query('UPDATE wd_users SET isDeleted = 0 WHERE id = 1');
    await fixture.query('UPDATE wd_users SET isDeleted = 1 WHERE id = 2');
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.assignedUserName, 'Employee');
    await fixture.query('UPDATE wd_users SET isDeleted = 0 WHERE id = 2');
    await fixture.query('UPDATE wd_beat_plans SET assignedUserId = 4 WHERE id = ?', { replacements: [planId] });
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.assignedUserName, null);
    assert.equal((await service.list(admin, {})).beatPlans[0].assignedUserName, null);
    await fixture.query('UPDATE wd_beat_plans SET assignedUserId = 2 WHERE id = ?', { replacements: [planId] });
    await fixture.query('UPDATE wd_beat_plans SET createdByUserId = 4 WHERE id = ?', { replacements: [planId] });
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.createdBy, null);
    assert.equal((await service.list(admin, {})).beatPlans[0].createdBy, null);
    await fixture.query('UPDATE wd_beat_plans SET createdByUserId = 1 WHERE id = ?', { replacements: [planId] });
    assert.equal(detail.beatPlan.schedules.length, 2);
    assert.equal(detail.beatPlan.schedules[0].revisions.length, 1);
    assert.equal(Object.hasOwn(detail.beatPlan.schedules[0], 'dataValues'), false);
    assert.equal(Object.hasOwn(detail.beatPlan.schedules[0].revisions[0], 'dataValues'), false);
    const customerResponse = await service.customersList(employee, { beatPlanId: planId, scheduleId });
    assert.equal(customerResponse.schedule.remarks, 'First instructions');
    assert.equal((await service.customersList(admin, { beatPlanId: planId, scheduleId })).schedule.remarks, 'First instructions');
    const listedCustomers = customerResponse.customers;
    assert.equal(listedCustomers.length, 1);
    assert.equal(Object.hasOwn(listedCustomers[0], 'dataValues'), false);
    assert.equal(Object.hasOwn(listedCustomers[0].customer, 'dataValues'), false);

    await assert.rejects(service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId, effectiveDate, intervalDays: 0 }), /INTERVAL requires/);
    const changed = await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId, effectiveDate, intervalDays: 21 });
    assert.equal(Number(changed.revision.createdBy), 1);
    assert.equal(changed.revision.intervalDays, 21);
    assert.equal(changed.schedule.remarks, 'First instructions');
    const [revisions] = await fixture.query('SELECT effectiveDate, intervalDays, createdBy FROM wd_beat_plan_schedule_revisions WHERE scheduleId = ? ORDER BY id', { replacements: [scheduleId] });
    assert.equal(revisions.length, 2);
    assert.equal(Number(revisions[0].intervalDays), 15);
    assert.equal(Number(revisions[1].intervalDays), 21);
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].customers
      .map((customer) => Number(customer.id)), [10]);
    const [anchor] = await fixture.query('SELECT startDate FROM wd_beat_plan_schedules WHERE id = ?', { replacements: [scheduleId] });
    assert.equal(Number(anchor[0].startDate), moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').unix());

    const competing = await Promise.allSettled([
      service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [12] }),
      service.customersAdd(anotherAdmin, { beatPlanId: planId, scheduleId: secondId, customerIds: [12] }),
    ]);
    assert.equal(competing.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(competing.filter((result) => result.status === 'rejected').length, 1);
    const [membership] = await fixture.query('SELECT scheduleId FROM wd_beat_plan_customers WHERE beatPlanId = ? AND customerId = 12 AND isDeleted = 0', { replacements: [planId] });
    assert.equal(membership.length, 1);
    await service.customersRemove(admin, { beatPlanId: planId, scheduleId: Number(membership[0].scheduleId), customerIds: [12] });
    await service.customersAdd(admin, { beatPlanId: planId, scheduleId: secondId, customerIds: [12] });
    await service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: secondId, isEnabled: false });
    assert.equal((await service.list(admin, {})).beatPlans[0].scheduleCount, 2);
    assert.deepEqual((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[1].customers
      .map((customer) => Number(customer.id)), [11, 12]);
    await service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [12] });
    await assert.rejects(service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: secondId, isEnabled: true }), /another active schedule/);
    await service.pause(admin, { beatPlanId: planId });
    const pausedAdded = await service.scheduleAdd(admin, { beatPlanId: planId, schedule: { ...schedule(15), remarks: '  Paused  ' } });
    assert.equal(pausedAdded.schedule.remarks, 'Paused');
    await assert.rejects(service.scheduleAdd(admin, { beatPlanId: planId,
      schedule: { ...schedule(15), remarks: 'x'.repeat(65536) } }), /65535 UTF-8 bytes/);
    const pausedId = Number(pausedAdded.schedule.id);
    const maximum = '😀'.repeat(16383) + 'abc';
    assert.equal((await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: maximum })).schedule.remarks, maximum);
    await assert.rejects(service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: maximum + 'x' }), /65535 UTF-8 bytes/);
    await assert.rejects(service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: false }), /remarks must be a string or null/);
    assert.equal((await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: '  ' })).schedule.remarks, null);
    await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: 'Again' });
    assert.equal((await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: pausedId, remarks: null })).schedule.remarks, null);
    const [pausedOccurrences] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_occurrences WHERE scheduleId = ?',
      { replacements: [pausedAdded.schedule.id] });
    assert.equal(Number(pausedOccurrences[0].count), 0);
    await service.scheduleDelete(admin, { beatPlanId: planId, scheduleId: Number(pausedAdded.schedule.id) });
    assert.equal((await service.list(admin, {})).beatPlans[0].scheduleCount, 2);
    await service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: secondId, isEnabled: true });
    await assert.rejects(service.resume(admin, { beatPlanId: planId, effectiveDate }), /another active schedule/);
    await service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: secondId, isEnabled: false });
    await service.resume(admin, { beatPlanId: planId, effectiveDate });
    const newSchedule = {
      recurrenceType: 'WEEKLY', dayOfWeek: 7, startDate, customerIds: [13], remarks: 'Weekly visit',
    };
    const [beforeFailedAdd] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_schedules WHERE beatPlanId = ?', { replacements: [planId] });
    const beforeFailedNotifications = notifications.length;
    failCustomer = 13;
    successfulAssignmentsBeforeFailure = 1;
    await assert.rejects(service.scheduleAdd(admin, { beatPlanId: planId, schedule: newSchedule }), /injected generation failure/);
    failCustomer = null;
    const [afterFailedAdd] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_schedules WHERE beatPlanId = ?', { replacements: [planId] });
    const [failedVisits] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plans WHERE beatPlanId = ? AND customerId = 13', { replacements: [planId] });
    assert.equal(Number(afterFailedAdd[0].count), Number(beforeFailedAdd[0].count));
    assert.equal(Number(failedVisits[0].count), 0);
    assert.equal(notifications.length, beforeFailedNotifications);
    const [added] = await Promise.all([
      service.scheduleAdd(admin, { beatPlanId: planId, schedule: newSchedule }),
      generation.generatePlan(7, planId),
    ]);
    assert.equal(added.schedule.remarks, 'Weekly visit');
    const [newVisits] = await fixture.query(`SELECT o.id, o.occurrenceDate, p.id AS visitId, p.remarks FROM wd_beat_plan_occurrences o
      JOIN wd_customer_visit_plans p ON p.beatPlanOccurrenceId = o.id WHERE o.scheduleId = ? ORDER BY o.occurrenceDate`, { replacements: [added.schedule.id] });
    const expectedWeekly = [];
    for (let offset = 0; offset < 30; offset += 1) {
      const current = moment.tz('Asia/Kolkata').startOf('day').add(offset, 'days');
      if (current.format('YYYY-MM-DD') >= effectiveDate && current.isoWeekday() === 7) expectedWeekly.push(current.unix());
    }
    assert.ok(expectedWeekly.length > 0);
    assert.ok(newVisits.every((visit) => visit.remarks === 'Weekly visit'));
    assert.deepEqual(newVisits.map((visit) => Number(visit.occurrenceDate)), expectedWeekly);
    const noticesAfterAdd = notifications.length;
    await generation.generatePlan(7, planId);
    const [afterRepeat] = await fixture.query(`SELECT COUNT(*) AS count FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId WHERE o.scheduleId = ?`, { replacements: [added.schedule.id] });
    assert.equal(Number(afterRepeat[0].count), newVisits.length);
    assert.equal(notifications.length, noticesAfterAdd);
    const converted = await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId: Number(added.schedule.id),
      effectiveDate: moment.tz('Asia/Kolkata').format('YYYY-MM-DD'), recurrenceType: 'INTERVAL', dayOfWeek: null, intervalDays: 15 });
    assert.equal(Number(converted.revision.effectiveDate), moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').unix());
    assert.equal(converted.revision.intervalDays, 15);
    assert.equal(converted.schedule.remarks, 'Weekly visit');
    await service.scheduleDelete(admin, { beatPlanId: planId, scheduleId: Number(added.schedule.id) });
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules.length, 2);
    await service.pause(admin, { beatPlanId: planId });
    await service.resume(admin, { beatPlanId: planId, effectiveDate });
    await service.update(admin, { beatPlanId: planId, name: 'Renamed' });
    assert.equal((await service.detail(employee, { beatPlanId: planId })).beatPlan.name, 'Renamed');

    const secondPlan = (await service.create(admin, {
      name: 'Second route', assignedUserId: 2,
      schedules: [schedule(13), { ...schedule(10), remarks: null }, { ...schedule(11), remarks: '  ' }],
    })).beatPlan;
    assert.deepEqual(secondPlan.schedules.map((item) => item.remarks), [null, null, null]);
    const secondPlanId = Number(secondPlan.id);
    const firstPage = await service.list(admin, { page: 1, limit: 1 });
    const secondPage = await service.list(admin, { page: 2, limit: 1 });
    assert.equal(Number(firstPage.beatPlans[0].id), secondPlanId);
    assert.equal(firstPage.beatPlans[0].scheduleCount, 3);
    assert.equal(secondPage.beatPlans[0].scheduleCount, 2);
    assert.equal(firstPage.pagination.total, 2);
    assert.equal(Object.hasOwn((await service.list(employee, {})).beatPlans[0], 'scheduleCount'), false);
    const otherScheduleId = Number(secondPlan.schedules[0].id);
    const past = moment.tz('Asia/Kolkata').subtract(2, 'days').startOf('day').unix();
    const future = moment.tz('Asia/Kolkata').add(3, 'days').startOf('day').unix();
    const now = Math.floor(Date.now() / 1000);
    const [inserted] = await fixture.query(`INSERT INTO wd_beat_plan_occurrences
      (hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome, createdAt) VALUES (7, ?, ?, ?, 'GENERATED', ?)`,
    { replacements: [secondPlanId, otherScheduleId, past, now] });
    await fixture.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, status, createdByUserId, createdAt, beatPlanId, beatPlanOccurrenceId)
      VALUES (900, 7, 13, 2, ?, 'SCHEDULED', NULL, ?, ?, ?), (901, 7, 13, 2, ?, 'SCHEDULED', 1, ?, NULL, NULL)`,
    { replacements: [future, now, secondPlanId, inserted, future, now] });
    const removal = await service.customersRemove(admin, {
      beatPlanId: secondPlanId, scheduleId: otherScheduleId, customerIds: [13],
    });
    assert.ok(removal.affectedVisitCount > 0);
    await service.cancel(admin, { beatPlanId: secondPlanId });
    const [visits] = await fixture.query('SELECT id, status, beatPlanId FROM wd_customer_visit_plans WHERE id IN (900, 901) ORDER BY id');
    assert.deepEqual(visits.map((visit) => visit.status), ['CANCELLED', 'SCHEDULED']);
    assert.equal(visits[1].beatPlanId, null);

    const weekly = (dayOfWeek, overrides = {}) => ({
      recurrenceType: 'WEEKLY', dayOfWeek, startDate, customerIds: [13], ...overrides,
    });
    const multiDay = (await service.create(admin, {
      name: 'Multiple weekdays', assignedUserId: 2, schedules: [weekly(1), weekly(3), weekly(5)],
    })).beatPlan;
    const multiId = Number(multiDay.id);
    const mondayId = Number(multiDay.schedules[0].id);
    const wednesdayId = Number(multiDay.schedules[1].id);
    const [generated] = await fixture.query(`SELECT o.occurrenceDate FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE p.beatPlanId = ? AND p.customerId = 13`, { replacements: [multiId] });
    assert.ok(generated.length > 3);
    assert.equal(new Set(generated.map((row) => String(row.occurrenceDate))).size, generated.length);
    await assert.rejects(service.scheduleAdd(admin, { beatPlanId: multiId, schedule: weekly(1) }), /overlapping visit dates/);
    await assert.rejects(service.scheduleAdd(admin, {
      beatPlanId: multiId, schedule: { ...schedule(13), intervalDays: 1 },
    }), /overlapping visit dates/);
    await assert.rejects(service.scheduleUpdate(admin, {
      beatPlanId: multiId, scheduleId: wednesdayId, effectiveDate, dayOfWeek: 1,
    }), /overlapping visit dates/);
    assert.equal((await service.detail(admin, { beatPlanId: multiId })).beatPlan.schedules[1].revisions.length, 1);
    await assert.rejects(service.customersAdd(admin, {
      beatPlanId: multiId, scheduleId: mondayId, customerIds: [13, 13],
    }), /customerIds must be unique/);
    await assert.rejects(service.customersAdd(admin, {
      beatPlanId: multiId, scheduleId: mondayId, customerIds: [13],
    }), /already in this schedule/);
    await service.customersAdd(admin, { beatPlanId: multiId, scheduleId: mondayId, customerIds: [10] });
    await service.customersAdd(admin, { beatPlanId: multiId, scheduleId: wednesdayId, customerIds: [10] });
    assert.equal((await service.customersList(admin, { beatPlanId: multiId, scheduleId: wednesdayId })).customers.length, 2);
    const sameDay = await service.scheduleAdd(admin, { beatPlanId: multiId, schedule: weekly(1, { customerIds: [11] }) });
    await assert.rejects(service.customersAdd(admin, {
      beatPlanId: multiId, scheduleId: Number(sameDay.schedule.id), customerIds: [13],
    }), /overlapping visit dates/);
    await service.pause(admin, { beatPlanId: multiId });
    const duplicate = await service.scheduleAdd(admin, { beatPlanId: multiId, schedule: weekly(1) });
    await assert.rejects(service.resume(admin, { beatPlanId: multiId, effectiveDate }), /overlapping visit dates/);
    await service.scheduleDelete(admin, { beatPlanId: multiId, scheduleId: Number(duplicate.schedule.id) });
    await service.resume(admin, { beatPlanId: multiId, effectiveDate });

    const nextDay = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').add(1, 'day').format('YYYY-MM-DD');
    const intervals = (await service.create(admin, {
      name: 'Offset intervals', assignedUserId: 2,
      schedules: [{ ...schedule(15), intervalDays: 7 }, { ...schedule(15), startDate: nextDay, intervalDays: 7 }],
    })).beatPlan;
    const intervalsId = Number(intervals.id);
    await assert.rejects(service.scheduleAdd(admin, {
      beatPlanId: intervalsId, schedule: { ...schedule(15), intervalDays: 14 },
    }), /overlapping visit dates/);
    await assert.rejects(service.scheduleUpdate(admin, {
      beatPlanId: intervalsId, scheduleId: Number(intervals.schedules[1].id), effectiveDate, intervalDays: 1,
    }), /overlapping visit dates/);
    const endBeforeNext = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').add(3, 'days').format('YYYY-MM-DD');
    const startsLater = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').add(4, 'days').format('YYYY-MM-DD');
    await service.create(admin, {
      name: 'Non-overlapping dates', assignedUserId: 2,
      schedules: [weekly(1, { endDate: endBeforeNext }), weekly(1, { startDate: startsLater })],
    });

    await fixture.query(`INSERT INTO wd_areas (id, hostId, name, createdByUserId, isEnabled, isDeleted, createdAt) VALUES
      (1, 7, 'A', 1, 1, 0, 1), (2, 7, 'B', 1, 1, 0, 1), (3, 7, 'Disabled', 1, 0, 0, 1),
      (4, 7, 'Deleted', 1, 1, 1, 1), (5, 8, 'Other tenant', 4, 1, 0, 1)`);
    const areaRequest = {
      name: 'Area route', assignedUserId: 2, selectionType: 'AREA',
      schedules: [{ recurrenceType: 'INTERVAL', intervalDays: 7, startDate, areaIds: [1, 2] }],
    };
    for (const invalid of [[3], [4], [5], [999]]) {
      await assert.rejects(service.create(admin, {
        ...areaRequest, schedules: [{ ...areaRequest.schedules[0], areaIds: invalid }],
      }), /not found or are disabled/);
    }
    await assert.rejects(service.create(admin, {
      ...areaRequest, schedules: [{ ...areaRequest.schedules[0], areaIds: [1, 1] }],
    }), /must be unique/);
    await assert.rejects(service.create(admin, {
      ...areaRequest, schedules: [{ ...areaRequest.schedules[0], customerIds: [10] }],
    }), /cannot contain customers/);
    const [beforeAreaFailure] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plans');
    await fixture.query(`CREATE TRIGGER test_beat_area_failure BEFORE INSERT ON wd_beat_plan_areas FOR EACH ROW
      BEGIN IF NEW.areaId = 2 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected area failure'; END IF; END`);
    try {
      await assert.rejects(service.create(admin, areaRequest), /injected area failure/);
    } finally {
      await fixture.query('DROP TRIGGER test_beat_area_failure');
    }
    const [afterAreaFailure] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plans');
    const [failedMappings] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_areas');
    assert.equal(Number(afterAreaFailure[0].count), Number(beforeAreaFailure[0].count));
    assert.equal(Number(failedMappings[0].count), 0);

    const areaPlan = (await service.create(admin, areaRequest)).beatPlan;
    const areaPlanId = Number(areaPlan.id);
    const areaScheduleId = Number(areaPlan.schedules[0].id);
    await assert.rejects(service.areasAdd(otherTenant, {
      beatPlanId: areaPlanId, scheduleId: areaScheduleId, areaIds: [5],
    }), /Beat Plan not found/);
    await service.areasRemove(admin, { beatPlanId: areaPlanId, scheduleId: areaScheduleId, areaIds: [1] });
    await service.areasAdd(admin, { beatPlanId: areaPlanId, scheduleId: areaScheduleId, areaIds: [1] });
    await assert.rejects(service.areasAdd(admin, {
      beatPlanId: areaPlanId, scheduleId: areaScheduleId, areaIds: [1],
    }), /already in this schedule/);
    await assert.rejects(service.scheduleAdd(admin, {
      beatPlanId: areaPlanId, schedule: { ...areaRequest.schedules[0], areaIds: [1] },
    }), /overlapping coverage dates/);
    const secondAreaSchedule = await service.scheduleAdd(admin, {
      beatPlanId: areaPlanId,
      schedule: { ...areaRequest.schedules[0], startDate: nextDay, areaIds: [1] },
    });
    const secondAreaScheduleId = Number(secondAreaSchedule.schedule.id);
    assert.equal((await service.areasList(admin, {
      beatPlanId: areaPlanId, scheduleId: areaScheduleId,
    })).areas.length, 2);
    await assert.rejects(service.scheduleUpdate(admin, {
      beatPlanId: areaPlanId, scheduleId: secondAreaScheduleId, effectiveDate, intervalDays: 1,
    }), /overlapping coverage dates/);
    const areaDetails = (await service.detail(admin, { beatPlanId: areaPlanId })).beatPlan;
    assert.deepEqual(areaDetails.areas.map((area) => Number(area.id)).sort(), [1, 2]);
    assert.deepEqual(areaDetails.schedules[0].areas.map((area) => Number(area.id)).sort(), [1, 2]);
    assert.deepEqual(areaDetails.schedules[1].areas.map((area) => Number(area.id)), [1]);
    assert.deepEqual(areaDetails.customers, []);
    assert.deepEqual((await service.detail(employee, { beatPlanId: areaPlanId })).beatPlan.schedules[1].areas
      .map((area) => Number(area.id)), [1]);
    assert.deepEqual((await service.list(employee, { filters: { search: 'Area route' } })).beatPlans[0].customers, []);
    await service.scheduleUpdate(admin, { beatPlanId: areaPlanId, scheduleId: areaScheduleId, effectiveDate, intervalDays: 14 });
    const updatedAreaStartDate = moment.tz(startDate, 'YYYY-MM-DD', 'Asia/Kolkata').add(2, 'days').format('YYYY-MM-DD');
    await service.update(admin, {
      beatPlanId: areaPlanId,
      schedules: [
        { id: areaScheduleId, recurrenceType: 'INTERVAL', intervalDays: 14,
          startDate: updatedAreaStartDate, areaIds: [1, 2] },
        { id: secondAreaScheduleId, recurrenceType: 'INTERVAL', intervalDays: 7,
          startDate: nextDay, areaIds: [1] },
      ],
    });
    const [updatedAreaRows] = await fixture.query(
      'SELECT startDate FROM wd_beat_plan_schedules WHERE id = ?', { replacements: [areaScheduleId] }
    );
    assert.equal(Number(updatedAreaRows[0].startDate),
      moment.tz(updatedAreaStartDate, 'YYYY-MM-DD', 'Asia/Kolkata').unix());
    await service.scheduleEnabled(admin, { beatPlanId: areaPlanId, scheduleId: areaScheduleId, isEnabled: false });
    await service.scheduleEnabled(admin, { beatPlanId: areaPlanId, scheduleId: areaScheduleId, isEnabled: true });
    await service.pause(admin, { beatPlanId: areaPlanId });
    await service.resume(admin, { beatPlanId: areaPlanId, effectiveDate });
    await generation.generatePlan(7, areaPlanId);
    await generation.generateAll();
    await service.cancel(admin, { beatPlanId: areaPlanId });
    for (const table of ['wd_beat_plan_customers', 'wd_beat_plan_occurrences', 'wd_customer_visit_plans']) {
      const [rows] = await fixture.query(`SELECT COUNT(*) AS count FROM \`${table}\` WHERE beatPlanId = ?`,
        { replacements: [areaPlanId] });
      assert.equal(Number(rows[0].count), 0, table);
    }
    assert.equal((await service.detail(admin, { beatPlanId: areaPlanId })).beatPlan.areas.length, 2);
  } finally {
    if (applicationDb) await applicationDb.close();
    if (fixture) await fixture.close();
    try {
      if (created) await connection.query(`DROP DATABASE \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

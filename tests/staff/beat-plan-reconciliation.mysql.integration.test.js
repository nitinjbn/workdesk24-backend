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

test('management reconciles generated visits atomically while preserving protected visits', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const database = `wd_beat_reconcile_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let fixture;
  let applicationDb;
  let created = false;
  const originalNow = Date.now;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    fixture = new Sequelize.Sequelize(database, 'root', '', options);
    await fixture.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, name VARCHAR(100), isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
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
    await creatorMigration.up(qi);
    await visitCreatorMigration.up(qi);
    await areaCreatorMigration.up(qi);
    await fixture.query('INSERT INTO wd_hosts VALUES (7), (8)');
    await fixture.query('INSERT INTO wd_users (id, hostId) VALUES (1, 7), (2, 7), (3, 7), (4, 8)');
    await fixture.query(`INSERT INTO wd_customers (id, hostId, customerName) VALUES
      (10, 7, 'A'), (11, 7, 'B'), (12, 7, 'C'), (13, 7, 'D'), (14, 8, 'Other'), (15, 7, 'E')`);
    await fixture.query('INSERT INTO wd_customer_user_assignments (hostId, customerId, userId, createdAt) VALUES (7, 10, 1, 1)');
    const today = moment.tz('America/New_York').startOf('day');
    Date.now = () => today.clone().hour(9).valueOf();
    const day = (offset) => today.clone().add(offset, 'days').startOf('day').unix();
    const date = (offset) => today.clone().add(offset, 'days').format('YYYY-MM-DD');
    const now = Math.floor(Date.now() / 1000);
    process.env.NODE_ENV = 'test';
    process.env.DB_USER = 'root';
    process.env.DB_PASSWORD = '';
    process.env.DB_NAME_TEST = database;
    process.env.DB_HOST = 'localhost';
    const models = require('../../src/models');
    applicationDb = models.sequelize;
    applicationDb.connectionManager.config.dialectOptions = { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET };
    const generationRepo = require('../../src/modules/staff/repositories/beat-plan-generation.repository').default;
    const managementRepo = require('../../src/modules/staff/repositories/beat-plan.repository').default;
    const customerService = require('../../src/modules/master/services/customer.service').default;
    const { BeatPlanGenerationService } = require('../../src/modules/staff/services/beat-plan-generation.service');
    const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
    const notifications = [];
    let failAssignment = false;
    const generation = new BeatPlanGenerationService(generationRepo, {
      async assignUserIfCustomerRestricted(hostId, customerId, userId, transaction) {
        await customerService.assignUserIfCustomerRestricted(hostId, customerId, userId, transaction);
        if (failAssignment && customerId === 12) throw new Error('injected assignment failure');
      },
    }, {
      async notifyVisitScheduled(visit, actorId) { notifications.push({ event: 'scheduled', visit, actorId }); },
      async notifyVisitRescheduled(visit, actorId) { notifications.push({ event: 'rescheduled', visit, actorId }); },
    }, async () => ({ dateFormat: 'YYYY-MM-DD', timeZone: 'UTC' }));
    const service = new BeatPlanService(managementRepo, async () => ({ timeZone: 'America/New_York' }), generation);
    const admin = { id: 1, hostId: 7, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
    const { beatPlan } = await service.create(admin, {
      name: 'Route', assignedUserId: 2, schedules: [{
        recurrenceType: 'INTERVAL', intervalDays: 7, startDate: date(-7),
        scheduledTime: '10:30', remarks: 'Original instructions', customerIds: [10, 11],
      }],
    });
    const planId = Number(beatPlan.id);
    const scheduleId = Number(beatPlan.schedules[0].id);
    await generation.generatePlan(7, planId);
    const [initial] = await fixture.query('SELECT id, customerId, scheduledDate FROM wd_customer_visit_plans ORDER BY id');
    assert.equal(initial.length, 10);
    assert.equal(notifications.length, 10);
    const find = (customerId, offset) => Number(initial.find((row) =>
      Number(row.customerId) === customerId && Number(row.scheduledDate) === day(offset)).id);
    const rescheduledId = find(10, 7);
    const completedId = find(10, 14);
    const inProgressId = find(10, 21);
    await fixture.query("UPDATE wd_customer_visit_plans SET remarks = 'Employee edited' WHERE id = ?", { replacements: [rescheduledId] });
    const [historyBefore] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plan_history');
    const [revisionsBefore] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_schedule_revisions WHERE scheduleId = ?', { replacements: [scheduleId] });
    const remarksOnly = await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId, remarks: '  Updated instructions  ' });
    assert.equal(remarksOnly.schedule.remarks, 'Updated instructions');
    assert.equal(remarksOnly.revision, null);
    assert.equal(remarksOnly.affectedVisitCount, 0);
    const [historyAfter] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plan_history');
    assert.equal(Number(historyAfter[0].count), Number(historyBefore[0].count));
    const [revisionsAfter] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_schedule_revisions WHERE scheduleId = ?', { replacements: [scheduleId] });
    assert.equal(Number(revisionsAfter[0].count), Number(revisionsBefore[0].count));
    const [unchangedRemarks] = await fixture.query('SELECT id, remarks FROM wd_customer_visit_plans');
    assert.ok(unchangedRemarks.every((visit) =>
      visit.remarks === (Number(visit.id) === rescheduledId ? 'Employee edited' : 'Original instructions')));
    await assert.rejects(service.scheduleUpdate(admin, {
      beatPlanId: planId, scheduleId, effectiveDate: date(0), intervalDays: 0, remarks: 'Must roll back',
    }), /INTERVAL requires/);
    assert.equal((await service.detail(admin, { beatPlanId: planId })).beatPlan.schedules[0].remarks, 'Updated instructions');
    const omitted = await service.scheduleUpdate(admin, { beatPlanId: planId, scheduleId, effectiveDate: date(0), scheduledTime: '10:30' });
    assert.equal(omitted.schedule.remarks, 'Updated instructions');
    await fixture.query('UPDATE wd_customer_visit_plans SET scheduledDate = ? WHERE id = ?', { replacements: [day(9), rescheduledId] });
    await fixture.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, actorType, performedBy, eventAt, createdAt, isDeleted, deletedAt)
      VALUES (7, ?, 10, 'VISIT_RESCHEDULED', 'USER', 1, ?, ?, 1, ?)`,
    { replacements: [rescheduledId, now, now, now] });
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'COMPLETED' WHERE id = ?", { replacements: [completedId] });
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'IN_PROGRESS' WHERE id = ?", { replacements: [inProgressId] });
    await fixture.query(`INSERT INTO wd_customer_visit_plans
      (id, hostId, customerId, assignedUserId, scheduledDate, scheduledTime, remarks, status, createdByUserId, createdAt)
      VALUES (9000, 7, 10, 2, ?, '10:30', 'Manual notes', 'SCHEDULED', 1, ?)`, { replacements: [day(7), now] });

    failAssignment = true;
    await assert.rejects(service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [12] }), /injected assignment failure/);
    const [rollback] = await fixture.query('SELECT COUNT(*) AS count FROM wd_beat_plan_customers WHERE customerId = 12 AND isDeleted = 0');
    assert.equal(Number(rollback[0].count), 0);
    assert.equal(notifications.length, 10);
    failAssignment = false;
    await service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [12] });
    const [added] = await fixture.query('SELECT id, remarks FROM wd_customer_visit_plans WHERE customerId = 12');
    assert.equal(added.length, 5);
    assert.ok(added.every((visit) => visit.remarks === 'Updated instructions'));
    assert.equal(notifications.length, 15);
    assert.ok(notifications.every((item) => item.actorId === null));
    await generation.generatePlan(7, planId);
    assert.equal(notifications.length, 15);

    const updated = await service.scheduleUpdate(admin, {
      beatPlanId: planId, scheduleId, effectiveDate: date(7), intervalDays: 14, scheduledTime: '11:30',
    });
    assert.ok(updated.affectedVisitCount > 0);
    const [protectedRows] = await fixture.query(
      'SELECT id, status, scheduledDate, scheduledTime FROM wd_customer_visit_plans WHERE id IN (?, ?, ?) ORDER BY id',
      { replacements: [rescheduledId, completedId, inProgressId] }
    );
    const byId = new Map(protectedRows.map((row) => [Number(row.id), row]));
    assert.equal(Number(byId.get(rescheduledId).scheduledDate), day(9));
    assert.equal(byId.get(rescheduledId).scheduledTime, '10:30');
    assert.equal(byId.get(completedId).status, 'COMPLETED');
    assert.equal(byId.get(inProgressId).status, 'IN_PROGRESS');
    const [obsolete] = await fixture.query(`SELECT p.status, p.rescheduleRevision FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE p.customerId = 11 AND o.occurrenceDate = ?`, { replacements: [day(14)] });
    assert.equal(obsolete[0].status, 'CANCELLED');
    assert.equal(Number(obsolete[0].rescheduleRevision), 1);
    assert.ok(notifications.some((item) => item.event === 'rescheduled'));
    await service.scheduleUpdate(admin, {
      beatPlanId: planId, scheduleId, effectiveDate: date(10), intervalDays: 3, remarks: 'Combined update',
    });
    const [newCycle] = await fixture.query(`SELECT p.status, p.remarks FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE p.customerId = 11 AND o.occurrenceDate = ?`, { replacements: [day(11)] });
    assert.equal(newCycle[0].status, 'SCHEDULED');
    assert.equal(newCycle[0].remarks, 'Combined update');
    const [oldCombination] = await fixture.query(`SELECT p.status FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE p.customerId = 11 AND o.occurrenceDate = ?`, { replacements: [day(14)] });
    assert.equal(oldCombination.length, 1);
    assert.equal(oldCombination[0].status, 'CANCELLED');

    const visitRepo = require('../../src/modules/staff/repositories/visit-plan.repository').default;
    const originalHistoryCreate = visitRepo.historyCreate;
    const beforeFailedReassign = notifications.length;
    visitRepo.historyCreate = async () => { throw new Error('injected history failure'); };
    try {
      await assert.rejects(service.update(admin, { beatPlanId: planId, assignedUserId: 3 }), /injected history failure/);
    } finally {
      visitRepo.historyCreate = originalHistoryCreate;
    }
    const [unchangedPlan] = await fixture.query('SELECT assignedUserId FROM wd_beat_plans WHERE id = ?', { replacements: [planId] });
    assert.equal(Number(unchangedPlan[0].assignedUserId), 2);
    assert.equal(notifications.length, beforeFailedReassign);
    const reassigned = await service.update(admin, { beatPlanId: planId, assignedUserId: 3 });
    assert.ok(reassigned.affectedVisitCount > 0);
    const [assigned] = await fixture.query('SELECT assignedUserId, scheduledDate, scheduledTime, rescheduleRevision FROM wd_customer_visit_plans WHERE id = ?', { replacements: [rescheduledId] });
    assert.equal(Number(assigned[0].assignedUserId), 3);
    assert.equal(Number(assigned[0].scheduledDate), day(9));
    assert.equal(assigned[0].scheduledTime, '10:30');
    const [employeeRemarks] = await fixture.query('SELECT remarks FROM wd_customer_visit_plans WHERE id = ?', { replacements: [rescheduledId] });
    assert.equal(employeeRemarks[0].remarks, 'Employee edited');
    assert.equal(Number(assigned[0].rescheduleRevision), 1);
    const [assignments] = await fixture.query('SELECT userId FROM wd_customer_user_assignments WHERE customerId = 10 ORDER BY userId');
    assert.deepEqual(assignments.map((row) => Number(row.userId)), [1, 2, 3]);
    await Promise.all([
      generation.generatePlan(7, planId),
      service.update(admin, { beatPlanId: planId, assignedUserId: 2 }),
    ]);
    const [concurrent] = await fixture.query(`SELECT COUNT(*) AS count FROM wd_customer_visit_plans
      WHERE beatPlanId = ? AND status = 'SCHEDULED' AND isDeleted = 0 AND assignedUserId != 2`,
    { replacements: [planId] });
    assert.equal(Number(concurrent[0].count), 0);
    const removed = await service.customersRemove(admin, { beatPlanId: planId, scheduleId, customerIds: [10] });
    assert.ok(removed.affectedVisitCount > 0);
    const [removedVisit] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = ?', { replacements: [rescheduledId] });
    assert.equal(removedVisit[0].status, 'CANCELLED');
    await service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [10] });
    const [stillCancelled] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = ?', { replacements: [rescheduledId] });
    assert.equal(stillCancelled[0].status, 'CANCELLED');
    Date.now = () => today.clone().add(3, 'days').hour(9).valueOf();
    await generation.generatePlan(7, planId);
    const [later] = await fixture.query(`SELECT p.status FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE p.customerId = 10 AND o.occurrenceDate = ?`, { replacements: [day(32)] });
    assert.equal(later[0].status, 'SCHEDULED');
    Date.now = () => today.clone().hour(9).valueOf();

    const extra = await service.scheduleAdd(admin, { beatPlanId: planId, schedule: {
      recurrenceType: 'INTERVAL', intervalDays: 7, startDate: date(0), scheduledTime: '10:30', customerIds: [13],
    } });
    const extraId = Number(extra.schedule.id);
    await generation.generatePlan(7, planId);
    const [extraVisits] = await fixture.query(`SELECT p.id, o.occurrenceDate FROM wd_customer_visit_plans p
      JOIN wd_beat_plan_occurrences o ON o.id = p.beatPlanOccurrenceId
      WHERE o.scheduleId = ? ORDER BY o.occurrenceDate`, { replacements: [extraId] });
    assert.equal(extraVisits.length, 5);
    const extraRescheduled = Number(extraVisits[1].id);
    const extraCompleted = Number(extraVisits[2].id);
    await fixture.query('UPDATE wd_customer_visit_plans SET scheduledDate = ? WHERE id = ?',
      { replacements: [day(9), extraRescheduled] });
    await fixture.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, actorType, performedBy, eventAt, createdAt, isDeleted, deletedAt)
      VALUES (7, ?, 13, 'VISIT_RESCHEDULED', 'USER', 1, ?, ?, 1, ?)`,
    { replacements: [extraRescheduled, now, now, now] });
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'COMPLETED' WHERE id = ?", { replacements: [extraCompleted] });
    const concurrentVisit = Number(extraVisits[3].id);
    const tx = await applicationDb.transaction();
    try {
      const lockedVisit = await models.VisitPlan.findOne({
        where: { id: concurrentVisit, hostId: 7 }, transaction: tx, lock: tx.LOCK.UPDATE,
      });
      await lockedVisit.update({ scheduledDate: day(23) }, { transaction: tx });
      await models.VisitPlanHistory.create({
        hostId: 7, visitId: concurrentVisit, customerId: 13, eventType: 'VISIT_RESCHEDULED',
        actorType: 'USER', performedBy: 1, eventAt: now, createdAt: now, isDeleted: 1,
      }, { transaction: tx });
      let completed = false;
      const pending = service.scheduleUpdate(admin, {
        beatPlanId: planId, scheduleId: extraId, effectiveDate: date(0), scheduledTime: '12:00',
      }).then((result) => { completed = true; return result; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(completed, false);
      await tx.commit();
      await pending;
    } finally {
      if (!tx.finished) await tx.rollback();
    }
    const [concurrentProtected] = await fixture.query('SELECT scheduledDate, scheduledTime FROM wd_customer_visit_plans WHERE id = ?', { replacements: [concurrentVisit] });
    assert.equal(Number(concurrentProtected[0].scheduledDate), day(23));
    assert.equal(concurrentProtected[0].scheduledTime, '10:30');
    const disabled = await service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: extraId, isEnabled: false });
    assert.ok(disabled.affectedVisitCount > 0);
    await service.scheduleEnabled(admin, { beatPlanId: planId, scheduleId: extraId, isEnabled: true });
    await service.scheduleDelete(admin, { beatPlanId: planId, scheduleId: extraId });
    const [extraAfter] = await fixture.query('SELECT id, status FROM wd_customer_visit_plans WHERE id IN (?, ?, ?) ORDER BY id',
      { replacements: [extraVisits[0].id, extraRescheduled, extraCompleted] });
    assert.deepEqual(extraAfter.map((row) => row.status), ['CANCELLED', 'SCHEDULED', 'COMPLETED']);

    const beforePause = notifications.length;
    await service.pause(admin, { beatPlanId: planId });
    await service.customersAdd(admin, { beatPlanId: planId, scheduleId, customerIds: [15] });
    await generation.generatePlan(7, planId);
    assert.equal(notifications.length, beforePause);
    const [duringPause] = await fixture.query('SELECT COUNT(*) AS count FROM wd_customer_visit_plans WHERE customerId = 15');
    assert.equal(Number(duringPause[0].count), 0);
    await service.resume(admin, { beatPlanId: planId, effectiveDate: date(3) });
    const [resumedVisits] = await fixture.query('SELECT scheduledDate FROM wd_customer_visit_plans WHERE customerId = 15');
    assert.ok(resumedVisits.length > 0 && resumedVisits.every((visit) => Number(visit.scheduledDate) >= day(3)));
    const cancelled = await service.cancel(admin, { beatPlanId: planId, remarks: 'Route closed' });
    assert.ok(cancelled.affectedVisitCount > 0);
    const [manual] = await fixture.query('SELECT status, assignedUserId, remarks FROM wd_customer_visit_plans WHERE id = 9000');
    assert.equal(manual[0].status, 'SCHEDULED');
    assert.equal(Number(manual[0].assignedUserId), 2);
    assert.equal(manual[0].remarks, 'Manual notes');
    const [events] = await fixture.query("SELECT actorType, performedBy FROM wd_customer_visit_plan_history WHERE eventType = 'VISIT_BEAT_RECONCILED'");
    assert.ok(events.length > 0 && events.every((event) => event.actorType === 'SYSTEM' && event.performedBy === null));
  } finally {
    Date.now = originalNow;
    if (applicationDb) await applicationDb.close();
    if (fixture) await fixture.close();
    try {
      if (created) await connection.query(`DROP DATABASE \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

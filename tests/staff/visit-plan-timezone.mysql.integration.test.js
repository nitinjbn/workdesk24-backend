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
const beatCreatorMigration = require('../../src/migrations/20261226150000-rename-beat-plan-creator');
const visitCreatorMigration = require('../../src/migrations/20261226160000-rename-visit-plan-creator');

test('mixed Visit Plan timezones classify, format and match check-ins on MySQL', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async (t) => {
  const database = `wd_visit_tz_${randomUUID().replaceAll('-', '')}`;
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
    await fixture.query(`CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL,
      isDeleted TINYINT NOT NULL DEFAULT 0, name VARCHAR(100), employeeCode VARCHAR(50),
      profileImageUrl VARCHAR(255)) ENGINE=InnoDB`);
    await fixture.query(`CREATE TABLE wd_customers (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL,
      isDeleted TINYINT NOT NULL DEFAULT 0, customerName VARCHAR(255), customerCode VARCHAR(50),
      mobile VARCHAR(50), localId VARCHAR(100)) ENGINE=InnoDB`);
    await fixture.query('CREATE TABLE wd_visits (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL) ENGINE=InnoDB');
    const qi = fixture.getQueryInterface();
    await assert.rejects(visitMigration.up(qi, Sequelize), /Identifier name .* is too long/);
    await hashMigration.up(qi, Sequelize);
    await revisionMigration.up(qi, Sequelize);
    await phase1.up(qi, Sequelize);
    await phase2a.up(qi, Sequelize);
    await fixture.query('INSERT INTO wd_hosts VALUES (7), (8)');
    await fixture.query("INSERT INTO wd_users (id, hostId, name) VALUES (1, 7, 'Employee'), (2, 8, 'Other'), (3, 7, 'Former creator')");
    await fixture.query('UPDATE wd_users SET isDeleted = 1 WHERE id = 3');
    await fixture.query(`INSERT INTO wd_customers (id, hostId, customerName) VALUES
      (10, 7, 'List customer'), (11, 7, 'Ambiguous'), (12, 7, 'Los Angeles'), (13, 7, 'Explicit'),
      (20, 8, 'Other tenant')`);
    await fixture.query('INSERT INTO wd_visits (id, hostId) VALUES (900, 7), (901, 7), (902, 7)');
    const now = moment.utc('2026-03-08T07:30:00Z').unix();
    const clock = t.mock.method(moment, 'now', () => now * 1000);
    const day = (date, zone) => moment.tz(date, 'YYYY-MM-DD', zone).unix();
    for (const [id, zone] of [[100, 'America/New_York'], [200, 'America/Los_Angeles'], [300, 'Asia/Tokyo']]) {
      await fixture.query(`INSERT INTO wd_beat_plans
        (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
        VALUES (?, 7, 'Route', 1, 1, ?, ?)`, { replacements: [id, zone, now] });
    }
    await fixture.query(`INSERT INTO wd_beat_plans
      (id, hostId, name, assignedUserId, createdBy, timeZone, createdAt)
      VALUES (400, 8, 'Other tenant', 2, 2, 'Pacific/Kiritimati', ?)`, { replacements: [now] });
    let occurrenceId = 1000;
    async function addVisit(id, customerId, date, time, zone, beatId = null) {
      let occurrence = null;
      if (beatId !== null) {
        occurrence = occurrenceId++;
        const scheduleId = 10000 + id;
        await fixture.query(`INSERT INTO wd_beat_plan_schedules
          (id, hostId, beatPlanId, recurrenceType, intervalDays, startDate, createdAt)
          VALUES (?, 7, ?, 'INTERVAL', 1, ?, ?)`,
        { replacements: [scheduleId, beatId, day('2026-03-01', zone), now] });
        await fixture.query(`INSERT INTO wd_beat_plan_occurrences
          (id, hostId, beatPlanId, scheduleId, occurrenceDate, createdAt)
          VALUES (?, 7, ?, ?, ?, ?)`,
        { replacements: [occurrence, beatId, scheduleId, day(date, zone), now] });
      }
      await fixture.query(`INSERT INTO wd_customer_visit_plans
        (id, hostId, customerId, assignedUserId, scheduledDate, scheduledTime, status,
        createdBy, beatPlanId, beatPlanOccurrenceId, createdAt)
        VALUES (?, 7, ?, 1, ?, ?, 'SCHEDULED', ?, ?, ?, ?)`,
      { replacements: [id, customerId, day(date, zone), time, beatId === null ? 1 : null, beatId, occurrence, now] });
    }
    await addVisit(1, 10, '2026-03-08', '08:00', 'UTC');
    await addVisit(2, 10, '2026-03-08', '07:00', 'UTC');
    await addVisit(3, 10, '2026-03-09', null, 'UTC');
    await addVisit(4, 10, '2026-03-08', '03:45', 'America/New_York', 100);
    await addVisit(5, 10, '2026-03-08', '03:00', 'America/New_York', 100);
    await addVisit(6, 10, '2026-03-07', '23:45', 'America/Los_Angeles', 200);
    await addVisit(7, 10, '2026-03-08', null, 'America/Los_Angeles', 200);
    await addVisit(8, 10, '2026-03-08', '17:00', 'Asia/Tokyo', 300);
    await addVisit(9, 10, '2026-03-08', '16:00', 'Asia/Tokyo', 300);
    await addVisit(10, 11, '2026-03-08', null, 'UTC');
    await addVisit(11, 11, '2026-03-07', null, 'America/Los_Angeles', 200);
    await addVisit(12, 12, '2026-03-07', null, 'America/Los_Angeles', 200);
    await addVisit(13, 13, '2026-03-07', null, 'America/Los_Angeles', 200);
    await fixture.query(`INSERT INTO wd_customer_visit_plan_history
      (hostId, visitId, customerId, eventType, newScheduledDate, actorType, performedBy, eventAt, createdAt)
      VALUES (7, 6, 10, 'VISIT_SCHEDULED', ?, 'SYSTEM', NULL, ?, ?)`,
    { replacements: [day('2026-03-07', 'America/Los_Angeles'), now, now] });
    await beatCreatorMigration.up(qi);
    await visitCreatorMigration.up(qi);
    await visitCreatorMigration.up(qi);
    const visitColumns = await qi.describeTable('wd_customer_visit_plans');
    assert.ok(visitColumns.createdByUserId);
    assert.equal(visitColumns.createdBy, undefined);
    const [legacyVisits] = await fixture.query('SELECT id, createdByUserId FROM wd_customer_visit_plans WHERE id IN (1, 4) ORDER BY id');
    assert.equal(Number(legacyVisits[0].createdByUserId), 1);
    assert.equal(legacyVisits[1].createdByUserId, null);
    await assert.rejects(fixture.query('UPDATE wd_customer_visit_plans SET createdByUserId = NULL WHERE id = 1'), /Invalid Visit Plan creator/);
    await assert.rejects(fixture.query('UPDATE wd_customer_visit_plans SET createdByUserId = 999 WHERE id = 1'));

    process.env.NODE_ENV = 'test';
    process.env.DB_USER = 'root';
    process.env.DB_PASSWORD = '';
    process.env.DB_NAME_TEST = database;
    process.env.DB_HOST = 'localhost';
    const models = require('../../src/models');
    applicationDb = models.sequelize;
    applicationDb.connectionManager.config.dialectOptions = { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET };
    const service = require('../../src/modules/staff/services/visit-plan.service').default;
    const repo = require('../../src/modules/staff/repositories/visit-plan.repository').default;
    const { cache } = require('../../src/shared/cache');
    t.mock.method(models.HostSettings, 'findAll', async () => [
      { settingName: 'timezone', settingValue: 'UTC' },
      { settingName: 'dateFormat', settingValue: 'YYYY-MM-DD' },
    ]);
    t.mock.method(cache, 'getOrSetWithLock', async (_key, factory) => factory());
    t.mock.method(service, 'ensureCustomerAccessible', async () => {});
    t.mock.method(repo, 'resolveCustomer', async (_host, id) => ({
      id, toJSON: () => ({ id }),
    }));
    const user = { id: 1, hostId: 7, isAdminUser: 1, apiScope: 'admin' };
    assert.ok(!(await repo.beatTimeZones(7)).some((zone) => zone.timeZone === 'Pacific/Kiritimati'));
    const list = async (label) => service.plans(user, { filters: { customerId: 10, label }, limit: 100 });
    const ids = (result) => result.visits.map((visit) => Number(visit.id)).sort((a, b) => a - b);
    const todayPlans = await list('TODAY');
    assert.deepEqual(ids(todayPlans), [1, 2, 4, 5, 6, 8, 9]);
    assert.equal(todayPlans.visits.find((visit) => Number(visit.id) === 2).label, 'OVERDUE');
    assert.equal(todayPlans.visits.find((visit) => Number(visit.id) === 1).createdBy, 'Employee');
    assert.equal(todayPlans.visits.find((visit) => Number(visit.id) === 4).createdBy, 'Beat Plan: Route');
    assert.ok(todayPlans.visits.every((visit) => !Object.hasOwn(visit, 'creator')));
    assert.deepEqual(ids(await list('OVERDUE')), [2, 5, 9]);
    assert.deepEqual(ids(await list('UPCOMING')), [3, 7]);
    const all = await service.plans(user, { filters: { customerId: 10 }, limit: 100 });
    const losAngeles = all.visits.find((visit) => Number(visit.id) === 6);
    assert.equal(all.hostTimeZone, 'UTC');
    assert.equal(losAngeles.timeZone, 'America/Los_Angeles');
    assert.equal(losAngeles.scheduledDateFormatted, '2026-03-07');
    assert.equal(all.visits.find((visit) => Number(visit.id) === 1).timeZone, undefined);
    const ranged = await service.plans(user, { filters: { customerId: 10, fromDate: '2026-03-08', tillDate: '2026-03-08' }, limit: 100 });
    assert.deepEqual(ids(ranged), [1, 2, 4, 5, 7, 8, 9]);
    const paged = await service.list(user, { limit: 1, page: 2, filters: { search: 'List customer' } }, 'today');
    assert.equal(paged.pagination.total, 4);
    assert.equal(paged.visits.length, 1);
    assert.deepEqual(ids(await service.list(user, { limit: 100, filters: { search: 'List customer' } }, 'today')), [1, 4, 6, 8]);
    assert.deepEqual(ids(await service.list(user, { limit: 100, filters: { search: 'List customer' } }, 'upcoming')), [3, 7]);
    assert.equal((await service.overdue(user, { filters: { search: 'List customer' } })).pagination.total, 3);
    for (const [result, visitId] of [
      [await service.list(user, { limit: 100 }, 'today'), 1],
      [await service.list(user, { limit: 100 }, 'upcoming'), 3],
      [await service.overdue(user, { limit: 100 }), 2],
    ]) {
      assert.equal(result.visits.find((visit) => Number(visit.id) === visitId).createdBy, 'Employee');
    }
    for (const [result, visitId] of [
      [await service.list(user, { limit: 100 }, 'today'), 4],
      [await service.list(user, { limit: 100 }, 'upcoming'), 7],
      [await service.overdue(user, { limit: 100 }), 5],
    ]) {
      assert.equal(result.visits.find((visit) => Number(visit.id) === visitId).createdBy, 'Beat Plan: Route');
    }
    const appVisits = await service.list({ ...user, apiScope: 'app' }, { limit: 100 }, 'today');
    assert.equal(Number(appVisits.visits.find((visit) => Number(visit.id) === 1).createdBy), 1);
    assert.ok(appVisits.visits.every((visit) => !Object.hasOwn(visit, 'creator')));
    const dashboard = await service.dashboard(user, {
      hostId: 7, filters: { customerId: 10, startDate: '2026-03-08', endDate: '2026-03-08' },
    });
    assert.equal(dashboard.todayPerformance.planned, 7);
    assert.equal(todayPlans.pagination.total, dashboard.todayPerformance.planned);
    assert.equal(dashboard.overallStats.overdue, 3);
    assert.equal(dashboard.overallStats.upcoming, 1);
    await addVisit(101, 10, '2026-03-08', '07:00', 'UTC');
    await addVisit(102, 10, '2026-03-08', '07:00', 'UTC');
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'COMPLETED' WHERE id = 101");
    await fixture.query("UPDATE wd_customer_visit_plans SET status = 'CANCELLED' WHERE id = 102");
    await fixture.query('UPDATE wd_customer_visit_plans SET createdByUserId = 3 WHERE id = 101');
    await fixture.query('UPDATE wd_customer_visit_plans SET createdByUserId = 2 WHERE id = 102');
    assert.deepEqual(ids(await list('TODAY')), [1, 2, 4, 5, 6, 8, 9, 101, 102]);
    const creators = await list('TODAY');
    assert.equal(creators.visits.find((visit) => Number(visit.id) === 101).createdBy, 'Former creator');
    assert.equal(creators.visits.find((visit) => Number(visit.id) === 102).createdBy, null);
    assert.deepEqual(ids(await list('OVERDUE')), [2, 5, 9]);
    const filtered = await service.plans(user, { filters: { customerId: 10, label: 'TODAY', status: 'COMPLETED' }, limit: 100 });
    assert.deepEqual(ids(filtered), [101]);
    const detail = await service.details(user, { visitId: 6 });
    assert.equal(detail.visit.timeZone, 'America/Los_Angeles');
    assert.equal(detail.visit.scheduledDateFormatted, '2026-03-07');
    assert.equal(detail.history[0].newScheduledDate, '2026-03-07');
    const history = await service.customerHistory(user, { customerId: 10, limit: 100 });
    assert.equal(history.visits.find((visit) => Number(visit.id) === 6).scheduledDate, '2026-03-07');
    assert.equal(history.visits.find((visit) => Number(visit.id) === 6).history[0].newScheduledDate, '2026-03-07');

    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 900, customerId: 11, userId: 1, checkInTime: now,
    }, 1, tx));
    const [ambiguous] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id IN (10, 11)');
    assert.ok(ambiguous.every((visit) => visit.status === 'SCHEDULED'));
    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 901, customerId: 12, userId: 1, checkInTime: now,
    }, 1, tx));
    const [linked] = await fixture.query('SELECT status, checkInVisitId FROM wd_customer_visit_plans WHERE id = 12');
    assert.equal(linked[0].status, 'IN_PROGRESS');
    assert.equal(Number(linked[0].checkInVisitId), 901);
    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 902, customerId: 13, userId: 1, checkInTime: now, visitPlanId: 'invalid',
    }, 1, tx));
    const [invalid] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = 13');
    assert.equal(invalid[0].status, 'SCHEDULED');
    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 902, customerId: 13, userId: 1, checkInTime: now, visitPlanId: null,
    }, 1, tx));
    const [nullId] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = 13');
    assert.equal(nullId[0].status, 'SCHEDULED');
    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 902, customerId: 13, userId: 1, checkInTime: now, visitPlanId: 9999,
    }, 1, tx));
    const [notFound] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = 13');
    assert.equal(notFound[0].status, 'SCHEDULED');
    await applicationDb.transaction((tx) => service.onExistingVisitCheckIn(7, {
      id: 902, customerId: 13, userId: 1, checkInTime: now + 86400 * 5, visitPlanId: 13,
    }, 1, tx));
    await applicationDb.transaction((tx) => service.onExistingVisitCompletion(7, {
      id: 902, customerId: 13, userId: 1, checkOutTime: now + 86400 * 5 + 60, visitPlanId: 'invalid',
    }, 1, tx));
    const [invalidCompletion] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = 13');
    assert.equal(invalidCompletion[0].status, 'IN_PROGRESS');
    await applicationDb.transaction((tx) => service.onExistingVisitCompletion(7, {
      id: 902, customerId: 13, userId: 1, checkOutTime: now + 86400 * 5 + 60,
    }, 1, tx));
    const [completed] = await fixture.query('SELECT status FROM wd_customer_visit_plans WHERE id = 13');
    assert.equal(completed[0].status, 'COMPLETED');

    const customerService = require('../../src/modules/master/services/customer.service').default;
    t.mock.method(customerService, 'lockCustomerForAssignment', async () => {});
    t.mock.method(service, 'validateAssignedUser', async () => 1);
    t.mock.method(repo, 'findRescheduleOperation', async () => null);
    t.mock.method(repo, 'createRescheduleOperation', async () => {});
    const v1 = await service.reschedule(user, {
      visitId: 6, scheduledDate: '2026-03-10', scheduledTime: '10:00', remarks: 'Moved',
    });
    assert.equal(v1.scheduledDate, '2026-03-10');
    assert.equal(v1.timeZone, 'America/Los_Angeles');
    const v2 = await service.rescheduleV2(user, {
      visitId: 6, scheduledDate: '2026-03-11', scheduledTime: '11:00',
      assignedUserId: 1, expectedRevision: 1, idempotencyKey: 'key-6', remarks: 'Moved again',
    });
    assert.equal(v2.applied.scheduledDate, '2026-03-11');
    assert.equal(v2.visit.timeZone, 'America/Los_Angeles');
    const [rescheduled] = await fixture.query('SELECT scheduledDate, beatPlanId, beatPlanOccurrenceId FROM wd_customer_visit_plans WHERE id = 6');
    assert.equal(Number(rescheduled[0].scheduledDate), day('2026-03-11', 'America/Los_Angeles'));
    assert.equal(Number(rescheduled[0].beatPlanId), 200);
    assert.notEqual(rescheduled[0].beatPlanOccurrenceId, null);
    await assert.rejects(service.reschedule(user, {
      visitId: 6, scheduledDate: '2027-03-14', scheduledTime: '02:30', remarks: 'Invalid local time',
    }), { statusCode: 400 });

    await addVisit(14, 10, '2026-11-01', '01:45', 'America/New_York', 100);
    await addVisit(15, 10, '2026-11-01', '02:00', 'America/New_York', 100);
    await addVisit(16, 10, '2026-11-01', '06:30', 'UTC');
    await addVisit(17, 10, '2026-11-01', '15:30', 'Asia/Tokyo', 300);
    clock.mock.mockImplementation(() => Date.parse('2026-11-01T06:30:00Z'));
    assert.ok(ids(await list('TODAY')).includes(17));
    clock.mock.mockImplementation(() => Date.parse('2026-11-01T06:30:01Z'));
    const fallToday = ids(await list('TODAY'));
    const fallOverdue = ids(await list('OVERDUE'));
    assert.ok(fallToday.includes(15) && fallToday.includes(16));
    assert.ok(fallToday.includes(14) && fallToday.includes(17));
    assert.ok(fallOverdue.includes(14) && fallOverdue.includes(17));
    assert.ok(!fallOverdue.includes(15) && !fallOverdue.includes(16));
    const fallDashboard = await service.dashboard(user, {
      hostId: 7, filters: { customerId: 10, startDate: '2026-11-01', endDate: '2026-11-01' },
    });
    assert.equal(fallDashboard.overallStats.overdue, 2);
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

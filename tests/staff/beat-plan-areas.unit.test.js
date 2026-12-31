const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_NAME_TEST = 'wd_beat_areas_unit_test';
const { sequelize, Area, BeatPlan, BeatPlanArea, BeatPlanSchedule, BeatPlanScheduleRevision } = require('../../src/models');
const { BeatPlanService } = require('../../src/modules/staff/services/beat-plan.service');
const { BeatPlanGenerationService } = require('../../src/modules/staff/services/beat-plan-generation.service');
const { BeatPlanRepository } = require('../../src/modules/staff/repositories/beat-plan.repository');
const migration = require('../../src/migrations/20261209120000-add-beat-plan-areas');
const scheduleMigration = require('../../src/migrations/20261209130000-scope-beat-plan-areas-to-schedules');
const areaStartDateMigration = require('../../src/migrations/20261210180000-allow-area-beat-plan-start-date-updates');
const Sequelize = require('sequelize');

test.after(() => sequelize.close());

const actor = { hostId: 7, id: 1, scope: 'admin', isAdmin: true, userAccess: { allowedUserIds: null } };
const settings = async () => ({ timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm' });
const baseSchedule = { recurrenceType: 'INTERVAL', intervalDays: 7, startDate: '2099-01-01' };

function fixture() {
  let plan;
  const schedules = [];
  const members = [];
  let generated = 0;
  let reconciled = 0;
  let memberships = 0;
  const transaction = { afterCommit() {} };
  const repo = {
    transaction: (work) => work(transaction),
    findUser: async (hostId) => hostId === 7 ? { id: 1 } : null,
    createPlan: async (data) => {
      plan = BeatPlan.build({ ...data, id: 10 });
      plan.update = async (values) => { plan.set(values); return plan; };
      return plan;
    },
    findPlan: async (hostId, planId) => hostId === 7 && planId === 10 ? plan : null,
    findAreas: async (hostId, ids, tx) => {
      assert.equal(tx, transaction);
      return ids.filter((id) => hostId === 7 && [1, 2].includes(id)).map((id) => ({ id }));
    },
    createSchedule: async (data) => {
      const schedule = BeatPlanSchedule.build({ ...data, id: 20 + schedules.length,
        revisions: [{ ...data, id: 100 + schedules.length, scheduleId: 20 + schedules.length,
          effectiveDate: data.startDate, createdBy: null, isInitial: 1 }] },
      { include: [{ model: BeatPlanScheduleRevision, as: 'revisions' }] });
      schedule.update = async (values) => { schedule.set(values); return schedule; };
      schedules.push(schedule);
      return schedule;
    },
    findSchedule: async (_hostId, _planId, scheduleId) => schedules.find((item) => Number(item.id) === scheduleId && !item.isDeleted),
    findCustomers: async (_hostId, ids) => ids.map((id) => ({ id })),
    listSchedules: async () => schedules.filter((item) => !item.isDeleted),
    activeMemberships: async () => [],
    activeAreaMemberships: async () => members.filter((item) => !item.isDeleted),
    areaMemberships: async (_hostId, _planId, scheduleId) =>
      members.filter((item) => item.scheduleId === scheduleId && !item.isDeleted),
    createAreaMemberships: async (hostId, beatPlanId, scheduleId, ids, _now, tx) => {
      assert.equal(hostId, 7);
      assert.equal(beatPlanId, 10);
      assert.equal(tx, transaction);
      return ids.map((areaId) => {
        let member = members.find((item) => item.scheduleId === scheduleId && item.areaId === areaId);
        if (!member) {
          member = BeatPlanArea.build({ id: members.length + 1, hostId, beatPlanId, scheduleId, areaId, createdAt: 1 });
          member.update = async (values) => { member.set(values); return member; };
          members.push(member);
        } else {
          member.set({ isDeleted: 0, deletedAt: null });
        }
        return member;
      });
    },
    listAreas: async (_hostId, _planId, scheduleId) => ({
      rows: members.filter((item) => item.scheduleId === scheduleId && !item.isDeleted), count: 1,
    }),
    createMemberships: async () => { memberships++; return []; },
    revisionAt: async () => BeatPlanScheduleRevision.build({
      id: 30, recurrenceType: 'INTERVAL', intervalDays: 7, effectiveDate: 1,
    }),
    createRevision: async (data) => {
      const revision = BeatPlanScheduleRevision.build({ ...data, id: 200 });
      schedules.find((item) => item.id === data.scheduleId).revisions.push(revision);
      return revision;
    },
    listPlans: async () => ({ rows: [plan], count: 1 }),
    userNames: async () => [],
    scheduleCounts: async () => [],
    scheduleCustomers: async () => [],
    scheduleAreas: async () => members.filter((item) => !item.isDeleted).map((item) => ({
      scheduleId: item.scheduleId, id: item.areaId, name: `Area ${item.areaId}`, isEnabled: 1,
    })),
    planAreas: async (hostId, ids) => {
      assert.equal(hostId, 7);
      assert.deepEqual(ids, [10]);
      const selected = [...new Set(members.filter((item) => !item.isDeleted &&
        schedules.some((schedule) => schedule.id === item.scheduleId && !schedule.isDeleted)).map((item) => item.areaId))];
      return selected.map((id) => ({ beatPlanId: 10, id, name: `Area ${id}`, isEnabled: 1 }));
    },
    planCustomers: async () => [{ beatPlanId: 10, id: 11, customerName: 'Customer' }],
  };
  const generation = {
    generateSchedule: async () => { generated++; return []; },
    notify: async () => {},
  };
  const reconciliation = {
    lockVisits: async () => { reconciled++; return []; },
    reassign: async () => ({ count: 0, notifications: [] }),
    cancel: async () => 0,
    schedule: async () => ({ count: 0, notifications: [] }),
  };
  return {
    service: new BeatPlanService(repo, settings, generation, reconciliation),
    counts: () => ({ generated, reconciled, memberships }),
    schedules,
    selected: (scheduleId = 20) => members.filter((item) => item.scheduleId === scheduleId && !item.isDeleted)
      .map((item) => item.areaId),
  };
}

test('AREA update replaces omitted schedules with string database IDs without generating visits', async () => {
  const { service, schedules, selected, counts } = fixture();
  await service.create(actor, {
    name: 'Territory', assignedUserId: 2, schedules: [{ ...baseSchedule, areaIds: [1] }],
  });
  schedules[0].setDataValue('id', '20');
  const result = await service.update(actor, {
    beatPlanId: 10, schedules: [{ ...baseSchedule, areaIds: [2] }],
  });

  assert.equal(Number(schedules[0].isDeleted), 1);
  assert.equal(result.beatPlan.schedules[0].id, 21);
  assert.deepEqual(selected(21), [2]);
  assert.deepEqual(counts(), { generated: 0, reconciled: 0, memberships: 0 });
});

test('AREA plan validates selections, manages lifecycle and schedules without touching visits', async () => {
  const { service, counts, selected } = fixture();
  const created = await service.create(actor, {
    name: 'Territory', assignedUserId: 2, schedules: [{ ...baseSchedule, areaIds: [1, 2] }],
  });
  assert.equal(created.beatPlan.selectionType, 'AREA');
  assert.deepEqual(selected(), [1, 2]);
  assert.deepEqual(counts(), { generated: 0, reconciled: 0, memberships: 0 });
  assert.equal((await service.update(actor, { beatPlanId: 10, assignedUserId: 3 })).beatPlan.selectionType, 'AREA');
  assert.equal((await service.update(actor, {
    beatPlanId: 10, name: 'Territory', selectionType: 'AREA',
  })).beatPlan.selectionType, 'AREA');
  await service.areasRemove(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [1] });
  assert.deepEqual(selected(), [2]);
  await assert.rejects(service.update(actor, { beatPlanId: 10, name: 'X', selectionType: 'CUSTOMER' }), /cannot be changed/);
  await assert.rejects(service.areasAdd(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [] }), /1 to 500/);
  await assert.rejects(service.areasAdd(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [3] }), /not found or are disabled/);
  await assert.rejects(service.areasAdd({ ...actor, hostId: 8 }, { beatPlanId: 10, scheduleId: 20, areaIds: [1] }), /Actor not found/);
  await assert.rejects(service.customersAdd(actor, { beatPlanId: 10, scheduleId: 20, customerIds: [11] }), /cannot contain customers/);
  await assert.rejects(service.scheduleAdd(actor, {
    beatPlanId: 10, schedule: { ...baseSchedule, customerIds: [11] },
  }), /cannot contain customers/);
  await service.scheduleAdd(actor, { beatPlanId: 10, schedule: { ...baseSchedule, startDate: '2099-01-02', areaIds: [1] } });
  const changed = await service.scheduleUpdate(actor, {
    beatPlanId: 10, scheduleId: 20, effectiveDate: '2099-01-01', intervalDays: 14,
  });
  assert.equal(changed.revision.intervalDays, 14);
  await service.scheduleEnabled(actor, { beatPlanId: 10, scheduleId: 20, isEnabled: false });
  await service.scheduleEnabled(actor, { beatPlanId: 10, scheduleId: 20, isEnabled: true });
  await service.pause(actor, { beatPlanId: 10 });
  await service.resume(actor, { beatPlanId: 10, effectiveDate: '2099-01-01' });
  const list = await service.list(actor, {});
  assert.deepEqual(list.beatPlans[0].areas, [{ id: 2, name: 'Area 2', isEnabled: 1 }, { id: 1, name: 'Area 1', isEnabled: 1 }]);
  assert.deepEqual(list.beatPlans[0].customers, []);
  const detail = (await service.detail(actor, { beatPlanId: 10 })).beatPlan;
  assert.deepEqual(detail.areas, list.beatPlans[0].areas);
  assert.deepEqual(detail.schedules[0].areas, [{ id: 2, name: 'Area 2', isEnabled: 1 }]);
  assert.deepEqual(detail.schedules[1].areas, [{ id: 1, name: 'Area 1', isEnabled: 1 }]);
  assert.deepEqual(detail.customers, []);
  const updated = await service.update(actor, {
    beatPlanId: 10,
    schedules: [{
      id: 20, recurrenceType: 'INTERVAL', intervalDays: 7, startDate: '2099-01-04',
      areaIds: [2], remarks: 'Updated coverage',
    }],
  });
  assert.equal(Number(updated.beatPlan.schedules[0].startDate), Date.parse('2099-01-04T00:00:00Z') / 1000);
  assert.deepEqual(counts(), { generated: 0, reconciled: 0, memberships: 0 });
  await service.scheduleDelete(actor, { beatPlanId: 10, scheduleId: 20 });
  await service.cancel(actor, { beatPlanId: 10 });
  assert.deepEqual(selected(), [2]);
  assert.deepEqual(counts(), { generated: 0, reconciled: 0, memberships: 0 });
});

test('selection validation rejects empty, mixed, duplicate and unavailable areas', async () => {
  const { service } = fixture();
  const base = { name: 'Territory', assignedUserId: 2, selectionType: 'AREA' };
  for (const ids of [undefined, [], [1, 1]]) {
    await assert.rejects(service.create(actor, { ...base, schedules: [{ ...baseSchedule, areaIds: ids }] }), /areaIds/);
  }
  for (const ids of [[3], [4], [5]]) {
    await assert.rejects(service.create(actor, { ...base, schedules: [{ ...baseSchedule, areaIds: ids }] }), /not found or are disabled/);
  }
  await assert.rejects(service.create(actor, {
    ...base, schedules: [{ ...baseSchedule, areaIds: [1], customerIds: [11] }],
  }), /cannot contain customers/);
  await assert.rejects(service.create(actor, {
    ...base, selectionType: 'CUSTOMER', schedules: [{ ...baseSchedule, areaIds: [1] }],
  }), /cannot contain areas/);
  await assert.rejects(service.create(actor, {
    ...base, areaIds: [1], schedules: [{ ...baseSchedule, areaIds: [1] }],
  }), /selected per schedule/);
  await assert.rejects(service.create(actor, {
    name: 'Empty', assignedUserId: 2, schedules: [baseSchedule],
  }), /customerIds/);
});

test('legacy CUSTOMER create still assigns customers and generates visits', async () => {
  const { service, counts } = fixture();
  const result = await service.create(actor, {
    name: 'Route', assignedUserId: 2, schedules: [{ ...baseSchedule, customerIds: [11] }],
  });
  assert.equal(result.beatPlan.selectionType, 'CUSTOMER');
  assert.deepEqual(counts(), { generated: 1, reconciled: 0, memberships: 1 });
  assert.equal((await service.update(actor, { beatPlanId: 10, name: 'Updated route' })).beatPlan.selectionType, 'CUSTOMER');
  await assert.rejects(service.update(actor, {
    beatPlanId: 10, name: 'Route', selectionType: 'AREA',
  }), /cannot be changed/);
  const list = await service.list(actor, {});
  assert.deepEqual(list.beatPlans[0].areas, []);
  assert.deepEqual(list.beatPlans[0].customers, [{ id: 11, customerName: 'Customer' }]);
});

test('area membership APIs are schedule-scoped and reject overlapping area schedules', async () => {
  const { service, selected, counts } = fixture();
  await service.create(actor, {
    name: 'Territory', assignedUserId: 2, selectionType: 'AREA',
    schedules: [{ ...baseSchedule, areaIds: [1] }],
  });
  await assert.rejects(service.areasAdd(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [1] }), /already in this schedule/);
  await service.areasAdd(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [2] });
  assert.deepEqual(selected(), [1, 2]);
  assert.equal((await service.areasList(actor, { beatPlanId: 10, scheduleId: 20 })).areas.length, 2);
  await service.areasRemove(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [2] });
  await service.areasAdd(actor, { beatPlanId: 10, scheduleId: 20, areaIds: [2] });
  assert.deepEqual(selected(), [1, 2]);
  await assert.rejects(service.scheduleAdd(actor, {
    beatPlanId: 10, schedule: { ...baseSchedule, areaIds: [1] },
  }), /Area has overlapping coverage dates/);
  assert.deepEqual(counts(), { generated: 0, reconciled: 0, memberships: 0 });
});

test('area overlap checks protect schedule changes, resume and enabling', async () => {
  const first = fixture().service;
  await first.create(actor, {
    name: 'Territory', assignedUserId: 2, selectionType: 'AREA',
    schedules: [{ ...baseSchedule, areaIds: [1] },
      { ...baseSchedule, startDate: '2099-01-02', areaIds: [1] }],
  });
  await assert.rejects(first.scheduleUpdate(actor, {
    beatPlanId: 10, scheduleId: 21, effectiveDate: '2099-01-02', intervalDays: 1,
  }), /Area has overlapping coverage dates/);

  const second = fixture().service;
  await second.create(actor, {
    name: 'Territory', assignedUserId: 2, selectionType: 'AREA',
    schedules: [{ ...baseSchedule, areaIds: [1] }],
  });
  await second.pause(actor, { beatPlanId: 10 });
  await second.scheduleAdd(actor, { beatPlanId: 10, schedule: { ...baseSchedule, areaIds: [1] } });
  await assert.rejects(second.resume(actor, { beatPlanId: 10, effectiveDate: '2099-01-01' }), /overlapping coverage dates/);
  await second.scheduleEnabled(actor, { beatPlanId: 10, scheduleId: 21, isEnabled: false });
  await second.resume(actor, { beatPlanId: 10, effectiveDate: '2099-01-01' });
  await assert.rejects(second.scheduleEnabled(actor, { beatPlanId: 10, scheduleId: 21, isEnabled: true }),
    /overlapping coverage dates/);
});

test('daily generation skips AREA plans and generation guards never create occurrences', async () => {
  const plans = [
    { id: 1, hostId: 7, selectionType: 'AREA' },
    { id: 2, hostId: 7, selectionType: 'CUSTOMER' },
  ];
  const called = [];
  const repo = {
    activePlans: async (afterId) => plans.filter((plan) => plan.id > afterId),
    transaction: async (work) => work({}),
    lockPlan: async () => ({ ...plans[0] }),
    lockSchedule: async () => { throw new Error('AREA schedule must not be locked'); },
  };
  const service = new BeatPlanGenerationService(repo);
  service.generatePlan = async (hostId, id) => called.push([hostId, id]);
  await service.generateAll();
  assert.deepEqual(called, [[7, 2]]);
  assert.deepEqual(await service.generateSchedule({ selectionType: 'AREA' }, {}, 0, {}), []);
  assert.deepEqual(await service.generateOffset(7, 1, 20, 0), []);
});

test('area lookup and membership insertion are tenant- and schedule-scoped', async (t) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  let lookup;
  const updates = [];
  let inserts;
  let calls = 0;
  t.mock.method(Area, 'findAll', async (options) => { lookup = options; return []; });
  t.mock.method(BeatPlanArea, 'findAll', async (options) => {
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.beatPlanId, 10);
    assert.equal(options.where.scheduleId, 20);
    assert.deepEqual(options.where.areaId[Sequelize.Op.in], [2, 3]);
    assert.equal(options.transaction, transaction);
    calls += 1;
    return calls === 1 ? [{ id: 101, areaId: 2, isDeleted: 1 }] : [];
  });
  t.mock.method(BeatPlanArea, 'update', async (values, options) => { updates.push({ values, options }); });
  t.mock.method(BeatPlanArea, 'bulkCreate', async (values, options) => { inserts = { values, options }; });
  const repo = new BeatPlanRepository();
  await repo.findAreas(7, [2, 3], transaction);
  assert.equal(lookup.where.hostId, 7);
  assert.equal(lookup.where.isEnabled, 1);
  assert.equal(lookup.where.isDeleted, 0);
  assert.deepEqual(lookup.where.id[Sequelize.Op.in], [2, 3]);
  assert.equal(lookup.transaction, transaction);
  assert.equal(lookup.lock, 'UPDATE');
  await repo.createAreaMemberships(7, 10, 20, [2, 3], 123, transaction);
  assert.deepEqual(updates.map(({ values, options }) => [
    values.isDeleted, options.where.hostId, options.where.beatPlanId, options.where.scheduleId,
    options.where.id[Sequelize.Op.in],
  ]), [[0, 7, 10, 20, [101]]]);
  assert.deepEqual(inserts.values, [{ hostId: 7, beatPlanId: 10, scheduleId: 20, areaId: 3, createdAt: 123, updatedAt: 123 }]);
  assert.equal(inserts.options.transaction, transaction);
});

test('area migration creates tenant foreign keys and rejects destructive rollback', async () => {
  const tables = new Set(['wd_beat_plans', 'wd_areas']);
  const columns = {};
  const indexes = [];
  const constraints = [];
  let hasAreaPlans = false;
  let hasMappings = false;
  const queryInterface = {
    showAllTables: async () => [...tables],
    describeTable: async () => columns,
    addColumn: async (_table, field, definition) => { columns[field] = definition; },
    removeColumn: async (_table, field) => { delete columns[field]; },
    createTable: async (name) => { tables.add(name); },
    dropTable: async (name) => { tables.delete(name); },
    showIndex: async () => indexes,
    addIndex: async (_table, fields, options) => { indexes.push({ fields, ...options }); },
    addConstraint: async (_table, options) => { constraints.push(options); },
    sequelize: {
      query: async (sql, options) => {
        if (sql.includes('information_schema')) {
          return [constraints.filter((item) => item.name === options.replacements.name)];
        }
        if (sql.includes('wd_beat_plans')) return [hasAreaPlans ? [{}] : []];
        if (sql.includes('wd_beat_plan_areas')) return [hasMappings ? [{}] : []];
        throw new Error('Unexpected migration query');
      },
    },
  };
  await migration.up(queryInterface, Sequelize);
  await migration.up(queryInterface, Sequelize);
  assert.equal(columns.selectionType.defaultValue, 'CUSTOMER');
  assert.equal(indexes.length, 2);
  assert.deepEqual(indexes.find((index) => index.unique).fields, ['hostId', 'beatPlanId', 'areaId']);
  assert.deepEqual(constraints.map(({ fields, references }) => [fields, references.table, references.fields]), [
    [['hostId', 'beatPlanId'], 'wd_beat_plans', ['hostId', 'id']],
    [['hostId', 'areaId'], 'wd_areas', ['hostId', 'id']],
  ]);
  hasAreaPlans = true;
  await assert.rejects(migration.down(queryInterface), /AREA plans exist/);
  hasAreaPlans = false;
  hasMappings = true;
  await assert.rejects(migration.down(queryInterface), /associations while records exist/);
  hasMappings = false;
  await migration.down(queryInterface);
  assert.equal(tables.has('wd_beat_plan_areas'), false);
  assert.equal(columns.selectionType, undefined);
});

test('schedule migration protects existing associations and does not backfill again after completion', async () => {
  const columns = {};
  const indexes = [{ name: 'uq_beat_plan_area' }];
  const operations = [];
  let orphan = true;
  let constraint = false;
  const qi = {
    describeTable: async () => ({ ...columns }),
    addColumn: async (_table, field, definition) => { columns[field] = definition; operations.push('column'); },
    changeColumn: async (_table, field, definition) => { columns[field] = definition; operations.push('required'); },
    showIndex: async () => [...indexes],
    addIndex: async (_table, fields, options) => { indexes.push({ name: options.name, fields }); operations.push('new-index'); },
    removeIndex: async (_table, name) => {
      indexes.splice(indexes.findIndex((index) => index.name === name), 1);
      operations.push('old-index-removed');
    },
    addConstraint: async (_table, options) => {
      assert.deepEqual(options.fields, ['hostId', 'beatPlanId', 'scheduleId']);
      constraint = true;
      operations.push('foreign-key');
    },
    sequelize: { query: async (sql) => {
      if (sql.includes('SELECT a.id')) return [orphan ? [{ id: 1 }] : []];
      if (sql.includes('information_schema')) return [constraint ? [{}] : []];
      if (sql.includes('UPDATE wd_beat_plan_areas')) operations.push('assign');
      else if (sql.includes('INSERT INTO wd_beat_plan_areas')) operations.push('copy');
      else throw new Error('Unexpected migration query');
      return [[]];
    } },
  };
  await assert.rejects(scheduleMigration.up(qi, Sequelize), /without an associated schedule/);
  assert.deepEqual(operations, []);
  orphan = false;
  await scheduleMigration.up(qi, Sequelize);
  assert.deepEqual(operations, ['column', 'new-index', 'old-index-removed', 'assign', 'copy', 'required', 'foreign-key']);
  await scheduleMigration.up(qi, Sequelize);
  assert.equal(operations.filter((item) => item === 'copy').length, 1);
  await assert.rejects(scheduleMigration.down(), /without losing associations/);
});

test('AREA start-date migration relaxes only the schedule anchor trigger for AREA plans', async () => {
  const immutableGuard = "BEGIN IF NEW.startDate <> OLD.startDate THEN " +
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Beat Plan schedule startDate is immutable'; END IF; END";
  let actionStatement = immutableGuard;
  const queryInterface = {
    sequelize: {
      query: async (sql) => {
        if (sql.includes('information_schema.TRIGGERS')) {
          return [[{
            EVENT_OBJECT_TABLE: 'wd_beat_plan_schedules',
            ACTION_TIMING: 'BEFORE',
            EVENT_MANIPULATION: 'UPDATE',
            ACTION_STATEMENT: actionStatement,
          }]];
        }
        if (sql.startsWith('DROP TRIGGER')) {
          actionStatement = '';
          return [[]];
        }
        if (sql.startsWith('CREATE TRIGGER')) {
          actionStatement = sql.split(' FOR EACH ROW ')[1];
          return [[]];
        }
        throw new Error('Unexpected migration query');
      },
    },
  };

  await areaStartDateMigration.up(queryInterface);
  assert.match(actionStatement, /selectionType = 'AREA'/);
  await areaStartDateMigration.up(queryInterface);
  assert.match(actionStatement, /selectionType = 'AREA'/);
  await areaStartDateMigration.down(queryInterface);
  assert.equal(actionStatement, immutableGuard);
});

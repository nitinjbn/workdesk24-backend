require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const { EmployeeTarget, EmployeeTargetAssignment, EmployeeTargetRevision } = require('../../src/models');
const targetService = require('../../src/modules/targets/services/target.service').default;
const controller = require('../../src/modules/targets/controllers/target.controller').default;
const routes = require('../../src/routes/v1/admin/targets.routes').default;
const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');
const migration = require('../../src/migrations/20261221190000-add-target-revision-applicability');

const zone = 'America/New_York';
const at = (date) => moment.tz(date, zone).startOf('day').unix();
const now = Date.parse('2026-03-10T12:00:00Z');
const actor = { hostId: 7, id: 8 };

function fixture(t, { period = 'DAILY', future = false, all = false } = {}) {
  t.mock.method(Date, 'now', () => now);
  const start = at(future ? '2026-04-01' : period === 'DAILY' ? '2026-03-01' : '2026-01-01');
  const totals = { totalOrders: 1, totalOrderAmount: 2, totalVisits: 3, totalNewCustomers: 4 };
  const target = {
    id: 10, hostId: 7, name: 'Target', targetPeriod: period, timeZone: zone,
    startDate: period === 'DAILY' ? start : null, endDate: null,
    startMonth: period === 'MONTHLY' ? start : null, endMonth: null,
    applicableToAllUsers: all, ...totals, updatedAt: start,
  };
  const state = {
    target,
    revisions: [{ id: 1, hostId: 7, targetId: 10, effectiveFrom: start, effectiveTo: null,
      applicableToAllUsers: all, ...totals, isDeleted: 0 }],
    assignments: all ? [] : [{ id: 1, hostId: 7, targetId: 10, userId: 47,
      effectiveFrom: start, effectiveTo: null, isDeleted: 0 }],
    events: [],
  };
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const repo = {
    async transaction(work) {
      const before = structuredClone(state);
      try { return await work(tx); } catch (error) {
        Object.assign(state, before);
        throw error;
      }
    },
    async lockHistoryTarget(hostId, targetId, transaction) {
      assert.deepEqual([hostId, targetId, transaction], [7, 10, tx]);
      state.events.push('lock');
      return { ...state.target };
    },
    async findHistoryRevisions(hostId, targetId, transaction) {
      assert.equal(transaction, tx);
      state.events.push('revisions');
      return state.revisions.filter((row) => !row.isDeleted)
        .sort((a, b) => a.effectiveFrom - b.effectiveFrom).map((row) => ({ ...row }));
    },
    async findHistoryAssignments(hostId, targetId, transaction) {
      assert.equal(transaction, tx);
      state.events.push('assignments');
      return state.assignments.filter((row) => !row.isDeleted).map((row) => ({ ...row }));
    },
    async findUsers(hostId, ids, transaction) {
      assert.equal(hostId, 7);
      assert.equal(transaction, tx);
      return ids.filter((id) => id !== 999).map((id) => ({ id }));
    },
    async updateRevision(hostId, targetId, id, values, transaction) {
      assert.equal(transaction, tx);
      Object.assign(state.revisions.find((row) => row.id === id), values);
      state.events.push('revision-update');
    },
    async createRevision(values, transaction) {
      assert.equal(transaction, tx);
      const overlaps = state.revisions.some((row) => !row.isDeleted &&
        (row.effectiveTo === null || row.effectiveTo > values.effectiveFrom) &&
        (values.effectiveTo === null || row.effectiveFrom < values.effectiveTo));
      if (overlaps) throw new Error('revision overlaps');
      state.revisions.push({ id: state.revisions.length + 1, ...values, isDeleted: 0 });
      state.events.push('revision-create');
    },
    async updateAssignments(hostId, targetId, ids, values, transaction) {
      assert.equal(transaction, tx);
      for (const id of ids) Object.assign(state.assignments.find((row) => row.id === id), values);
      state.events.push('assignment-update');
    },
    async createAssignments(hostId, targetId, ids, from, to, timestamp, transaction) {
      assert.equal(transaction, tx);
      for (const userId of ids) {
        const overlaps = state.assignments.some((row) => !row.isDeleted && row.userId === userId &&
          (row.effectiveFrom == null || ((row.effectiveTo == null || row.effectiveTo > from) &&
            (to === null || row.effectiveFrom < to))));
        if (overlaps) throw new Error('assignment overlaps');
        state.assignments.push({ id: state.assignments.length + 1, hostId, targetId, userId,
          effectiveFrom: from, effectiveTo: to, isDeleted: 0 });
      }
      state.events.push('assignment-create');
    },
    async updateTarget(hostId, targetId, values, transaction) {
      assert.equal(transaction, tx);
      Object.assign(state.target, values);
      state.events.push('target-update');
    },
  };
  return { state, repo, service: new TargetService(repo), start };
}

test('future target updates initial snapshot and assignments without effective history', async (t) => {
  const { state, service, start } = fixture(t, { future: true });
  const result = await service.update(actor, { targetId: 10, totalOrders: 5, userIds: [90] });
  assert.deepEqual(result, { targetId: 10, effectiveFrom: start, updated: true });
  assert.equal(state.revisions.length, 1);
  assert.equal(state.revisions[0].totalOrders, 5);
  assert.equal(state.assignments[0].isDeleted, 1);
  assert.equal(state.assignments[1].effectiveFrom, start);
  assert.equal(state.assignments[1].effectiveTo, null);
});

test('upcoming daily start and end update the initial history atomically', async (t) => {
  const { state, service } = fixture(t, { future: true });
  const result = await service.update(actor, {
    targetId: 10, startDate: '2026-04-03', endDate: '2026-04-30',
    totalOrders: 8, userIds: [47, 90],
  });
  assert.equal(result.effectiveFrom, at('2026-04-03'));
  assert.equal(state.target.startDate, at('2026-04-03'));
  assert.equal(state.target.endDate, at('2026-04-30'));
  assert.equal(state.revisions.length, 1);
  assert.equal(state.revisions[0].effectiveFrom, at('2026-04-03'));
  assert.equal(state.revisions[0].totalOrders, 8);
  assert.deepEqual(state.assignments.map((row) => row.effectiveFrom), [at('2026-04-03'), at('2026-04-03')]);
});

test('upcoming monthly start and end use local first-of-month boundaries', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY', future: true, all: true });
  await service.update(actor, { targetId: 10, startMonth: '2026-05', endMonth: '2026-06' });
  assert.equal(state.target.startMonth, at('2026-05-01'));
  assert.equal(state.target.endMonth, at('2026-06-01'));
  assert.equal(state.revisions[0].effectiveFrom, at('2026-05-01'));
  assert.equal(state.assignments.length, 0);
});

test('upcoming start and end can move together before the previous start', async (t) => {
  const { state, service } = fixture(t, { future: true });
  await service.update(actor, { targetId: 10, startDate: '2026-03-20', endDate: '2026-03-25' });
  assert.equal(state.target.startDate, at('2026-03-20'));
  assert.equal(state.target.endDate, at('2026-03-25'));
  assert.equal(state.revisions[0].effectiveFrom, at('2026-03-20'));
  assert.equal(state.assignments[0].effectiveFrom, at('2026-03-20'));
});

test('upcoming start move and all-user transition leave no active individual assignments', async (t) => {
  const { state, service } = fixture(t, { future: true });
  await service.update(actor, { targetId: 10, startDate: '2026-03-20', applicableToAllUsers: true });
  assert.equal(state.revisions[0].effectiveFrom, at('2026-03-20'));
  assert.equal(state.revisions[0].applicableToAllUsers, true);
  assert.equal(state.assignments[0].effectiveFrom, at('2026-03-20'));
  assert.equal(state.assignments[0].isDeleted, 1);
});

test('running targets can change or clear an end in the current or future period', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, endDate: '2026-03-10' });
  assert.equal(state.target.endDate, at('2026-03-10'));
  await service.update(actor, { targetId: 10, endDate: '2026-03-20' });
  assert.equal(state.target.endDate, at('2026-03-20'));
  await service.update(actor, { targetId: 10, endDate: null });
  assert.equal(state.target.endDate, null);
  assert.equal(state.revisions.length, 1);
  assert.equal(state.assignments.length, 1);
});

test('running monthly end changes reject scheduled history beyond the requested end', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, totalOrders: 8, userIds: [47, 90] });
  await assert.rejects(service.update(actor, { targetId: 10, endMonth: '2026-03' }), /Scheduled history/);
  assert.equal(state.target.endMonth, null);
  await service.update(actor, { targetId: 10, endMonth: '2026-04' });
  assert.equal(state.target.endMonth, at('2026-04-01'));
  await service.update(actor, { targetId: 10, endMonth: '' });
  assert.equal(state.target.endMonth, null);
});

test('end updates reject a future assignment change beyond the requested end', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  await assert.rejects(service.update(actor, { targetId: 10, endMonth: '2026-03' }), /Scheduled history/);
  assert.equal(state.target.endMonth, null);
});

test('date updates reject completed targets, past ends, invalid dates and wrong periods', async (t) => {
  const { state, service } = fixture(t);
  for (const body of [
    { startDate: '2026-04-01' }, { endDate: '2026-03-09' },
    { endDate: '2026-02-30' }, { endMonth: '2026-04' },
  ]) await assert.rejects(service.update(actor, { targetId: 10, ...body }));
  state.target.endDate = at('2026-03-09');
  await assert.rejects(service.update(actor, { targetId: 10, endDate: '2026-04-01' }), /Completed/);
});

for (const period of ['DAILY', 'MONTHLY']) {
  test(`${period} updates ignore blank fields for the other period`, async (t) => {
    const { state, service, start } = fixture(t, { period });
    const daily = period === 'DAILY';
    const startField = daily ? 'startDate' : 'startMonth';
    const endField = daily ? 'endDate' : 'endMonth';
    const otherStart = daily ? 'startMonth' : 'startDate';
    const otherEnd = daily ? 'endMonth' : 'endDate';
    for (const blank of ['', null]) {
      state.target[endField] = at('2026-04-01');
      const result = await service.update(actor, {
        targetId: 10, name: 'Updated', applicableToAllUsers: false, userIds: [47],
        [startField]: daily ? '2026-03-01' : '2026-01',
        [endField]: '', [otherStart]: blank, [otherEnd]: blank,
        totalOrders: 7, totalOrderAmount: 0, totalVisits: 1, totalNewCustomers: 0,
      });
      assert.equal(result.updated, true);
      assert.equal(state.target[startField], start);
      assert.equal(state.target[endField], null);
      assert.equal(state.target[otherStart], null);
      assert.equal(state.target[otherEnd], null);
      assert.equal(state.target.totalOrders, 7);
    }
    for (const field of [otherStart, otherEnd]) {
      await assert.rejects(service.update(actor, { targetId: 10, [field]: '2026-04-01' }),
        /Date fields must match the target period/);
    }
    await assert.rejects(service.update(actor, {
      targetId: 10, [otherStart]: '', [otherEnd]: '', [startField]: '',
    }), /must be YYYY-MM/);
    await assert.rejects(service.update(actor, {
      targetId: 10, [otherStart]: '', [otherEnd]: '', [endField]: 'invalid',
    }), /must be YYYY-MM/);
  });
}

for (const period of ['DAILY', 'MONTHLY']) {
  test(`upcoming ${period} target can start in the current local period but cannot move again once running`, async (t) => {
    const { state, service } = fixture(t, { period, future: true });
    const daily = period === 'DAILY';
    const startField = daily ? 'startDate' : 'startMonth';
    const currentValue = daily ? '2026-03-10' : '2026-03';
    const currentBoundary = at(daily ? '2026-03-10' : '2026-03-01');
    const result = await service.update(actor, {
      targetId: 10, [startField]: currentValue, totalOrders: 8, userIds: [47],
    });
    assert.deepEqual(result, { targetId: 10, effectiveFrom: currentBoundary, updated: true });
    assert.equal(state.target[startField], currentBoundary);
    assert.equal(state.revisions.length, 1);
    assert.equal(state.revisions[0].effectiveFrom, currentBoundary);
    assert.equal(state.revisions[0].effectiveTo, null);
    assert.equal(state.revisions[0].totalOrders, 8);
    assert.equal(state.assignments.length, 1);
    assert.equal(state.assignments[0].effectiveFrom, currentBoundary);
    assert.equal(state.assignments[0].effectiveTo, null);
    const noOp = await service.update(actor, { targetId: 10, [startField]: currentValue });
    assert.equal(noOp.updated, false);
    const before = structuredClone(state);
    for (const value of daily ? ['2026-04-01', '2026-03-09'] : ['2026-04', '2026-02']) {
      await assert.rejects(service.update(actor, { targetId: 10, [startField]: value }),
        /before the target starts/);
      assert.deepEqual(state, before);
    }
  });
}

test('upcoming start cannot move to a past period or follow its end', async (t) => {
  const { state, service } = fixture(t, { future: true });
  for (const body of [
    { startDate: '2026-03-09' },
    { startDate: '2026-04-20', endDate: '2026-04-19' },
    { startDate: null },
  ]) await assert.rejects(service.update(actor, { targetId: 10, ...body }));
  assert.equal(state.target.startDate, at('2026-04-01'));
});

test('upcoming monthly start cannot move before the current local month', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY', future: true });
  const before = structuredClone(state);
  await assert.rejects(service.update(actor, { targetId: 10, startMonth: '2026-02' }),
    /current or a future period/);
  assert.deepEqual(state, before);
});

test('upcoming starts reject unknown or non-initial history without fabricating dates', async (t) => {
  const { state, service } = fixture(t, { future: true });
  state.assignments[0].effectiveFrom = null;
  await assert.rejects(service.update(actor, { targetId: 10, startDate: '2026-04-03' }), /reconciled/);
  assert.equal(state.assignments[0].effectiveFrom, null);
  state.assignments[0].effectiveFrom = at('2026-04-02');
  await assert.rejects(service.update(actor, { targetId: 10, startDate: '2026-04-03' }), /reconciled/);
  state.assignments = [];
  await assert.rejects(service.update(actor, { targetId: 10, startDate: '2026-04-03' }), /assignments.*reconciled/);
});

test('failure while moving upcoming assignments rolls back the revision and target', async (t) => {
  const { state, repo, service } = fixture(t, { future: true });
  const before = structuredClone(state);
  repo.updateAssignments = async () => { throw new Error('assignment move failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, startDate: '2026-03-10' }), /assignment move failed/);
  assert.deepEqual(state, before);
});

test('daily metric edits with unchanged dates update today in place and preserve earlier history', async (t) => {
  const { state, service, repo, start } = fixture(t);
  const writeTarget = t.mock.method(repo, 'updateTarget', repo.updateTarget);
  state.target.endDate = at('2026-03-20');
  const dates = { startDate: '2026-03-01', endDate: '2026-03-20' };
  const result = await service.update(actor, { targetId: 10, ...dates, totalOrders: 7, totalVisits: 9 });
  assert.equal(result.effectiveFrom, at('2026-03-10'));
  assert.equal(state.revisions[0].effectiveTo, at('2026-03-10'));
  assert.equal(state.revisions[0].totalOrders, 1);
  assert.deepEqual([state.revisions[1].totalOrders, state.revisions[1].totalVisits], [7, 9]);
  const earlier = structuredClone(state.revisions[0]);
  await service.update(actor, { targetId: 10, ...dates, totalOrders: 8 });
  assert.equal(state.revisions.length, 2);
  assert.equal(state.revisions[1].totalOrders, 8);
  assert.equal(state.revisions[1].effectiveFrom, at('2026-03-10'));
  assert.equal(state.revisions[1].effectiveTo, null);
  assert.deepEqual(state.revisions[0], earlier);
  assert.equal(state.target.totalOrders, 8);
  assert.equal(state.target.startDate, start);
  assert.equal(state.target.endDate, at('2026-03-20'));
  assert.equal(state.events[0], 'lock');
  for (const call of writeTarget.mock.calls) {
    assert.equal(Object.hasOwn(call.arguments[2], 'startDate'), false);
    assert.equal(Object.hasOwn(call.arguments[2], 'endDate'), false);
  }
  const noOp = await service.update(actor, { targetId: 10, ...dates, totalOrders: 8 });
  assert.equal(noOp.updated, false);
  t.mock.method(Date, 'now', () => Date.parse('2026-03-11T12:00:00Z'));
  await service.update(actor, { targetId: 10, ...dates, totalOrders: 10 });
  assert.equal(state.revisions.length, 3);
  assert.equal(state.revisions[1].totalOrders, 8);
  assert.equal(state.revisions[1].effectiveTo, at('2026-03-11'));
  assert.equal(state.revisions[2].totalOrders, 10);
  assert.equal(state.revisions[2].effectiveFrom, at('2026-03-11'));
});

test('same-day applicability edits reuse the current revision when assignments can change safely', async (t) => {
  const { state, service } = fixture(t, { all: true });
  await service.update(actor, { targetId: 10, totalOrders: 7 });
  const earlier = structuredClone(state.revisions[0]);
  await service.update(actor, { targetId: 10, applicableToAllUsers: false, userIds: [90] });
  assert.equal(state.revisions.length, 2);
  assert.deepEqual(state.revisions[0], earlier);
  assert.equal(state.revisions[1].applicableToAllUsers, false);
  assert.equal(state.revisions[1].effectiveFrom, at('2026-03-10'));
  assert.equal(state.assignments[0].effectiveFrom, at('2026-03-10'));
  assert.equal(state.assignments[0].userId, 90);
});

test('failed target write rolls back an in-place daily revision update', async (t) => {
  const { state, service, repo } = fixture(t);
  await service.update(actor, { targetId: 10, totalOrders: 7 });
  const before = structuredClone(state);
  repo.updateTarget = async () => { throw new Error('target write failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, totalOrders: 8 }), /target write failed/);
  assert.deepEqual(state, before);
});

test('effective day is calculated after waiting for the parent lock', async (t) => {
  const { state, repo, service } = fixture(t);
  let time = Date.parse('2026-03-11T03:59:59Z');
  t.mock.method(Date, 'now', () => time);
  const lock = repo.lockHistoryTarget;
  repo.lockHistoryTarget = async (...args) => {
    const target = await lock(...args);
    time = Date.parse('2026-03-11T04:00:01Z');
    return target;
  };
  await service.update(actor, { targetId: 10, totalOrders: 5 });
  assert.equal(state.revisions[1].effectiveFrom, at('2026-03-11'));
});

test('monthly metric updates start next local month and reject changes beyond the end', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, totalOrderAmount: 42 });
  assert.equal(state.revisions[0].effectiveTo, at('2026-04-01'));
  assert.equal(state.revisions[1].effectiveFrom, at('2026-04-01'));
  assert.equal(state.revisions[1].totalOrderAmount, 42);
  state.target.endMonth = at('2026-03-01');
  await assert.rejects(service.update(actor, { targetId: 10, totalOrders: 20 }), /after the target has ended/);
  assert.equal(state.revisions[1].totalOrders, 1);
  await service.update(actor, { targetId: 10, name: 'Renamed' });
  assert.equal(state.target.name, 'Renamed');
});

test('repeated pending monthly metric changes update only the future snapshot', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, totalOrders: 9 });
  await service.update(actor, { targetId: 10, totalOrders: 10 });
  assert.equal(state.revisions.length, 2);
  assert.equal(state.revisions[0].totalOrders, 1);
  assert.equal(state.revisions[1].totalOrders, 10);
  assert.equal(state.revisions[1].effectiveFrom, at('2026-04-01'));
});

test('reverting a not-yet-effective revision restores its preceding snapshot', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, totalOrders: 9 });
  await service.update(actor, { targetId: 10, totalOrders: 1 });
  assert.equal(state.revisions[0].effectiveTo, null);
  assert.equal(state.revisions[1].isDeleted, 1);
  assert.equal(state.target.totalOrders, 1);
  await service.update(actor, { targetId: 10, totalOrders: 3 });
  assert.equal(state.revisions[2].effectiveFrom, at('2026-04-01'));
});

test('name-only, assignment-only and no-op updates do not add revisions', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, name: 'Renamed' });
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  const events = state.events.length;
  const result = await service.update(actor, { targetId: 10, userIds: [90, 47, 90] });
  assert.equal(result.updated, false);
  assert.equal(state.revisions.length, 1);
  assert.equal(state.assignments[1].userId, 90);
  assert.equal(state.assignments[1].effectiveFrom, at('2026-03-10'));
  assert.ok(!state.events.slice(events).some((event) => event.endsWith('update') || event.endsWith('create')));
});

test('daily removal and re-addition preserve earlier history across repeated same-day changes', async (t) => {
  const { state, service, start } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [90] });
  assert.deepEqual([state.assignments[0].effectiveFrom, state.assignments[0].effectiveTo], [start, at('2026-03-10')]);
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  assert.equal(state.assignments[2].effectiveFrom, at('2026-03-10'));
  await service.update(actor, { targetId: 10, userIds: [90] });
  assert.equal(state.assignments[2].isDeleted, 1);
  assert.equal(state.assignments[2].deletedAt, now / 1000);
  assert.equal(state.assignments[2].effectiveTo, null);
  assert.equal(state.assignments[0].effectiveTo, at('2026-03-10'));
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  assert.equal(state.assignments[3].effectiveFrom, at('2026-03-10'));
  assert.equal(state.assignments[3].isDeleted, 0);
  assert.deepEqual(state.assignments.filter((row) => row.userId === 47 && !row.isDeleted)
    .map((row) => [row.effectiveFrom, row.effectiveTo]), [
    [start, at('2026-03-10')], [at('2026-03-10'), null],
  ]);
  const noOp = await service.update(actor, { targetId: 10, userIds: [47, 90] });
  assert.equal(noOp.updated, false);
  assert.equal(state.assignments.length, 4);
});

test('daily replacement closes earlier assignments and soft-deletes today assignments', async (t) => {
  const { state, service, start } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  await service.update(actor, { targetId: 10, userIds: [91] });
  assert.deepEqual([state.assignments[0].effectiveFrom, state.assignments[0].effectiveTo],
    [start, at('2026-03-10')]);
  assert.equal(state.assignments[0].isDeleted, 0);
  assert.equal(state.assignments[1].isDeleted, 1);
  assert.equal(state.assignments[1].deletedAt, now / 1000);
  assert.equal(state.assignments[2].userId, 91);
  assert.equal(state.assignments[2].effectiveFrom, at('2026-03-10'));
  await service.update(actor, { targetId: 10, userIds: [90, 91] });
  assert.equal(state.assignments[3].userId, 90);
  assert.equal(state.assignments[3].effectiveFrom, at('2026-03-10'));
  assert.equal(state.assignments[3].isDeleted, 0);
});

test('daily same-day removal rolls back if inserting the replacement fails', async (t) => {
  const { state, repo, service } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  const before = structuredClone(state);
  repo.createAssignments = async () => { throw new Error('assignment insert failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47, 91] }), /assignment insert failed/);
  assert.deepEqual(state, before);
});

test('changing to all users soft-deletes daily assignments that started today', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  await service.update(actor, { targetId: 10, applicableToAllUsers: true });
  assert.equal(state.assignments[0].effectiveTo, at('2026-03-10'));
  assert.equal(state.assignments[1].isDeleted, 1);
  assert.equal(state.revisions[1].applicableToAllUsers, true);
});

test('moving an upcoming monthly target to the current month preserves effective boundary protection', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY', future: true });
  const before = structuredClone(state);
  await assert.rejects(service.update(actor, { targetId: 10, startMonth: '2026-03', userIds: [90] }),
    /assignment.*already effective/);
  assert.deepEqual(state, before);
});

test('independent daily additions do not change already-effective assignments or revisions', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  const assignment = structuredClone(state.assignments[1]);
  await service.update(actor, { targetId: 10, userIds: [47, 90, 91] });
  assert.deepEqual(state.assignments[1], assignment);
  assert.equal(state.assignments[2].userId, 91);
  assert.equal(state.revisions.length, 1);
});

test('monthly pending employee changes can be revised before the boundary', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, userIds: [47, 90] });
  await service.update(actor, { targetId: 10, userIds: [47, 91] });
  assert.equal(state.revisions.length, 1);
  assert.equal(state.assignments.find((row) => row.userId === 90).isDeleted, 1);
  assert.equal(state.assignments.find((row) => row.userId === 91).effectiveFrom, at('2026-04-01'));
  await service.update(actor, { targetId: 10, userIds: [47, 90, 91] });
  const restored = state.assignments.filter((row) => row.userId === 90 && !row.isDeleted);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].effectiveFrom, at('2026-04-01'));
});

test('pending monthly history becomes effective and subsequent changes use the next month', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, totalOrders: 7, userIds: [47, 90] });
  t.mock.method(Date, 'now', () => Date.parse('2026-04-01T04:00:00Z'));
  await service.update(actor, { targetId: 10, totalOrders: 8, userIds: [47, 91] });
  assert.deepEqual(state.revisions.map((row) => [row.totalOrders, row.effectiveFrom, row.effectiveTo]), [
    [1, at('2026-01-01'), at('2026-04-01')],
    [7, at('2026-04-01'), at('2026-05-01')],
    [8, at('2026-05-01'), null],
  ]);
  assert.equal(state.assignments.find((row) => row.userId === 90).effectiveTo, at('2026-05-01'));
  assert.equal(state.assignments.find((row) => row.userId === 91).effectiveFrom, at('2026-05-01'));
});

test('a newly effective daily revision and assignments can be updated at the start boundary', async (t) => {
  const { state, service, start } = fixture(t, { future: true });
  t.mock.method(Date, 'now', () => start * 1000);
  await service.update(actor, { targetId: 10, totalOrders: 2 });
  assert.equal(state.revisions.length, 1);
  assert.equal(state.revisions[0].totalOrders, 2);
  await service.update(actor, { targetId: 10, userIds: [90] });
  assert.equal(state.assignments[0].isDeleted, 1);
  assert.equal(state.assignments[0].deletedAt, start);
  assert.equal(state.assignments[1].userId, 90);
  assert.equal(state.assignments[1].effectiveFrom, start);
});

test('all-user transitions snapshot applicability and preserve earlier assignments', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, applicableToAllUsers: true });
  assert.equal(state.revisions[0].applicableToAllUsers, false);
  assert.equal(state.revisions[1].applicableToAllUsers, true);
  assert.equal(state.assignments[0].effectiveTo, at('2026-04-01'));
  await service.update(actor, { targetId: 10, applicableToAllUsers: false, userIds: [47, 90] });
  assert.equal(state.revisions.length, 2);
  assert.equal(state.revisions[1].isDeleted, 1);
  assert.equal(state.revisions[0].effectiveTo, null);
  assert.deepEqual(state.assignments.slice(1).map((row) => row.userId), [47, 90]);
});

test('all-user target requires host users when switching to individual assignments', async (t) => {
  const { state, service } = fixture(t, { all: true });
  await assert.rejects(service.update(actor, { targetId: 10, applicableToAllUsers: false }), /userIds/);
  await service.update(actor, { targetId: 10, applicableToAllUsers: false, userIds: [90] });
  assert.equal(state.revisions[1].applicableToAllUsers, false);
  assert.deepEqual(state.assignments.map((row) => row.userId), [90]);
});

test('daily applicability changes can be reversed at the effective boundary', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, applicableToAllUsers: true });
  await service.update(actor, {
    targetId: 10, applicableToAllUsers: false, userIds: [47, 90],
  });
  assert.equal(state.revisions[1].applicableToAllUsers, false);
  assert.equal(state.assignments[0].effectiveTo, at('2026-03-10'));
  assert.deepEqual(state.assignments.slice(1).map((row) => [row.userId, row.effectiveFrom]), [
    [47, at('2026-03-10')], [90, at('2026-03-10')],
  ]);
});

test('assignment-only changes preserve employee applicability on both sides of the boundary', async (t) => {
  const { state, service } = fixture(t);
  await service.update(actor, { targetId: 10, userIds: [90] });
  const assignedAt = (userId, when) => state.assignments.some((row) => !row.isDeleted &&
    row.userId === userId && row.effectiveFrom <= when &&
    (row.effectiveTo === null || when < row.effectiveTo));
  assert.equal(assignedAt(47, at('2026-03-09')), true);
  assert.equal(assignedAt(47, at('2026-03-10')), false);
  assert.equal(assignedAt(90, at('2026-03-09')), false);
  assert.equal(assignedAt(90, at('2026-03-10')), true);
  assert.equal(state.revisions.length, 1);
});

test('changing selected users leaves unchanged employees untouched', async (t) => {
  const { state, service, start } = fixture(t);
  state.assignments.push({ id: 2, hostId: 7, targetId: 10, userId: 90,
    effectiveFrom: start, effectiveTo: null, isDeleted: 0 });
  const unchanged = structuredClone(state.assignments[0]);
  await service.update(actor, { targetId: 10, userIds: [47, 91] });
  assert.deepEqual(state.assignments[0], unchanged);
  assert.equal(state.assignments[1].effectiveTo, at('2026-03-10'));
  assert.equal(state.assignments[2].userId, 91);
  assert.equal(state.revisions.length, 1);
});

test('monthly mode transitions retain configuration and assignments for earlier periods', async (t) => {
  const { state, service } = fixture(t, { period: 'MONTHLY' });
  await service.update(actor, { targetId: 10, applicableToAllUsers: true });
  const revisionAt = (when) => state.revisions.find((row) => !row.isDeleted &&
    row.effectiveFrom <= when && (row.effectiveTo === null || when < row.effectiveTo));
  assert.equal(revisionAt(at('2026-03-01')).applicableToAllUsers, false);
  assert.equal(revisionAt(at('2026-04-01')).applicableToAllUsers, true);
  assert.equal(state.assignments.length, 1);
  assert.equal(state.assignments[0].effectiveTo, at('2026-04-01'));
});

test('unknown starts block assignment changes, but not name or metric changes', async (t) => {
  const { state, service } = fixture(t);
  state.assignments[0].effectiveFrom = null;
  await service.update(actor, { targetId: 10, name: 'Safe' });
  await service.update(actor, { targetId: 10, totalOrders: 2 });
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47, 90] }), /unknown start/);
  assert.equal(state.assignments[0].effectiveFrom, null);
});

test('unchanged legacy selected users are a no-op despite unknown starts', async (t) => {
  const { state, service } = fixture(t);
  state.assignments[0].effectiveFrom = null;
  const assignments = structuredClone(state.assignments);
  const result = await service.update(actor, {
    targetId: 10, applicableToAllUsers: false, userIds: [47, 47],
  });
  assert.equal(result.updated, false);
  assert.deepEqual(state.assignments, assignments);
  assert.equal(state.revisions.length, 1);
  assert.ok(!state.events.some((event) => event.endsWith('update') || event.endsWith('create')));
});

test('unchanged legacy selected users allow name, metrics and end updates', async (t) => {
  const { state, service } = fixture(t);
  state.assignments[0].effectiveFrom = null;
  const assignments = structuredClone(state.assignments);
  const result = await service.update(actor, {
    targetId: 10, userIds: [47], name: 'Updated legacy target',
    totalOrders: 9, endDate: '2026-03-20',
  });
  assert.equal(result.updated, true);
  assert.equal(state.target.name, 'Updated legacy target');
  assert.equal(state.target.endDate, at('2026-03-20'));
  assert.equal(state.revisions[1].totalOrders, 9);
  assert.deepEqual(state.assignments, assignments);
  assert.equal(state.events[0], 'lock');
});

test('legacy no-op compares selected users at the monthly boundary and ignores deleted history', async (t) => {
  const { state, service, start } = fixture(t, { period: 'MONTHLY' });
  state.assignments[0].effectiveFrom = null;
  state.assignments.push(
    { id: 2, userId: 90, effectiveFrom: at('2026-04-01'), effectiveTo: null, isDeleted: 0 },
    { id: 3, userId: 91, effectiveFrom: start, effectiveTo: at('2026-04-01'), isDeleted: 0 },
    { id: 4, userId: 92, effectiveFrom: null, effectiveTo: null, isDeleted: 1 },
  );
  const assignments = structuredClone(state.assignments);
  const result = await service.update(actor, { targetId: 10, userIds: [90, 47] });
  assert.equal(result.updated, false);
  assert.deepEqual(state.assignments, assignments);
});

test('unknown starts still reject additions, removals and applicability changes atomically', async (t) => {
  const { state, service, start } = fixture(t);
  state.assignments[0].effectiveFrom = null;
  state.assignments.push({ id: 2, userId: 90, effectiveFrom: start, effectiveTo: null, isDeleted: 0 });
  const before = structuredClone(state);
  for (const change of [
    { userIds: [47, 90, 91] }, { userIds: [47] }, { userIds: [90] },
    { applicableToAllUsers: true },
  ]) {
    await assert.rejects(service.update(actor, {
      targetId: 10, name: 'Must roll back', totalOrders: 9, ...change,
    }), /unknown start/);
    assert.deepEqual(state, before);
  }
});

test('legacy no-op does not bypass ambiguous or overlapping assignment history', async (t) => {
  const { state, service, start } = fixture(t);
  state.assignments[0].effectiveFrom = null;
  state.assignments[0].effectiveTo = at('2026-03-09');
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47] }), /unknown start/);
  state.assignments[0].effectiveTo = null;
  state.assignments.push({ id: 2, userId: 47, effectiveFrom: start, effectiveTo: null, isDeleted: 0 });
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47] }), /overlapping/);
});

test('overlapping, later scheduled, missing and inconsistent history is rejected', async (t) => {
  const { state, service, start } = fixture(t);
  state.assignments.push({ id: 2, userId: 47, effectiveFrom: start, effectiveTo: null, isDeleted: 0 });
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47, 90] }), /overlapping/);
  state.assignments[1].isDeleted = 1;
  state.assignments.push({ id: 3, userId: 90, effectiveFrom: at('2026-03-20'), effectiveTo: null, isDeleted: 0 });
  await assert.rejects(service.update(actor, { targetId: 10, userIds: [47, 90] }), /later scheduled/);
  state.revisions = [];
  await assert.rejects(service.update(actor, { targetId: 10, name: 'X' }), /missing/);
});

test('rejects invalid input, unavailable users, completed targets and invalid revision periods', async (t) => {
  const { state, service, start } = fixture(t);
  for (const body of [
    { targetId: 10, hostId: 99 }, { targetId: 10, startDate: '2026-04-01' },
    { targetId: 10, totalOrders: -1 }, { targetId: 10, applicableToAllUsers: 'true' },
    { targetId: 10, userIds: [] }, { targetId: 10, userIds: [999] },
  ]) await assert.rejects(service.update(actor, body));
  state.target.endDate = at('2026-03-09');
  await assert.rejects(service.update(actor, { targetId: 10, name: 'X' }), /Completed/);
  state.target.endDate = null;
  state.revisions.push({ ...state.revisions[0], id: 2, effectiveFrom: start });
  await assert.rejects(service.update(actor, { targetId: 10, totalVisits: 6 }), /gaps, overlaps/);
});

test('failed assignment insertion rolls back revision, assignments and target', async (t) => {
  const { state, repo, service } = fixture(t);
  const before = structuredClone(state);
  repo.createAssignments = async () => { throw new Error('insert failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, totalOrders: 8, userIds: [90] }), /insert failed/);
  assert.deepEqual(state, before);
});

test('revision or assignment closure failures roll back every change', async (t) => {
  const { state, repo, service } = fixture(t);
  const before = structuredClone(state);
  const createRevision = repo.createRevision;
  repo.createRevision = async () => { throw new Error('revision failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, totalOrders: 8 }), /revision failed/);
  assert.deepEqual(state, before);
  repo.createRevision = createRevision;
  repo.updateAssignments = async () => { throw new Error('closure failed'); };
  await assert.rejects(service.update(actor, { targetId: 10, totalOrders: 8, userIds: [90] }), /closure failed/);
  assert.deepEqual(state, before);
});

test('serialized concurrent daily updates reuse the current revision without duplicate periods', async (t) => {
  const { state, repo, service } = fixture(t);
  const transaction = repo.transaction;
  let releaseFirst;
  let firstEntered;
  const firstReachedInsert = new Promise((resolve) => { firstEntered = resolve; });
  const mayFinish = new Promise((resolve) => { releaseFirst = resolve; });
  const insert = repo.createRevision;
  repo.createRevision = async (...args) => {
    firstEntered();
    await mayFinish;
    return insert(...args);
  };
  let previous = Promise.resolve();
  repo.transaction = async (work) => {
    const wait = previous;
    let unlock;
    previous = new Promise((resolve) => { unlock = resolve; });
    await wait;
    try { return await transaction(work); } finally { unlock(); }
  };
  const first = service.update(actor, { targetId: 10, totalOrders: 7 });
  await firstReachedInsert;
  const second = service.update(actor, { targetId: 10, totalOrders: 8 });
  releaseFirst();
  await first;
  await second;
  assert.equal(state.revisions.length, 2);
  assert.equal(state.revisions[0].totalOrders, 1);
  assert.equal(state.revisions[1].totalOrders, 8);
  assert.equal(state.revisions[1].effectiveFrom, at('2026-03-10'));
  assert.equal(state.revisions[1].effectiveTo, null);
  assert.equal(state.target.totalOrders, 8);
});

test('endpoint is disabled by default and passes authenticated identity when enabled', async (t) => {
  const old = process.env.TARGET_UPDATE_ENABLED;
  t.after(() => { if (old === undefined) delete process.env.TARGET_UPDATE_ENABLED; else process.env.TARGET_UPDATE_ENABLED = old; });
  delete process.env.TARGET_UPDATE_ENABLED;
  const update = t.mock.method(targetService, 'update', async () => ({ targetId: 10, updated: true }));
  const res = { json(body) { this.body = body; } };
  let disabled;
  await controller.update({ user: actor, body: { targetId: 10 } }, res, (error) => { disabled = error; });
  assert.equal(disabled.statusCode, 503);
  assert.equal(update.mock.calls.length, 0);
  process.env.TARGET_UPDATE_ENABLED = 'true';
  await controller.update({ user: actor, body: { targetId: 10 } }, res, assert.ifError);
  assert.deepEqual(update.mock.calls[0].arguments[0], actor);
  assert.equal(res.body.success, true);
  assert.ok(routes.stack.some((layer) => layer.route?.path === '/update' && layer.route.methods.post));
  const supportResponse = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  requireSupportReadOnlyPolicy({
    path: '/targets/update', authContext: { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' },
  }, supportResponse, () => assert.fail('Update must not be allowed for read-only support'));
  assert.equal(supportResponse.statusCode, 403);
});

test('repository locks and scopes target history reads and writes to the authenticated tenant', async (t) => {
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const parent = t.mock.method(EmployeeTarget, 'findOne', async () => ({ id: 10 }));
  const revisions = t.mock.method(EmployeeTargetRevision, 'findAll', async () => []);
  const assignments = t.mock.method(EmployeeTargetAssignment, 'findAll', async () => []);
  const revisionWrite = t.mock.method(EmployeeTargetRevision, 'update', async () => [1]);
  const assignmentWrite = t.mock.method(EmployeeTargetAssignment, 'update', async () => [1]);
  const targetWrite = t.mock.method(EmployeeTarget, 'update', async () => [1]);
  const repo = new TargetRepository();
  await repo.lockHistoryTarget(7, 10, tx);
  await repo.findHistoryRevisions(7, 10, tx);
  await repo.findHistoryAssignments(7, 10, tx);
  await repo.updateRevision(7, 10, 4, { effectiveTo: 100 }, tx);
  await repo.updateAssignments(7, 10, [5], { effectiveTo: 100, updatedAt: 50 }, tx);
  await repo.updateTarget(7, 10, { name: 'X' }, tx);
  assert.deepEqual(parent.mock.calls[0].arguments[0].where, { hostId: 7, id: 10, isDeleted: 0 });
  for (const mock of [parent, revisions, assignments]) {
    const options = mock.mock.calls[0].arguments[0];
    assert.equal(options.transaction, tx);
    assert.equal(options.lock, 'UPDATE');
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isDeleted, 0);
  }
  for (const mock of [revisionWrite, assignmentWrite, targetWrite]) {
    const options = mock.mock.calls[0].arguments[1];
    assert.equal(options.transaction, tx);
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isDeleted, 0);
  }
});

test('applicability migration resumes without overwriting established snapshots and refuses orphans', async () => {
  let added = false;
  let missing = true;
  let changes = 0;
  const queryInterface = {
    describeTable: async () => added ? { applicableToAllUsers: { type: 'TINYINT(1)' } } : {},
    addColumn: async () => { added = true; },
    changeColumn: async () => { changes++; },
    sequelize: { query: async (sql) => {
      if (sql.startsWith('UPDATE')) {
        assert.match(sql, /WHERE r\.applicableToAllUsers IS NULL/);
        return [];
      }
      if (sql.startsWith('SELECT')) return missing ? [{ id: 1 }] : [];
      throw new Error('Unexpected query');
    } },
  };
  await assert.rejects(migration.up(queryInterface), /invalid or missing target applicability/);
  assert.equal(changes, 0);
  missing = false;
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.equal(changes, 2);
  await assert.rejects(migration.down(), /Cannot automatically remove/);
});

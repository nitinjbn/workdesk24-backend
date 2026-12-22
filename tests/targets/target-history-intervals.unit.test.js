require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { EmployeeTarget, EmployeeTargetAssignment, EmployeeTargetRevision } = require('../../src/models');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');

function matches(row, where) {
  return Reflect.ownKeys(where).every((key) => {
    const value = where[key];
    if (key === Op.and) return value.every((part) => matches(row, part));
    if (key === Op.or) return value.some((part) => matches(row, part));
    if (value === null || typeof value !== 'object') return row[key] === value;
    return Reflect.ownKeys(value).every((operator) => {
      if (operator === Op.in) return value[operator].includes(row[key]);
      if (operator === Op.gt) return row[key] !== null && row[key] > value[operator];
      if (operator === Op.lt) return row[key] !== null && row[key] < value[operator];
      throw new Error('Unexpected condition');
    });
  });
}

function fixture(t) {
  const revisions = [];
  const assignments = [];
  const events = [];
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(EmployeeTarget, 'findOne', async (options) => {
    assert.equal(options.transaction, transaction);
    assert.equal(options.lock, 'UPDATE');
    assert.deepEqual(options.where, { id: 10, hostId: 7, isDeleted: 0 });
    events.push('target-lock');
    return { id: 10 };
  });
  t.mock.method(EmployeeTargetRevision, 'findOne', async (options) => {
    assert.equal(options.transaction, transaction);
    assert.equal(options.lock, 'UPDATE');
    events.push('revision-check');
    return revisions.find((row) => matches(row, options.where)) ?? null;
  });
  t.mock.method(EmployeeTargetAssignment, 'findOne', async (options) => {
    assert.equal(options.transaction, transaction);
    assert.equal(options.lock, 'UPDATE');
    events.push('assignment-check');
    return assignments.find((row) => matches(row, options.where)) ?? null;
  });
  t.mock.method(EmployeeTargetRevision, 'create', async (data, options) => {
    assert.equal(options.transaction, transaction);
    events.push('revision-write');
    revisions.push({ ...data, id: revisions.length + 1, isDeleted: 0 });
    return data;
  });
  t.mock.method(EmployeeTargetAssignment, 'bulkCreate', async (rows, options) => {
    assert.equal(options.transaction, transaction);
    events.push('assignment-write');
    assignments.push(...rows.map((row) => ({ ...row, isDeleted: 0 })));
    return rows;
  });
  const repository = new TargetRepository();
  const revision = (effectiveFrom, effectiveTo) => repository.createRevision({
    hostId: 7, targetId: 10, effectiveFrom, effectiveTo, totalOrders: 1, totalOrderAmount: 2,
    totalVisits: 3, totalNewCustomers: 4, applicableToAllUsers: false, createdBy: 8, createdAt: 50, updatedAt: 50,
  }, transaction);
  const assignment = (userId, effectiveFrom, effectiveTo) =>
    repository.createAssignments(7, 10, [userId], effectiveFrom, effectiveTo, 50, transaction);
  const assignUsers = (userIds) => repository.createAssignments(7, 10, userIds, 100, null, 50, transaction);
  return { revisions, assignments, events, revision, assignment, assignUsers };
}

test('revision intervals reject duplicates and overlaps but allow touching and deleted starts', async (t) => {
  const f = fixture(t);
  await f.revision(100, 200);
  assert.deepEqual(f.events, ['target-lock', 'revision-check', 'revision-write']);
  await assert.rejects(f.revision(100, 200), /overlaps/);
  await assert.rejects(f.revision(150, null), /overlaps/);
  await f.revision(200, 300);
  await f.revision(0, 100);
  f.revisions.push({ id: 99, hostId: 7, targetId: 10, effectiveFrom: 300, effectiveTo: null, isDeleted: 1 });
  await f.revision(300, null);
  assert.equal(f.revisions.length, 5);
  await assert.rejects(f.revision(400, null), /overlaps/);
});

test('assignment checks isolate users and allow touching and deleted start reuse', async (t) => {
  const f = fixture(t);
  await f.assignment(56, 100, 200);
  assert.deepEqual(f.events, ['target-lock', 'assignment-check', 'assignment-write']);
  await assert.rejects(f.assignment(56, 100, 200), /overlaps/);
  await assert.rejects(f.assignment(56, 150, 250), /overlaps/);
  await f.assignment(56, 200, 300);
  await f.assignment(57, 150, null);
  f.assignments.push({ hostId: 7, targetId: 10, userId: 56, effectiveFrom: 300, effectiveTo: null, isDeleted: 1 });
  await f.assignment(56, 300, null);
  assert.equal(f.assignments.length, 5);
});

test('unknown active assignment starts block new periods, but deleted unknown starts do not', async (t) => {
  const f = fixture(t);
  f.assignments.push({ hostId: 7, targetId: 10, userId: 56, effectiveFrom: null, effectiveTo: 10, isDeleted: 0 });
  await assert.rejects(f.assignment(56, 100, 200), /unknown history/);
  f.assignments[0].isDeleted = 1;
  await f.assignment(56, 100, 200);
});

test('invalid starts, empty intervals, and duplicate users fail before writing', async (t) => {
  const f = fixture(t);
  for (const [start, end] of [[null, null], [100, 100], [100, 99], [100, undefined]]) {
    await assert.rejects(f.revision(start, end), /Invalid target history interval/);
    await assert.rejects(f.assignment(56, start, end), /Invalid target history interval/);
  }
  await assert.rejects(f.assignUsers([56, 56]), /Invalid target assignment users/);
  assert.deepEqual(f.events, []);
});

test('a competing revision checks history only after acquiring the parent lock', async (t) => {
  const rows = [];
  const events = [];
  let releaseFirst;
  const firstReleased = new Promise((resolve) => { releaseFirst = resolve; });
  const first = { name: 'first', LOCK: { UPDATE: 'UPDATE' } };
  const second = { name: 'second', LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(EmployeeTarget, 'findOne', async ({ transaction, lock }) => {
    assert.equal(lock, 'UPDATE');
    events.push(`${transaction.name}-lock-request`);
    if (transaction === second) await firstReleased;
    events.push(`${transaction.name}-lock-acquired`);
    return { id: 10 };
  });
  t.mock.method(EmployeeTargetRevision, 'findOne', async ({ where, transaction }) => {
    events.push(`${transaction.name}-check`);
    return rows.find((row) => matches(row, where)) ?? null;
  });
  t.mock.method(EmployeeTargetRevision, 'create', async (row) => {
    rows.push({ ...row, isDeleted: 0 });
    return row;
  });
  const repo = new TargetRepository();
  const data = {
    hostId: 7, targetId: 10, effectiveFrom: 100, effectiveTo: null,
    totalOrders: 1, totalOrderAmount: 2, totalVisits: 3, totalNewCustomers: 4,
    applicableToAllUsers: false, createdBy: 8, createdAt: 50,
  };
  await repo.createRevision(data, first);
  const competing = repo.createRevision(data, second);
  await Promise.resolve();
  assert.equal(events.includes('second-check'), false);
  releaseFirst();
  await assert.rejects(competing, /overlaps/);
  assert.equal(rows.length, 1);
});

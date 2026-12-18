require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { Op } = require('sequelize');
const { User } = require('../../src/models');
const { TargetService } = require('../../src/modules/targets/services/target.service');
const { TargetRepository } = require('../../src/modules/targets/repositories/target.repository');
const controller = require('../../src/modules/targets/controllers/target.controller').default;
const service = require('../../src/modules/targets/services/target.service').default;
const routes = require('../../src/routes/v1/admin/targets.routes').default;
const migration = require('../../src/migrations/20261217170000-create-employee-targets');

const actor = { hostId: 7, id: 8 };
const settings = async () => ({ timeZone: 'Asia/Kolkata' });
const daily = {
  name: 'Test Target', targetPeriod: 'DAILY', applicableToAllUsers: true, userIds: [],
  startDate: '2026-12-17', endDate: '', totalOrders: 0, totalOrderAmount: 0,
  totalVisits: 0, totalNewCustomers: 0,
};
const monthly = {
  name: 'Monthly', targetPeriod: 'MONTHLY', applicableToAllUsers: false, userIds: [90, 47, 90],
  startMonth: '2026-12', endMonth: '2027-01', totalOrders: 1.5, totalOrderAmount: 99.99,
  totalVisits: 2, totalNewCustomers: 3,
};

function fixture() {
  const state = { targets: [], assignments: [], checks: [] };
  const repo = {
    async transaction(work) {
      const before = [state.targets.length, state.assignments.length];
      try { return await work({ marker: 'transaction' }); }
      catch (error) {
        state.targets.length = before[0];
        state.assignments.length = before[1];
        throw error;
      }
    },
    async findUsers(hostId, ids, transaction) {
      state.checks.push({ hostId, ids, transaction });
      return ids.filter((id) => id !== 999).map((id) => ({ id }));
    },
    async createTarget(values, transaction) {
      assert.equal(transaction.marker, 'transaction');
      const target = { id: 123, ...values };
      state.targets.push(target);
      return { id: target.id, toJSON: () => target };
    },
    async createAssignments(hostId, targetId, ids, now, transaction) {
      assert.equal(transaction.marker, 'transaction');
      state.assignments.push(...ids.map((userId) => ({ hostId, targetId, userId, now })));
    },
  };
  return { repo, state, service: new TargetService(repo, settings) };
}

test('daily all-user target ignores userIds and stores host-local dates with no assignments', async () => {
  const { service, state } = fixture();
  const result = await service.create(actor, {
    ...daily, userIds: 'ignored', endDate: '2026-12-18', hostId: 99, createdBy: 99,
  });
  assert.equal(result.target.hostId, 7);
  assert.equal(result.target.createdBy, 8);
  assert.equal(result.target.startDate, moment.tz('2026-12-17', 'Asia/Kolkata').unix());
  assert.equal(result.target.endDate, moment.tz('2026-12-18', 'Asia/Kolkata').unix());
  assert.equal(result.target.startMonth, null);
  assert.equal(result.target.endMonth, null);
  assert.deepEqual(result.target.userIds, []);
  assert.equal(state.checks.length, 0);
  assert.equal(state.assignments.length, 0);
});

test('monthly target stores first-day boundaries and assigns unique host users atomically', async () => {
  const { service, state } = fixture();
  const result = await service.create(actor, monthly);
  assert.equal(result.target.startMonth, moment.tz('2026-12-01', 'Asia/Kolkata').unix());
  assert.equal(result.target.endMonth, moment.tz('2027-01-01', 'Asia/Kolkata').unix());
  assert.equal(result.target.startDate, null);
  assert.equal(result.target.endDate, null);
  assert.deepEqual(result.target.userIds, [47, 90]);
  assert.deepEqual(state.checks[0].ids, [47, 90]);
  assert.equal(state.checks[0].hostId, 7);
  assert.deepEqual(state.assignments.map((row) => row.userId), [47, 90]);
  assert.equal(result.target.totalOrderAmount, 99.99);
});

test('invalid period, ranges, users and metrics are rejected', async () => {
  const { service, state } = fixture();
  for (const body of [
    { ...daily, targetPeriod: undefined }, { ...daily, targetPeriod: 'WEEKLY' },
    { ...daily, startDate: '' }, { ...daily, startDate: '2026-02-29' },
    { ...daily, endDate: '2026-12-16' }, { ...monthly, startMonth: '2026-13' },
    { ...monthly, endMonth: '2026-11' }, { ...monthly, startMonth: '2026-1' },
    { ...daily, applicableToAllUsers: 1 }, { ...monthly, userIds: [] },
    { ...monthly, userIds: [47, '90'] }, { ...monthly, userIds: [999] },
    ...['totalOrders', 'totalOrderAmount', 'totalVisits', 'totalNewCustomers'].flatMap((key) => [
      { ...daily, [key]: -1 }, { ...daily, [key]: '0' }, { ...daily, [key]: Infinity },
      { ...daily, [key]: undefined },
    ]),
  ]) {
    await assert.rejects(service.create(actor, body), (error) => error.statusCode === 400);
  }
  assert.equal(state.targets.length, 0);
});

test('assignment failure rolls back the target and propagates the error', async () => {
  const { service, state, repo } = fixture();
  const failure = new Error('assignment insert failed');
  repo.createAssignments = async () => { throw failure; };
  await assert.rejects(service.create(actor, monthly), (error) => error === failure);
  assert.deepEqual(state.targets, []);
});

test('repository validates users in the authenticated host and locks them in ID order', async (t) => {
  const find = t.mock.method(User, 'findAll', async () => []);
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  await new TargetRepository().findUsers(7, [47, 90], transaction);
  const query = find.mock.calls[0].arguments[0];
  assert.equal(query.where.hostId, 7);
  assert.equal(query.where.isDeleted, 0);
  assert.deepEqual(query.where.id[Op.in], [47, 90]);
  assert.deepEqual(query.order, [['id', 'ASC']]);
  assert.equal(query.lock, 'UPDATE');
  assert.equal(query.transaction, transaction);
});

test('create route uses authenticated identity and returns the standard response', async (t) => {
  const create = t.mock.method(service, 'create', async () => ({ target: { id: 1 } }));
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await controller.create({ user: { hostId: '7', id: '8' }, body: daily }, res, assert.ifError);
  assert.deepEqual(create.mock.calls[0].arguments[0], actor);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, {
    success: true, message: 'Target created successfully', data: { target: { id: 1 } },
  });
  assert.ok(routes.stack.some((layer) => layer.route?.path === '/create' && layer.route.methods.post));
});

test('migration can resume after MySQL DDL and prevents destructive rollback', async () => {
  const tables = new Map([['wd_hosts', {}], ['wd_users', {}]]);
  const indexes = new Map();
  let constraint = false;
  let failOnce = true;
  let hasRows = false;
  const queryInterface = {
    showAllTables: async () => [...tables.keys()],
    createTable: async (name, columns) => { tables.set(name, columns); },
    showIndex: async (name) => indexes.get(name) || [],
    addIndex: async (table, fields, options) => {
      if (table === 'wd_employee_target_assignments' && failOnce) {
        failOnce = false;
        throw new Error('interrupted');
      }
      indexes.set(table, [...(indexes.get(table) || []), { name: options.name, fields }]);
    },
    dropTable: async (table) => { tables.delete(table); },
    sequelize: {
      query: async (sql) => {
        if (sql.startsWith('SELECT CONSTRAINT_NAME')) return [constraint ? [{}] : []];
        if (sql.startsWith('ALTER TABLE')) { constraint = true; return []; }
        if (sql.startsWith('SELECT 1')) return [hasRows ? [{}] : []];
        throw new Error('Unexpected query');
      },
    },
  };
  await assert.rejects(migration.up(queryInterface), /interrupted/);
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.ok(constraint);
  assert.equal(tables.get('wd_employee_targets').startMonth.type.toString(), 'BIGINT');
  assert.equal(indexes.get('wd_employee_target_assignments').length, 2);
  hasRows = true;
  await assert.rejects(migration.down(queryInterface), /contains records/);
  assert.ok(tables.has('wd_employee_targets'));
  hasRows = false;
  await migration.down(queryInterface);
  assert.equal(tables.has('wd_employee_targets'), false);
  assert.equal(tables.has('wd_employee_target_assignments'), false);
});

require('ts-node/register/transpile-only');
process.env.JWT_SECRET = 'admin-leave-scope-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models');
const adminRoutes = require('../../src/routes/v1/admin/leaves.routes').default;
const appRoutes = require('../../src/routes/v1/app/leaves.routes').default;
const configService = require('../../src/modules/leave/services/employee-leave-config.service').default;
const balanceService = require('../../src/modules/leave/services/leave-balance.service').default;
const approvalService = require('../../src/modules/leave/services/leave-request-approval.service').default;
const approvalRepository = require('../../src/modules/leave/repositories/leave-request-approval.repository').default;
const { LeaveRequestApprovalRepository } = require('../../src/modules/leave/repositories/leave-request-approval.repository');
const dashboardCache = require('../../src/modules/dashboard/services/dashboard-cache-invalidation.service').default;

const leader = { id: 9, hostId: 7, roleId: 3 };
const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [22, 23] };
const admin = { ...context, isAdminUser: true };
const access = { allowedUserIds: [22, 23] };

test.after(async () => db.sequelize.close());

function route(router, path) {
  return router.stack.find((layer) => layer.route?.path === path).route.stack.at(-1).handle;
}

async function call(handler, body, requestContext = context) {
  let response;
  let error;
  const res = {
    status() { return this; },
    json(data) { response = data; },
  };
  await handler({ user: leader, context: requestContext, body }, res, (caught) => { error = caught; });
  return { response, error };
}

function database(t) {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`CREATE TABLE requests (id INTEGER, hostId INTEGER, userId INTEGER, isDeleted INTEGER);
    INSERT INTO requests VALUES (1, 7, 22, 0), (2, 7, 99, 0), (3, 7, 23, 0), (4, 8, 22, 0);`);
  const matches = (where) => {
    const sql = db.sequelize.getQueryInterface().queryGenerator.whereQuery(where);
    return memory.prepare(`SELECT id, userId FROM requests ${sql} ORDER BY id`).all();
  };
  return matches;
}

test('employee leave configuration and balance routes enforce trusted scope', async (t) => {
  const routes = [
    ['/getEmployeeLeaveConfiguration', configService, 'getEmployeeLeaveConfiguration'],
    ['/updateEmployeeLeaveConfiguration', configService, 'updateEmployeeLeaveConfiguration'],
    ['/getEmployeeLeaveBalances', balanceService, 'getEmployeeLeaveBalances'],
    ['/getEmployeeBalanceForLeaveYear', balanceService, 'getEmployeeBalanceForLeaveYear'],
    ['/getBalanceByLeaveType', balanceService, 'getBalanceByLeaveType'],
    ['/getBalanceTransactionHistory', balanceService, 'getBalanceTransactionHistory'],
    ['/manualBalanceAdjustment', balanceService, 'manualBalanceAdjustment'],
  ];

  for (const [path, service, method] of routes) {
    const invoke = route(adminRoutes, path);
    const mocked = t.mock.method(service, method, async (payload) => payload);
    const body = { userId: '22', leaveYearId: 1, leaveTypeId: 1, quantity: 1, allowedUsers: [99] };
    const original = structuredClone(body);
    const allowed = await call(invoke, body);
    assert.equal(allowed.response.success, true, path);
    assert.deepEqual(body, original, path);

    assert.equal((await call(invoke, { ...body, userId: 99 })).error.code, 'USER_NOT_FOUND', path);
    assert.equal((await call(invoke, body, { ...context, allowedUsers: [] })).error.code, 'USER_NOT_FOUND', path);
    const missingContext = await call(invoke, body, null);
    assert.equal(missingContext.error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED', path);
    assert.equal((await call(invoke, body, { ...context, allowedUsers: [22, '99'] })).error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED', path);
    assert.equal(mocked.mock.callCount(), 1, path);
    assert.equal((await call(invoke, { ...body, userId: 99 }, admin)).response.success, true, path);
  }
});

test('bulk configuration rejects mixed and empty scopes before service calls', async (t) => {
  const update = t.mock.method(configService, 'bulkUpdateEmployeeLeaveConfiguration', async () => ({ count: 2 }));
  const invoke = route(adminRoutes, '/bulkUpdateEmployeeLeaveConfiguration');
  const mixed = { employees: [{ userId: '22' }, { userId: 99 }] };
  assert.equal((await call(invoke, mixed)).error.code, 'USER_NOT_FOUND');
  assert.equal((await call(invoke, { employees: [{ userId: 22 }] }, { ...context, allowedUsers: [] })).error.code, 'USER_NOT_FOUND');
  assert.equal((await call(invoke, mixed, null)).error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(update.mock.callCount(), 0);
  assert.equal((await call(invoke, { employees: [{ userId: '22' }, { userId: 23 }] })).response.success, true);
  assert.equal((await call(invoke, mixed, admin)).response.success, true);
  assert.equal(update.mock.callCount(), 2);
});

test('all approval routes forward context scope rather than body data', async (t) => {
  const routes = [
    ['/getLeaveRequests', 'listLeaveRequests'],
    ['/getLeaveRequestDetails', 'getLeaveRequestDetails'],
    ['/approveLeaveRequest', 'approveLeaveRequest'],
    ['/rejectLeaveRequest', 'rejectLeaveRequest'],
    ['/approveLeaveRequestV1', 'approveLeaveRequestV1'],
    ['/rejectLeaveRequestV1', 'rejectLeaveRequestV1'],
    ['/cancelLeaveRequestByApprover', 'cancelLeaveRequest'],
    ['/getLeaveRequestApprovalHistory', 'viewApprovalHistory'],
  ];
  for (const [path, method] of routes) {
    const mocked = t.mock.method(approvalService, method, async (payload) => payload);
    const body = { leaveRequestId: 1, userAccess: { allowedUserIds: null }, allowedUsers: [99] };
    const invoke = route(adminRoutes, path);
    const result = await call(invoke, body);
    assert.deepEqual(result.response.data.userAccess, access, path);
    assert.deepEqual(body.allowedUsers, [99], path);
    assert.equal((await call(invoke, body, null)).error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED', path);
    assert.equal(mocked.mock.callCount(), 1, path);
  }
});

test('approval list intersects employee filters before counting and pagination', async (t) => {
  const matches = database(t);
  t.mock.method(db.LeaveRequest, 'findAndCountAll', async (options) => {
    const rows = matches(options.where);
    return { count: rows.length, rows: rows.slice(options.offset, options.offset + options.limit) };
  });
  const repository = new LeaveRequestApprovalRepository();
  const params = { hostId: 7, page: 2, limit: 1, userAccess: access };
  const result = await repository.getPendingLeaveRequests(params);
  assert.equal(result.pagination.total, 2);
  assert.deepEqual(result.data.map((row) => row.id), [3]);
  assert.equal((await repository.getPendingLeaveRequests({ ...params, filter: { userId: 99 } })).pagination.total, 0);
  assert.equal((await repository.getPendingLeaveRequests({ ...params, userAccess: { allowedUserIds: [] } })).pagination.total, 0);
  assert.equal((await repository.getPendingLeaveRequests({ ...params, userAccess: { allowedUserIds: null } })).pagination.total, 3);
});

test('request detail and locked reads enforce scope including empty and admin scopes', async (t) => {
  const matches = database(t);
  const find = t.mock.method(db.LeaveRequest, 'findOne', async (options) => matches(options.where)[0] || null);
  const repository = new LeaveRequestApprovalRepository();
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  assert.equal((await repository.getLeaveRequestById(7, 1, access)).userId, 22);
  assert.equal(await repository.getLeaveRequestById(7, 2, access), null);
  assert.equal(await repository.getLeaveRequestById(7, 1, { allowedUserIds: [] }), null);
  assert.equal((await repository.getLeaveRequestById(7, 2, { allowedUserIds: null })).userId, 99);
  assert.equal(await repository.getLeaveRequestByIdForUpdate(7, 2, transaction, access), null);
  assert.equal(find.mock.calls.at(-1).arguments[0].transaction, transaction);
  assert.equal(find.mock.calls.at(-1).arguments[0].lock, 'UPDATE');
});

test('approval details and history do not expose inaccessible requests', async (t) => {
  const matches = database(t);
  t.mock.method(db.LeaveRequest, 'findOne', async (options) => matches(options.where)[0] || null);
  const users = t.mock.method(approvalRepository, 'getUserById', async () => ({}));
  const days = t.mock.method(approvalRepository, 'getLeaveRequestDays', async () => []);
  const history = t.mock.method(approvalRepository, 'getApprovalHistory', async () => []);
  const payload = { hostId: 7, userAccess: access, approverUserId: 9, approverRoleId: 3, leaveRequestId: 2 };
  for (const method of ['getLeaveRequestDetails', 'viewApprovalHistory']) {
    await assert.rejects(approvalService[method](payload), (error) => error.code === 'LEAVE_REQUEST_NOT_FOUND');
    await assert.rejects(
      approvalService[method]({ ...payload, leaveRequestId: 1, userAccess: { allowedUserIds: [] } }),
      (error) => error.code === 'LEAVE_REQUEST_NOT_FOUND'
    );
  }
  assert.equal(users.mock.callCount(), 0);
  assert.equal(days.mock.callCount(), 0);
  assert.equal(history.mock.callCount(), 0);
});

test('approval transitions reject inaccessible requests before writes and retain scope on reads', async (t) => {
  const matches = database(t);
  let status = 'PENDING';
  t.mock.method(db.LeaveRequest, 'findOne', async (options) => {
    const row = matches(options.where)[0];
    return row && { ...row, status, totalDays: 1, leaveYearId: 1, leaveTypeId: 1 };
  });
  const transaction = { LOCK: { UPDATE: 'UPDATE' }, commit: async () => {}, rollback: async () => {} };
  t.mock.method(db.sequelize, 'transaction', async () => transaction);
  t.mock.method(approvalRepository, 'getUserById', async (_hostId, id) =>
    id === 9 ? { isAdminUser: 0 } : { reportingManagerId: 9 });
  const update = t.mock.method(approvalRepository, 'updateLeaveRequestStatus', async () => {});
  const audit = t.mock.method(approvalRepository, 'createApprovalAudit', async () => {});
  const balance = t.mock.method(balanceService, 'applyBalanceChange', async () => {});
  t.mock.method(dashboardCache, 'invalidateOverview', async () => {});
  const details = t.mock.method(approvalService, 'getLeaveRequestDetails', async (payload) => payload);
  const payload = { hostId: 7, userAccess: access, approverUserId: 9, approverRoleId: 3, leaveRequestId: 2 };

  for (const method of ['approveLeaveRequest', 'approveLeaveRequestV1']) {
    await assert.rejects(approvalService[method](payload), (error) => error.code === 'LEAVE_REQUEST_NOT_FOUND');
    assert.equal(update.mock.callCount(), 0);
    assert.equal(audit.mock.callCount(), 0);
    assert.equal(balance.mock.callCount(), 0);
    status = 'APPROVED';
    await approvalService[method]({ ...payload, leaveRequestId: 1 });
    assert.deepEqual(details.mock.calls.at(-1).arguments[0].userAccess, access);
    assert.equal(update.mock.callCount(), 0);
    status = 'PENDING';
    await approvalService[method]({ ...payload, leaveRequestId: 1 });
    assert.deepEqual(update.mock.calls.at(-1).arguments[0].userAccess, access);
    assert.deepEqual(details.mock.calls.at(-1).arguments[0].userAccess, access);
    update.mock.resetCalls();
    audit.mock.resetCalls();
    balance.mock.resetCalls();
  }
});

test('app balance routes still use the authenticated user without admin context', async (t) => {
  const list = t.mock.method(balanceService, 'getEmployeeLeaveBalances', async (payload) => payload);
  const yearly = t.mock.method(balanceService, 'getEmployeeBalanceForLeaveYear', async (payload) => payload);
  const result = await call(route(appRoutes, '/getBalances'), { userId: 99 }, null);
  assert.equal(result.response.data.userId, 9);
  assert.equal(list.mock.calls[0].arguments[0].hostId, 7);
  const yearResult = await call(route(appRoutes, '/getBalancesByLeaveYear'), { leaveYearId: 2, userId: 99 }, null);
  assert.equal(yearResult.response.data.userId, 9);
  assert.equal(yearly.mock.calls[0].arguments[0].leaveYearId, 2);
});

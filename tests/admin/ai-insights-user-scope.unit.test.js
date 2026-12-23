require('ts-node/register/transpile-only');
process.env.JWT_SECRET = 'ai-insights-scope-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models');
const { AiInsightsController } = require('../../src/modules/ai-insights/controllers/ai-insights.controller');
const { AiInsightsService } = require('../../src/modules/ai-insights/services/ai-insights.service');
const { InsightExecutorService } = require('../../src/modules/ai-insights/services/insight-executor.service');
const { InsightFilterService } = require('../../src/modules/ai-insights/services/insight-filter.service');
const { AI_INSIGHTS_CONFIG } = require('../../src/modules/ai-insights/config/ai-insights.config');
const { AttendanceInsightHandler } = require('../../src/modules/ai-insights/handlers/attendance.handler');
const { VisitsInsightHandler } = require('../../src/modules/ai-insights/handlers/visits.handler');
const { OrdersInsightHandler } = require('../../src/modules/ai-insights/handlers/orders.handler');
const { PaymentsInsightHandler } = require('../../src/modules/ai-insights/handlers/payments.handler');
const { PerformanceInsightHandler } = require('../../src/modules/ai-insights/handlers/performance.handler');
const { FeedbackInsightHandler } = require('../../src/modules/ai-insights/handlers/feedback.handler');
const { DayoverInsightHandler } = require('../../src/modules/ai-insights/handlers/dayover.handler');
const { AttendanceInsightRepository } = require('../../src/modules/ai-insights/repositories/attendance-insight.repository');
const { VisitInsightRepository } = require('../../src/modules/ai-insights/repositories/visit-insight.repository');
const { OrderInsightRepository } = require('../../src/modules/ai-insights/repositories/order-insight.repository');
const { PaymentInsightRepository } = require('../../src/modules/ai-insights/repositories/payment-insight.repository');
const { PerformanceInsightRepository } = require('../../src/modules/ai-insights/repositories/performance-insight.repository');
const { FeedbackInsightRepository } = require('../../src/modules/ai-insights/repositories/feedback-insight.repository');
const { DayoverInsightRepository } = require('../../src/modules/ai-insights/repositories/dayover-insight.repository');

test.after(async () => db.sequelize.close());

const range = {
  startDate: '2026-01-01', endDate: '2026-01-02',
  startDateTime: '2026-01-01T00:00:00.000Z', endDateTime: '2026-01-02T23:59:59.000Z',
  timezone: 'UTC',
};
const date = { type: 'preset', value: 'today' };
const leaderAccess = { allowedUserIds: [22, 23] };

function createService(executor, filterService = { validateFilters: async () => {} }) {
  return new AiInsightsService(
    executor,
    { getHostTimezone: async () => 'UTC', resolveDateRange: () => range },
    filterService,
    { validateInsightAccess: async () => {}, validateAccess: async () => {} }
  );
}

test('query controller uses trusted context and rejects missing or malformed access', async () => {
  const calls = [];
  const controller = new AiInsightsController({ executeInsight: async (payload) => { calls.push(payload); return {}; } });
  const body = { insightId: 'orders.total', filters: { date }, allowedUsers: [99], userAccess: { allowedUserIds: null } };
  const req = { user: { hostId: 7, id: 9 }, body, context: { isAdminUser: false, isTeamLeader: true, allowedUsers: [22, 23] } };
  const res = { status() { return this; }, json() {} };
  await controller.executeInsight(req, res, (error) => { throw error; });
  assert.deepEqual(calls[0].userAccess, leaderAccess);
  assert.deepEqual(body.allowedUsers, [99]);
  let error;
  await controller.executeInsight({ ...req, context: undefined }, res, (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  await controller.executeInsight({ ...req, context: { ...req.context, allowedUsers: [22, '99'] } }, res,
    (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(calls.length, 1);
});

test('every configured insight forwards scoped employees and preserves admin filters', async () => {
  const calls = [];
  const metrics = new Set([
    'getAverageWorkingHours', 'getCompletedVisitsCount', 'getCancelledVisitsCount',
    'getAverageVisitsPerEmployee', 'getHighestOrderValue', 'getTotalOrders', 'getTotalOrderValue',
    'getTotalPayments', 'getTotalPaymentValue', 'getTotalFeedback', 'getCompletedDayoversCount',
    'getDayoverCompletionRate',
  ]);
  const repository = new Proxy({}, {
    get(_target, method) {
      return async (params) => {
        calls.push({ method, params });
        if (method === 'getAverageRating') return null;
        return metrics.has(method) ? 0 : [];
      };
    },
  });
  const executor = new InsightExecutorService(
    new AttendanceInsightHandler(repository), new VisitsInsightHandler(repository),
    new OrdersInsightHandler(repository), new PaymentsInsightHandler(repository),
    new PerformanceInsightHandler(repository), new FeedbackInsightHandler(repository),
    new DayoverInsightHandler(repository)
  );
  const service = createService(executor);
  const questions = AI_INSIGHTS_CONFIG.flatMap((category) => category.questions);
  for (const question of questions) {
    for (const [userAccess, expected] of [
      [leaderAccess, [22, 23]], [{ allowedUserIds: [] }, []], [{ allowedUserIds: null }, undefined],
    ]) {
      const before = calls.length;
      const result = await service.executeInsight({
        hostId: 7, userId: 9, userAccess, request: { insightId: question.id, filters: { date } },
      });
      assert.equal(calls.length, before + 1, question.id);
      assert.deepEqual(calls.at(-1).params.employeeIds, expected, question.id);
      assert.equal(result.result.type, question.resultType, question.id);
      assert.deepEqual(result.filters, { date }, question.id);
    }
  }
  for (const [userAccess, selected, expected] of [
    [leaderAccess, [22, 99], [22]], [leaderAccess, [99], []],
    [leaderAccess, [], [22, 23]], [{ allowedUserIds: null }, [], undefined],
    [{ allowedUserIds: null }, [99], [99]],
  ]) {
    const filters = { date, employees: { ids: selected } };
    const result = await service.executeInsight({
      hostId: 7, userId: 9, userAccess, request: { insightId: 'orders.top_employee', filters },
    });
    assert.deepEqual(calls.at(-1).params.employeeIds, expected);
    assert.deepEqual(result.filters, filters);
  }
});

test('employee filter validation still enforces the authenticated host', async (t) => {
  const count = t.mock.method(db.User, 'count', async () => 0);
  const filters = new InsightFilterService();
  const question = AI_INSIGHTS_CONFIG.flatMap((category) => category.questions)
    .find((item) => item.id === 'orders.top_employee');
  await assert.rejects(filters.validateFilters({
    hostId: 7, question, filters: { date, employees: { ids: [99] } },
  }), (error) => error.code === 'ACCESS_DENIED');
  assert.equal(count.mock.callCount(), 1);
});

test('every repository query scopes users before ranking and aggregation', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE users (id INTEGER, hostId INTEGER, isDeleted INTEGER, isFieldAppUser INTEGER, accountStatus TEXT, name TEXT, employeeCode TEXT);
    CREATE TABLE events (id INTEGER, hostId INTEGER, userId INTEGER, isDeleted INTEGER, attendanceTime INTEGER, checkInTime INTEGER, checkOutTime INTEGER, orderTime INTEGER, paymentDate INTEGER, feedbackTime INTEGER, dayoverTime INTEGER, reportDate INTEGER, attendanceStatus TEXT, amount INTEGER);
    INSERT INTO users VALUES (22,7,0,1,'ACTIVE','Allowed','A'), (23,7,0,1,'ACTIVE','Absent','B'),
      (99,7,0,1,'ACTIVE','Other','C'), (44,8,0,1,'ACTIVE','Other host','D');
    INSERT INTO events VALUES (1,7,22,0,1767226200,1767226200,1,1767226200,1767226200,1767226200,1,1767226200,'Present',10),
      (2,7,99,0,1767226200,1767226200,1,1767226200,1767226200,1767226200,1,1767226200,'Present',100),
      (3,8,44,0,1767226200,1767226200,1,1767226200,1767226200,1767226200,1,1767226200,'Present',1000);
  `);
  let expectedIds;
  const queries = [];
  const select = (where, table) => {
    const sql = db.sequelize.getQueryInterface().queryGenerator.whereQuery(where);
    const rows = memory.prepare(`SELECT * FROM ${table} ${sql}`).all();
    const ids = rows.map((row) => row.userId ?? row.id);
    if (expectedIds !== undefined) assert.ok(ids.every((id) => expectedIds.includes(id)), sql);
    queries.push({ table, ids });
    return rows;
  };
  t.mock.method(db.User, 'findAll', async ({ where }) => select(where, 'users'));
  for (const model of [db.Attendance, db.Visit, db.Order, db.Payment, db.Feedback, db.UserDailySummary]) {
    t.mock.method(model, 'findAll', async ({ where }) => select(where, 'events').map((row) => ({
      ...row, employeeName: `User ${row.userId}`, employeeCode: String(row.userId),
      earliestTime: row.attendanceTime, latestTime: row.attendanceTime, firstAttendanceTime: row.attendanceTime,
      visitCount: 1, feedbackCount: 1, totalOrders: 1, totalPayments: 1,
      totalOrderValue: row.amount, totalPaymentValue: row.amount, value: row.amount,
    })));
  }
  for (const model of [db.Attendance, db.Visit, db.Order, db.Payment, db.Feedback]) {
    t.mock.method(model, 'count', async ({ where }) => select(where, 'events').length);
  }
  for (const model of [db.Attendance, db.Order, db.Payment]) {
    t.mock.method(model, 'findOne', async ({ where }) => {
      const rows = select(where, 'events');
      const amount = rows.reduce((sum, row) => sum + row.amount, 0);
      return { averageWorkingHours: rows.length, highestOrderValue: Math.max(0, ...rows.map((row) => row.amount)),
        totalOrderValue: amount, totalPaymentValue: amount };
    });
  }

  const attendance = new AttendanceInsightRepository();
  const visits = new VisitInsightRepository();
  const orders = new OrderInsightRepository();
  const payments = new PaymentInsightRepository();
  const performance = new PerformanceInsightRepository();
  const feedback = new FeedbackInsightRepository();
  const dayover = new DayoverInsightRepository();
  const cases = [
    [attendance, ['getEarliestAttendance', 'getLatestAttendance', 'getPresentEmployees', 'getAbsentEmployees', 'getAverageWorkingHours']],
    [visits, ['getTopEmployeesByVisits', 'getCompletedVisitsCount', 'getAverageVisitsPerEmployee']],
    [orders, ['getTopEmployeesByOrderValue', 'getHighestOrderValue', 'getTotalOrders', 'getTotalOrderValue']],
    [payments, ['getTopEmployeesByPaymentAmount', 'getTotalPayments', 'getTotalPaymentValue']],
    [performance, ['getBestPerformers', 'getLowestPerformers', 'getMostImproved', 'getTopVisitPerformers', 'getTopOrderPerformers', 'getTopPaymentPerformers']],
    [feedback, ['getTotalFeedback', 'getTopEmployeesByFeedbackCount']],
    [dayover, ['getCompletedDayoversCount', 'getPendingDayoverEmployees', 'getDayoverCompletionRate']],
  ];
  for (const employeeIds of [[22, 23], []]) {
    expectedIds = employeeIds;
    for (const [repository, methods] of cases) {
      for (const method of methods) {
        const before = queries.length;
        const result = await repository[method]({ hostId: 7, ...range, employeeIds, limit: 5 });
        assert.ok(queries.length > before, method);
        if (!employeeIds.length) {
          if (Array.isArray(result)) assert.deepEqual(result, [], method);
          else assert.equal(result, 0, method);
        }
      }
    }
  }
  expectedIds = undefined;
  assert.equal(await orders.getTotalOrderValue({ hostId: 7, ...range }), 110);
  assert.equal(await orders.getTotalOrderValue({ hostId: 7, ...range, employeeIds: [22, 23] }), 10);
  const absent = await attendance.getAbsentEmployees({ hostId: 7, ...range, employeeIds: [22, 23] });
  assert.deepEqual(absent.map((item) => item.employee.id), [23]);
});

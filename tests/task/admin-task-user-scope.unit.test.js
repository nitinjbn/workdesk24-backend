require('ts-node/register/transpile-only');
process.env.JWT_SECRET = 'admin-task-scope-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/models');
const { TaskService } = require('../../src/modules/task/services/task.service');
const { TaskRepository } = require('../../src/modules/task/repositories/task.repository');
const { TaskCategoryRepository } = require('../../src/modules/task/repositories/task-category.repository');
const routes = require('../../src/routes/v1/admin/tasks.routes').default;
const taskService = require('../../src/modules/task/services/task.service').default;
const categoryService = require('../../src/modules/task/services/task-category.service').default;

test.after(async () => { await db.sequelize.close(); });

const context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [22, 23] };
const leader = { id: 9, hostId: 7, isAdminUser: 0, isTeamLeader: 1 };
const access = { allowedUserIds: [22, 23] };
const actor = { hostId: 7, userId: 9, isAdmin: true, userAccess: access };

function route(path) {
  return routes.stack.find((layer) => layer.route?.path === path).route.stack.at(-1).handle;
}

test('admin task routes pass trusted context and reject a missing context', async (t) => {
  const create = t.mock.method(taskService, 'createTask', async (payload) => payload);
  const body = { title: 'Task', userAccess: { allowedUserIds: null }, allowedUsers: [999], assignedToUserId: 22 };
  let response;
  await route('/createTask')({ user: leader, context, body }, { json: (data) => { response = data; } }, (error) => { throw error; });
  assert.deepEqual(response.data.userAccess, access);
  assert.deepEqual(body.allowedUsers, [999]);
  let error;
  await route('/createTask')({ user: leader, body }, { json() {} }, (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(create.mock.callCount(), 1);
  const appRoute = require('../../src/routes/v1/app/tasks.routes').default.stack
    .find((layer) => layer.route?.path === '/createTask').route.stack.at(-1).handle;
  await appRoute({ user: leader, body }, { json: (data) => { response = data; } }, (caught) => { throw caught; });
  assert.equal(response.data.userAccess, undefined);
  assert.equal(response.data.isAdmin, false);
});

test('category count requests receive trusted admin scope', async (t) => {
  const list = t.mock.method(categoryService, 'list', async (payload) => payload);
  let response;
  const body = { userAccess: { allowedUserIds: null } };
  await route('/task-categories/list')({ user: leader, context, body },
    { json: (data) => { response = data; } }, (error) => { throw error; });
  assert.deepEqual(response.data.userAccess, access);
  assert.equal(list.mock.callCount(), 1);
});

test('task list and Kanban intersect filters with scope before pagination', async (t) => {
  const query = t.mock.method(db.Task, 'findAndCountAll', async () => ({ rows: [], count: 0 }));
  const kanban = t.mock.method(db.Task, 'findAll', async () => []);
  const repository = new TaskRepository();
  const params = {
    hostId: 7, userId: 9, isAdmin: true, userAccess: access,
    filters: { assignedToUserId: 99, overdueOnly: true },
    sortBy: 'createdAt', sortOrder: 'DESC', overdueCutoff: 100, page: 2, limit: 5,
  };
  await repository.listTasks(params);
  const options = query.mock.calls[0].arguments[0];
  assert.equal(options.where[Op.and][0].assignedToUserId, 99);
  assert.equal(options.where[Op.and][0][Op.and].length, 2);
  assert.deepEqual(options.where[Op.and][1], { assignedToUserId: { [Op.in]: [22, 23] } });
  assert.equal(options.offset, 5);
  assert.equal(options.limit, 5);
  await repository.getKanbanTasks({ ...params, userAccess: { allowedUserIds: [] } });
  assert.deepEqual(kanban.mock.calls[0].arguments[0].where[Op.and][0][Op.and][1],
    { assignedToUserId: { [Op.in]: [] } });
  await repository.listTasks({ ...params, userAccess: { allowedUserIds: null } });
  assert.equal(query.mock.calls[1].arguments[0].where.assignedToUserId, 99);
  await repository.listTasks({ ...params, filters: { assignedToUserId: [22, 99] } });
  const whereSql = db.sequelize.getQueryInterface().queryGenerator.whereQuery(query.mock.calls[2].arguments[0].where);
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`CREATE TABLE tasks (hostId INTEGER, isDeleted INTEGER, assignedToUserId INTEGER);
    INSERT INTO tasks VALUES (7, 0, 22), (7, 0, 99), (8, 0, 22);`);
  assert.deepEqual(memory.prepare(`SELECT assignedToUserId FROM tasks ${whereSql}`).all()
    .map((row) => row.assignedToUserId), [22]);
});

test('individual task lookups include the assigned-user scope', async (t) => {
  const find = t.mock.method(db.Task, 'findOne', async () => null);
  const repository = new TaskRepository();
  await repository.getTask(7, 101, undefined, false, access);
  assert.deepEqual(find.mock.calls[0].arguments[0].where[Op.and], [
    { hostId: 7, id: 101, isDeleted: 0 },
    { assignedToUserId: { [Op.in]: [22, 23] } },
  ]);
});

test('dashboard aggregates SQL only for allowed assignees', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE wd_tasks (hostId INTEGER, assignedToUserId INTEGER, status TEXT, dueAt INTEGER, isDeleted INTEGER, priority TEXT);
    CREATE TABLE wd_users (id INTEGER, hostId INTEGER, name TEXT, profileImageUrl TEXT, isDeleted INTEGER);
    INSERT INTO wd_users VALUES (22, 7, 'Allowed', NULL, 0), (99, 7, 'Other', NULL, 0);
    INSERT INTO wd_tasks VALUES
      (7, 22, 'PENDING', 50, 0, 'HIGH'), (7, 99, 'COMPLETED', 50, 0, 'LOW'),
      (8, 22, 'PENDING', 50, 0, 'HIGH');
  `);
  t.mock.method(db.sequelize, 'query', async (sql, { replacements }) => {
    const ids = replacements.allowedUserIds;
    if (ids?.length) sql = sql.replace(':allowedUserIds', ids.map((_, index) => `:allowed${index}`).join(', '));
    const names = new Set([...sql.matchAll(/:(\w+)/g)].map((match) => match[1]));
    const params = Object.fromEntries([...names].map((name) => [
      name, name.startsWith('allowed') ? ids[Number(name.slice(7))] : replacements[name],
    ]));
    return memory.prepare(sql).all(params);
  });
  const repository = new TaskRepository();
  const scoped = await repository.getDashboardStats(7, 100, access);
  assert.deepEqual(scoped.map((row) => row.userId), [22]);
  assert.equal(scoped[0].assignedCount, 1);
  assert.deepEqual(await repository.getDashboardStats(7, 100, { allowedUserIds: [] }), []);
  assert.equal((await repository.getDashboardStats(7, 100, { allowedUserIds: null })).length, 2);
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  const service = new TaskService(repository);
  assert.equal((await service.getDashboardStats(actor)).summary.totalTasks, 1);
  assert.equal((await service.getDashboardStats({ ...actor, userAccess: { allowedUserIds: [] } })).summary.totalTasks, 0);
  assert.equal((await service.getDashboardStats({ ...actor, userAccess: { allowedUserIds: null } })).summary.totalTasks, 2);
});

test('task category list and detail count only permitted tasks while categories remain shared', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE wd_task_categories (id INTEGER, hostId INTEGER);
    CREATE TABLE wd_tasks (hostId INTEGER, taskCategoryId INTEGER, assignedToUserId INTEGER);
    INSERT INTO wd_task_categories VALUES (1, 7), (2, 7);
    INSERT INTO wd_tasks VALUES (7, 1, 22), (7, 1, 99), (8, 1, 22), (7, 2, 99);
  `);
  const evaluate = (options) => memory.prepare(
    `SELECT TaskCategory.id, ${options.attributes.include[0][0].val} AS taskCount FROM wd_task_categories AS TaskCategory ORDER BY id`
  ).all().map((row) => ({ ...row }));
  t.mock.method(db.TaskCategory, 'findAndCountAll', async (options) => ({ rows: evaluate(options), count: 2 }));
  t.mock.method(db.TaskCategory, 'findOne', async (options) => evaluate(options)[0]);
  const repository = new TaskCategoryRepository();
  const params = { hostId: 7, sortBy: 'name', sortOrder: 'ASC', userAccess: access };
  assert.deepEqual((await repository.list(params)).rows, [{ id: 1, taskCount: 1 }, { id: 2, taskCount: 0 }]);
  assert.equal((await repository.detail(7, 1, { allowedUserIds: [] })).taskCount, 0);
  assert.equal((await repository.detail(7, 1, { allowedUserIds: null })).taskCount, 2);
});

test('every task operation rejects an out-of-scope task or assignee', async () => {
  const transaction = { async commit() {}, async rollback() {} };
  const task = { id: 101, hostId: 7, assignedToUserId: 99, status: 'PENDING', isDeleted: 0 };
  const repository = { async getTask() { return task; } };
  const service = new TaskService(repository, async () => transaction);
  const payload = { ...actor, taskId: 101 };
  const actions = [
    () => service.getTaskDetails(payload),
    () => service.updateTask({ ...payload, title: 'Changed' }),
    () => service.assignTask({ ...payload, assignedToUserId: 22 }),
    () => service.startTask(payload),
    () => service.completeTask(payload),
    () => service.cancelTask(payload),
    () => service.updateTaskStatus({ ...payload, status: 'IN_PROGRESS' }),
    () => service.updateTags({ ...payload, tagIds: [] }),
    () => service.addComment({ ...payload, comment: 'Comment' }),
    () => service.addTaskCommentWithAttachment({ ...payload, comment: 'Comment' }),
    () => service.listComments(payload),
    () => service.listActivity(payload),
    () => service.listAttachments(payload),
    () => service.getAttachment({ ...payload, attachmentId: 1 }),
    () => service.uploadAttachment(payload),
  ];
  for (const action of actions) await assert.rejects(action(), { statusCode: 404 });
  await assert.rejects(service.createTask({ ...actor, title: 'Task', assignedToUserId: 99, taskCategoryId: 1 }),
    { code: 'TASK_ASSIGNEE_FORBIDDEN' });
  task.assignedToUserId = 22;
  await assert.rejects(service.assignTask({ ...payload, assignedToUserId: 99 }),
    { code: 'TASK_ASSIGNEE_FORBIDDEN' });
  await assert.rejects(service.getTaskDetails({ ...payload, userAccess: { allowedUserIds: [] } }), { statusCode: 404 });
});

test('scoped comment writes recheck the locked task before insertion', async () => {
  const transaction = { async commit() {}, async rollback() {} };
  let lookups = 0;
  let inserted = false;
  const repository = {
    async getTask() { return { id: 101, assignedToUserId: ++lookups === 1 ? 22 : 99 }; },
    async createComment() { inserted = true; },
  };
  const service = new TaskService(repository, async () => transaction);
  await assert.rejects(service.addComment({ ...actor, taskId: 101, comment: 'Comment' }), { statusCode: 404 });
  assert.equal(inserted, false);
});

test('team leaders can create and reassign tasks within their scope', async () => {
  const transaction = { async commit() {}, async rollback() {} };
  let task;
  const repository = {
    async lockTaskCategory() { return { isEnabled: 1, taskNumberPrefix: 'TASK', nextTaskNumber: 1 }; },
    async findAssignee(_hostId, id) { return { id }; },
    async createTask(data) { task = { id: 101, ...data }; return task; },
    async createLog() {},
    async advanceTaskNumber() {},
    async getTask() { return task; },
    async updateTask(value, changes) { Object.assign(value, changes); },
  };
  const notifications = { async notifyTaskCreated() {}, async notifyTaskReassigned() {} };
  const service = new TaskService(repository, async () => transaction, notifications);
  const created = await service.createTask({ ...actor, title: 'Task', assignedToUserId: 22, taskCategoryId: 1 });
  assert.equal(created.task.assignedToUserId, 22);
  const reassigned = await service.assignTask({ ...actor, taskId: 101, assignedToUserId: 23 });
  assert.equal(reassigned.task.assignedToUserId, 23);
});

test('authenticated admin routes enforce leader scope without restricting admins', async (t) => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const jwt = require('jsonwebtoken');
  const { once } = require('node:events');
  const users = require('../../src/modules/auth/repositories/user.repository').default;
  const authService = require('../../src/modules/auth/services/auth.service').default;
  const { authMiddleware, requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
  const { requireAdminCsrfToken } = require('../../src/shared/middleware/csrf.middleware');
  const { loadAdminAccessContext } = require('../../src/shared/middleware/admin-access-context.middleware');
  const { getAdminCsrfCookieName } = require('../../src/shared/utils/auth-cookie.util');
  const { errorHandler } = require('../../src/shared/middleware/error-handler.middleware');
  let user = { ...leader, accountStatus: 'ACTIVE' };
  let allowed = [22];
  t.mock.method(users, 'findById', async () => user);
  t.mock.method(authService, 'getReportHierarchyIds', async () => allowed);
  t.mock.method(db.HostSettings, 'findAll', async () => []);
  const repository = {
    async getTask(_hostId, taskId) {
      return { id: taskId, hostId: 7, assignedToUserId: taskId === 1 ? 22 : 99 };
    },
    async getComments() { return { rows: [], count: 0 }; },
    async getAttachments() { return { rows: [], count: 0 }; },
    async getLogs() { return { rows: [], count: 0 }; },
  };
  const service = new TaskService(repository);
  t.mock.method(taskService, 'getTaskDetails', service.getTaskDetails.bind(service));
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/tasks', authMiddleware, requireAdminRole, requireAdminCsrfToken, loadAdminAccessContext, routes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const token = jwt.sign({ userId: 9, tokenType: 'access' }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const send = async (taskId) => fetch(`http://127.0.0.1:${server.address().port}/tasks/getTaskDetails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      Cookie: `${getAdminCsrfCookieName()}=csrf`, 'x-csrf-token': 'csrf',
    },
    body: JSON.stringify({ taskId, userAccess: { allowedUserIds: null } }),
  });
  assert.equal((await send(1)).status, 200);
  assert.equal((await send(2)).status, 404);
  allowed = [];
  assert.equal((await send(1)).status, 404);
  user = { ...user, isAdminUser: 1, isTeamLeader: 0 };
  assert.equal((await send(2)).status, 200);
});

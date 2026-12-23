require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { AttendanceSite, sequelize } = require('../../src/models');
const { GeoFencingController } = require('../../src/modules/geo-fencing/controllers/geo-fencing.controller');
const service = require('../../src/modules/geo-fencing/services/geo-fencing.service').default;
const repository = require('../../src/modules/geo-fencing/repositories/geo-fencing.repository').default;
const hostSettings = require('../../src/shared/utils/host-settings.util');

test.after(async () => sequelize.close());

test('controller takes access scope and host from trusted context without changing the body', async (t) => {
  const getSites = t.mock.method(service, 'getAttendanceSites', async () => ({ attendanceSites: [] }));
  const body = { hostId: 99, allowedUsers: [99], isAdminUser: true };
  const req = {
    body,
    user: { hostId: 7 },
    context: { isAdminUser: false, isTeamLeader: true, allowedUsers: [1, 2] },
  };
  let response;
  const res = { json(value) { response = value; } };
  const controller = new GeoFencingController();
  await controller.getAttendanceSites(req, res, (error) => { throw error; });
  assert.deepEqual(getSites.mock.calls[0].arguments[1], { hostId: 7, userAccess: { allowedUserIds: [1, 2] } });
  assert.deepEqual(body, { hostId: 99, allowedUsers: [99], isAdminUser: true });
  assert.deepEqual(response.data.attendanceSites, []);

  let error;
  await controller.getAttendanceSites({ ...req, context: undefined }, res, (caught) => { error = caught; });
  assert.equal(error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  assert.equal(getSites.mock.callCount(), 1);
});

test('service queries the authenticated host for leaders and preserves the admin host', async (t) => {
  const getSites = t.mock.method(repository, 'getAttendanceSites', async () => ({ data: [] }));
  const settings = t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => ({}));
  await service.getAttendanceSites({ hostId: 99 }, { hostId: 7, userAccess: { allowedUserIds: [1] } });
  assert.equal(getSites.mock.calls[0].arguments[0].hostId, 7);
  assert.deepEqual(getSites.mock.calls[0].arguments[0].userAccess, { allowedUserIds: [1] });
  assert.equal(settings.mock.calls[0].arguments[0], 7);
  await service.getAttendanceSites({ hostId: 99 }, { hostId: 7, userAccess: { allowedUserIds: null } });
  assert.equal(getSites.mock.calls[1].arguments[0].hostId, 99);
  assert.equal(settings.mock.calls[1].arguments[0], 99);
});

test('site filtering and pagination use distinct sites with matching allowed assignments', async (t) => {
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE sites (id INTEGER, hostId INTEGER, isDeleted INTEGER, siteName TEXT, isEnabled INTEGER);
    CREATE TABLE assignments (attendanceSiteId INTEGER, userId INTEGER, isDeleted INTEGER);
    INSERT INTO sites VALUES
      (1,7,0,'Shared',1), (2,7,0,'Team',1), (3,7,0,'Other',1),
      (4,7,0,'Empty',1), (5,8,0,'Other host',1), (6,7,1,'Deleted',1),
      (7,7,0,'Removed assignment',1);
    INSERT INTO assignments VALUES
      (1,1,0), (1,2,0), (1,9,0), (2,2,0), (3,9,0),
      (5,1,0), (6,1,0), (7,1,1);
  `);
  const generator = sequelize.getQueryInterface().queryGenerator;
  const execute = (options) => {
    const association = options.include[0];
    const siteWhere = generator.whereQuery(options.where);
    const assignmentWhere = generator.whereQuery(association.where);
    const sites = memory.prepare(`SELECT * FROM sites ${siteWhere} ORDER BY id`).all();
    const rows = sites.map((site) => ({
      id: site.id,
      siteUsers: memory.prepare(`SELECT userId FROM assignments ${assignmentWhere} AND attendanceSiteId = ? ORDER BY userId`).all(site.id)
        .map((row) => row.userId),
    })).filter((site) => !association.required || site.siteUsers.length > 0);
    return { rows: rows.slice(options.offset || 0, options.limit ? (options.offset || 0) + options.limit : undefined), count: rows.length };
  };
  const list = t.mock.method(AttendanceSite, 'findAll', async (options) => execute(options).rows);
  const paginated = t.mock.method(AttendanceSite, 'findAndCountAll', async (options) => {
    assert.equal(options.distinct, true);
    assert.equal(options.include[0].required, true);
    return execute(options);
  });
  const scope = { allowedUserIds: [1, 2] };
  const first = await repository.getAttendanceSites({ hostId: 7, userAccess: scope, page: 1, limit: 1 });
  const second = await repository.getAttendanceSites({ hostId: 7, userAccess: scope, page: 2, limit: 1 });
  assert.deepEqual(first.data, [{ id: 1, siteUsers: [1, 2] }]);
  assert.deepEqual(second.data, [{ id: 2, siteUsers: [2] }]);
  assert.equal(first.pagination.total, 2);
  assert.equal(first.pagination.totalPages, 2);
  const filtered = await repository.getAttendanceSites({ hostId: 7, userAccess: scope, filter: { siteName: 'Other' } });
  assert.deepEqual(filtered.data, []);
  const empty = await repository.getAttendanceSites({ hostId: 7, userAccess: { allowedUserIds: [] }, page: 1, limit: 5 });
  assert.deepEqual(empty.data, []);
  assert.equal(empty.pagination.total, 0);
  const admin = await repository.getAttendanceSites({ hostId: 7, userAccess: { allowedUserIds: null } });
  assert.deepEqual(admin.data.map((site) => site.id), [1, 2, 3, 4, 7]);
  assert.deepEqual(admin.data[0].siteUsers, [1, 2, 9]);
  assert.equal(list.mock.calls.at(-1).arguments[0].include[0].required, false);
  assert.equal(paginated.mock.callCount(), 3);
});

test('Sequelize applies the scoped assignment before LIMIT and counts distinct sites', async (t) => {
  const queries = [];
  t.mock.method(sequelize, 'query', async (sql, options) => {
    queries.push(sql);
    return options.plain ? { count: 2 } : [];
  });
  const result = await repository.getAttendanceSites({
    hostId: 7, userAccess: { allowedUserIds: [1, 2] }, page: 1, limit: 1,
  });
  assert.equal(result.pagination.total, 2);
  const count = queries.find((sql) => sql.includes('count(DISTINCT'));
  const list = queries.find((sql) => sql.includes('LIMIT 0, 1'));
  assert.match(count, /INNER JOIN `wd_user_attendance_sites`/);
  assert.match(count, /`siteUsers`\.`userId` IN \(1, 2\)/);
  assert.match(list, /`siteUsers`\.`userId` IN \(1, 2\).*LIMIT 1.*LIMIT 0, 1/);
});

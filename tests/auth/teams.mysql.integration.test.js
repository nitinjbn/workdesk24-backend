const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');

test('isolated MySQL verifies team migration, persistence, uniqueness, ownership and concurrent membership', {
  skip: !process.env.TEAM_TEST_MYSQL_SOCKET ? 'Requires TEAM_TEST_MYSQL_SOCKET for an isolated MySQL instance' : false,
}, async (t) => {
  const database = `wd_team_test_${randomUUID().replaceAll('-', '')}`;
  const options = {
    dialect: 'mysql', dialectOptions: { socketPath: process.env.TEAM_TEST_MYSQL_SOCKET },
    logging: false, pool: { max: 5, min: 0, idle: 1000 },
  };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let db;
  let applicationDb;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    const qi = db.getQueryInterface();
    await qi.createTable('wd_hosts', { id: { type: Sequelize.BIGINT, primaryKey: true } });
    await qi.createTable('wd_users', {
      id: { type: Sequelize.BIGINT, primaryKey: true },
      hostId: { type: Sequelize.BIGINT, allowNull: false },
      name: { type: Sequelize.STRING(100), allowNull: false },
      employeeCode: { type: Sequelize.STRING(20) },
      reportingManagerId: { type: Sequelize.BIGINT },
      isTeamLeader: { type: Sequelize.TINYINT, defaultValue: 0 },
      accountStatus: { type: Sequelize.STRING(20), defaultValue: 'ACTIVE' },
      isDeleted: { type: Sequelize.TINYINT, defaultValue: 0 },
      deletedAt: { type: Sequelize.BIGINT },
      updatedAt: { type: Sequelize.BIGINT },
    });
    await db.query('INSERT INTO wd_hosts (id) VALUES (7), (8)');
    await db.query("INSERT INTO wd_users (id, hostId, name) VALUES (20, 8, 'Foreign Leader'), (21, 7, 'Leader'), (22, 7, 'Local'), (23, 8, 'Foreign'), (24, 7, 'Local Two')");
    const migration = require('../../src/migrations/20261128090000-create-team-tables');
    await migration.up(qi, Sequelize);
    await migration.up(qi, Sequelize);
    const teamLeaderMigration = require('../../src/migrations/20261223100000-add-team-leader-to-wd-teams');
    await teamLeaderMigration.up(qi);
    await teamLeaderMigration.up(qi);
    const teamCreatorMigration = require('../../src/migrations/20261225095000-add-created-by-to-wd-teams');
    await teamCreatorMigration.up(qi);
    await teamCreatorMigration.up(qi);

    process.env.NODE_ENV = 'test';
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '3306';
    process.env.DB_NAME_TEST = database;
    const models = require('../../src/models');
    applicationDb = models.sequelize;
    t.mock.method(applicationDb, 'query', async () => { throw new Error('Unexpected shared database query'); });
    const { initTeam } = require('../../src/models/schemas/Team');
    const { initTeamMember } = require('../../src/models/schemas/TeamMember');
    const Team = initTeam(db);
    const TeamMember = initTeamMember(db);
    const User = models.User;
    User.init({
      id: { type: Sequelize.BIGINT, primaryKey: true },
      hostId: { type: Sequelize.BIGINT },
      name: { type: Sequelize.STRING(100) },
      employeeCode: { type: Sequelize.STRING(20) },
      reportingManagerId: { type: Sequelize.BIGINT },
      isTeamLeader: { type: Sequelize.TINYINT },
      accountStatus: { type: Sequelize.STRING(20) },
      isDeleted: { type: Sequelize.TINYINT },
      deletedAt: { type: Sequelize.BIGINT },
      updatedAt: { type: Sequelize.BIGINT },
    }, { sequelize: db, tableName: 'wd_users', timestamps: false });
    Team.associate({ Host: models.Host, TeamMember, User: models.User });
    TeamMember.associate({ Host: models.Host, Team, User: models.User });
    const { TeamRepository } = require('../../src/modules/auth/repositories/team.repository');
    const { TeamService } = require('../../src/modules/auth/services/team.service');
    const hostSettings = require('../../src/shared/utils/host-settings.util');
    const dateTimeSettings = {
      timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss',
    };
    t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => dateTimeSettings);
    const { formatDateTimeFieldsBySettings } = require('../../src/shared/utils/date-time-format.util');
    const service = new TeamService(new TeamRepository(), () => db.transaction());
    const scope = { hostId: 7, isAdmin: true };
    const seedEmptyTeam = async (teamName, hostId = 7) => ({
      team: await Team.create({ hostId, teamName, isEnabled: 1, createdAt: Math.floor(Date.now() / 1000) }),
    });
    const create = (teamName, hostId = 7) => {
      const teamLeaderId = hostId === 8 ? 20 : 21;
      return service.create({ ...scope, hostId, teamName, teamLeaderId, members: [hostId === 8 ? 23 : 22] });
    };
    const add = (teamId, userId = 22, hostId = 7) => service.addMember({ ...scope, hostId, teamId, userId });
    const teamId = (await seedEmptyTeam('Telecallers')).team.id;

    await t.test('case-insensitive host-name constraint and active-name deletion semantics', async () => {
      await assert.rejects(create('telecallers'), { code: 'TEAM_NAME_EXISTS', statusCode: 409 });
      await seedEmptyTeam('Telecallers', 8);
      await service.update({ ...scope, teamId, teamName: 'Telecallers', teamLeaderId: 22, members: [24], isEnabled: 0 });
      await service.removeMember({ ...scope, teamId, userId: 24 });
      await assert.rejects(create('TELECALLERS'), { code: 'TEAM_NAME_EXISTS' });
      const teams = await service.list({ ...scope, search: 'call', limit: 1 });
      assert.equal(teams.teams.length, 1);
      assert.equal(teams.pagination.total, 1);
    });

    await t.test('membership concurrency, multi-team membership and same-row reactivation', async () => {
      const outcomes = await Promise.allSettled([add(teamId), add(teamId), add(teamId)]);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
      assert.ok(failures.every((outcome) => outcome.reason.code === 'TEAM_MEMBER_EXISTS'));
      const second = (await seedEmptyTeam('Field Officers')).team.id;
      await add(second);
      assert.equal(await TeamMember.count({ where: { userId: 22 } }), 2);
      const before = await TeamMember.findOne({ where: { hostId: 7, teamId, userId: 22 } });
      await service.removeMember({ ...scope, teamId, userId: 22 });
      const restored = (await add(teamId)).member;
      assert.equal(String(restored.id), String(before.id));
      assert.equal(restored.createdAt, formatDateTimeFieldsBySettings({ createdAt: before.createdAt }, dateTimeSettings).createdAt);
      assert.equal(restored.isEnabled, 1);
      await service.updateMember({ ...scope, teamId, userId: 22, isEnabled: 0 });
      await service.updateMember({ ...scope, teamId, userId: 22, isEnabled: 1 });
      const detail = await service.detail({ ...scope, teamId });
      assert.equal(detail.team.members.length, 1);
      assert.equal(detail.team.members[0].name, 'Local');
      await assert.rejects(TeamMember.create({
        hostId: 7, teamId, userId: 22, createdAt: 1,
      }), Sequelize.UniqueConstraintError);
    });

    await t.test('cross-host access fails and foreign-key constraints reject missing references', async () => {
      await assert.rejects(add(teamId, 23), { code: 'TEAM_USER_NOT_FOUND' });
      await assert.rejects(add(teamId, 23, 8), { code: 'TEAM_NOT_FOUND' });
      await assert.rejects(service.detail({ ...scope, hostId: 8, teamId }), { code: 'TEAM_NOT_FOUND' });
      await assert.rejects(service.remove({ ...scope, hostId: 8, teamId }), { code: 'TEAM_NOT_FOUND' });
      await assert.rejects(TeamMember.create({
        hostId: 7, teamId, userId: 999, createdAt: 1,
      }), Sequelize.ForeignKeyConstraintError);
      await assert.rejects(Team.destroy({ where: { id: teamId } }), Sequelize.ForeignKeyConstraintError);
    });

    await t.test('array membership mutations deduplicate, reactivate and roll back as one transaction', async () => {
      await db.query("INSERT INTO wd_users (id,hostId,name) VALUES (26,7,'No membership')");
      const batchTeamId = (await seedEmptyTeam('Batch Team')).team.id;
      const initial = (await add(batchTeamId, 22)).member;
      await service.removeMember({ ...scope, teamId: batchTeamId, userId: 22 });
      const added = await add(batchTeamId, [24, 22, 24]);
      assert.deepEqual(added.members.map((member) => Number(member.userId)), [22, 24]);
      assert.equal(String(added.members[0].id), String(initial.id));
      assert.equal(String(added.members[0].createdAt), String(initial.createdAt));
      assert.equal(await TeamMember.count({ where: { teamId: batchTeamId } }), 2);
      await service.removeMember({ ...scope, teamId: batchTeamId, userId: 22 });
      for (const [userId, code] of [[[22, 23], 'TEAM_USER_NOT_FOUND'], [[22, 24], 'TEAM_MEMBER_EXISTS']]) {
        await assert.rejects(add(batchTeamId, userId), { code });
        assert.equal((await TeamMember.findOne({ where: { teamId: batchTeamId, userId: 22 } })).isEnabled, 0);
      }
      await service.updateMember({ ...scope, teamId: batchTeamId, userId: 22, isEnabled: 1 });
      for (const action of ['updateMember', 'removeMember']) {
        await assert.rejects(service[action]({ ...scope, teamId: batchTeamId, userId: [22, 26], isEnabled: 0 }), { code: 'TEAM_MEMBER_NOT_FOUND' });
        assert.equal((await TeamMember.findOne({ where: { teamId: batchTeamId, userId: 22 } })).isEnabled, 1);
      }
      for (const isEnabled of [0, 1]) {
        const result = await service.updateMember({ ...scope, teamId: batchTeamId, userId: [22, 24], isEnabled });
        assert.ok(result.members.every((member) => member.isEnabled === isEnabled));
      }
      await service.removeMember({ ...scope, teamId: batchTeamId, userId: [24, 22] });
      const outcomes = await Promise.allSettled([add(batchTeamId, [24, 22]), add(batchTeamId, [22, 24, 22])]);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.code, 'TEAM_MEMBER_EXISTS');
      assert.equal(await TeamMember.count({ where: { teamId: batchTeamId } }), 2);
    });

    await t.test('team leaders are returned and synchronize member reporting managers atomically', async () => {
      const created = await service.create({
        ...scope, teamName: 'Leader Sync', teamLeaderId: 22, members: [24],
      });
      const teamId = created.team.id;
      assert.equal(Number(created.team.teamLeaderId), 22);
      assert.equal(created.team.teamLeaderName, 'Local');
      assert.equal(Number((await User.findByPk(24)).reportingManagerId), 22);
      assert.equal(Number((await User.findByPk(22)).isTeamLeader), 1);
      assert.equal((await service.list({ ...scope, search: 'Leader Sync' })).teams[0].teamLeaderName, 'Local');
      assert.equal((await service.detail({ ...scope, teamId })).team.teamLeaderId, 22);

      await service.removeMember({ ...scope, teamId, userId: 24 });
      assert.equal((await User.findByPk(24)).reportingManagerId, null);
      await service.addMember({ ...scope, teamId, userId: 24 });
      assert.equal(Number((await User.findByPk(24)).reportingManagerId), 22);
      await service.update({ ...scope, teamId, teamName: 'Leader Sync', teamLeaderId: 24, members: [21] });
      assert.equal((await User.findByPk(24)).reportingManagerId, null);
      assert.equal(Number((await User.findByPk(22)).isTeamLeader), 0);
      assert.equal((await service.detail({ ...scope, teamId })).team.teamLeaderName, 'Local Two');
    });

    await t.test('changing leaders updates flags and rolls back every write on failure', async (t) => {
      await db.query("INSERT INTO wd_users (id, hostId, name) VALUES (27, 7, 'Old Leader'), (28, 7, 'New Leader'), (29, 7, 'Report')");
      const { team } = await service.create({
        ...scope, teamName: 'Leader Update', teamLeaderId: 27, members: [29],
      });
      const repository = new TeamRepository();
      const original = repository.markTeamLeader.bind(repository);
      t.mock.method(repository, 'markTeamLeader', async (...args) => {
        await original(...args);
        throw new Error('Leader update failed');
      });
      const failingService = new TeamService(repository, () => db.transaction());
      await assert.rejects(failingService.update({
        ...scope, teamId: team.id, teamName: 'Failed Update', teamLeaderId: 28, members: [27],
      }), /Leader update failed/);
      const unchanged = await service.detail({ ...scope, teamId: team.id });
      assert.equal(unchanged.team.teamName, 'Leader Update');
      assert.equal(unchanged.team.teamLeaderId, 27);
      assert.deepEqual(unchanged.team.members.map((member) => Number(member.userId)), [29]);
      assert.equal(Number((await User.findByPk(29)).reportingManagerId), 27);
      assert.equal((await User.findByPk(27)).reportingManagerId, null);
      assert.equal(Number((await User.findByPk(27)).isTeamLeader), 1);
      assert.equal(Number((await User.findByPk(28)).isTeamLeader), 0);

      await service.update({ ...scope, teamId: team.id, teamName: 'Leader Update', teamLeaderId: 28, members: [29] });
      assert.equal(Number((await User.findByPk(27)).isTeamLeader), 0);
      assert.equal(Number((await User.findByPk(28)).isTeamLeader), 1);
      assert.equal(Number((await User.findByPk(29)).reportingManagerId), 28);
    });

    await t.test('team deletion clears matching member managers atomically', async (t) => {
      await db.query("INSERT INTO wd_users (id, hostId, name) VALUES (30, 7, 'Delete Leader'), (31, 7, 'Active'), (32, 7, 'Disabled'), (33, 7, 'Other Manager'), (34, 7, 'Deleted'), (35, 7, 'Nonmember'), (36, 8, 'Foreign')");
      const { team } = await service.create({
        ...scope, teamName: 'Delete Cleanup', teamLeaderId: 30, members: [31, 32, 33, 34],
      });
      await service.removeMember({ ...scope, teamId: team.id, userId: 32 });
      await User.update({ reportingManagerId: 30 }, { where: { id: [32, 35, 36] } });
      await User.update({ reportingManagerId: 22 }, { where: { id: 33 } });
      await User.update({ isDeleted: 1 }, { where: { id: 34 } });

      const repository = new TeamRepository();
      const original = repository.clearDeletedTeamReportingManagers.bind(repository);
      t.mock.method(repository, 'clearDeletedTeamReportingManagers', async (...args) => {
        await original(...args);
        throw new Error('Cleanup failed');
      });
      const failingService = new TeamService(repository, () => db.transaction());
      await assert.rejects(failingService.remove({ ...scope, teamId: team.id }), /Cleanup failed/);
      assert.equal(Number((await Team.findByPk(team.id)).isDeleted), 0);
      assert.equal(Number((await User.findByPk(31)).reportingManagerId), 30);
      assert.equal(Number((await User.findByPk(32)).reportingManagerId), 30);
      assert.equal(Number((await User.findByPk(34)).reportingManagerId), 30);

      await service.remove({ ...scope, teamId: team.id });
      assert.equal(Number((await Team.findByPk(team.id)).isDeleted), 1);
      for (const id of [31, 32, 34]) assert.equal((await User.findByPk(id)).reportingManagerId, null);
      assert.equal(Number((await User.findByPk(33)).reportingManagerId), 22);
      for (const id of [35, 36]) assert.equal(Number((await User.findByPk(id)).reportingManagerId), 30);
      assert.equal(await TeamMember.count({ where: { teamId: team.id } }), 4);
    });

    await t.test('failed leader flag write rolls back creation and reporting manager updates', async (t) => {
      await User.update({ isTeamLeader: 0 }, { where: { id: 22 } });
      await User.update({ reportingManagerId: null }, { where: { id: 24 } });
      const repository = new TeamRepository();
      const original = repository.markTeamLeader.bind(repository);
      t.mock.method(repository, 'markTeamLeader', async (...args) => {
        await original(...args);
        throw new Error('Leader flag write failed');
      });
      const failingService = new TeamService(repository, () => db.transaction());
      await assert.rejects(failingService.create({
        ...scope, teamName: 'Failed Leader Sync', teamLeaderId: 22, members: [24],
      }), /Leader flag write failed/);
      assert.equal(await Team.count({ where: { hostId: 7, teamName: 'Failed Leader Sync' } }), 0);
      assert.equal((await User.findByPk(24)).reportingManagerId, null);
      assert.equal(Number((await User.findByPk(22)).isTeamLeader), 0);
    });

    await t.test('team writes atomically replace memberships and team reads return active members', async () => {
      const created = await service.create({ ...scope, teamName: 'Integrated Members', teamLeaderId: 21, members: [24, 22] });
      assert.deepEqual(created.team.members.map((member) => Number(member.userId)), [22, 24]);
      assert.equal(created.team.members[0].name, 'Local');
      const id = created.team.id;
      await assert.rejects(service.create({ ...scope, teamName: 'Leader As Member', teamLeaderId: 21, members: [21, 24] }), { code: 'VALIDATION_ERROR', statusCode: 400 });
      await assert.rejects(service.update({ ...scope, teamId: id, teamName: 'Rejected', teamLeaderId: 21, members: ['21', 24] }), { code: 'VALIDATION_ERROR', statusCode: 400 });
      assert.equal((await service.detail({ ...scope, teamId: id })).team.teamName, 'Integrated Members');
      const updated = await service.update({ ...scope, teamId: id, teamName: 'Integrated Members', teamLeaderId: 21, members: [24] });
      assert.deepEqual(updated.team.members.map((member) => Number(member.userId)), [24]);
      const memberList = await service.listMembers({ ...scope, teamId: id });
      assert.equal(memberList.members.length, 2);
      const detail = await service.detail({ ...scope, teamId: id });
      assert.deepEqual(detail.team.members.map((member) => Number(member.userId)), [24]);
      const listed = await service.list({ ...scope, search: 'Integrated Members' });
      assert.deepEqual(listed.teams[0].members.map((member) => Number(member.userId)), [24]);
      for (const members of [created.team.members, updated.team.members, memberList.members, detail.team.members, listed.teams[0].members]) {
        for (const member of members) {
          assert.deepEqual(Object.keys(member).sort(),
            ['createdAt', 'employeeCode', 'id', 'isEnabled', 'name', 'userId', ...(member.updatedAt === undefined ? [] : ['updatedAt'])].sort());
          assert.equal(typeof member.id, 'number');
          assert.equal(typeof member.userId, 'number');
          assert.equal(typeof member.createdAt, 'string');
          assert.equal(typeof member.name, 'string');
        }
      }
      await assert.rejects(service.update({ ...scope, teamId: id, teamName: 'Failed Rename', teamLeaderId: 21, members: [22, 23] }), { code: 'TEAM_USER_NOT_FOUND' });
      assert.equal((await service.detail({ ...scope, teamId: id })).team.teamName, 'Integrated Members');
      assert.deepEqual((await service.detail({ ...scope, teamId: id })).team.members.map((member) => Number(member.userId)), [24]);
      await assert.rejects(service.create({ ...scope, teamName: 'Failed Create', teamLeaderId: 21, members: [22, 23] }), { code: 'TEAM_USER_NOT_FOUND' });
      assert.equal((await service.list({ ...scope, search: 'Failed Create' })).pagination.total, 0);
    });

    await t.test('team user filter applies before pagination and excludes inactive and foreign memberships', async () => {
      const alpha = (await service.create({ ...scope, teamName: 'Filter Alpha', teamLeaderId: 21, members: [22, 24] })).team;
      const beta = (await service.create({ ...scope, teamName: 'Filter Beta', teamLeaderId: 21, members: [22] })).team;
      const gamma = (await service.create({ ...scope, teamName: 'Filter Gamma', teamLeaderId: 21, members: [22] })).team;
      await service.removeMember({ ...scope, teamId: gamma.id, userId: 22 });
      await service.create({ ...scope, hostId: 8, teamName: 'Filter Foreign', teamLeaderId: 20, members: [23] });
      const first = await service.list({ ...scope, search: 'Filter', filters: { userId: 22 }, limit: 1 });
      assert.deepEqual(first.teams.map((team) => team.teamName), ['Filter Alpha']);
      assert.deepEqual(first.teams[0].members.map((member) => member.userId), [22, 24]);
      assert.deepEqual(first.pagination, { total: 2, page: 1, limit: 1, totalPages: 2 });
      const second = await service.list({ ...scope, search: 'Filter', filters: { userId: 22 }, page: 2, limit: 1 });
      assert.deepEqual(second.teams.map((team) => team.teamName), ['Filter Beta']);
      assert.deepEqual((await service.list({ ...scope, search: 'Filter', filters: { userId: 23 } })).teams, []);
      await service.remove({ ...scope, teamId: alpha.id });
      assert.deepEqual((await service.list({ ...scope, search: 'Filter', filters: { userId: 22 } })).teams.map((team) => team.teamName), ['Filter Beta']);
      assert.ok(beta.id);
    });

    await t.test('team deletion retains membership rows, releases its name, and hides old team', async () => {
      const before = await TeamMember.count();
      await service.remove({ ...scope, teamId });
      assert.equal(await TeamMember.count(), before);
      await assert.rejects(service.listMembers({ ...scope, teamId }), { code: 'TEAM_NOT_FOUND' });
      const replacement = (await create('Telecallers')).team;
      assert.notEqual(String(replacement.id), String(teamId));
      assert.deepEqual((await service.detail({ ...scope, teamId: replacement.id })).team.members.map((member) => Number(member.userId)), [22]);
    });

    await t.test('getAllTeams returns enabled host teams created by the user without pagination', async () => {
      const createdAt = Math.floor(Date.now() / 1000);
      await Team.bulkCreate([
        ...Array.from({ length: 103 }, (_, index) => ({
          hostId: 7, teamName: `Selector ${String(102 - index).padStart(3, '0')}`,
          isEnabled: index === 0 ? 0 : 1, isDeleted: 0, createdByUserId: 21, teamLeaderId: 22, createdAt,
        })),
        { hostId: 7, teamName: 'Selector Deleted', isEnabled: 1, isDeleted: 1, createdByUserId: 21, createdAt },
        { hostId: 8, teamName: 'Selector Foreign', isEnabled: 1, isDeleted: 0, createdByUserId: 21, createdAt },
        { hostId: 7, teamName: 'Selector Other Creator', isEnabled: 1, isDeleted: 0, createdByUserId: 22, teamLeaderId: 21, createdAt },
        { hostId: 7, teamName: 'Selector No Creator', isEnabled: 1, isDeleted: 0, createdAt },
      ]);
      const teams = await service.getAllTeams({ ...scope, createdByUserId: 21, page: 1, limit: 1 });
      const selectorTeams = teams.filter((team) => team.teamName.startsWith('Selector '));
      assert.equal(selectorTeams.length, 102);
      assert.equal(selectorTeams[0].teamName, 'Selector 000');
      assert.equal(selectorTeams.at(-1).teamName, 'Selector 101');
      assert.ok(selectorTeams.every((team) => Object.keys(team).sort().join(',') === 'teamId,teamName'));
      const otherCreator = await service.getAllTeams({ ...scope, createdByUserId: 22 });
      assert.deepEqual(otherCreator.filter((team) => team.teamName.startsWith('Selector ')).map((team) => team.teamName), ['Selector Other Creator']);
      assert.deepEqual(await service.getAllTeams({ ...scope, createdByUserId: 24 }), []);
    });
  } finally {
    if (db) await db.close();
    if (applicationDb) await applicationDb.close();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

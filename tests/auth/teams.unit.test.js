const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_team_unit_test';
const { Op, UniqueConstraintError } = require('sequelize');
const { Designation, Team, TeamMember, User, sequelize } = require('../../src/models');
const { TeamService } = require('../../src/modules/auth/services/team.service');
const teamService = require('../../src/modules/auth/services/team.service').default;
const { TeamRepository } = require('../../src/modules/auth/repositories/team.repository');
const { TeamController } = require('../../src/modules/admin/controllers/team.controller');
const hostSettings = require('../../src/shared/utils/host-settings.util');

test.before(() => {
  test.mock.method(sequelize, 'query', async () => { throw new Error('Unexpected database query'); });
  test.mock.method(hostSettings, 'getHostDateTimeSettings', async () => ({
    timeZone: 'UTC', dateTimeFormat: 'YYYY-MM-DD HH:mm:ss', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss',
  }));
});
test.after(() => sequelize.close());

const admin = { hostId: 7, isAdmin: true, createdByUserId: 21 };

function harness() {
  const teams = new Map();
  const members = new Map();
  const users = new Map([
    [20, { id: 20, hostId: 8, name: 'Foreign Leader', isDeleted: 0, isTeamLeader: 0, reportingManagerId: null }],
    [21, { id: 21, hostId: 7, name: 'Leader', isDeleted: 0, isTeamLeader: 0, reportingManagerId: null }],
    [22, { id: 22, hostId: 7, name: 'Alice', employeeCode: 'E123', isDeleted: 0, isTeamLeader: 0, reportingManagerId: null }],
    [23, { id: 23, hostId: 8, name: 'Foreign User', isDeleted: 0 }],
    [24, { id: 24, hostId: 7, name: 'Deleted User', isDeleted: 1, reportingManagerId: null }],
  ]);
  const transactions = [];
  let failWrite = false;
  const transactionFactory = async () => {
    const snapshot = structuredClone({ teams: [...teams], members: [...members], users: [...users] });
    const transaction = {
      committed: false, rolledBack: false,
      async commit() { this.committed = true; },
      async rollback() {
        this.rolledBack = true;
        teams.clear();
        members.clear();
        users.clear();
        for (const [id, row] of snapshot.teams) teams.set(id, row);
        for (const [id, row] of snapshot.members) members.set(id, row);
        for (const [id, row] of snapshot.users) users.set(id, row);
      },
    };
    transactions.push(transaction);
    return transaction;
  };
  const duplicateName = (data, excluding) => {
    if (!data.isDeleted && [...teams.values()].some((team) =>
      !team.isDeleted && team.id !== excluding && team.hostId === data.hostId &&
      team.teamName.toLowerCase() === data.teamName.toLowerCase())) {
      throw new UniqueConstraintError({ errors: [] });
    }
  };
  const buildTeam = (row) => {
    const team = Team.build(row);
    const leader = row.teamLeaderId == null ? null : users.get(Number(row.teamLeaderId));
    team.setDataValue('teamLeader', leader && leader.hostId === row.hostId ? User.build(leader) : null);
    return team;
  };
  const memberWithUser = (row) => {
    const member = TeamMember.build(row);
    const user = users.get(row.userId);
    member.user = user && user.hostId === row.hostId ? user : null;
    return member;
  };
  const repository = {
    async create(data, transaction) {
      assert.ok(transactions.includes(transaction));
      const row = { id: teams.size + 1, isDeleted: 0, updatedAt: null, deletedAt: null, teamLeaderId: null, ...data };
      duplicateName(row);
      teams.set(row.id, row);
      return buildTeam(row);
    },
    async find(hostId, teamId) {
      const row = teams.get(teamId);
      return row && row.hostId === hostId && !row.isDeleted ? buildTeam(row) : null;
    },
    async getAllTeams(hostId, createdByUserId) {
      return [...teams.values()].filter((row) =>
        row.hostId === hostId && row.isEnabled === 1 && !row.isDeleted &&
        row.createdByUserId === createdByUserId)
        .sort((a, b) => a.teamName.localeCompare(b.teamName) || a.id - b.id);
    },
    async list(hostId, page, limit, search, userId, createdByUserId) {
      const rows = [...teams.values()].filter((row) =>
        row.hostId === hostId && !row.isDeleted &&
        (!search || row.teamName.toLowerCase().includes(search.toLowerCase())) &&
        (createdByUserId === undefined || row.createdByUserId === createdByUserId) &&
        (userId === undefined || [...members.values()].some((member) =>
          member.hostId === hostId && member.teamId === row.id && member.userId === userId && member.isEnabled === 1)))
        .sort((a, b) => a.teamName.localeCompare(b.teamName) || a.id - b.id);
      return { rows: rows.slice((page - 1) * limit, page * limit).map(buildTeam), count: rows.length };
    },
    async update(team, data, transaction) {
      assert.ok(transactions.includes(transaction));
      const row = { ...teams.get(team.id), ...data };
      duplicateName(row, team.id);
      teams.set(team.id, row);
      if (failWrite) throw new Error('Persistence failed');
      return buildTeam(row);
    },
    async findUser(hostId, userId) {
      const row = users.get(userId);
      return row && row.hostId === hostId ? row : null;
    },
    async findMember(hostId, teamId, userId) {
      const row = [...members.values()].find((member) =>
        member.hostId === hostId && member.teamId === teamId && member.userId === userId);
      return row ? TeamMember.build(row) : null;
    },
    async listMembers(hostId, teamId) {
      return [...members.values()].filter((row) => row.hostId === hostId && row.teamId === teamId)
        .map(memberWithUser);
    },
    async listActiveMembers(hostId, teamIds) {
      return [...members.values()]
        .filter((row) => row.hostId === hostId && teamIds.map(Number).includes(Number(row.teamId)) && row.isEnabled === 1)
        .sort((a, b) => a.userId - b.userId || a.id - b.id)
        .map(memberWithUser);
    },
    async createMember(data, transaction) {
      assert.ok(transactions.includes(transaction));
      assert.ok(![...members.values()].some((row) =>
        row.hostId === data.hostId && row.teamId === data.teamId && row.userId === data.userId));
      const row = { id: members.size + 1, updatedAt: null, ...data };
      members.set(row.id, row);
      if (failWrite) throw new Error('Persistence failed');
      return TeamMember.build(row);
    },
    async updateMember(member, isEnabled, transaction) {
      assert.ok(transactions.includes(transaction));
      const row = { ...members.get(member.id), isEnabled, updatedAt: Math.floor(Date.now() / 1000) };
      members.set(row.id, row);
      if (failWrite) throw new Error('Persistence failed');
      return TeamMember.build(row);
    },
    async syncReportingManagers(hostId, previousUserIds, currentUserIds, previousLeaderId, teamLeaderId, transaction) {
      assert.ok(transactions.includes(transaction));
      for (const userId of previousUserIds) {
        const user = users.get(userId);
        if (user?.hostId === hostId && user.reportingManagerId === previousLeaderId) {
          user.reportingManagerId = null;
        }
      }
      if (teamLeaderId !== null) {
        for (const userId of currentUserIds) {
          const user = users.get(userId);
          if (user?.hostId === hostId && user.isDeleted === 0 && userId !== teamLeaderId) {
            user.reportingManagerId = teamLeaderId;
          }
        }
      }
    },
    async markTeamLeader(hostId, userId, transaction) {
      assert.ok(transactions.includes(transaction));
      const user = users.get(userId);
      assert.equal(user.hostId, hostId);
      assert.equal(user.isDeleted, 0);
      user.isTeamLeader = 1;
    },
    async clearTeamLeader(hostId, userId, transaction) {
      assert.ok(transactions.includes(transaction));
      const user = users.get(userId);
      assert.equal(user.hostId, hostId);
      user.isTeamLeader = 0;
    },
    async clearDeletedTeamReportingManagers(hostId, teamId, teamLeaderId, transaction) {
      assert.ok(transactions.includes(transaction));
      for (const member of members.values()) {
        const user = users.get(member.userId);
        if (member.hostId === hostId && member.teamId === teamId &&
            user?.hostId === hostId && user.reportingManagerId === teamLeaderId) {
          user.reportingManagerId = null;
        }
      }
    },
  };
  const service = new TeamService(repository, transactionFactory);
  const create = (teamName = 'Telecallers', scope = admin) => {
    const teamLeaderId = scope.hostId === 8 ? 20 : 21;
    const createdByUserId = scope.hostId === 8 ? 20 : 21;
    return service.create({ ...scope, createdByUserId, teamName, teamLeaderId, members: [scope.hostId === 8 ? 23 : 22] });
  };
  const seedEmptyTeam = async (teamName = 'Telecallers', scope = admin) => {
    const transaction = await transactionFactory();
    try {
      const team = await repository.create({
        hostId: scope.hostId, teamName, isEnabled: 1, createdAt: Math.floor(Date.now() / 1000),
      }, transaction);
      await transaction.commit();
      return { team: team.toJSON() };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  };
  const createTeam = (payload) => {
    const teamLeaderId = payload.teamLeaderId ?? (payload.hostId === 8 ? 20 : 21);
    const createdByUserId = payload.hostId === 8
      ? 20
      : (payload.createdByUserId ?? 21);
    const memberId = payload.hostId === 8
      ? (Number(teamLeaderId) === 23 ? 20 : 23)
      : (Number(teamLeaderId) === 22 ? 21 : 22);
    const members = Object.hasOwn(payload, 'members') ? payload.members : [memberId];
    return service.create({ ...payload, teamLeaderId, createdByUserId, members });
  };
  const updateTeam = (payload) => {
    const team = teams.get(payload.teamId);
    const currentMembers = [...members.values()]
      .filter((member) => member.hostId === payload.hostId && member.teamId === payload.teamId && member.isEnabled === 1)
      .map((member) => member.userId);
    const teamLeaderId = payload.teamLeaderId ?? team?.teamLeaderId ?? (payload.hostId === 8 ? 20 : 21);
    const validMembers = currentMembers.filter((userId) => userId !== Number(teamLeaderId));
    const fallbackMemberId = payload.hostId === 8
      ? (Number(teamLeaderId) === 23 ? 20 : 23)
      : (Number(teamLeaderId) === 22 ? 21 : 22);
    return service.update({
      teamName: team?.teamName ?? 'Team', teamLeaderId,
      members: validMembers.length ? validMembers : [fallbackMemberId], ...payload,
    });
  };
  const add = (teamId, userId = 22, scope = admin) => service.addMember({ ...scope, teamId, userId });
  return { service, repository, teams, members, users, transactions, create, seedEmptyTeam, createTeam, updateTeam, add, fail() { failWrite = true; } };
}

test('team creation trims names, defaults status, and lists searched/paginated host teams', async () => {
  const h = harness();
  const team = (await h.create(' Telecallers ')).team;
  assert.equal(team.teamName, 'Telecallers');
  assert.equal(team.hostId, 7);
  assert.equal(team.isEnabled, 1);
  await h.create('Field Officers');
  await h.create('Foreign', { ...admin, hostId: 8 });
  const list = await h.service.list({ ...admin, page: 2, limit: 1 });
  assert.deepEqual(list.teams.map((row) => row.teamName), ['Telecallers']);
  assert.deepEqual(list.pagination, { total: 2, page: 2, limit: 1, totalPages: 2 });
  assert.equal((await h.service.list({ ...admin, search: ' call ' })).teams.length, 1);
  assert.deepEqual((await h.service.list({ ...admin, search: 'missing' })).teams, []);
});

test('team list returns only teams created by the authenticated user', async () => {
  const h = harness();
  await h.createTeam({ ...admin, teamName: 'Created by 21', members: [22] });
  await h.createTeam({ ...admin, teamName: 'Created by 22', teamLeaderId: 22, createdByUserId: 22, members: [21] });
  const createdBy21 = await h.service.list({ ...admin, createdByUserId: 21 });
  const createdBy22 = await h.service.list({ ...admin, createdByUserId: 22 });
  assert.deepEqual(createdBy21.teams.map((team) => team.teamName), ['Created by 21']);
  assert.deepEqual(createdBy22.teams.map((team) => team.teamName), ['Created by 22']);
});

test('team leader is validated, returned by team reads, and synchronizes current member managers', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Bob', employeeCode: 'E456', isDeleted: 0, reportingManagerId: null });
  const created = await h.createTeam({
    ...admin, teamName: 'Leader Team', teamLeaderId: 22, members: [25],
  });
  const teamId = created.team.id;
  assert.equal(created.team.teamLeaderId, 22);
  assert.equal(created.team.teamLeaderName, 'Alice');
  assert.equal(h.users.get(25).reportingManagerId, 22);
  assert.equal(h.users.get(22).reportingManagerId, null);
  assert.equal(h.users.get(22).isTeamLeader, 1);
  assert.equal(h.transactions.at(-1).committed, true);
  assert.equal((await h.service.detail({ ...admin, teamId })).team.teamLeaderName, 'Alice');
  assert.equal((await h.service.list(admin)).teams[0].teamLeaderId, 22);

  h.users.get(25).reportingManagerId = 24;
  await h.updateTeam({ ...admin, teamId, members: [21] });
  assert.equal(h.users.get(25).reportingManagerId, 24);
  await h.updateTeam({ ...admin, teamId, teamLeaderId: 25, members: [22] });
  assert.equal(h.users.get(22).reportingManagerId, 25);
  assert.equal(h.users.get(22).isTeamLeader, 0);
  assert.equal(h.users.get(25).isTeamLeader, 1);
  assert.equal((await h.service.detail({ ...admin, teamId })).team.teamLeaderName, 'Bob');
  await h.updateTeam({ ...admin, teamId, teamLeaderId: 22, members: [25] });
  assert.equal(h.users.get(22).reportingManagerId, null);
  assert.equal(h.users.get(25).isTeamLeader, 0);
  assert.equal((await h.service.detail({ ...admin, teamId })).team.teamLeaderId, 22);

  for (const teamLeaderId of [0, -1, 1.5, '22x', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(h.updateTeam({ ...admin, teamId, teamLeaderId }), { code: 'VALIDATION_ERROR' });
  }
  await assert.rejects(h.createTeam({ ...admin, teamName: 'Foreign Leader', teamLeaderId: 23 }), {
    code: 'TEAM_LEADER_NOT_FOUND', statusCode: 404,
  });
  await assert.rejects(h.updateTeam({ ...admin, teamId, teamLeaderId: 24 }), {
    code: 'TEAM_LEADER_NOT_FOUND', statusCode: 404,
  });
  assert.equal((await h.service.detail({ ...admin, teamId })).team.teamLeaderId, 22);
});

test('update only changes flags when the leader changes, including string IDs', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0, isTeamLeader: 0 });
  const { team } = await h.seedEmptyTeam();
  const flagUpdates = [];
  for (const method of ['markTeamLeader', 'clearTeamLeader']) {
    const original = h.repository[method];
    h.repository[method] = async (...args) => {
      flagUpdates.push([method, args[1]]);
      return original(...args);
    };
  }
  await h.updateTeam({ ...admin, teamId: team.id, teamLeaderId: 22 });
  assert.deepEqual(flagUpdates, [['markTeamLeader', 22]]);
  h.teams.get(team.id).teamLeaderId = '22';
  await h.updateTeam({ ...admin, teamId: team.id, teamLeaderId: 22 });
  await h.updateTeam({ ...admin, teamId: team.id, teamName: 'Renamed' });
  assert.deepEqual(flagUpdates, [['markTeamLeader', 22]]);
  await h.updateTeam({ ...admin, teamId: team.id, teamLeaderId: 25 });
  assert.deepEqual(flagUpdates.slice(1), [['clearTeamLeader', 22], ['markTeamLeader', 25]]);
  await h.updateTeam({ ...admin, teamId: team.id, teamLeaderId: 22 });
  assert.deepEqual(flagUpdates.slice(-2), [['clearTeamLeader', 25], ['markTeamLeader', 22]]);
  assert.equal(h.users.get(25).isTeamLeader, 0);
});

test('update rolls back team, members, reporting managers and both leader flags on failure', async () => {
  for (const failAt of ['syncReportingManagers', 'clearTeamLeader', 'markTeamLeader', 'find']) {
    const h = harness();
    h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0, isTeamLeader: 0, reportingManagerId: null });
    h.users.set(26, { id: 26, hostId: 7, name: 'Member', isDeleted: 0, reportingManagerId: null });
    const { team } = await h.createTeam({ ...admin, teamName: 'Original', teamLeaderId: 22, members: [26] });
    const original = h.repository[failAt];
    const failure = new Error(`${failAt} failed`);
    let calls = 0;
    h.repository[failAt] = async (...args) => {
      const result = await original(...args);
      calls += 1;
      if (failAt !== 'find' || calls === 2) throw failure;
      return result;
    };
    await assert.rejects(h.updateTeam({
      ...admin, teamId: team.id, teamName: 'Changed', teamLeaderId: 25, members: [22],
    }), (error) => error === failure);
    assert.equal(h.teams.get(team.id).teamName, 'Original');
    assert.equal(h.teams.get(team.id).teamLeaderId, 22);
    assert.deepEqual([...h.members.values()].filter((member) => member.isEnabled).map((member) => member.userId), [26]);
    assert.equal(h.users.get(26).reportingManagerId, 22);
    assert.equal(h.users.get(22).reportingManagerId, null);
    assert.equal(h.users.get(22).isTeamLeader, 1);
    assert.equal(h.users.get(25).isTeamLeader, 0);
    assert.equal(h.transactions.at(-1).rolledBack, true);
    assert.equal(h.transactions.at(-1).committed, false);
  }
});

test('creation tolerates an already marked leader', async () => {
  const h = harness();
  await h.createTeam({ ...admin, teamName: 'First', teamLeaderId: 22 });
  assert.equal(h.users.get(22).isTeamLeader, 1);
  await h.createTeam({ ...admin, teamName: 'Second', teamLeaderId: 22 });
  assert.equal(h.users.get(22).isTeamLeader, 1);
  assert.ok(h.transactions.every((transaction) => transaction.committed));
});

test('creation rolls back team, members, reporting managers and leader flag on failures', async () => {
  for (const failAt of ['syncReportingManagers', 'markTeamLeader', 'find']) {
    const h = harness();
    h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0, reportingManagerId: null });
    const original = h.repository[failAt];
    const failure = new Error(`${failAt} failed`);
    h.repository[failAt] = async (...args) => {
      await original(...args);
      throw failure;
    };
    await assert.rejects(h.createTeam({
      ...admin, teamName: 'Rollback', teamLeaderId: 22, members: [25],
    }), (error) => error === failure);
    assert.equal(h.teams.size, 0);
    assert.equal(h.members.size, 0);
    assert.equal(h.users.get(25).reportingManagerId, null);
    assert.equal(h.users.get(22).isTeamLeader, 0);
    assert.equal(h.transactions[0].rolledBack, true);
    assert.equal(h.transactions[0].committed, false);
  }
});

test('creation rolls back if the final read fails', async () => {
  const h = harness();
  const failure = new Error('Final read failed');
  h.repository.find = async () => { throw failure; };
  await assert.rejects(h.createTeam({ ...admin, teamName: 'Rollback' }), (error) => error === failure);
  assert.equal(h.teams.size, 0);
  assert.equal(h.transactions[0].rolledBack, true);
});

test('deleting a team clears only matching member managers, including disabled memberships and deleted users', async () => {
  const h = harness();
  for (const id of [25, 26, 27, 28, 29]) {
    h.users.set(id, { id, hostId: 7, name: `User ${id}`, isDeleted: 0, reportingManagerId: null });
  }
  const { team } = await h.service.create({
    ...admin, teamName: 'Deletion', teamLeaderId: 22, members: [25, 26, 27, 28],
  });
  [...h.members.values()].find((member) => member.userId === 26).isEnabled = 0;
  h.users.get(27).reportingManagerId = 50;
  h.users.get(28).isDeleted = 1;
  h.users.get(29).reportingManagerId = 22;
  h.users.get(23).reportingManagerId = 22;
  h.members.set(99, { id: 99, hostId: 7, teamId: team.id, userId: 23, isEnabled: 1 });
  const originalMembers = structuredClone([...h.members]);
  assert.deepEqual(await h.service.remove({ ...admin, teamId: team.id }), { teamId: team.id });
  assert.equal(h.teams.get(team.id).isDeleted, 1);
  assert.equal(h.users.get(25).reportingManagerId, null);
  assert.equal(h.users.get(26).reportingManagerId, null);
  assert.equal(h.users.get(27).reportingManagerId, 50);
  assert.equal(h.users.get(28).reportingManagerId, null);
  assert.equal(h.users.get(29).reportingManagerId, 22);
  assert.equal(h.users.get(23).reportingManagerId, 22);
  assert.equal(h.users.get(22).isTeamLeader, 1);
  assert.deepEqual([...h.members], originalMembers);
  assert.equal(h.transactions.at(-1).committed, true);
});

test('team deletion rolls back when clearing member reporting managers fails', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Report', isDeleted: 0, reportingManagerId: null });
  const { team } = await h.service.create({
    ...admin, teamName: 'Rollback deletion', teamLeaderId: 22, members: [25],
  });
  const clear = h.repository.clearDeletedTeamReportingManagers;
  const failure = new Error('Failed to clear managers');
  h.repository.clearDeletedTeamReportingManagers = async (...args) => {
    await clear(...args);
    throw failure;
  };
  await assert.rejects(h.service.remove({ ...admin, teamId: team.id }), (error) => error === failure);
  assert.equal(h.teams.get(team.id).isDeleted, 0);
  assert.equal(h.teams.get(team.id).deletedAt, null);
  assert.equal(h.users.get(25).reportingManagerId, 22);
  assert.equal(h.transactions.at(-1).rolledBack, true);
  assert.equal(h.transactions.at(-1).committed, false);
});

test('deleting a legacy team without a leader leaves member reporting managers unchanged', async () => {
  const h = harness();
  const { team } = await h.seedEmptyTeam();
  await h.add(team.id);
  h.users.get(22).reportingManagerId = 25;
  await h.service.remove({ ...admin, teamId: team.id });
  assert.equal(h.users.get(22).reportingManagerId, 25);
});

test('create and update require teamName, teamLeaderId and at least one member', async () => {
  const h = harness();
  const valid = { ...admin, teamName: 'Required Fields', teamLeaderId: 22, members: [21] };
  const { team } = await h.service.create(valid);
  assert.equal(team.createdByUserId, 21);
  const transactionsBefore = h.transactions.length;
  for (const field of ['teamName', 'teamLeaderId', 'members']) {
    for (const value of [undefined, null]) {
      const payload = { ...valid, [field]: value };
      await assert.rejects(h.service.create(payload), { code: 'VALIDATION_ERROR', statusCode: 400 });
      await assert.rejects(h.service.update({ ...payload, teamId: team.id }), { code: 'VALIDATION_ERROR', statusCode: 400 });
    }
    const payload = { ...valid };
    delete payload[field];
    await assert.rejects(h.service.create(payload), { code: 'VALIDATION_ERROR', statusCode: 400 });
    await assert.rejects(h.service.update({ ...payload, teamId: team.id }), { code: 'VALIDATION_ERROR', statusCode: 400 });
  }
  for (const members of [[], [0], [22, null]]) {
    await assert.rejects(h.service.create({ ...valid, members }), { code: 'VALIDATION_ERROR', statusCode: 400 });
    await assert.rejects(h.service.update({ ...valid, teamId: team.id, members }), { code: 'VALIDATION_ERROR', statusCode: 400 });
  }
  assert.equal(h.transactions.length, transactionsBefore);
  assert.equal(h.teams.get(team.id).teamName, valid.teamName);
  const updated = await h.service.update({ ...valid, teamId: team.id, teamName: 'Updated', members: [21, 21] });
  assert.equal(updated.team.teamName, 'Updated');
  assert.deepEqual(updated.team.members.map((member) => member.userId), [21]);
});

test('create and update reject the leader in members before writing', async () => {
  const h = harness();
  const valid = { ...admin, teamName: 'Valid', teamLeaderId: 22, members: [21] };
  const { team } = await h.service.create(valid);
  const before = structuredClone({ teams: [...h.teams], members: [...h.members], users: [...h.users] });
  const transactionsBefore = h.transactions.length;
  for (const [teamLeaderId, members] of [
    [22, [22]], ['22', [21, 22]], [22, ['22']], ['22', ['22', 22]],
  ]) {
    for (const action of ['create', 'update']) {
      await assert.rejects(h.service[action]({
        ...valid, teamId: team.id, teamName: 'Changed', teamLeaderId, members,
      }), {
        code: 'VALIDATION_ERROR', statusCode: 400,
        message: 'Team leader is not allowed as a member of their own team',
      });
    }
  }
  assert.equal(h.transactions.length, transactionsBefore);
  assert.deepEqual({ teams: [...h.teams], members: [...h.members], users: [...h.users] }, before);
  await h.add(team.id, 22);
  await assert.rejects(h.service.update({ ...valid, teamId: team.id, members: [21, 22] }), {
    code: 'VALIDATION_ERROR', statusCode: 400,
  });
  const updated = await h.service.update({ ...valid, teamId: team.id, members: [21] });
  assert.deepEqual(updated.team.members.map((member) => member.userId), [21]);
});

test('create and update routes return a validation error when the leader is a member', async (t) => {
  const express = require('express');
  const { once } = require('node:events');
  const { requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
  const h = harness();
  const valid = { teamName: 'Valid', teamLeaderId: 22, members: [21] };
  const { team } = await h.service.create({ ...admin, ...valid });
  t.mock.method(teamService, 'create', (payload) => h.service.create(payload));
  t.mock.method(teamService, 'update', (payload) => h.service.update(payload));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 21, hostId: 7, isAdminUser: 1 };
    next();
  });
  app.use('/api/v1/admin/teams', requireAdminRole, require('../../src/routes/v1/admin/teams.routes').default);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ code: error.code, message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  for (const action of ['create', 'update']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/teams/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...valid, teamId: team.id, members: [21, '22'] }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      code: 'VALIDATION_ERROR', message: 'Team leader is not allowed as a member of their own team',
    });
  }
  assert.equal(h.teams.size, 1);
  assert.equal(h.teams.get(team.id).teamName, 'Valid');
});

test('team list filters active memberships before pagination while retaining all team members', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0 });
  const alpha = (await h.createTeam({ ...admin, teamName: 'Alpha', members: [22, 25] })).team;
  const beta = (await h.createTeam({ ...admin, teamName: 'Beta', members: [22] })).team;
  const gamma = (await h.createTeam({ ...admin, teamName: 'Gamma', members: [22] })).team;
  await h.updateTeam({ ...admin, teamId: beta.id, isEnabled: 0 });
  await h.service.removeMember({ ...admin, teamId: gamma.id, userId: 22 });
  const foreign = (await h.seedEmptyTeam('Foreign', { ...admin, hostId: 8 })).team;
  await h.add(foreign.id, 23, { ...admin, hostId: 8 });
  const first = await h.service.list({ ...admin, filters: { userId: 22 }, limit: 1 });
  assert.deepEqual(first.teams.map((team) => team.teamName), ['Alpha']);
  assert.deepEqual(first.teams[0].members.map((member) => member.userId), [22, 25]);
  assert.deepEqual(first.pagination, { total: 2, page: 1, limit: 1, totalPages: 2 });
  const second = await h.service.list({ ...admin, filters: { userId: 22 }, page: 2, limit: 1 });
  assert.deepEqual(second.teams.map((team) => team.teamName), ['Beta']);
  assert.equal(second.teams[0].isEnabled, 0);
  assert.equal((await h.service.list({ ...admin, filters: { userId: 22 }, search: 'beta' })).pagination.total, 1);
  assert.deepEqual((await h.service.list({ ...admin, filters: { userId: 23 } })).teams, []);
  await h.service.remove({ ...admin, teamId: alpha.id });
  assert.deepEqual((await h.service.list({ ...admin, filters: { userId: 22 } })).teams.map((team) => team.teamName), ['Beta']);
  assert.equal((await h.service.list({ ...admin, filters: {} })).pagination.total, 2);
});

test('team list rejects malformed filters and non-numeric or unsafe user IDs', async () => {
  const h = harness();
  for (const filters of [null, [], 'invalid', 2, { userId: '22' }, { userId: null },
    { userId: 0 }, { userId: -1 }, { userId: 1.5 }, { userId: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(h.service.list({ ...admin, filters }), { code: 'VALIDATION_ERROR', statusCode: 400 });
  }
});

test('getAllTeams returns enabled teams created by the authenticated user without pagination', async () => {
  const h = harness();
  for (let id = 1; id <= 105; id += 1) {
    h.teams.set(id, {
      id, hostId: 7, teamName: `Team ${String(106 - id).padStart(3, '0')}`,
      isEnabled: id === 1 ? 0 : 1, isDeleted: 0, createdByUserId: 21,
    });
  }
  h.teams.set(106, { id: 106, hostId: 7, teamName: 'Deleted', isEnabled: 1, isDeleted: 1, createdByUserId: 21 });
  h.teams.set(107, { id: 107, hostId: 8, teamName: 'Foreign', isEnabled: 1, isDeleted: 0, createdByUserId: 21 });
  const result = await h.service.getAllTeams({
    ...admin, page: 1, limit: 1, search: 'missing', filters: { userId: 999 },
  });
  assert.equal(result.length, 104);
  assert.deepEqual(result[0], { teamId: 105, teamName: 'Team 001' });
  assert.deepEqual(result.at(-1), { teamId: 2, teamName: 'Team 104' });
  assert.deepEqual(await h.service.getAllTeams({ ...admin, hostId: 9 }), []);
  await assert.rejects(h.service.getAllTeams({ ...admin, isAdmin: false }), { statusCode: 403 });
  await assert.rejects(h.service.getAllTeams({ ...admin, hostId: 0 }), { statusCode: 401 });
  for (const id of [undefined, 0, -1, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(h.service.getAllTeams({ ...admin, createdByUserId: id }), { code: 'AUTH_REQUIRED', statusCode: 401 });
  }
});

test('getAllTeams filters by creator, not leader, and excludes teams without a creator', async () => {
  const h = harness();
  for (const [id, hostId, createdByUserId, teamLeaderId, isEnabled, isDeleted] of [
    [1, 7, 21, 22, 1, 0], [2, 7, 25, 21, 1, 0], [3, 7, 21, null, 1, 0],
    [4, 7, null, 21, 1, 0], [5, 7, 21, 25, 0, 0], [6, 7, 21, 25, 1, 1], [7, 8, 21, 25, 1, 0],
  ]) {
    h.teams.set(id, { id, hostId, createdByUserId, teamLeaderId, isEnabled, isDeleted, teamName: `Team ${id}` });
  }
  assert.deepEqual(await h.service.getAllTeams(admin), [
    { teamId: 1, teamName: 'Team 1' }, { teamId: 3, teamName: 'Team 3' },
  ]);
  assert.deepEqual(await h.service.getAllTeams({ ...admin, createdByUserId: 25 }), [
    { teamId: 2, teamName: 'Team 2' },
  ]);
  assert.deepEqual(await h.service.getAllTeams({ ...admin, createdByUserId: 99 }), []);
});

test('getAllTeams controller uses the authenticated creator for leaders, admins and support', async (t) => {
  const controller = new TeamController();
  t.mock.method(teamService, 'getAllTeams', async (payload) => payload);
  const response = { json(body) { this.body = body; } };
  const request = {
    user: { id: 22, hostId: 7, isAdminUser: 0, isTeamLeader: 1 },
    context: { allowedUsers: [25, 26], isAdminUser: false, isTeamLeader: true },
    body: { userId: 25, createdByUserId: 25, teamLeaderId: 25, allowedUsers: [25], isAdminUser: true },
  };
  await controller.getAllTeams(request, response, (error) => assert.ifError(error));
  assert.equal(response.body.data.createdByUserId, 22);

  request.context.allowedUsers = [];
  await controller.getAllTeams(request, response, (error) => assert.ifError(error));
  assert.equal(response.body.data.createdByUserId, 22);

  request.user.id = '22';
  await controller.getAllTeams(request, response, (error) => assert.ifError(error));
  assert.equal(response.body.data.createdByUserId, 22);

  for (const id of [undefined, 0, '9007199254740993']) {
    request.user.id = id;
    let error;
    await controller.getAllTeams(request, response, (value) => { error = value; });
    assert.equal(error.statusCode, 401);
  }

  request.user.id = 22;
  request.user.isAdminUser = 1;
  request.context.isAdminUser = true;
  await controller.getAllTeams(request, response, (error) => assert.ifError(error));
  assert.equal(response.body.data.createdByUserId, 22);

  request.user.id = undefined;
  let adminError;
  await controller.getAllTeams(request, response, (value) => { adminError = value; });
  assert.equal(adminError.statusCode, 401);

  request.user.id = 22;
  request.user.isAdminUser = 0;
  request.user.isSuperAdmin = 1;
  request.context.isAdminUser = false;
  request.authContext = { isSupportSession: true };
  await controller.getAllTeams(request, response, (error) => assert.ifError(error));
  assert.equal(response.body.data.createdByUserId, 22);
  request.user.id = undefined;
  let supportError;
  await controller.getAllTeams(request, response, (value) => { supportError = value; });
  assert.equal(supportError.statusCode, 401);
});

test('hierarchy returns nested reporting users with host, access, and cycle boundaries', async () => {
  const h = harness();
  const users = [
    { id: 22, hostId: 7, name: 'ZSM', profileImageUrl: 'zsm.png', designationId: 1, reportingManagerId: 26, isDeleted: 0 },
    { id: 25, hostId: 7, name: 'ASM', designationId: 2, reportingManagerId: 22, isDeleted: 0 },
    { id: 26, hostId: 7, name: 'Executive', reportingManagerId: 25, isDeleted: 0 },
    { id: 27, hostId: 7, name: 'Other ASM', designationId: 3, reportingManagerId: 22, isDeleted: 0 },
    { id: 28, hostId: 7, name: 'Deleted', reportingManagerId: 25, isDeleted: 1 },
    { id: 29, hostId: 7, name: 'Behind Deleted', reportingManagerId: 28, isDeleted: 0 },
    { id: 30, hostId: 8, name: 'Foreign', reportingManagerId: 25, isDeleted: 0 },
    { id: 99, hostId: 7, name: 'Outside scope', reportingManagerId: null, isDeleted: 0 },
  ];
  const batches = [];
  h.repository.findHierarchyUsers = async (hostId, ids, column, userAccess) => {
    batches.push([column, ids]);
    return users.filter((user) => user.hostId === hostId && user.isDeleted === 0 &&
      ids.includes(user[column]) &&
      (userAccess.allowedUserIds === null || userAccess.allowedUserIds.includes(user.id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  };
  h.repository.findHierarchyDesignations = async (hostId, ids) => {
    assert.equal(hostId, 7);
    assert.deepEqual(ids, [1, 2, 3]);
    return [{ id: '1', name: 'Zonal Manager' }, { id: 2, name: 'Area Manager' }];
  };
  h.teams.set(10, { id: 10, hostId: 7, teamName: 'Sales', teamLeaderId: 22, isDeleted: 0 });
  const scope = { ...admin, userAccess: { allowedUserIds: [22, 25, 26, 27, 28, 29] } };
  const result = await h.service.hierarchy({ ...scope, teamLeaderId: 22 });
  assert.deepEqual(result, { hierarchy: {
    userId: 22, name: 'ZSM', profileImageUrl: 'zsm.png', designation: 'Zonal Manager', members: [
      { userId: 25, name: 'ASM', profileImageUrl: null, designation: 'Area Manager', members: [
        { userId: 26, name: 'Executive', profileImageUrl: null, designation: null, members: [] },
      ] },
      { userId: 27, name: 'Other ASM', profileImageUrl: null, designation: null, members: [] },
    ],
  } });
  assert.deepEqual(batches, [['id', [22]], ['reportingManagerId', [22]],
    ['reportingManagerId', [25, 27]], ['reportingManagerId', [26]]]);

  h.repository.findHierarchyDesignations = async () => [{ id: 2, name: 'Area Manager' }];
  const subtree = await h.service.hierarchy({ ...scope, teamLeaderId: 25 });
  assert.equal(subtree.hierarchy.userId, 25);
  assert.deepEqual(subtree.hierarchy.members.map((user) => user.userId), [26]);
  await assert.rejects(h.service.hierarchy({ ...scope, teamLeaderId: 99 }), { code: 'USER_NOT_FOUND', statusCode: 404 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamLeaderId: 30 }), { code: 'USER_NOT_FOUND', statusCode: 404 });
  await assert.rejects(h.service.hierarchy({ ...scope, userAccess: { allowedUserIds: null }, teamLeaderId: 30 }), { code: 'USER_NOT_FOUND', statusCode: 404 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamLeaderId: 28 }), { code: 'USER_NOT_FOUND', statusCode: 404 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamLeaderId: 22, teamId: 10 }), { code: 'VALIDATION_ERROR', statusCode: 400 });
  await assert.rejects(h.service.hierarchy(scope), { code: 'VALIDATION_ERROR', statusCode: 400 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamId: 0 }), { code: 'VALIDATION_ERROR', statusCode: 400 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamId: 99 }), { code: 'TEAM_NOT_FOUND', statusCode: 404 });
  h.teams.set(11, { id: 11, hostId: 7, teamName: 'No leader', teamLeaderId: null, isDeleted: 0 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamId: 11 }), { code: 'TEAM_LEADER_NOT_FOUND', statusCode: 404 });
  h.teams.set(12, { id: 12, hostId: 7, teamName: 'Other', teamLeaderId: 99, isDeleted: 0 });
  await assert.rejects(h.service.hierarchy({ ...scope, teamId: 12 }), { code: 'USER_NOT_FOUND', statusCode: 404 });
  h.repository.findHierarchyUsers = async () => { throw new Error('Database unavailable'); };
  await assert.rejects(h.service.hierarchy({ ...scope, teamLeaderId: 22 }), /Database unavailable/);
});

test('team hierarchy includes only active selected members and preserves their internal reporting', async () => {
  const h = harness();
  const users = [
    { id: 21, hostId: 7, name: 'Leader', isDeleted: 0 },
    { id: 22, hostId: 7, name: 'Manager', reportingManagerId: 21, isDeleted: 0 },
    { id: 25, hostId: 7, name: 'Member', reportingManagerId: 22, isDeleted: 0 },
    { id: 26, hostId: 7, name: 'Other team member', reportingManagerId: 21, isDeleted: 0 },
    { id: 27, hostId: 7, name: 'Other subteam member', reportingManagerId: 22, isDeleted: 0 },
    { id: 28, hostId: 7, name: 'Outside manager', reportingManagerId: 26, isDeleted: 0 },
    { id: 29, hostId: 7, name: 'Disabled membership', reportingManagerId: 21, isDeleted: 0 },
    { id: 30, hostId: 7, name: 'Deleted', reportingManagerId: 21, isDeleted: 1 },
    { id: 31, hostId: 8, name: 'Foreign', reportingManagerId: 21, isDeleted: 0 },
    { id: 32, hostId: 7, name: 'Cycle A', reportingManagerId: 33, isDeleted: 0 },
    { id: 33, hostId: 7, name: 'Cycle B', reportingManagerId: 32, isDeleted: 0 },
    { id: 34, hostId: 7, name: 'Out of scope', reportingManagerId: 21, isDeleted: 0 },
  ];
  h.teams.set(10, { id: 10, hostId: 7, teamName: 'Selected', teamLeaderId: 21, isDeleted: 0 });
  h.teams.set(11, { id: 11, hostId: 7, teamName: 'Other', teamLeaderId: 21, isDeleted: 0 });
  h.repository.findActiveMemberIds = async (hostId, teamId) => {
    assert.equal(hostId, 7);
    return (teamId === 10 ? [22, 25, 28, 30, 31, 32, 33, 34] : [26])
      .map((userId) => ({ userId }));
  };
  h.repository.findHierarchyUsers = async (hostId, ids, column, access) =>
    users.filter((user) => user.hostId === hostId && user.isDeleted === 0 &&
      ids.includes(user[column]) &&
      (access.allowedUserIds === null || access.allowedUserIds.includes(user.id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const scope = { ...admin, userAccess: { allowedUserIds: [21, 22, 25, 26, 27, 28, 29, 30, 31, 32, 33] } };
  const node = (userId, name, members = []) =>
    ({ userId, name, profileImageUrl: null, designation: null, members });
  assert.deepEqual((await h.service.hierarchy({ ...scope, teamId: 10 })).hierarchy,
    node(21, 'Leader', [
      node(22, 'Manager', [node(25, 'Member')]),
      node(28, 'Outside manager'),
      node(32, 'Cycle A', [node(33, 'Cycle B')]),
    ]));
  assert.deepEqual((await h.service.hierarchy({ ...scope, teamId: 11 })).hierarchy,
    node(21, 'Leader', [node(26, 'Other team member')]));
  assert.deepEqual((await h.service.hierarchy({
    ...scope, teamId: 10, userAccess: { allowedUserIds: [21, 25] },
  })).hierarchy, node(21, 'Leader', [node(25, 'Member')]));
  h.repository.findActiveMemberIds = async () => [];
  assert.deepEqual((await h.service.hierarchy({ ...scope, teamId: 10 })).hierarchy, node(21, 'Leader'));
});

test('hierarchy repository applies host and user scope to every level and designation lookup', async (t) => {
  const repository = new TeamRepository();
  t.mock.method(User, 'findAll', async (options) => {
    assert.deepEqual(options.where, { [Op.and]: [
      { hostId: 7, isDeleted: 0, reportingManagerId: { [Op.in]: [22, 25] } },
      { id: { [Op.in]: [22, 25, 26] } },
    ] });
    assert.deepEqual(options.attributes, ['id', 'name', 'profileImageUrl', 'designationId', 'reportingManagerId']);
    return [];
  });
  t.mock.method(Designation, 'findAll', async (options) => {
    assert.deepEqual(options.where, { hostId: 7, isDeleted: 0, id: { [Op.in]: [1, 2] } });
    return [];
  });
  await repository.findHierarchyUsers(7, [22, 25], 'reportingManagerId', { allowedUserIds: [22, 25, 26] });
  await repository.findHierarchyDesignations(7, [1, 2]);
});

test('hierarchy route uses trusted access context and permits read-only support', async (t) => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const { once } = require('node:events');
  const { requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
  const { requireAdminCsrfToken } = require('../../src/shared/middleware/csrf.middleware');
  const { requireSupportReadOnlyPolicy } = require('../../src/shared/middleware/support-access.middleware');
  const { getAdminCsrfCookieName } = require('../../src/shared/utils/auth-cookie.util');
  const users = [
    { id: 22, hostId: 7, name: 'Leader', reportingManagerId: null, designationId: 1, isDeleted: 0 },
    { id: 25, hostId: 7, name: 'Manager', reportingManagerId: 22, isDeleted: 0 },
    { id: 26, hostId: 7, name: 'Employee', reportingManagerId: 25, isDeleted: 0 },
    { id: 27, hostId: 8, name: 'Foreign', reportingManagerId: 25, isDeleted: 0 },
    { id: 99, hostId: 7, name: 'Other', reportingManagerId: null, isDeleted: 0 },
  ];
  t.mock.method(User, 'findAll', async ({ where }) => {
    const [filter, scope] = where[Op.and] || [where, null];
    const column = filter.reportingManagerId ? 'reportingManagerId' : 'id';
    const ids = filter[column][Op.in];
    return users.filter((user) => user.hostId === filter.hostId && user.isDeleted === filter.isDeleted &&
      ids.includes(user[column]) && (!scope || scope.id[Op.in].includes(user.id)));
  });
  t.mock.method(Team, 'findOne', async ({ where }) =>
    where.hostId === 7 && where.id === 10 ? { teamLeaderId: 22 } : null);
  t.mock.method(TeamMember, 'findAll', async ({ where }) => {
    assert.deepEqual(where, { hostId: 7, teamId: 10, isEnabled: 1 });
    return [{ userId: 25 }, { userId: 26 }];
  });
  t.mock.method(Designation, 'findAll', async () => [{ id: 1, name: 'ZSM' }]);
  const app = express();
  app.use(express.json(), cookieParser());
  app.use((req, _res, next) => {
    if (req.headers.authorization) {
      const support = req.headers.authorization === 'support';
      req.user = { id: 22, hostId: 7, isAdminUser: 0, isTeamLeader: 1, isSuperAdmin: support ? 1 : 0 };
      req.context = { isAdminUser: false, isTeamLeader: true, allowedUsers: [25, 26] };
      if (support) req.authContext = { isSupportSession: true, accessMode: 'SUPPORT_READ_ONLY' };
    }
    next();
  });
  app.use('/api/v1/admin', requireAdminRole, requireAdminCsrfToken, requireSupportReadOnlyPolicy);
  app.use('/api/v1/admin/teams', require('../../src/routes/v1/admin/teams.routes').default);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ code: error.code }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/admin/teams/hierarchy`;
  const headers = {
    authorization: 'leader', 'content-type': 'application/json', 'x-csrf-token': 'test-csrf',
    cookie: `${getAdminCsrfCookieName()}=test-csrf`,
  };
  const response = await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ teamLeaderId: 25, hostId: 8, allowedUsers: [99], isAdmin: true }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true, message: 'Team hierarchy retrieved successfully',
    data: { hierarchy: { userId: 25, name: 'Manager', profileImageUrl: null, designation: null, members: [
      { userId: 26, name: 'Employee', profileImageUrl: null, designation: null, members: [] },
    ] } },
  });

  const supportResponse = await fetch(url, {
    method: 'POST', headers: { ...headers, authorization: 'support' }, body: JSON.stringify({ teamId: 10 }),
  });
  assert.equal(supportResponse.status, 200);
  const supportBody = await supportResponse.json();
  assert.equal(supportBody.data.hierarchy.userId, 22);
  assert.equal(supportBody.data.hierarchy.designation, 'ZSM');
  assert.deepEqual(supportBody.data.hierarchy.members.map((member) => member.userId), [25]);
  assert.deepEqual(supportBody.data.hierarchy.members[0].members.map((member) => member.userId), [26]);
  const outOfScope = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify({ teamLeaderId: 99 }),
  });
  assert.equal(outOfScope.status, 404);
  const invalid = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify({ teamId: 10, teamLeaderId: 22 }),
  });
  assert.equal(invalid.status, 400);
  const unauthenticated = await fetch(url, {
    method: 'POST', headers: { ...headers, authorization: '' }, body: '{}',
  });
  assert.equal(unauthenticated.status, 401);
  const noCsrf = await fetch(url, {
    method: 'POST', headers: { ...headers, 'x-csrf-token': '' }, body: '{}',
  });
  assert.equal(noCsrf.status, 401);
});

test('team endpoints create, replace and return active members while member list retains disabled rows', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0 });
  const created = await h.createTeam({ ...admin, teamName: 'Callers', members: [25, 22, 25] });
  const teamId = created.team.id;
  assert.deepEqual(created.team.members.map((member) => member.userId), [22, 25]);
  const original = created.team.members[0];
  const updated = await h.updateTeam({ ...admin, teamId, members: [25] });
  assert.deepEqual(updated.team.members.map((member) => member.userId), [25]);
  assert.deepEqual((await h.service.detail({ ...admin, teamId })).team.members.map((member) => member.userId), [25]);
  assert.deepEqual((await h.service.list({ ...admin })).teams[0].members.map((member) => member.userId), [25]);
  assert.equal((await h.service.listMembers({ ...admin, teamId })).members.length, 2);
  const restored = await h.updateTeam({ ...admin, teamId, members: [22] });
  assert.equal(restored.team.members[0].id, original.id);
  assert.equal(restored.team.members[0].createdAt, original.createdAt);
  await h.updateTeam({ ...admin, teamId, teamName: 'Renamed' });
  assert.equal((await h.service.detail({ ...admin, teamId })).team.members.length, 1);
  await assert.rejects(h.updateTeam({ ...admin, teamId, members: [] }), { code: 'VALIDATION_ERROR' });
  assert.deepEqual((await h.service.list({ ...admin })).teams[0].members.map((member) => member.userId), [22]);
});

test('team responses omit deletion fields while retaining other team details', async () => {
  const h = harness();
  const created = await h.createTeam({ ...admin, teamName: 'Callers', members: [22] });
  const otherTeam = await h.createTeam({ ...admin, teamName: 'Field' });
  const teamId = created.team.id;
  const updated = await h.updateTeam({ ...admin, teamId, teamName: 'Renamed' });
  const detail = await h.service.detail({ ...admin, teamId });
  const list = await h.service.list(admin);
  for (const result of [created, otherTeam, updated, detail]) {
    assert.equal(Object.hasOwn(result, 'members'), false);
    assert.ok(Array.isArray(result.team.members));
  }
  assert.equal(otherTeam.team.members.length, 1);
  for (const team of [created.team, otherTeam.team, updated.team, detail.team, ...list.teams]) {
    assert.equal(Object.hasOwn(team, 'isDeleted'), false);
    assert.equal(Object.hasOwn(team, 'deletedAt'), false);
    assert.ok(team.id);
    assert.equal(team.hostId, 7);
    assert.equal(team.isEnabled, 1);
    assert.ok(team.createdAt);
  }
  await h.service.remove({ ...admin, teamId });
  assert.equal(h.teams.get(teamId).isDeleted, 1);
  assert.ok(h.teams.get(teamId).deletedAt);
});

test('membership arrays contain only the requested fields; scalar teamId remains numeric', async () => {
  const h = harness();
  for (const method of ['listActiveMembers', 'listMembers', 'createMember', 'updateMember']) {
    const original = h.repository[method];
    h.repository[method] = async (...args) => {
      const result = await original(...args);
      for (const member of Array.isArray(result) ? result : [result]) {
        const toJSON = member.toJSON.bind(member);
        member.toJSON = () => {
          const row = toJSON();
          return {
            ...row, id: String(row.id), teamId: String(row.teamId),
            userId: String(row.userId), createdAt: String(row.createdAt),
            updatedAt: row.updatedAt == null ? row.updatedAt : String(row.updatedAt),
          };
        };
      }
      return result;
    };
  }
  const created = await h.createTeam({ ...admin, teamName: 'Callers', members: [22] });
  const teamId = created.team.id;
  const updated = await h.updateTeam({ ...admin, teamId, members: [22] });
  const detail = await h.service.detail({ ...admin, teamId });
  const list = await h.service.list(admin);
  const memberList = await h.service.listMembers({ ...admin, teamId });
  const disabled = await h.service.updateMember({ ...admin, teamId, userId: 22, isEnabled: 0 });
  const added = await h.service.addMember({ ...admin, teamId, userId: [22] });
  const removed = await h.service.removeMember({ ...admin, teamId, userId: 22 });
  for (const member of [
    ...created.team.members, ...updated.team.members, ...detail.team.members, ...list.teams[0].members,
    ...memberList.members, ...added.members,
  ]) {
    assert.deepEqual(Object.keys(member).sort(),
      ['createdAt', 'employeeCode', 'id', 'isEnabled', 'name', 'userId', ...(member.updatedAt === undefined ? [] : ['updatedAt'])].sort());
    assert.equal(member.userId, 22);
    assert.equal(member.name, 'Alice');
    assert.equal(member.employeeCode, 'E123');
    assert.equal(typeof member.id, 'number');
    assert.equal(typeof member.createdAt, 'string');
  }
  assert.equal(created.team.members[0].updatedAt, undefined);
  assert.equal(typeof added.members[0].updatedAt, 'string');
  assert.equal(disabled.member.teamId, teamId);
  assert.equal(removed.member.teamId, teamId);
  h.users.get(22).employeeCode = null;
  assert.equal((await h.service.listMembers({ ...admin, teamId })).members[0].employeeCode, null);
  h.users.delete(22);
  const missingUser = (await h.service.listMembers({ ...admin, teamId })).members[0];
  assert.equal(missingUser.name, null);
  assert.equal(missingUser.employeeCode, null);
});

test('unsafe stored membership team IDs fail explicitly before committing team changes', async () => {
  const h = harness();
  const created = await h.createTeam({ ...admin, teamName: 'Callers', members: [22] });
  const original = h.repository.listActiveMembers;
  h.repository.listActiveMembers = async (...args) => {
    const members = await original(...args);
    for (const member of members) {
      const toJSON = member.toJSON.bind(member);
      member.toJSON = () => ({ ...toJSON(), teamId: '9007199254740992' });
    }
    return members;
  };
  await assert.rejects(h.updateTeam({ ...admin, teamId: created.team.id, teamName: 'Changed' }), {
    code: 'TEAM_DATA_ERROR', statusCode: 500,
  });
  assert.equal(h.teams.get(created.team.id).teamName, 'Callers');
  assert.equal(h.transactions.at(-1).rolledBack, true);
});

test('team and membership responses use the authenticated host timezone and datetime format', async (t) => {
  t.mock.method(Date, 'now', () => 1704067200000);
  const requestedHosts = [];
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async (hostId) => {
    requestedHosts.push(hostId);
    return hostId === 7
      ? { timeZone: 'America/New_York', dateTimeFormat: 'DD/MM/YYYY HH:mm', dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm' }
      : { timeZone: 'Asia/Kolkata', dateTimeFormat: 'YYYY-MM-DD HH:mm', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
  });
  const h = harness();
  const created = await h.createTeam({ ...admin, teamName: 'Callers', members: [22] });
  const teamId = created.team.id;
  assert.equal(created.team.createdAt, '31/12/2023 19:00');
  assert.equal(created.team.updatedAt, null);
  assert.equal(created.team.members[0].createdAt, '31/12/2023 19:00');
  assert.equal(Object.hasOwn(created.team.members[0], 'updatedAt'), false);
  const otherHost = await h.createTeam({ ...admin, hostId: 8, teamName: 'Foreign', members: [23] });
  assert.equal(otherHost.team.createdAt, '2024-01-01 05:30');
  const updated = await h.updateTeam({ ...admin, teamId, teamName: 'Updated' });
  assert.equal(updated.team.updatedAt, '31/12/2023 19:00');
  const list = await h.service.list(admin);
  const detail = await h.service.detail({ ...admin, teamId });
  assert.equal(list.teams[0].members[0].createdAt, '31/12/2023 19:00');
  assert.equal(detail.team.updatedAt, '31/12/2023 19:00');
  const scalar = await h.service.updateMember({ ...admin, teamId, userId: 22, isEnabled: 0 });
  assert.equal(scalar.member.updatedAt, '31/12/2023 19:00');
  const batch = await h.service.addMember({ ...admin, teamId, userId: [22] });
  assert.equal(batch.members[0].updatedAt, '31/12/2023 19:00');
  const members = await h.service.listMembers({ ...admin, teamId });
  assert.equal(members.members[0].createdAt, '31/12/2023 19:00');
  assert.equal(members.members[0].updatedAt, '31/12/2023 19:00');
  assert.ok(requestedHosts.includes(7) && requestedHosts.includes(8));
  assert.equal(h.teams.get(teamId).createdAt, 1704067200);
  assert.equal([...h.members.values()][0].updatedAt, 1704067200);
});

test('host settings failures do not commit team or member writes', async (t) => {
  const h = harness();
  const team = (await h.seedEmptyTeam()).team;
  const failure = new Error('Settings unavailable');
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => { throw failure; });
  await assert.rejects(h.createTeam({ ...admin, teamName: 'Other' }), (error) => error === failure);
  await assert.rejects(h.updateTeam({ ...admin, teamId: team.id, teamName: 'Changed' }), (error) => error === failure);
  await assert.rejects(h.add(team.id), (error) => error === failure);
  assert.equal(h.teams.size, 1);
  assert.equal(h.teams.get(team.id).teamName, 'Telecallers');
  assert.equal(h.members.size, 0);
});

test('team membership validation and failures roll back team and member changes', async () => {
  const h = harness();
  for (const members of [null, 22, [22, 0], [22, {}]]) {
    await assert.rejects(h.createTeam({ ...admin, teamName: 'Invalid', members }), { code: 'VALIDATION_ERROR' });
    await assert.rejects(h.updateTeam({ ...admin, teamId: 1, members }), { code: 'VALIDATION_ERROR' });
  }
  await assert.rejects(h.createTeam({ ...admin, teamName: 'Invalid', members: [22, 23] }), { code: 'TEAM_USER_NOT_FOUND' });
  assert.equal(h.teams.size, 0);
  assert.equal(h.members.size, 0);
  const { team } = await h.createTeam({ ...admin, teamName: 'Original', members: [22] });
  await assert.rejects(h.updateTeam({ ...admin, teamId: team.id, teamName: 'Changed', members: [24] }), { code: 'TEAM_USER_NOT_FOUND' });
  assert.equal(h.teams.get(team.id).teamName, 'Original');
  assert.equal([...h.members.values()][0].isEnabled, 1);
});

test('team member uniqueness errors are reported as membership conflicts and roll back team creation', async () => {
  const h = harness();
  h.repository.createMember = async () => { throw new UniqueConstraintError({ errors: [] }); };
  await assert.rejects(h.createTeam({ ...admin, teamName: 'Callers', members: [22] }), {
    code: 'TEAM_MEMBER_EXISTS', statusCode: 409,
  });
  assert.equal(h.teams.size, 0);
});

test('names are host-scoped, reserved while disabled, and reusable after soft deletion without cascading', async () => {
  const h = harness();
  const { team } = await h.seedEmptyTeam();
  const { member } = await h.add(team.id);
  await assert.rejects(h.create('telecallers'), { code: 'TEAM_NAME_EXISTS', statusCode: 409 });
  await h.seedEmptyTeam('Telecallers', { ...admin, hostId: 8 });
  await h.updateTeam({ ...admin, teamId: team.id, isEnabled: 0 });
  await assert.rejects(h.create('TELECALLERS'), { code: 'TEAM_NAME_EXISTS' });
  await h.updateTeam({ ...admin, teamId: team.id, teamName: ' Calling ', isEnabled: 1 });
  assert.equal(h.teams.get(team.id).teamName, 'Calling');
  const another = (await h.seedEmptyTeam('Another')).team;
  await assert.rejects(h.updateTeam({ ...admin, teamId: another.id, teamName: 'calling' }), { statusCode: 409 });
  const originalMember = structuredClone(h.members.get(member.id));
  await h.service.remove({ ...admin, teamId: team.id });
  assert.equal(h.teams.get(team.id).isDeleted, 1);
  assert.ok(h.teams.get(team.id).deletedAt > 0);
  assert.deepEqual(h.members.get(member.id), originalMember);
  const replacement = (await h.seedEmptyTeam('Calling')).team;
  assert.notEqual(replacement.id, team.id);
  assert.deepEqual((await h.service.detail({ ...admin, teamId: replacement.id })).team.members, []);
});

test('one user joins multiple teams; duplicate membership is rejected and disabled rows reactivate', async () => {
  const h = harness();
  const first = (await h.seedEmptyTeam()).team.id;
  const second = (await h.seedEmptyTeam('Field Officers')).team.id;
  const initial = (await h.add(first)).member;
  await h.add(second);
  assert.equal(h.members.size, 2);
  await assert.rejects(h.add(first), { code: 'TEAM_MEMBER_EXISTS', statusCode: 409 });
  assert.equal(h.members.size, 2);
  await h.service.removeMember({ ...admin, teamId: first, userId: 22 });
  assert.equal(h.members.get(initial.id).isEnabled, 0);
  const reactivated = (await h.add(first)).member;
  assert.equal(reactivated.id, initial.id);
  assert.equal(reactivated.createdAt, initial.createdAt);
  assert.equal(reactivated.isEnabled, 1);
  assert.equal(h.members.size, 2);
  assert.equal((await h.service.detail({ ...admin, teamId: first })).team.members.length, 1);
});

test('membership update enables/disables only the identified row; removal is non-destructive', async () => {
  const h = harness();
  const teamId = (await h.seedEmptyTeam()).team.id;
  const { member } = await h.add(teamId);
  for (const isEnabled of [0, 1]) {
    const updated = await h.service.updateMember({ ...admin, teamId, userId: 22, isEnabled, id: 999 });
    assert.equal(updated.member.isEnabled, isEnabled);
    for (const key of ['id', 'hostId', 'teamId', 'userId', 'createdAt']) assert.equal(updated.member[key], member[key]);
  }
  await h.service.removeMember({ ...admin, teamId, userId: 22 });
  await h.service.removeMember({ ...admin, teamId, userId: 22 });
  assert.equal(h.members.size, 1);
  assert.equal((await h.service.listMembers({ ...admin, teamId })).members[0].isEnabled, 0);
  h.users.get(22).isDeleted = 1;
  await assert.rejects(h.add(teamId), { code: 'TEAM_USER_NOT_FOUND' });
  await h.service.removeMember({ ...admin, teamId, userId: 22 });
});

test('membership arrays add, deduplicate, reactivate, update and remove atomically while preserving scalar responses', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, isDeleted: 0 });
  const teamId = (await h.seedEmptyTeam()).team.id;
  const original = (await h.add(teamId, 22)).member;
  await h.service.removeMember({ ...admin, teamId, userId: 22 });
  const beforeTransactions = h.transactions.length;
  const added = await h.add(teamId, [25, 22, 25]);
  assert.deepEqual(added.members.map((member) => member.userId), [22, 25]);
  assert.equal(Object.hasOwn(added, 'member'), false);
  assert.equal(added.members[0].id, original.id);
  assert.equal(added.members[0].createdAt, original.createdAt);
  assert.equal(h.transactions.length, beforeTransactions + 1);
  for (const isEnabled of [0, 1]) {
    const updated = await h.service.updateMember({ ...admin, teamId, userId: [25, 22, 22], isEnabled });
    assert.equal(updated.members.length, 2);
    assert.ok(updated.members.every((member) => member.isEnabled === isEnabled));
  }
  const removed = await h.service.removeMember({ ...admin, teamId, userId: [22, 25] });
  assert.ok(removed.members.every((member) => member.isEnabled === 0));
  assert.equal(h.members.size, 2);
  const scalar = await h.add(teamId, 22);
  assert.equal(scalar.member.userId, 22);
  assert.equal(Object.hasOwn(scalar, 'members'), false);
  assert.equal((await h.service.updateMember({ ...admin, teamId, userId: [22], isEnabled: 0 })).members.length, 1);
});

test('invalid membership arrays fail before opening a transaction for every mutation', async () => {
  const h = harness();
  const teamId = (await h.seedEmptyTeam()).team.id;
  for (const action of ['addMember', 'updateMember', 'removeMember']) {
    for (const userId of [[], [22, 0], [22, true], [[22]], [22, null], [22, 1.5], [22, {}], [22, Number.MAX_SAFE_INTEGER + 1]]) {
      await assert.rejects(h.service[action]({ ...admin, teamId, userId, isEnabled: 1 }), { code: 'VALIDATION_ERROR', statusCode: 400 });
    }
  }
  assert.equal(h.transactions.length, 1);
  assert.equal(h.transactions[0].committed, true);
  assert.equal(h.members.size, 0);
});

test('batch add rolls back earlier additions for foreign users and existing enabled memberships', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, isDeleted: 0 });
  const teamId = (await h.seedEmptyTeam()).team.id;
  await assert.rejects(h.add(teamId, [22, 23]), { code: 'TEAM_USER_NOT_FOUND' });
  assert.equal(h.members.size, 0);
  await h.add(teamId, 25);
  const before = structuredClone([...h.members]);
  await assert.rejects(h.add(teamId, [22, 25]), { code: 'TEAM_MEMBER_EXISTS', statusCode: 409 });
  assert.deepEqual([...h.members], before);
  for (const action of ['addMember', 'updateMember', 'removeMember']) {
    await assert.rejects(h.service[action]({ ...admin, hostId: 8, teamId, userId: [23], isEnabled: 0 }), { code: 'TEAM_NOT_FOUND' });
  }
  assert.ok(h.transactions.slice(1, 2).concat(h.transactions.slice(3)).every((transaction) => transaction.rolledBack));
});

test('batch update and remove roll back earlier changes when a later membership is missing', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, isDeleted: 0 });
  const teamId = (await h.seedEmptyTeam()).team.id;
  await h.add(teamId, 22);
  const before = structuredClone([...h.members]);
  for (const action of ['updateMember', 'removeMember']) {
    await assert.rejects(h.service[action]({ ...admin, teamId, userId: [22, 25], isEnabled: 0 }), { code: 'TEAM_MEMBER_NOT_FOUND', statusCode: 404 });
    assert.deepEqual([...h.members], before);
  }
});

test('batch write failures roll back all members and use stable user lock ordering', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, isDeleted: 0 });
  const teamId = (await h.seedEmptyTeam()).team.id;
  const lockedUsers = [];
  const findUser = h.repository.findUser;
  h.repository.findUser = async (...args) => {
    lockedUsers.push(args[1]);
    return findUser(...args);
  };
  const createMember = h.repository.createMember;
  const failure = new Error('Second member write failed');
  h.repository.createMember = async (...args) => {
    const member = await createMember(...args);
    if (member.userId === 25) throw failure;
    return member;
  };
  await assert.rejects(h.add(teamId, [25, 22]), (error) => error === failure);
  assert.deepEqual(lockedUsers, [22, 25]);
  assert.equal(h.members.size, 0);
  assert.ok(h.transactions.at(-1).rolledBack && !h.transactions.at(-1).committed);
});

test('membership errors identify the affected user for scalar and array requests without leaking foreign names', async () => {
  const h = harness();
  h.users.set(25, { id: 25, hostId: 7, name: 'Bob', isDeleted: 0 });
  const teamId = (await h.seedEmptyTeam()).team.id;
  await h.add(teamId, 22);
  for (const userId of [22, [22, 25]]) {
    await assert.rejects(h.add(teamId, userId), {
      code: 'TEAM_MEMBER_EXISTS', statusCode: 409,
      message: 'Alice is already a member of this team',
    });
  }
  for (const action of ['updateMember', 'removeMember']) {
    for (const userId of [25, [22, 25]]) {
      await assert.rejects(h.service[action]({ ...admin, teamId, userId, isEnabled: 0 }), {
        code: 'TEAM_MEMBER_NOT_FOUND', statusCode: 404,
        message: 'Team membership not found for Bob',
      });
    }
    assert.equal([...h.members.values()][0].isEnabled, 1);
  }
  await assert.rejects(h.add(teamId, [22, 23]), { code: 'TEAM_MEMBER_EXISTS' });
  for (const action of ['addMember', 'updateMember', 'removeMember']) {
    for (const userId of [23, [23]]) {
      await assert.rejects(h.service[action]({ ...admin, teamId, userId, isEnabled: 0 }), {
        code: 'TEAM_USER_NOT_FOUND', message: 'User is unavailable in this host',
      });
    }
  }
  await h.service.removeMember({ ...admin, teamId, userId: 22 });
  h.repository.createMember = async () => { throw new UniqueConstraintError({ errors: [] }); };
  await assert.rejects(h.add(teamId, [22, 25]), {
    code: 'TEAM_MEMBER_EXISTS', message: 'Bob is already a member of this team',
  });
  assert.equal([...h.members.values()][0].isEnabled, 0);
});

test('all operations reject non-admins and foreign/deleted teams; membership rejects foreign users', async () => {
  const h = harness();
  const teamId = (await h.seedEmptyTeam()).team.id;
  for (const action of ['create', 'list', 'detail', 'update', 'remove', 'listMembers', 'addMember', 'updateMember', 'removeMember']) {
    await assert.rejects(h.service[action]({ ...admin, isAdmin: false, teamId, userId: 22, teamName: 'Other', isEnabled: 0 }), { statusCode: 403 });
  }
  for (const action of ['detail', 'update', 'remove', 'listMembers', 'addMember', 'updateMember', 'removeMember']) {
    await assert.rejects(h.service[action]({ ...admin, hostId: 8, teamId, userId: 23, teamName: 'Other', teamLeaderId: 23, members: [20], isEnabled: 0 }), { code: 'TEAM_NOT_FOUND', statusCode: 404 });
  }
  for (const userId of [23, 24, 999]) await assert.rejects(h.add(teamId, userId), { code: 'TEAM_USER_NOT_FOUND' });
  await assert.rejects(h.service.updateMember({ ...admin, teamId, userId: 22, isEnabled: 1 }), { code: 'TEAM_MEMBER_NOT_FOUND' });
  await h.service.remove({ ...admin, teamId });
  await assert.rejects(h.add(teamId), { code: 'TEAM_NOT_FOUND' });
  assert.equal(h.members.size, 0);
});

test('malformed names, identifiers, flags, pagination and absent update fields fail explicitly', async () => {
  const h = harness();
  for (const teamName of ['', ' ', null, 2, 'a'.repeat(101)]) {
    await assert.rejects(h.createTeam({ ...admin, teamName }), { statusCode: 400 });
  }
  for (const teamId of [0, -1, true, '1\n', '1e2', [], 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(h.service.detail({ ...admin, teamId }), { statusCode: 400 });
  }
  const teamId = (await h.seedEmptyTeam()).team.id;
  for (const isEnabled of [true, null, 2, '1', undefined]) {
    await assert.rejects(h.service.updateMember({ ...admin, teamId, userId: 22, isEnabled }), { statusCode: 400 });
  }
  for (const fields of [{ limit: 101 }, { page: 0 }, { page: '1\n' }, { search: false }, { limit: 100, page: Number.MAX_SAFE_INTEGER }]) {
    await assert.rejects(h.service.list({ ...admin, ...fields }), { statusCode: 400 });
  }
  await assert.rejects(h.service.update({ ...admin, teamId }), { statusCode: 400 });
  await assert.rejects(h.service.list({ ...admin, hostId: 0 }), { statusCode: 401 });
});

test('failed writes roll back membership/team mutations and preserve original persistence errors', async () => {
  const h = harness();
  const teamId = (await h.seedEmptyTeam()).team.id;
  const original = structuredClone([...h.teams]);
  h.fail();
  await assert.rejects(h.add(teamId), /Persistence failed/);
  assert.equal(h.members.size, 0);
  await assert.rejects(h.updateTeam({ ...admin, teamId, teamName: 'Changed' }), /Persistence failed/);
  assert.deepEqual([...h.teams], original);
  assert.ok(h.transactions.slice(1).every((transaction) => transaction.rolledBack && !transaction.committed));
});

test('repository lookups and joins enforce host scope and mutations take transaction locks', async (t) => {
  const repository = new TeamRepository();
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(Team, 'findAll', async (options) => {
    assert.deepEqual(options, {
      attributes: ['id', 'teamName'],
      where: { hostId: 7, createdByUserId: 25, isEnabled: 1, isDeleted: 0 },
      order: [['teamName', 'ASC'], ['id', 'ASC']],
      raw: true,
    });
    return [];
  });
  await repository.getAllTeams(7, 25);
  t.mock.method(Team, 'findOne', async (options) => {
    assert.deepEqual(options.where, { id: 12, hostId: 7, isDeleted: 0 });
    assert.equal(options.lock, 'UPDATE');
    assert.equal(options.transaction, transaction);
  });
  await repository.find(7, 12, transaction);
  t.mock.method(User, 'findOne', async (options) => {
    assert.deepEqual(options.where, { id: 22, hostId: 7 });
    assert.ok(options.attributes.includes('name'));
    assert.equal(options.lock, 'UPDATE');
  });
  await repository.findUser(7, 22, transaction);
  t.mock.method(TeamMember, 'findOne', async (options) => {
    assert.deepEqual(options.where, { hostId: 7, teamId: 12, userId: 22 });
    assert.equal(options.transaction, transaction);
    assert.equal(options.lock, 'UPDATE');
  });
  await repository.findMember(7, 12, 22, transaction);
  t.mock.method(TeamMember, 'findAll', async (options) => {
    assert.deepEqual(options.where, { hostId: 7, teamId: 12 });
    assert.deepEqual(options.include[0].where, { hostId: 7 });
    assert.deepEqual(options.include[0].attributes, ['id', 'name', 'employeeCode']);
  });
  await repository.listMembers(7, 12);
  t.mock.method(TeamMember, 'findAll', async (options) => {
    assert.equal(options.where.hostId, 7);
    assert.deepEqual(options.where.teamId[Op.in], [12, 13]);
    assert.equal(options.where.isEnabled, 1);
    assert.deepEqual(options.include[0].where, { hostId: 7 });
    assert.deepEqual(options.include[0].attributes, ['id', 'name', 'employeeCode']);
    assert.equal(options.transaction, transaction);
  });
  await repository.listActiveMembers(7, [12, 13], transaction);
  t.mock.method(Team, 'findAndCountAll', async (options) => {
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isDeleted, 0);
    assert.equal(options.where.teamName[Op.like], '%call%');
    assert.equal(options.distinct, false);
    assert.equal(options.include.length, 1);
    assert.equal(options.include[0].as, 'teamLeader');
    assert.deepEqual(options.include[0].attributes, ['id', 'name']);
    assert.equal(options.limit, 10);
    assert.equal(options.offset, 10);
  });
  await repository.list(7, 2, 10, 'call');
  t.mock.method(Team, 'findAndCountAll', async (options) => {
    assert.deepEqual(options.where, { hostId: 7, isDeleted: 0 });
    assert.equal(options.distinct, true);
    assert.equal(options.include[0].model, TeamMember);
    assert.equal(options.include[0].as, 'members');
    assert.equal(options.include[0].required, true);
    assert.deepEqual(options.include[0].attributes, []);
    assert.deepEqual(options.include[0].where, { hostId: 7, userId: 22, isEnabled: 1 });
    assert.equal(options.include[1].as, 'teamLeader');
    assert.equal(options.limit, 1);
    assert.equal(options.offset, 1);
  });
  await repository.list(7, 2, 1, undefined, 22);
  const managerUpdates = [];
  t.mock.method(User, 'update', async (values, options) => {
    managerUpdates.push({ values, options });
    return [1];
  });
  await repository.syncReportingManagers(7, [22, 23], [23, 24], 20, 30, transaction);
  assert.equal(managerUpdates.length, 2);
  assert.deepEqual(managerUpdates[0].values, { reportingManagerId: null, updatedAt: managerUpdates[0].values.updatedAt });
  assert.deepEqual(managerUpdates[0].options.where, {
    hostId: 7, id: { [Op.in]: [22, 23] }, reportingManagerId: 20, isDeleted: 0,
  });
  assert.deepEqual(managerUpdates[1].values, { reportingManagerId: 30, updatedAt: managerUpdates[1].values.updatedAt });
  assert.deepEqual(managerUpdates[1].options.where, {
    hostId: 7, id: { [Op.in]: [23, 24] }, isDeleted: 0,
  });
  assert.equal(managerUpdates[0].options.transaction, transaction);
  assert.equal(managerUpdates[1].options.transaction, transaction);
  await repository.markTeamLeader(7, 22, transaction);
  assert.deepEqual(managerUpdates[2].values, { isTeamLeader: 1, updatedAt: managerUpdates[2].values.updatedAt });
  assert.deepEqual(managerUpdates[2].options.where, { id: 22, hostId: 7, isDeleted: 0 });
  assert.equal(managerUpdates[2].options.transaction, transaction);
  await repository.clearTeamLeader(7, 22, transaction);
  assert.deepEqual(managerUpdates[3].values, { isTeamLeader: 0, updatedAt: managerUpdates[3].values.updatedAt });
  assert.deepEqual(managerUpdates[3].options.where, { id: 22, hostId: 7 });
  assert.equal(managerUpdates[3].options.transaction, transaction);
});

test('delete manager cleanup uses host-scoped memberships and the transaction', async (t) => {
  const repository = new TeamRepository();
  const transaction = {};
  const findAll = t.mock.method(TeamMember, 'findAll', async (options) => {
    assert.deepEqual(options, { attributes: ['userId'], where: { hostId: 7, teamId: 12 }, transaction });
    return [{ userId: 22 }, { userId: 23 }];
  });
  const update = t.mock.method(User, 'update', async (values, options) => {
    assert.deepEqual(values, { reportingManagerId: null, updatedAt: values.updatedAt });
    assert.deepEqual(options.where, { hostId: 7, id: { [Op.in]: [22, 23] }, reportingManagerId: 20 });
    assert.equal(options.transaction, transaction);
    return [2];
  });
  await repository.clearDeletedTeamReportingManagers(7, 12, 20, transaction);
  assert.equal(update.mock.callCount(), 1);
  findAll.mock.mockImplementation(async () => []);
  await repository.clearDeletedTeamReportingManagers(7, 12, 20, transaction);
  assert.equal(update.mock.callCount(), 1);
});

test('controllers ignore client host/admin flags, honor switched context, and reject invalid bodies', async (t) => {
  const controller = new TeamController();
  const calls = [];
  t.mock.method(teamService, 'create', async (payload) => { calls.push(payload); return { team: { hostId: payload.hostId } }; });
  const response = { json(value) { this.body = value; } };
  const fail = (error) => { throw error; };
  await controller.create({
    body: { teamName: 'Telecallers', teamLeaderId: 22, hostId: 8, isAdmin: true },
    user: { hostId: 7, isAdminUser: 1 },
  }, response, fail);
  assert.equal(calls[0].hostId, 7);
  assert.equal(calls[0].teamLeaderId, 22);
  assert.equal(response.body.success, true);
  assert.ok(response.body.message);
  await controller.create({
    body: { hostId: 999 }, user: { hostId: 8, isSuperAdmin: 1 },
    authContext: { isSupportSession: true, currentHostId: 8 },
  }, response, fail);
  assert.equal(calls[1].hostId, 8);
  assert.equal(calls[1].isAdmin, true);
  await controller.create({ body: { isAdmin: true }, user: { hostId: 7 } }, response, fail);
  assert.equal(calls[2].isAdmin, false);
  let error;
  await controller.create({ body: [], user: { hostId: 7 } }, response, (value) => { error = value; });
  assert.equal(error.statusCode, 400);
});

test('team HTTP endpoints use existing admin authorization/CSRF and standard responses', async (t) => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const { once } = require('node:events');
  const { requireAdminRole } = require('../../src/shared/middleware/auth.middleware');
  const { requireAdminCsrfToken } = require('../../src/shared/middleware/csrf.middleware');
  const { getAdminCsrfCookieName } = require('../../src/shared/utils/auth-cookie.util');
  const router = require('../../src/routes/v1/admin/teams.routes').default;
  const h = harness();
  for (const action of ['create', 'list', 'getAllTeams', 'detail', 'update', 'remove', 'listMembers', 'addMember', 'updateMember', 'removeMember']) {
    t.mock.method(teamService, action, (payload) => h.service[action](payload));
  }
  const app = express();
  app.use(express.json(), cookieParser());
  app.use((req, _res, next) => {
    if (req.headers.authorization) {
      const isAdminUser = ['admin', 'leader-admin'].includes(req.headers.authorization) ? 1 : 0;
      const isTeamLeader = ['leader', 'leader-admin', 'empty-leader', 'no-context'].includes(req.headers.authorization) ? 1 : 0;
      req.user = { id: req.headers.authorization === 'empty-leader' ? 27 : 22, hostId: 7, isAdminUser, isTeamLeader };
      if (req.headers.authorization !== 'no-context') {
        req.context = {
          isAdminUser: Boolean(isAdminUser),
          isTeamLeader: Boolean(isTeamLeader),
          allowedUsers: req.headers.authorization === 'leader' ? [25] : [],
        };
      }
    }
    next();
  });
  app.use('/api/v1/admin/teams', requireAdminRole, requireAdminCsrfToken, router);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ success: false, message: error.message, code: error.code }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/admin/teams`;
  async function post(path, body, headers = {}) {
    const response = await fetch(`${url}/${path}`, {
      method: 'POST',
      headers: { authorization: 'admin', 'content-type': 'application/json', 'x-csrf-token': 'team-test-csrf', cookie: `${getAdminCsrfCookieName()}=team-test-csrf`, ...headers },
      body: JSON.stringify(body),
    });
    assert.match(response.headers.get('content-type') || '', /application\/json/, `${path}: HTTP ${response.status}`);
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await post('list', {}, { authorization: '' })).status, 401);
  assert.equal((await post('list', {}, { authorization: 'employee' })).status, 403);
  assert.equal((await post('list', {}, { 'x-csrf-token': '' })).status, 401);
  h.users.set(27, { id: 27, hostId: 7, name: 'Existing', isDeleted: 0 });
  assert.equal((await post('create', { teamName: 'Invalid', teamLeaderId: 22, members: [] })).status, 400);
  const created = await post('create', { teamName: 'Callers', teamLeaderId: 22, members: [27], hostId: 999 });
  assert.equal(created.body.data.team.hostId, 7);
  const teamId = created.body.data.team.id;
  h.users.set(25, { id: 25, hostId: 7, isDeleted: 0 });
  const withMembers = await post('create', { teamName: 'Another', teamLeaderId: 22, members: [25] });
  assert.deepEqual(withMembers.body.data.team.members.map((member) => member.userId), [25]);
  assert.match(withMembers.body.data.team.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.match(withMembers.body.data.team.members[0].createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal((await post('update', { teamId, teamName: 'Callers', teamLeaderId: 22 })).status, 400);
  const replaced = await post('update', { teamId: withMembers.body.data.team.id, teamName: 'Another', teamLeaderId: 22, members: [25] });
  assert.deepEqual(replaced.body.data.team.members.map((member) => member.userId), [25]);
  assert.equal(typeof replaced.body.data.team.updatedAt, 'string');
  const listed = await post('list', {});
  assert.deepEqual(listed.body.data.teams.find((team) => team.id === withMembers.body.data.team.id).members.map((member) => member.userId), [25]);
  const allTeams = await post('getAllTeams', { hostId: 999, page: 1, limit: 1, search: 'missing' });
  assert.equal(allTeams.status, 200);
  assert.deepEqual(allTeams.body.data, [
    { teamId: withMembers.body.data.team.id, teamName: 'Another' },
    { teamId, teamName: 'Callers' },
  ]);
  await t.test('getAllTeams uses the trusted creator for leaders and administrators', async () => {
    h.teams.get(teamId).createdByUserId = 25;
    h.teams.get(withMembers.body.data.team.id).teamLeaderId = 25;
    try {
      const leaderTeams = await post('getAllTeams', {
        hostId: 999, userId: 25, createdByUserId: 25, teamLeaderId: 25, allowedUsers: [25], isAdminUser: true,
      }, { authorization: 'leader' });
      assert.equal(leaderTeams.status, 200);
      assert.deepEqual(leaderTeams.body.data, [{ teamId: withMembers.body.data.team.id, teamName: 'Another' }]);
      assert.deepEqual((await post('getAllTeams', {}, { authorization: 'empty-leader' })).body.data, []);
      assert.equal((await post('getAllTeams', {}, { authorization: 'no-context' })).status, 500);
      assert.deepEqual((await post('getAllTeams', {}, { authorization: 'leader-admin' })).body.data, [
        { teamId: withMembers.body.data.team.id, teamName: 'Another' },
      ]);
      assert.deepEqual((await post('getAllTeams', {}, { authorization: 'admin' })).body.data, [
        { teamId: withMembers.body.data.team.id, teamName: 'Another' },
      ]);
    } finally {
      h.teams.get(teamId).createdByUserId = 22;
      h.teams.get(withMembers.body.data.team.id).teamLeaderId = 22;
    }
  });
  assert.equal((await post('getAllTeams', {}, { authorization: '' })).status, 401);
  assert.equal((await post('getAllTeams', {}, { authorization: 'employee' })).status, 403);
  assert.equal((await post('getAllTeams', {}, { 'x-csrf-token': '' })).status, 401);
  const detail = await post('detail', { teamId: withMembers.body.data.team.id });
  assert.deepEqual(detail.body.data.team.members.map((member) => member.userId), [25]);
  for (const response of [withMembers, replaced, detail]) {
    assert.equal(Object.hasOwn(response.body.data, 'members'), false);
  }
  const filtered = await post('list', { filters: { userId: 25 } });
  assert.deepEqual(filtered.body.data.teams.map((team) => team.id), [withMembers.body.data.team.id]);
  assert.equal((await post('list', { filters: { userId: '25' } })).status, 400);
  const batchAdded = await post('members/add', { teamId, userId: [25, 22, 25], hostId: 999 });
  assert.equal(batchAdded.status, 200);
  assert.deepEqual(batchAdded.body.data.members.map((member) => member.userId), [22, 25]);
  assert.equal(batchAdded.body.data.members[0].name, 'Alice');
  assert.equal(Object.hasOwn(batchAdded.body.data.members[0], 'hostId'), false);
  const duplicate = await post('members/add', { teamId, userId: 22 });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.message, 'Alice is already a member of this team');
  h.users.set(26, { id: 26, hostId: 7, name: 'Charlie', isDeleted: 0 });
  for (const path of ['members/update', 'members/remove']) {
    const missing = await post(path, { teamId, userId: [22, 26], isEnabled: 0 });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.message, 'Team membership not found for Charlie');
    assert.equal(h.members.get(batchAdded.body.data.members[0].id).isEnabled, 1);
  }
  for (const path of ['members/update', 'members/remove']) {
    const result = await post(path, { teamId, userId: [22, 25], isEnabled: 0 });
    assert.equal(result.status, 200);
    assert.ok(result.body.data.members.every((member) => member.isEnabled === 0));
  }
  const invalidBatch = await post('members/add', { teamId, userId: [22, 23] });
  assert.equal(invalidBatch.status, 404);
  assert.equal(h.members.get(batchAdded.body.data.members[0].id).isEnabled, 0);
  for (const [path, body] of [
    ['list', {}], ['detail', { teamId }], ['update', { teamId, teamName: 'Callers', teamLeaderId: 22, members: [27], isEnabled: 0 }],
    ['members/add', { teamId, userId: 22 }], ['members/list', { teamId }],
    ['members/update', { teamId, userId: 22, isEnabled: 0 }], ['members/remove', { teamId, userId: 22 }],
    ['delete', { teamId }],
  ]) {
    const result = await post(path, body);
    assert.equal(result.status, 200, path);
    assert.equal(result.body.success, true, path);
    assert.equal(typeof result.body.message, 'string');
    assert.ok(Object.hasOwn(result.body, 'data'));
  }
  assert.equal((await post('detail', { teamId })).status, 404);
});

import { Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize } from '../../../models';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { assertUserInAccessScope, UserAccessScope } from '../../../shared/utils/user-access-scope.util';
import teamRepository, { TeamRepository } from '../repositories/team.repository';
import type TeamMember from '../../../models/schemas/TeamMember';
import type { TeamMemberAttributes } from '../../../models/schemas/TeamMember';
import type Team from '../../../models/schemas/Team';
import type { TeamAttributes } from '../../../models/schemas/Team';
import type User from '../../../models/schemas/User';

interface TeamScope {
  hostId: number;
  isAdmin: boolean;
  createdByUserId?: unknown;
}
interface HierarchyNode {
  userId: number;
  name: string | null;
  profileImageUrl: string | null;
  designation: string | null;
  members: HierarchyNode[];
}
interface TeamFields {
  teamName?: unknown;
  teamLeaderId?: unknown;
  isEnabled?: unknown;
  members?: unknown;
}
interface MemberPayload extends TeamScope {
  teamId: unknown;
  userId: unknown;
}
interface MemberSummary {
  id: number;
  userId: number;
  name: string | null;
  employeeCode: string | null;
  isEnabled: number;
  createdAt: number;
  updatedAt?: number;
}

function teamError(code: string, message: string, status = 400) {
  return createConfiguredError(code, message, status, code);
}

function serializeTeam(team: Team) {
  const { isDeleted, deletedAt, teamLeader, ...details } = team.toJSON() as TeamAttributes & {
    teamLeader?: { name?: string | null } | null;
  };
  const teamLeaderId = details.teamLeaderId;
  if (teamLeaderId != null) {
    if (
      (typeof teamLeaderId !== 'number' && typeof teamLeaderId !== 'string') ||
      (typeof teamLeaderId === 'string' && !/^[1-9]\d*$/.test(teamLeaderId)) ||
      !Number.isSafeInteger(Number(teamLeaderId))
    ) {
      throw teamError('TEAM_DATA_ERROR', 'Stored team has an invalid team leader ID', 500);
    }
  }
  return {
    ...details,
    teamLeaderId: teamLeaderId == null ? null : Number(teamLeaderId),
    teamLeaderName: teamLeader?.name ?? null,
  };
}

function serializeMember(member: TeamMember): TeamMemberAttributes {
  const details = member.toJSON();
  const value: unknown = details.teamId;
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !/^[1-9]\d*$/.test(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) <= 0
  ) {
    throw teamError('TEAM_DATA_ERROR', 'Stored membership has an invalid team ID', 500);
  }
  return { ...details, teamId: Number(value) };
}

function memberNumber(value: unknown, field: string, minimum: number, source = 'membership'): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !/^(0|[1-9]\d*)$/.test(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < minimum
  ) {
    throw teamError('TEAM_DATA_ERROR', `Stored ${source} has an invalid ${field}`, 500);
  }
  return Number(value);
}

function summarizeMember(
  member: TeamMember,
  user: Pick<User, 'name' | 'employeeCode'> | null | undefined = member.user
): MemberSummary {
  const details = serializeMember(member);
  return {
    id: memberNumber(details.id, 'ID', 1),
    userId: memberNumber(details.userId, 'user ID', 1),
    name: user?.name ?? null,
    employeeCode: user?.employeeCode ?? null,
    isEnabled: details.isEnabled,
    createdAt: memberNumber(details.createdAt, 'createdAt', 0),
    ...(details.updatedAt == null
      ? {}
      : { updatedAt: memberNumber(details.updatedAt, 'updatedAt', 0) }),
  };
}

export class TeamService {
  constructor(
    private readonly repository: TeamRepository = teamRepository,
    private readonly transactionFactory: () => Promise<Transaction> = () => sequelize.transaction()
  ) {}

  private requireScope(scope: TeamScope): void {
    if (!Number.isSafeInteger(scope.hostId) || scope.hostId <= 0) {
      throw teamError('AUTH_REQUIRED', 'Valid authenticated host is required', 401);
    }
    if (!scope.isAdmin) throw teamError('ADMIN_ACCESS_REQUIRED', 'Admin access is required', 403);
  }

  private positiveInteger(value: unknown, field: string): number {
    if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && (value !== value.trim() || !/^[1-9]\d*$/.test(value))) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) <= 0
    ) {
      throw teamError('VALIDATION_ERROR', `${field} must be a positive integer`);
    }
    return Number(value);
  }

  private enabled(value: unknown): number {
    if (value !== 0 && value !== 1) throw teamError('VALIDATION_ERROR', 'isEnabled must be 0 or 1');
    return value;
  }

  private name(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > 100) {
      throw teamError('VALIDATION_ERROR', 'teamName must contain 1-100 characters');
    }
    return value.trim();
  }

  private memberIds(value: unknown, teamLeaderId: number): number[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw teamError('VALIDATION_ERROR', 'At least one member is required in team');
    }
    const members = [...new Set(value.map((id) => this.positiveInteger(id, 'members')))].sort(
      (a, b) => a - b
    );
    if (members.includes(teamLeaderId)) {
      throw teamError('VALIDATION_ERROR', 'Team leader is not allowed as a member of their own team');
    }
    return members;
  }

  private async validateLeader(
    hostId: number,
    teamLeaderId: number | null,
    transaction: Transaction
  ): Promise<void> {
    if (teamLeaderId === null) return;
    const user = await this.repository.findUser(hostId, teamLeaderId, transaction);
    if (!user || Number(user.isDeleted) !== 0) {
      throw teamError('TEAM_LEADER_NOT_FOUND', 'Team leader is unavailable in this host', 404);
    }
  }

  private async syncReportingManagers(
    hostId: number,
    previousMembers: TeamMember[],
    currentMembers: TeamMember[],
    previousLeaderId: unknown,
    teamLeaderId: unknown,
    transaction: Transaction
  ): Promise<void> {
    const previousIds = previousMembers.map((member) =>
      this.positiveInteger(member.userId, 'stored member user ID')
    );
    const currentIds = currentMembers.map((member) =>
      this.positiveInteger(member.userId, 'stored member user ID')
    );
    const previousLeader =
      previousLeaderId == null
        ? null
        : this.positiveInteger(previousLeaderId, 'stored team leader ID');
    const teamLeader =
      teamLeaderId == null ? null : this.positiveInteger(teamLeaderId, 'stored team leader ID');
    await this.repository.syncReportingManagers(
      hostId,
      previousIds,
      currentIds,
      previousLeader,
      teamLeader,
      transaction
    );
  }

  private async replaceMembers(
    hostId: number,
    teamId: number,
    userIds: number[],
    transaction: Transaction
  ) {
    const active = await this.repository.listActiveMembers(hostId, [teamId], transaction);
    const activeIds = new Set(active.map((member) => Number(member.userId)));
    const requestedIds = new Set(userIds);
    for (const userId of userIds) {
      if (activeIds.has(userId)) continue;
      const user = await this.repository.findUser(hostId, userId, transaction);
      if (!user || Number(user.isDeleted) !== 0) {
        throw teamError(
          'TEAM_USER_NOT_FOUND',
          `${user?.name || 'User'} is unavailable in this host`,
          404
        );
      }
      const existing = await this.repository.findMember(hostId, teamId, userId, transaction);
      if (existing) {
        await this.repository.updateMember(existing, 1, transaction);
      } else {
        try {
          await this.repository.createMember(
            {
              hostId,
              teamId,
              userId,
              isEnabled: 1,
              createdAt: Math.floor(Date.now() / 1000),
            },
            transaction
          );
        } catch (error) {
          this.duplicate(error, user.name || 'User');
        }
      }
    }
    for (const member of active) {
      if (!requestedIds.has(Number(member.userId)))
        await this.repository.updateMember(member, 0, transaction);
    }
  }

  private duplicate(error: unknown, memberLabel?: string): never {
    if (error instanceof UniqueConstraintError) {
      throw teamError(
        memberLabel ? 'TEAM_MEMBER_EXISTS' : 'TEAM_NAME_EXISTS',
        memberLabel
          ? `${memberLabel} is already a member of this team`
          : 'A non-deleted team with this name already exists in this host',
        409
      );
    }
    throw error;
  }

  async create(payload: TeamScope & TeamFields) {
    this.requireScope(payload);
    const createdByUserId = this.positiveInteger(payload.createdByUserId, 'createdByUserId');
    const teamName = this.name(payload.teamName);
    const teamLeaderId = this.positiveInteger(payload.teamLeaderId, 'teamLeaderId');
    const isEnabled = payload.isEnabled === undefined ? 1 : this.enabled(payload.isEnabled);
    const memberIds = this.memberIds(payload.members, teamLeaderId);
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    const transaction = await this.transactionFactory();
    try {
      await this.validateLeader(payload.hostId, teamLeaderId, transaction);
      const creator = await this.repository.findUser(payload.hostId, createdByUserId, transaction);
      if (!creator || Number(creator.isDeleted) !== 0) {
        throw teamError('USER_NOT_FOUND', 'Team creator is unavailable in this host', 404);
      }
      const team = await this.repository.create(
        {
          hostId: payload.hostId,
          teamName,
          teamLeaderId,
          createdByUserId,
          isEnabled,
          createdAt: Math.floor(Date.now() / 1000),
        },
        transaction
      );
      await this.replaceMembers(payload.hostId, team.id, memberIds, transaction);
      const members = await this.repository.listActiveMembers(
        payload.hostId,
        [team.id],
        transaction
      );
      await this.syncReportingManagers(
        payload.hostId,
        [],
        members,
        null,
        teamLeaderId,
        transaction
      );
      await this.repository.markTeamLeader(payload.hostId, teamLeaderId, transaction);
      const resultTeam = await this.repository.find(payload.hostId, team.id, transaction);
      if (!resultTeam) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
      const result = formatDateTimeFieldsBySettings(
        {
          team: {
            ...serializeTeam(resultTeam),
            members: members.map((member) => summarizeMember(member)),
          },
        },
        dateTimeSettings
      );
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback();
      return this.duplicate(error);
    }
  }

  async getAllTeams(payload: TeamScope & { createdByUserId: number }) {
    this.requireScope(payload);
    if (!Number.isSafeInteger(payload.createdByUserId) || payload.createdByUserId <= 0) {
      throw teamError('AUTH_REQUIRED', 'Valid authenticated user is required', 401);
    }
    const teams = await this.repository.getAllTeams(payload.hostId, payload.createdByUserId);
    return teams.map(({ id, teamName }) => ({ teamId: id, teamName }));
  }

  async hierarchy(
    payload: TeamScope & { teamId?: unknown; teamLeaderId?: unknown; userAccess: UserAccessScope }
  ): Promise<{ hierarchy: HierarchyNode }> {
    this.requireScope(payload);
    if ((payload.teamId === undefined) === (payload.teamLeaderId === undefined)) {
      throw teamError('VALIDATION_ERROR', 'Provide either teamId or teamLeaderId');
    }

    let leaderId: number;
    let teamId: number | undefined;
    if (payload.teamId !== undefined) {
      teamId = this.positiveInteger(payload.teamId, 'teamId');
      const team = await this.repository.find(
        payload.hostId,
        teamId
      );
      if (!team) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
      if (team.teamLeaderId == null) {
        throw teamError('TEAM_LEADER_NOT_FOUND', 'Team leader not found', 404);
      }
      leaderId = memberNumber(team.teamLeaderId, 'team leader ID', 1, 'hierarchy');
    } else {
      leaderId = this.positiveInteger(payload.teamLeaderId, 'teamLeaderId');
    }

    assertUserInAccessScope(payload.userAccess, leaderId);
    const [leader] = await this.repository.findHierarchyUsers(
      payload.hostId, [leaderId], 'id', payload.userAccess
    );
    if (!leader) throw teamError('USER_NOT_FOUND', 'User not found', 404);

    const nodes = new Map<number, HierarchyNode>();
    const designations = new Map<HierarchyNode, number>();
    const addNode = (user: User): HierarchyNode => {
      const userId = memberNumber(user.id, 'user ID', 1, 'hierarchy');
      const node: HierarchyNode = {
        userId,
        name: user.name ?? null,
        profileImageUrl: user.profileImageUrl ?? null,
        designation: null,
        members: [],
      };
      nodes.set(userId, node);
      if (user.designationId != null) {
        designations.set(node, memberNumber(user.designationId, 'designation ID', 1, 'hierarchy'));
      }
      return node;
    };

    const root = addNode(leader);
    if (teamId !== undefined) {
      const memberships = await this.repository.findActiveMemberIds(payload.hostId, teamId);
      const memberIds = [...new Set(memberships.map((member) =>
        memberNumber(member.userId, 'user ID', 1, 'membership')
      ))].filter((id) => id !== leaderId);
      const users = memberIds.length
        ? await this.repository.findHierarchyUsers(payload.hostId, memberIds, 'id', payload.userAccess)
        : [];
      const reportsByManager = new Map<number, HierarchyNode[]>();
      const managerByNode = new Map<HierarchyNode, number | null>();
      for (const user of users) {
        const node = addNode(user);
        managerByNode.set(node, user.reportingManagerId == null
          ? null
          : memberNumber(user.reportingManagerId, 'reporting manager ID', 1, 'hierarchy'));
      }
      for (const [node, managerId] of managerByNode) {
        const parentId = managerId !== null && nodes.has(managerId) ? managerId : root.userId;
        const reports = reportsByManager.get(parentId) ?? [];
        reports.push(node);
        reportsByManager.set(parentId, reports);
      }

      const attached = new Set([root.userId]);
      for (const start of [root, ...managerByNode.keys()]) {
        if (start !== root) {
          if (attached.has(start.userId)) continue;
          root.members.push(start);
          attached.add(start.userId);
        }
        const queue = [start];
        for (let i = 0; i < queue.length; i++) {
          const manager = queue[i];
          for (const report of reportsByManager.get(manager.userId) ?? []) {
            if (attached.has(report.userId)) continue;
            manager.members.push(report);
            attached.add(report.userId);
            queue.push(report);
          }
        }
      }
    } else {
      let managerIds = [root.userId];
      while (managerIds.length) {
        const reports = await this.repository.findHierarchyUsers(
          payload.hostId, managerIds, 'reportingManagerId', payload.userAccess
        );
        const nextManagerIds: number[] = [];
        for (const report of reports) {
          const id = memberNumber(report.id, 'user ID', 1, 'hierarchy');
          const managerId = memberNumber(report.reportingManagerId, 'reporting manager ID', 1, 'hierarchy');
          const manager = nodes.get(managerId);
          if (manager && !nodes.has(id)) {
            manager.members.push(addNode(report));
            nextManagerIds.push(id);
          }
        }
        managerIds = nextManagerIds;
      }
    }

    const designationIds = [...new Set(designations.values())];
    if (designationIds.length) {
      const rows = await this.repository.findHierarchyDesignations(payload.hostId, designationIds);
      const names = new Map(rows.map((row) => [memberNumber(row.id, 'designation ID', 1, 'hierarchy'), row.name]));
      for (const [node, id] of designations) node.designation = names.get(id) ?? null;
    }
    return { hierarchy: root };
  }

  async list(
    payload: TeamScope & { search?: unknown; page?: unknown; limit?: unknown; filters?: unknown }
  ) {
    this.requireScope(payload);
    const createdByUserId = payload.createdByUserId === undefined
      ? undefined
      : this.positiveInteger(payload.createdByUserId, 'createdByUserId');
    if (
      payload.search !== undefined &&
      (typeof payload.search !== 'string' || Array.from(payload.search).length > 100)
    ) {
      throw teamError('VALIDATION_ERROR', 'search must be a string of at most 100 characters');
    }
    const search = typeof payload.search === 'string' ? payload.search.trim() : undefined;
    const page = payload.page === undefined ? 1 : this.positiveInteger(payload.page, 'page');
    const limit = payload.limit === undefined ? 10 : this.positiveInteger(payload.limit, 'limit');
    if (limit > 100 || !Number.isSafeInteger((page - 1) * limit)) {
      throw teamError('VALIDATION_ERROR', 'Pagination is out of range; limit must not exceed 100');
    }
    let userId: number | undefined;
    if (payload.filters !== undefined) {
      if (
        !payload.filters ||
        typeof payload.filters !== 'object' ||
        Array.isArray(payload.filters)
      ) {
        throw teamError('VALIDATION_ERROR', 'filters must be an object');
      }
      if ('userId' in payload.filters) {
        if (typeof payload.filters.userId !== 'number') {
          throw teamError('VALIDATION_ERROR', 'filters.userId must be a positive integer');
        }
        userId = this.positiveInteger(payload.filters.userId, 'filters.userId');
      }
    }
    const { rows, count } = await this.repository.list(
      payload.hostId,
      page,
      limit,
      search,
      userId,
      createdByUserId
    );
    const members = rows.length
      ? await this.repository.listActiveMembers(
          payload.hostId,
          rows.map((team) => team.id)
        )
      : [];
    const membersByTeam = new Map<number, MemberSummary[]>();
    for (const member of members) {
      const teamId = serializeMember(member).teamId;
      const group = membersByTeam.get(teamId) || [];
      group.push(summarizeMember(member));
      membersByTeam.set(teamId, group);
    }
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    return formatDateTimeFieldsBySettings(
      {
        teams: rows.map((team) => ({
          ...serializeTeam(team),
          members: membersByTeam.get(Number(team.id)) || [],
        })),
        pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
      },
      dateTimeSettings
    );
  }

  async detail(payload: TeamScope & { teamId: unknown }) {
    this.requireScope(payload);
    const teamId = this.positiveInteger(payload.teamId, 'teamId');
    const team = await this.repository.find(payload.hostId, teamId);
    if (!team) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
    const members = await this.repository.listActiveMembers(payload.hostId, [teamId]);
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    return formatDateTimeFieldsBySettings(
      {
        team: { ...serializeTeam(team), members: members.map((member) => summarizeMember(member)) },
      },
      dateTimeSettings
    );
  }

  private async mutateTeam(
    payload: TeamScope & { teamId: unknown },
    data: {
      teamName?: string;
      teamLeaderId?: number | null;
      isEnabled?: number;
      isDeleted?: number;
      deletedAt?: number;
    },
    memberIds?: number[],
    includeMembers = false,
    dateTimeSettings?: Awaited<ReturnType<typeof getHostDateTimeSettings>>
  ) {
    const teamId = this.positiveInteger(payload.teamId, 'teamId');
    const transaction = await this.transactionFactory();
    try {
      const team = await this.repository.find(payload.hostId, teamId, transaction);
      if (!team) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
      const previousMembers =
        data.teamLeaderId !== undefined || memberIds !== undefined
          ? await this.repository.listActiveMembers(payload.hostId, [teamId], transaction)
          : [];
      const previousLeaderId =
        team.teamLeaderId == null
          ? null
          : this.positiveInteger(team.teamLeaderId, 'stored team leader ID');
      if (data.teamLeaderId !== undefined)
        await this.validateLeader(payload.hostId, data.teamLeaderId, transaction);
      const persisted = await this.repository.update(
        team,
        { ...data, updatedAt: Math.floor(Date.now() / 1000) },
        transaction
      );
      if (data.isDeleted === 1 && previousLeaderId !== null) {
        await this.repository.clearDeletedTeamReportingManagers(
          payload.hostId, teamId, previousLeaderId, transaction
        );
      }
      if (memberIds !== undefined)
        await this.replaceMembers(payload.hostId, teamId, memberIds, transaction);
      const members = includeMembers
        ? await this.repository.listActiveMembers(payload.hostId, [teamId], transaction)
        : [];
      if (data.teamLeaderId !== undefined || memberIds !== undefined) {
        const currentTeamLeaderId =
          data.teamLeaderId === undefined ? previousLeaderId : data.teamLeaderId;
        await this.syncReportingManagers(
          payload.hostId,
          previousMembers,
          members,
          previousLeaderId,
          currentTeamLeaderId,
          transaction
        );
      }
      if (data.teamLeaderId !== undefined && data.teamLeaderId !== previousLeaderId) {
        if (previousLeaderId !== null) {
          await this.repository.clearTeamLeader(payload.hostId, previousLeaderId, transaction);
        }
        if (data.teamLeaderId !== null) {
          await this.repository.markTeamLeader(payload.hostId, data.teamLeaderId, transaction);
        }
      }
      const serializedMembers = members.map((member) => summarizeMember(member));
      const updated = includeMembers
        ? await this.repository.find(payload.hostId, teamId, transaction)
        : persisted;
      if (!updated) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
      const result = { team: { ...serializeTeam(updated), members: serializedMembers } };
      const response = includeMembers
        ? formatDateTimeFieldsBySettings(result, dateTimeSettings)
        : result;
      await transaction.commit();
      return response;
    } catch (error) {
      await transaction.rollback();
      return this.duplicate(error);
    }
  }

  async update(payload: TeamScope & TeamFields & { teamId: unknown }) {
    this.requireScope(payload);
    const data: { teamName: string; teamLeaderId: number; isEnabled?: number } = {
      teamName: this.name(payload.teamName),
      teamLeaderId: this.positiveInteger(payload.teamLeaderId, 'teamLeaderId'),
    };
    if (payload.isEnabled !== undefined) data.isEnabled = this.enabled(payload.isEnabled);
    const memberIds = this.memberIds(payload.members, data.teamLeaderId);
    this.positiveInteger(payload.teamId, 'teamId');
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    return this.mutateTeam(payload, data, memberIds, true, dateTimeSettings);
  }

  async remove(payload: TeamScope & { teamId: unknown }) {
    this.requireScope(payload);
    const result = await this.mutateTeam(payload, {
      isDeleted: 1,
      deletedAt: Math.floor(Date.now() / 1000),
    });
    return { teamId: result.team.id };
  }

  async listMembers(payload: TeamScope & { teamId: unknown }) {
    this.requireScope(payload);
    const teamId = this.positiveInteger(payload.teamId, 'teamId');
    const team = await this.repository.find(payload.hostId, teamId);
    if (!team) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
    const members = await this.repository.listMembers(payload.hostId, teamId);
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    return formatDateTimeFieldsBySettings(
      { members: members.map((member) => summarizeMember(member)) },
      dateTimeSettings
    );
  }

  private async mutateMember(
    payload: MemberPayload,
    action: 'add' | 'update' | 'remove',
    isEnabled: number
  ) {
    const teamId = this.positiveInteger(payload.teamId, 'teamId');
    const isBatch = Array.isArray(payload.userId);
    const values: unknown[] = Array.isArray(payload.userId) ? payload.userId : [payload.userId];
    if (!values.length) throw teamError('VALIDATION_ERROR', 'userId must not be an empty array');
    const userIds = [...new Set(values.map((value) => this.positiveInteger(value, 'userId')))].sort(
      (a, b) => a - b
    );
    const dateTimeSettings = await getHostDateTimeSettings(payload.hostId);
    const transaction = await this.transactionFactory();
    let memberLabel = 'User';
    try {
      // Serialize membership changes with team deletion and concurrent additions.
      const team = await this.repository.find(payload.hostId, teamId, transaction);
      if (!team) throw teamError('TEAM_NOT_FOUND', 'Team not found', 404);
      const previousMembers = await this.repository.listActiveMembers(
        payload.hostId,
        [teamId],
        transaction
      );
      const members: TeamMemberAttributes[] = [];
      const summaries: MemberSummary[] = [];
      // Lock users in ID order to avoid opposite-order batch locks across teams.
      for (const userId of userIds) {
        const user = await this.repository.findUser(payload.hostId, userId, transaction);
        memberLabel = user?.name || 'User';
        if (!user || (action === 'add' && Number(user.isDeleted) !== 0)) {
          throw teamError('TEAM_USER_NOT_FOUND', `${memberLabel} is unavailable in this host`, 404);
        }
        const existing = await this.repository.findMember(
          payload.hostId,
          teamId,
          userId,
          transaction
        );
        if (action === 'add' && existing && Number(existing.isEnabled) === 1) {
          throw teamError(
            'TEAM_MEMBER_EXISTS',
            `${memberLabel} is already a member of this team`,
            409
          );
        }
        if (action !== 'add' && !existing) {
          throw teamError(
            'TEAM_MEMBER_NOT_FOUND',
            `Team membership not found for ${memberLabel}`,
            404
          );
        }
        const member = existing
          ? await this.repository.updateMember(existing, isEnabled, transaction)
          : await this.repository.createMember(
              {
                hostId: payload.hostId,
                teamId,
                userId,
                isEnabled: 1,
                createdAt: Math.floor(Date.now() / 1000),
              },
              transaction
            );
        if (isBatch) summaries.push(summarizeMember(member, user));
        else members.push(serializeMember(member));
      }
      const currentMembers = await this.repository.listActiveMembers(
        payload.hostId,
        [teamId],
        transaction
      );
      const teamLeaderId =
        team.teamLeaderId == null
          ? null
          : this.positiveInteger(team.teamLeaderId, 'stored team leader ID');
      await this.syncReportingManagers(
        payload.hostId,
        previousMembers,
        currentMembers,
        teamLeaderId,
        teamLeaderId,
        transaction
      );
      const result = isBatch ? { members: summaries } : { member: members[0] };
      const response = formatDateTimeFieldsBySettings(result, dateTimeSettings);
      await transaction.commit();
      return response;
    } catch (error) {
      await transaction.rollback();
      return this.duplicate(error, memberLabel);
    }
  }

  async addMember(payload: MemberPayload) {
    this.requireScope(payload);
    return this.mutateMember(payload, 'add', 1);
  }

  async updateMember(payload: MemberPayload & { isEnabled: unknown }) {
    this.requireScope(payload);
    return this.mutateMember(payload, 'update', this.enabled(payload.isEnabled));
  }

  async removeMember(payload: MemberPayload) {
    this.requireScope(payload);
    return this.mutateMember(payload, 'remove', 0);
  }
}

export default new TeamService();

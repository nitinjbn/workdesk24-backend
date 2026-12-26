import { Op, Transaction } from 'sequelize';
import { Designation, Team, TeamMember, User } from '../../../models';
import type { TeamAttributes } from '../../../models/schemas/Team';
import { applyUserAccessScope, UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export class TeamRepository {
  findEnabledTeam(hostId: number, teamId: number, transaction?: Transaction) {
    return Team.findOne({
      attributes: ['id', 'teamLeaderId'],
      where: { id: teamId, hostId, isEnabled: 1, isDeleted: 0 },
      raw: true,
      transaction,
    });
  }

  findActiveMemberIds(hostId: number, teamId: number, transaction?: Transaction) {
    return TeamMember.findAll({
      attributes: ['userId'],
      where: { hostId, teamId, isEnabled: 1 },
      raw: true,
      transaction,
    });
  }

  getAllTeams(hostId: number, createdByUserId: number) {
    return Team.findAll({
      attributes: ['id', 'teamName'],
      where: { hostId, createdByUserId, isEnabled: 1, isDeleted: 0 },
      order: [['teamName', 'ASC'], ['id', 'ASC']],
      raw: true,
    });
  }

  findHierarchyUsers(
    hostId: number,
    ids: number[],
    column: 'id' | 'reportingManagerId',
    userAccess: UserAccessScope
  ) {
    return User.findAll({
      attributes: ['id', 'name', 'profileImageUrl', 'designationId', 'reportingManagerId'],
      where: applyUserAccessScope(
        { hostId, isDeleted: 0, [column]: { [Op.in]: ids } },
        userAccess,
        'id'
      ),
      order: [['name', 'ASC'], ['id', 'ASC']],
      raw: true,
    });
  }

  findHierarchyDesignations(hostId: number, ids: number[]) {
    return Designation.findAll({
      attributes: ['id', 'name'],
      where: { hostId, isDeleted: 0, id: { [Op.in]: ids } },
      raw: true,
    });
  }

  list(hostId: number, page: number, limit: number, search?: string, userId?: number, createdByUserId?: number) {
    return Team.findAndCountAll({
      where: {
        hostId, isDeleted: 0,
        ...(search ? { teamName: { [Op.like]: `%${search}%` } } : {}),
        ...(createdByUserId === undefined ? {} : { createdByUserId }),
      },
      include: [
        ...(userId === undefined ? [] : [{
          model: TeamMember, as: 'members', attributes: [], required: true,
          where: { hostId, userId, isEnabled: 1 },
        }]),
        {
        model: User, as: 'teamLeader', attributes: ['id', 'name'], required: false,
        where: { hostId },
        },
      ],
      distinct: userId !== undefined,
      order: [['teamName', 'ASC'], ['id', 'ASC']],
      limit, offset: (page - 1) * limit,
    });
  }

  find(hostId: number, teamId: number, transaction?: Transaction) {
    return Team.findOne({
      where: { id: teamId, hostId, isDeleted: 0 },
      include: [{
        model: User, as: 'teamLeader', attributes: ['id', 'name'], required: false,
        where: { hostId },
      }],
      transaction, lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  create(data: Parameters<typeof Team.create>[0], transaction?: Transaction) {
    return Team.create(data, { transaction });
  }

  update(team: InstanceType<typeof Team>, data: Partial<TeamAttributes>, transaction: Transaction) {
    return team.update(data, { transaction });
  }

  listMembers(hostId: number, teamId: number) {
    return TeamMember.findAll({
      where: { hostId, teamId },
      include: [{
        model: User, as: 'user', required: false, where: { hostId },
        attributes: ['id', 'name', 'employeeCode'],
      }],
      order: [['userId', 'ASC'], ['id', 'ASC']],
    });
  }

  listActiveMembers(hostId: number, teamIds: number[], transaction?: Transaction) {
    return TeamMember.findAll({
      where: { hostId, teamId: { [Op.in]: teamIds }, isEnabled: 1 },
      include: [{
        model: User, as: 'user', required: false, where: { hostId },
        attributes: ['id', 'name', 'employeeCode'],
      }],
      order: [['userId', 'ASC'], ['id', 'ASC']],
      transaction,
    });
  }

  findUser(hostId: number, userId: number, transaction: Transaction) {
    return User.findOne({
      where: { id: userId, hostId },
      attributes: ['id', 'hostId', 'name', 'employeeCode', 'isDeleted'],
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  findMember(hostId: number, teamId: number, userId: number, transaction: Transaction) {
    return TeamMember.findOne({
      where: { hostId, teamId, userId },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  createMember(data: Parameters<typeof TeamMember.create>[0], transaction: Transaction) {
    return TeamMember.create(data, { transaction });
  }

  updateMember(member: InstanceType<typeof TeamMember>, isEnabled: number, transaction: Transaction) {
    return member.update({ isEnabled, updatedAt: Math.floor(Date.now() / 1000) }, { transaction });
  }

  async markTeamLeader(hostId: number, userId: number, transaction: Transaction): Promise<void> {
    await User.update(
      { isTeamLeader: 1, updatedAt: Math.floor(Date.now() / 1000) },
      { where: { id: userId, hostId, isDeleted: 0 }, transaction }
    );
  }

  async clearTeamLeader(hostId: number, userId: number, transaction: Transaction): Promise<void> {
    await User.update(
      { isTeamLeader: 0, updatedAt: Math.floor(Date.now() / 1000) },
      { where: { id: userId, hostId }, transaction }
    );
  }

  async clearDeletedTeamReportingManagers(
    hostId: number, teamId: number, teamLeaderId: number, transaction: Transaction
  ): Promise<void> {
    const members = await TeamMember.findAll({
      attributes: ['userId'],
      where: { hostId, teamId },
      transaction,
    });
    if (!members.length) return;
    await User.update(
      { reportingManagerId: null, updatedAt: Math.floor(Date.now() / 1000) },
      {
        where: {
          hostId, id: { [Op.in]: members.map((member) => member.userId) }, reportingManagerId: teamLeaderId,
        },
        transaction,
      }
    );
  }

  async syncReportingManagers(
    hostId: number,
    previousUserIds: number[],
    currentUserIds: number[],
    previousLeaderId: number | null,
    teamLeaderId: number | null,
    transaction: Transaction
  ): Promise<void> {
    const updatedAt = Math.floor(Date.now() / 1000);
    if (previousLeaderId !== null && previousUserIds.length) {
      await User.update(
        { reportingManagerId: null, updatedAt },
        {
          where: {
            hostId, id: { [Op.in]: previousUserIds },
            reportingManagerId: previousLeaderId, isDeleted: 0,
          },
          transaction,
        }
      );
    }

    const reportIds = currentUserIds.filter((userId) => userId !== teamLeaderId);
    if (teamLeaderId !== null && reportIds.length) {
      await User.update(
        { reportingManagerId: teamLeaderId, updatedAt },
        { where: { hostId, id: { [Op.in]: reportIds }, isDeleted: 0 }, transaction }
      );
    }
  }
}

export default new TeamRepository();

import teamRepository from '../repositories/team.repository';
import { createConfiguredError } from '../../../shared/utils/error.util';
import type { UserAccessScope } from '../../../shared/utils/user-access-scope.util';
import type { Transaction } from 'sequelize';

export function parseTeamId(teamId: unknown): number {
  if (
    (typeof teamId !== 'number' && typeof teamId !== 'string') ||
    (typeof teamId === 'string' && !/^\d+$/.test(teamId)) ||
    !Number.isSafeInteger(Number(teamId)) ||
    Number(teamId) <= 0
  ) {
    throw createConfiguredError(
      'VALIDATION_ERROR',
      'teamId must be a positive integer',
      400,
      'VALIDATION_ERROR'
    );
  }

  return Number(teamId);
}

export async function resolveTeamFilter(
  hostId: number,
  teamId: unknown,
  userAccess?: UserAccessScope,
  transaction?: Transaction
): Promise<UserAccessScope | undefined> {
  if (teamId === undefined || teamId === null || teamId === '' || teamId === 0) return userAccess;
  const id = parseTeamId(teamId);
  const team = await teamRepository.findEnabledTeam(hostId, id, transaction);
  if (!team) {
    throw createConfiguredError('TEAM_NOT_FOUND', 'Team not found', 404, 'TEAM_NOT_FOUND');
  }
  const members = await teamRepository.findActiveMemberIds(hostId, id, transaction);
  const allowed = userAccess?.allowedUserIds;
  const allowedSet = allowed == null ? undefined : new Set(allowed);
  const leaderId = team.teamLeaderId == null ? undefined : Number(team.teamLeaderId);
  if (leaderId !== undefined && (!Number.isSafeInteger(leaderId) || leaderId <= 0)) {
    throw createConfiguredError(
      'INVALID_TEAM_LEADER',
      'Invalid stored team leader ID',
      500,
      'INVALID_TEAM_LEADER'
    );
  }
  return {
    allowedUserIds: [
      ...new Set([
        ...members.map((member) => Number(member.userId)),
        ...(leaderId === undefined ? [] : [leaderId]),
      ]),
    ].filter((userId) => allowedSet === undefined || allowedSet.has(userId)),
  };
}

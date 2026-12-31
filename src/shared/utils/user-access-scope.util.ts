import { Op, WhereOptions } from 'sequelize';
import { AdminAccessContext } from '../types/auth.types';
import { createConfiguredError } from './error.util';

export interface UserAccessScope {
  allowedUserIds: number[] | null;
}

export const isUserInAccessScope = (scope: UserAccessScope, userId: number): boolean =>
  scope.allowedUserIds === null || scope.allowedUserIds.includes(userId);

export const assertUserInAccessScope = (scope: UserAccessScope, userId: unknown): void => {
  const id = typeof userId === 'number' || typeof userId === 'string' ? Number(userId) : NaN;
  if (!isUserInAccessScope(scope, id)) {
    throw createConfiguredError('USER_NOT_FOUND', 'User not found', 404, 'USER_NOT_FOUND');
  }
};

export const resolveUserAccessScope = (context: AdminAccessContext | undefined): UserAccessScope => {
  if (
    !context ||
    typeof context.isAdminUser !== 'boolean' ||
    !Array.isArray(context.allowedUsers) ||
    context.allowedUsers.some((id) => !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw createConfiguredError(
      'ADMIN_ACCESS_CONTEXT_REQUIRED',
      'Valid admin access context is required',
      500,
      'ADMIN_ACCESS_CONTEXT_REQUIRED'
    );
  }

  return { allowedUserIds: context.isAdminUser ? null : context.allowedUsers };
};

export function applyUserAccessScope(
  where: Record<string, unknown>,
  scope: UserAccessScope,
  userIdColumn: string
): Record<string, unknown>;
export function applyUserAccessScope(
  where: WhereOptions,
  scope: UserAccessScope,
  userIdColumn: string
): WhereOptions;
export function applyUserAccessScope(
  where: WhereOptions,
  scope: UserAccessScope,
  userIdColumn: string
): WhereOptions {
  if (scope.allowedUserIds === null) {
    return where;
  }

  return {
    [Op.and]: [where, { [userIdColumn]: { [Op.in]: scope.allowedUserIds } }],
  }
};

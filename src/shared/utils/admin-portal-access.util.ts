export const hasAdminPortalAccess = (user: {
  isAdminUser?: number;
  isTeamLeader?: number;
}): boolean => Number(user.isAdminUser) === 1 || Number(user.isTeamLeader) === 1;

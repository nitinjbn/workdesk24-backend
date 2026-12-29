require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../../src/models');
const authService = require('../../src/modules/auth/services/auth.service').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const refreshTokenRepository = require('../../src/modules/auth/repositories/user-refresh-token.repository').default;
const authController = require('../../src/modules/auth/controllers/auth.controller').default;

test.after(async () => {
  await models.sequelize.close();
});

const refreshPayload = { userId: 23, tokenFamily: 'family-23', tokenType: 'refresh' };
const issuedTokens = {
  accessToken: 'rotated-access',
  refreshToken: 'rotated-refresh',
  refreshTokenHash: 'rotated-hash',
  csrfToken: 'rotated-csrf',
  tokenFamily: 'family-23',
  sessionId: 'session-23',
};

function createUser(overrides = {}) {
  return {
    id: 23,
    hostId: 4,
    email: 'admin@example.com',
    name: 'Admin User',
    roleId: 2,
    accountStatus: 'ACTIVE',
    isAdminUser: 1,
    isSuperAdmin: 1,
    toJSON() {
      return { id: this.id, hostId: this.hostId, email: this.email };
    },
    ...overrides,
  };
}

function mockRotation(context, user) {
  context.mock.method(authService, 'verifyRefreshToken', () => refreshPayload);
  context.mock.method(userRepository, 'findById', async () => user);
  context.mock.method(userRepository, 'updateUserDeviceDetails', async () => ({}));
  context.mock.method(authService, 'generateUserSessionTokenBundle', (payload) => ({
    refreshTokenRecord: { hostId: user.hostId, userId: user.id, deviceId: payload.deviceId },
    sessionTokens: issuedTokens,
  }));
  context.mock.method(refreshTokenRepository, 'rotateByTokenHash', async (hash, expected, build) => {
    assert.ok(hash);
    assert.deepEqual(expected, { userId: user.id, tokenFamily: refreshPayload.tokenFamily });
    return { status: 'ROTATED', value: build({ deviceId: 'web-device' }).value };
  });
}

test('admin refresh retains the established response and rotates its existing session family', async (context) => {
  const user = createUser({ isSuperAdmin: 0 });
  mockRotation(context, user);
  const permissions = [];
  const subscription = { status: 'ACTIVE', canUseApp: true, isReadOnly: false, canRenew: false };
  context.mock.method(authService, 'getPermissionsByModuleForUser', async () => permissions);
  context.mock.method(authService, 'getSubscriptionStatusForHost', async () => subscription);

  const result = await authService.refreshAdminSession('old-refresh-token');

  assert.equal(result.user.id, user.id);
  assert.equal(result.accessToken, issuedTokens.accessToken);
  assert.equal(result.refreshToken, issuedTokens.refreshToken);
  assert.equal(result.csrfToken, issuedTokens.csrfToken);
  assert.deepEqual(result.permissionsByModule, permissions);
  assert.deepEqual(result.subscription, subscription);
});

test('team leaders can refresh admin sessions without being admins', async (context) => {
  const user = createUser({ isAdminUser: 0, isTeamLeader: 1, isSuperAdmin: 0 });
  mockRotation(context, user);
  context.mock.method(authService, 'getPermissionsByModuleForUser', async () => []);
  context.mock.method(authService, 'getSubscriptionStatusForHost', async () => ({}));

  const result = await authService.refreshAdminSession('old-refresh-token');
  assert.equal(result.user.id, user.id);
  assert.equal(result.refreshToken, issuedTokens.refreshToken);
});

test('admin refresh denies and revokes sessions for users without either flag', async (context) => {
  const user = createUser({ isAdminUser: 0, isTeamLeader: 0 });
  context.mock.method(authService, 'verifyRefreshToken', () => refreshPayload);
  context.mock.method(userRepository, 'findById', async () => user);
  const revoke = context.mock.method(refreshTokenRepository, 'revokeAllActiveForUser', async () => {});

  await assert.rejects(authService.refreshAdminSession('old-refresh-token'), { code: 'ADMIN_PORTAL_ACCESS_DENIED' });
  assert.equal(revoke.mock.callCount(), 1);
});

test('Super Admin refresh preserves its existing response and original identity', async (context) => {
  const user = createUser({ isAdminUser: 0, isSuperAdmin: 1 });
  mockRotation(context, user);

  const result = await authService.refreshSuperAdminSession('old-refresh-token');

  assert.equal(result.user.id, user.id);
  assert.equal(result.user.hostId, user.hostId);
  assert.equal(result.accessToken, issuedTokens.accessToken);
  assert.equal(result.refreshToken, issuedTokens.refreshToken);
  assert.equal(result.csrfToken, issuedTokens.csrfToken);
});

test('a switched refresh token cannot be upgraded through Super Admin refresh', async (context) => {
  context.mock.method(authService, 'verifyRefreshToken', () => ({
    userId: 23,
    tokenFamily: 'switch-family',
    tokenType: 'refresh',
    switchSessionId: 'switch-id',
    contextVersion: 1,
  }));

  await assert.rejects(
    authService.refreshSuperAdminSession('switch-refresh'),
    { code: 'INVALID_REFRESH_TOKEN' }
  );
});

test('a switched refresh token cannot be upgraded through app refresh', async (context) => {
  context.mock.method(authService, 'verifyRefreshToken', () => ({
    userId: 23,
    tokenFamily: 'switch-family',
    tokenType: 'refresh',
    switchSessionId: 'switch-id',
    contextVersion: 1,
  }));

  await assert.rejects(
    authService.refreshAppSession('switch-refresh'),
    { code: 'INVALID_REFRESH_TOKEN' }
  );
});

test('app refresh controller forwards optional device details without changing its response', async (context) => {
  const result = {
    user: { id: 23 }, accessToken: 'access', refreshToken: 'refresh',
    subscription: {}, hostSettings: {}, permissionsByModule: [],
  };
  const refresh = context.mock.method(authService, 'refreshAppSession', async () => result);
  for (const body of [undefined, {}, { deviceDetails: {} }, { deviceDetails: { appVersion: '1.2' } }]) {
    let response;
    await authController.refresh(
      { headers: { 'x-refresh-token': 'token' }, body },
      { json(value) { response = value; } },
      (error) => { throw error; }
    );
    assert.equal(response.success, true);
    assert.equal(response.data.refreshToken, 'refresh');
  }
  assert.deepEqual(refresh.mock.calls.map((call) => call.arguments[1]), [
    undefined, undefined, {}, { appVersion: '1.2' },
  ]);
});

test('app rotation saves optional device details using the session identity and transaction', async (context) => {
  const user = createUser();
  const transaction = {};
  context.mock.method(models.sequelize, 'transaction', async (work) => work(transaction));
  context.mock.method(authService, 'generateUserSessionTokenBundle', (payload) => ({
    refreshTokenRecord: { hostId: user.hostId, userId: user.id, deviceId: payload.deviceId },
    sessionTokens: issuedTokens,
  }));
  context.mock.method(refreshTokenRepository, 'rotateByTokenHash', async (_hash, _expected, build, tx) => {
    assert.equal(tx, transaction);
    return { status: 'ROTATED', value: build({ deviceId: 'device-1' }).value };
  });
  const update = context.mock.method(userRepository, 'updateUserDeviceDetails', async (_data, tx) => {
    assert.equal(tx, transaction);
  });
  const details = {
    deviceId: 'device-1', deviceName: 'Name', deviceModel: 'Model', manufacturer: 'Maker',
    brand: 'Brand', device: 'Device', product: 'Product', hardware: 'Hardware',
    osVersion: '15', sdkInt: 35, appVersion: '1.2', storageTotalBytes: 0,
    storageAvailableBytes: 0, storageUsedBytes: 0, fcmToken: 'test-token',
  };
  for (const value of [details, undefined, {}]) {
    assert.equal(await authService.rotateUserSessionTokens('token', refreshPayload, user, 'ANDROID', value), issuedTokens);
  }
  assert.deepEqual(update.mock.calls[0].arguments[0], {
    ...details, hostId: 4, userId: 23, sessionId: 'session-23',
  });
  assert.deepEqual(update.mock.calls[1].arguments[0], {
    hostId: 4, userId: 23, deviceId: 'device-1', sessionId: 'session-23',
  });
  assert.deepEqual(update.mock.calls[2].arguments[0], update.mock.calls[1].arguments[0]);
});

test('app rotation ignores mismatched device details but updates the session', async (context) => {
  const user = createUser();
  const transaction = {};
  context.mock.method(models.sequelize, 'transaction', async (work) => work(transaction));
  context.mock.method(authService, 'generateUserSessionTokenBundle', (payload) => ({
    refreshTokenRecord: { hostId: user.hostId, userId: user.id, deviceId: payload.deviceId },
    sessionTokens: issuedTokens,
  }));
  context.mock.method(refreshTokenRepository, 'rotateByTokenHash', async (_hash, _expected, build) =>
    ({ status: 'ROTATED', value: build({ deviceId: 'device-1' }).value }));
  const update = context.mock.method(userRepository, 'updateUserDeviceDetails', async () => {});
  const result = await authService.rotateUserSessionTokens(
    'token', refreshPayload, user, 'ANDROID', { deviceId: 'other', appVersion: '1.2' }
  );
  assert.equal(result, issuedTokens);
  assert.deepEqual(update.mock.calls[0].arguments[0], {
    hostId: 4, userId: 23, deviceId: 'device-1', sessionId: 'session-23',
  });
});

test('app rotation rolls back when device persistence fails', async (context) => {
  const user = createUser();
  const transaction = {};
  let rolledBack = false;
  context.mock.method(models.sequelize, 'transaction', async (work) => {
    try { return await work(transaction); } catch (error) { rolledBack = true; throw error; }
  });
  context.mock.method(refreshTokenRepository, 'rotateByTokenHash', async () => ({
    status: 'ROTATED', value: {
      refreshTokenRecord: { deviceId: 'device-1' }, sessionTokens: issuedTokens,
    },
  }));
  const failure = new Error('device update failed');
  context.mock.method(userRepository, 'updateUserDeviceDetails', async () => { throw failure; });
  await assert.rejects(
    authService.rotateUserSessionTokens('token', refreshPayload, user, 'ANDROID'),
    (error) => error === failure
  );
  assert.equal(rolledBack, true);
});

test('app refresh commits replay revocation before returning the reuse error', async (context) => {
  let committed = false;
  context.mock.method(models.sequelize, 'transaction', async (work) => {
    const result = await work({});
    committed = true;
    return result;
  });
  context.mock.method(refreshTokenRepository, 'rotateByTokenHash', async () => ({ status: 'REPLAY' }));
  const update = context.mock.method(userRepository, 'updateUserDeviceDetails', async () => {});
  await assert.rejects(
    authService.rotateUserSessionTokens('token', refreshPayload, createUser(), 'ANDROID'),
    { code: 'REFRESH_TOKEN_REUSE_DETECTED' }
  );
  assert.equal(committed, true);
  assert.equal(update.mock.callCount(), 0);
});

test('device updates preserve createdAt and share the supplied transaction', async (context) => {
  const transaction = {};
  let values;
  const existing = { update: async (data, options) => {
    values = data;
    assert.equal(options.transaction, transaction);
  } };
  context.mock.method(models.UserDevice, 'findOne', async (options) => {
    assert.equal(options.transaction, transaction);
    return existing;
  });
  await userRepository.updateUserDeviceDetails({
    hostId: 4, userId: 23, deviceId: 'device-1', appVersion: '1.2',
  }, transaction);
  assert.deepEqual(values, { appVersion: '1.2' });
});
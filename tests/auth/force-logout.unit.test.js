require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../../src/models');
const authService = require('../../src/modules/auth/services/auth.service').default;
const userService = require('../../src/modules/admin/services/user.service').default;
const userController = require('../../src/modules/admin/controllers/user.controller').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const refreshRepository = require('../../src/modules/auth/repositories/user-refresh-token.repository').default;
const deviceService = require('../../src/modules/auth/services/user-device.service').default;
const notificationService = require('../../src/modules/notifications/master/userNotificationService').default;
const notificationFacade = require('../../src/modules/notifications/NotificationFacade').default;
const pushLogs = require('../../src/modules/notifications/repositories/push.notifications.repository').default;
const firebaseConfig = require('../../src/config/firebase-admin');
const { FirebasePushProvider } = require('../../src/modules/notifications/channels/push/providers/FirebasePushProvider');
const { logger } = require('../../src/config/database');

test.after(async () => { await models.sequelize.close(); });

test('force logout authorizes administrators and uses the authenticated host', async (context) => {
  const service = context.mock.method(userService, 'forceLogoutAppUser', async () => ({
    userId: 23, revokedSessions: 1, push: { status: 'SENT', sent: 1, failed: 0 },
  }));
  let response;
  await userController.forceLogoutAppUser(
    { user: { hostId: 4, isAdminUser: 1 }, body: { hostId: 999, userId: '23' } },
    { json(value) { response = value; } },
    (error) => { throw error; }
  );
  assert.deepEqual(service.mock.calls[0].arguments, [4, 23]);
  assert.equal(response.success, true);
  assert.equal(response.data.revokedSessions, 1);
});

test('admin route enforces authentication, CSRF and admin authorization', async (context) => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const jwt = require('jsonwebtoken');
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'force-logout-test-secret';
  context.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  context.mock.method(jwt, 'verify', (token) => ({
    userId: token === 'admin' ? 1 : 2, tokenType: 'access',
  }));
  context.mock.method(userRepository, 'findById', async (id) => ({
    id, hostId: 4, accountStatus: 'ACTIVE',
    isAdminUser: id === 1 ? 1 : 0, isTeamLeader: id === 2 ? 1 : 0,
  }));
  context.mock.method(authService, 'getReportHierarchyIds', async () => [23]);
  const service = context.mock.method(userService, 'forceLogoutAppUser', async () => ({
    userId: 23, revokedSessions: 1, push: { status: 'SENT', sent: 1, failed: 0 },
  }));
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', require('../../src/routes/v1/admin').default);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ code: error.code }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  context.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())));
  async function request(token, csrf = true) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (csrf) {
      headers.cookie = 'wd24_admin_csrf=csrf-test';
      headers['x-csrf-token'] = 'csrf-test';
    }
    return fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/users/forceLogout`, {
      method: 'POST', headers, body: JSON.stringify({ hostId: 999, userId: 23 }),
    });
  }
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('admin', false)).status, 401);
  assert.equal((await request('leader')).status, 403);
  assert.equal((await request('admin')).status, 200);
  assert.deepEqual(service.mock.calls[0].arguments, [4, 23]);
});

test('force logout rejects unauthenticated, non-admin and invalid user requests', async (context) => {
  const service = context.mock.method(userService, 'forceLogoutAppUser', async () => ({}));
  for (const [req, code] of [
    [{ body: { userId: 23 } }, 'AUTH_REQUIRED'],
    [{ user: { hostId: 4, isTeamLeader: 1 }, body: { userId: 23 } }, 'ACCESS_DENIED'],
    [{ user: { hostId: 4, isAdminUser: 1 }, body: { userId: 0 } }, 'VALIDATION_ERROR'],
    [{ user: { hostId: 4, isAdminUser: 1 }, body: { userId: '23x' } }, 'VALIDATION_ERROR'],
  ]) {
    let forwarded;
    await userController.forceLogoutAppUser(req, {}, (error) => { forwarded = error; });
    assert.equal(forwarded.code, code);
  }
  assert.equal(service.mock.callCount(), 0);
});

test('force logout checks user host and app eligibility before revocation', async (context) => {
  const lookup = context.mock.method(userRepository, 'findById', async () => null);
  const revoke = context.mock.method(refreshRepository, 'revokeActiveAndroidForUser', async () => 1);
  for (const user of [null, { hostId: 5, isFieldAppUser: 1 }, { hostId: 4, isFieldAppUser: 0 }]) {
    lookup.mock.mockImplementation(async () => user);
    await assert.rejects(authService.forceLogoutAppUser(4, 23), { code: 'USER_NOT_FOUND' });
  }
  assert.equal(revoke.mock.callCount(), 0);
  lookup.mock.mockImplementation(async () => ({ hostId: 4, isFieldAppUser: 1 }));
  assert.equal(await authService.forceLogoutAppUser(4, 23), 1);
  assert.deepEqual(revoke.mock.calls[0].arguments, [4, 23]);
});

test('force logout revokes only active Android refresh tokens in the host', async (context) => {
  const update = context.mock.method(models.UserRefreshToken, 'update', async () => [2]);
  assert.equal(await refreshRepository.revokeActiveAndroidForUser(4, 23), 2);
  const [values, options] = update.mock.calls[0].arguments;
  assert.deepEqual(options.where, { hostId: 4, userId: 23, deviceType: 'ANDROID', isRevoked: 0 });
  assert.equal(values.isRevoked, 1);
  assert.equal(values.revokedReason, 'FORCE_LOGOUT');
  assert.equal(values.updatedAt, values.revokedAt);
});

test('a force-revoked refresh token cannot be rotated', async (context) => {
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  context.mock.method(models.sequelize, 'transaction', async (work) => work(transaction));
  context.mock.method(models.UserRefreshToken, 'findOne', async () => ({
    userId: 23, tokenFamily: 'family', isRevoked: 1,
  }));
  context.mock.method(models.UserRefreshToken, 'update', async () => [0]);
  const result = await refreshRepository.rotateByTokenHash(
    'revoked-hash', { userId: 23, tokenFamily: 'family' },
    () => assert.fail('Revoked tokens must not be rotated')
  );
  assert.equal(result.status, 'REPLAY');
});

test('revocation happens before push and remains effective when push fails', async (context) => {
  const order = [];
  context.mock.method(authService, 'forceLogoutAppUser', async () => { order.push('revoke'); return 1; });
  context.mock.method(notificationService, 'sendForceLogout', async () => {
    order.push('push');
    return { status: 'FAILED', sent: 0, failed: 1 };
  });
  const result = await userService.forceLogoutAppUser(4, 23);
  assert.deepEqual(order, ['revoke', 'push']);
  assert.deepEqual(result, { userId: 23, revokedSessions: 1, push: { status: 'FAILED', sent: 0, failed: 1 } });
});

test('force logout sends a unique data-only message per token and reports failures', async (context) => {
  context.mock.method(deviceService, 'findActiveDevicesByUsers', async (hostId, userIds) => {
    assert.equal(hostId, 4);
    assert.deepEqual(userIds, [23]);
    return [
      { deviceId: 'a', fcmToken: 'token-a' },
      { deviceId: 'b', fcmToken: 'token-b' },
      { deviceId: 'duplicate', fcmToken: 'token-a' },
      { deviceId: 'no-token', fcmToken: null },
    ];
  });
  const sends = context.mock.method(notificationFacade, 'send', async ({ payload }) => ({
    success: payload.token === 'token-a', provider: 'FIREBASE', messageId: 'message-id',
  }));
  const logs = context.mock.method(pushLogs, 'savePushNotification', async () => ({}));
  context.mock.method(logger, 'error', () => logger);
  const before = Date.now();
  const result = await notificationService.sendForceLogout(4, 23);
  const after = Date.now();
  assert.deepEqual(result, { status: 'PARTIAL', sent: 1, failed: 1 });
  assert.equal(sends.mock.callCount(), 2);
  const messages = sends.mock.calls.map((call) => call.arguments[0].payload);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['data', 'token']);
    assert.deepEqual(Object.keys(message.data).sort(), ['action', 'notificationId', 'silent', 'timestamp', 'type']);
    assert.match(message.data.notificationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(message.data.type, 'SYSTEM');
    assert.equal(message.data.action, 'FORCE_LOGOUT');
    assert.equal(message.data.silent, 'true');
    assert.ok(Number(message.data.timestamp) >= before && Number(message.data.timestamp) <= after);
    assert.ok(Object.values(message.data).every((value) => typeof value === 'string'));
  }
  assert.notEqual(messages[0].data.notificationId, messages[1].data.notificationId);
  assert.equal(logs.mock.callCount(), 2);
  assert.equal(logs.mock.calls[0].arguments[0].deliveryMode, 'SILENT');
  assert.equal(logs.mock.calls[1].arguments[0].status, 'FAILED');
});

test('force logout reports no device and recipient lookup failures explicitly', async (context) => {
  const lookup = context.mock.method(deviceService, 'findActiveDevicesByUsers', async () => []);
  context.mock.method(logger, 'error', () => logger);
  assert.deepEqual(await notificationService.sendForceLogout(4, 23), {
    status: 'NO_DEVICE', sent: 0, failed: 0,
  });
  lookup.mock.mockImplementation(async () => { throw new Error('lookup failed'); });
  assert.deepEqual(await notificationService.sendForceLogout(4, 23), {
    status: 'FAILED', sent: 0, failed: 0,
  });
});

test('force logout reports a thrown push error even if logging also fails', async (context) => {
  context.mock.method(deviceService, 'findActiveDevicesByUsers', async () => [
    { deviceId: 'a', fcmToken: 'token-a' },
  ]);
  context.mock.method(notificationFacade, 'send', async () => { throw new Error('push failed'); });
  context.mock.method(pushLogs, 'savePushNotification', async () => { throw new Error('log failed'); });
  const errors = context.mock.method(logger, 'error', () => logger);
  assert.deepEqual(await notificationService.sendForceLogout(4, 23), {
    status: 'FAILED', sent: 0, failed: 1,
  });
  assert.ok(errors.mock.callCount() >= 2);
  assert.equal(JSON.stringify(errors.mock.calls.map((call) => call.arguments)).includes('token-a'), false);
});

test('Firebase provider sends silent push with high priority and no notification or TTL', async (context) => {
  let actual;
  context.mock.method(firebaseConfig, 'getFirebaseMessaging', () => ({
    async send(message) { actual = message; return 'fcm-message'; },
  }));
  const data = {
    notificationId: 'id', type: 'SYSTEM', action: 'FORCE_LOGOUT', silent: 'true', timestamp: '123',
  };
  const result = await new FirebasePushProvider().send({ token: 'token-a', data });
  assert.equal(result.success, true);
  assert.deepEqual(actual, { token: 'token-a', data, android: { priority: 'high' } });
});

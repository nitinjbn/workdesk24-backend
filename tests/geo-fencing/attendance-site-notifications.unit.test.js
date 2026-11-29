require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { AttendanceSite, UserAttendanceSite, UserDevice, sequelize } = require('../../src/models');
const { logger } = require('../../src/config/database');
const geoService = require('../../src/modules/geo-fencing/services/geo-fencing.service').default;
const geoRepository = require('../../src/modules/geo-fencing/repositories/geo-fencing.repository').default;
const validator = require('../../src/modules/geo-fencing/helpers/geo-fencing.validator').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const notifications = require('../../src/modules/notifications/master/userNotificationService').default;
const notificationFacade = require('../../src/modules/notifications/NotificationFacade').default;
const pushLogs = require('../../src/modules/notifications/repositories/push.notifications.repository').default;

const site = {
  hostId: 7,
  attendanceSiteId: 10,
  siteName: 'Office',
  latitude: 10,
  longitude: 20,
  radiusMeters: 100,
  isEnabled: true,
};

test('creation notifies assigned users after persistence and tolerates omitted users', async (t) => {
  t.mock.method(geoRepository, 'checkAttendanceSiteNameExists', async () => false);
  let persisted = false;
  t.mock.method(geoRepository, 'createAttendanceSite', async () => {
    persisted = true;
    return { id: 10 };
  });
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async (hostId, users) => {
    assert.equal(persisted, true);
    assert.equal(hostId, 7);
    return users;
  });
  await geoService.createAttendanceSite({ ...site, siteUsers: [1, 2] });
  await geoService.createAttendanceSite({ ...site });
  assert.deepEqual(notify.mock.calls.map((call) => call.arguments[1]), [[1, 2], []]);
});

test('creation failure never triggers notifications', async (t) => {
  t.mock.method(geoRepository, 'checkAttendanceSiteNameExists', async () => false);
  t.mock.method(geoRepository, 'createAttendanceSite', async () => { throw new Error('write failed'); });
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async () => {});
  await assert.rejects(geoService.createAttendanceSite({ ...site, siteUsers: [1] }), /write failed/);
  assert.equal(notify.mock.callCount(), 0);
});

test('update notifies previous and current users once after commit, including retained users', async (t) => {
  t.mock.method(geoRepository, 'getAttendanceSiteById', async () => ({ data: { id: 10 } }));
  let committed = false;
  const transaction = { commit: async () => { committed = true; }, rollback: async () => {} };
  t.mock.method(sequelize, 'transaction', async () => transaction);
  t.mock.method(AttendanceSite, 'update', async () => [1]);
  const rows = [1, 2].map((userId) => ({ userId, update: async () => {} }));
  t.mock.method(UserAttendanceSite, 'findAll', async (options) => {
    assert.equal(options.transaction, transaction);
    return rows;
  });
  const insert = t.mock.method(UserAttendanceSite, 'bulkCreate', async () => []);
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async (hostId, users) => {
    assert.equal(committed, true);
    assert.equal(hostId, 7);
    assert.deepEqual(users, [1, 2, 3]);
  });
  await geoService.updateAttendanceSite({ ...site, siteUsers: [2, 3, 3, '3'] });
  assert.equal(notify.mock.callCount(), 1);
  assert.deepEqual(insert.mock.calls[0].arguments[0].map((row) => row.userId), [3]);
});

test('failed update or commit never sends notifications', async (t) => {
  t.mock.method(geoRepository, 'getAttendanceSiteById', async () => ({ data: { id: 10 } }));
  let rolledBack = false;
  t.mock.method(sequelize, 'transaction', async () => ({
    commit: async () => { throw new Error('commit failed'); },
    rollback: async () => { rolledBack = true; },
  }));
  t.mock.method(AttendanceSite, 'update', async () => [1]);
  t.mock.method(UserAttendanceSite, 'findAll', async () => []);
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async () => {});
  t.mock.method(console, 'error', () => {});
  await assert.rejects(geoService.updateAttendanceSite({ ...site, siteUsers: [] }), /commit failed/);
  assert.equal(rolledBack, true);
  assert.equal(notify.mock.callCount(), 0);
});

test('update with no matching site rolls back without changing assignments or notifying', async (t) => {
  t.mock.method(geoRepository, 'getAttendanceSiteById', async () => ({ data: { id: 10 } }));
  let rolledBack = false;
  t.mock.method(sequelize, 'transaction', async () => ({
    commit: async () => { throw new Error('unexpected commit'); },
    rollback: async () => { rolledBack = true; },
  }));
  t.mock.method(AttendanceSite, 'update', async () => [0]);
  const find = t.mock.method(UserAttendanceSite, 'findAll', async () => []);
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async () => {});
  await assert.rejects(geoService.updateAttendanceSite({ ...site, siteUsers: [1] }), /Failed to update/);
  assert.equal(rolledBack, true);
  assert.equal(find.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);
});

test('delete notifies previously assigned users after site and assignments are committed', async (t) => {
  let committed = false;
  const transaction = { commit: async () => { committed = true; }, rollback: async () => {} };
  t.mock.method(sequelize, 'transaction', async () => transaction);
  t.mock.method(AttendanceSite, 'update', async (values, options) => {
    assert.equal(values.isDeleted, 1);
    assert.deepEqual(options.where, { hostId: 7, id: 10 });
    return [1];
  });
  const removed = [];
  t.mock.method(UserAttendanceSite, 'findAll', async () => [1, 2, 1].map((userId) => ({
    userId,
    update: async (values, options) => {
      assert.equal(values.isDeleted, 1);
      assert.equal(options.transaction, transaction);
      removed.push(userId);
    },
  })));
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async (hostId, users) => {
    assert.equal(committed, true);
    assert.deepEqual(removed, [1, 2, 1]);
    assert.equal(hostId, 7);
    assert.deepEqual(users, [1, 2]);
  });
  assert.deepEqual(await geoService.deleteAttendanceSite(site), {});
  assert.equal(notify.mock.callCount(), 1);
});

test('failed or missing site deletion does not notify users', async (t) => {
  const notify = t.mock.method(notifications, 'syncUserSettingsForUsers', async () => {});
  const update = t.mock.method(geoRepository, 'updateAttendanceSite', async () => null);
  await assert.rejects(geoService.deleteAttendanceSite(site), /Failed to delete attendance site/);
  update.mock.mockImplementation(async () => { throw new Error('delete failed'); });
  await assert.rejects(geoService.deleteAttendanceSite(site), /delete failed/);
  assert.equal(notify.mock.callCount(), 0);
});

test('recipient lookup is host scoped and pushes continue after individual failures', async (t) => {
  const query = t.mock.method(UserDevice, 'findAll', async (options) => {
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isActive, 1);
    assert.equal(options.include[0].where.hostId, 7);
    assert.equal(options.include[0].where.isDeleted, 0);
    return [
      { userId: 1, deviceId: 'one', fcmToken: ' token1 ' },
      { userId: 1, deviceId: 'duplicate', fcmToken: 'token1' },
      { userId: 2, deviceId: 'two', fcmToken: 'token2' },
      { userId: 3, deviceId: 'three', fcmToken: 'token3' },
      { userId: 4, deviceId: 'four', fcmToken: ' ' },
    ];
  });
  const send = t.mock.method(notifications, 'syncUserSettings', async ({ userId }) => {
    if (userId === 1) throw new Error('private token');
    return { status: userId === 2 ? 'FAILED' : 'SENT' };
  });
  const log = t.mock.method(logger, 'error', () => {});
  await notifications.syncUserSettingsForUsers(7, [1, 2, 3, 4]);
  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls.map((call) => call.arguments[0].userId), [1, 2, 3]);
  assert.equal(send.mock.calls[0].arguments[0].fcmToken, 'token1');
  assert.equal(log.mock.callCount(), 2);
  assert.ok(!JSON.stringify(log.mock.calls.map((call) => call.arguments)).includes('private token'));
});

test('recipient lookup failures are logged without failing the committed operation', async (t) => {
  t.mock.method(userRepository, 'findActiveDevicesByUsers', async () => { throw new Error('private SQL'); });
  const log = t.mock.method(logger, 'error', () => {});
  await assert.doesNotReject(notifications.syncUserSettingsForUsers(7, [1]));
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!JSON.stringify(log.mock.calls[0].arguments).includes('private SQL'));
});

test('settings refresh uses the existing silent push action and records delivery', async (t) => {
  t.mock.method(userRepository, 'findActiveDevicesByUsers', async () => [
    { userId: 1, deviceId: 'device1', fcmToken: 'token1' },
  ]);
  const send = t.mock.method(notificationFacade, 'send', async () => ({
    success: true, messageId: 'message1', provider: 'FIREBASE',
  }));
  const save = t.mock.method(pushLogs, 'savePushNotification', async () => ({ id: 1 }));
  await notifications.syncUserSettingsForUsers(7, [1]);
  const message = send.mock.calls[0].arguments[0];
  assert.equal(message.channel, 'PUSH');
  assert.equal(message.payload.token, 'token1');
  assert.equal(message.payload.data.action, 'REFRESH_USER_SETTINGS');
  assert.equal(message.payload.data.silent, 'true');
  assert.equal(save.mock.calls[0].arguments[0].status, 'SENT');
});

test('siteUsers accepts optional arrays of positive IDs and rejects invalid values', () => {
  assert.doesNotThrow(() => validator.validateAttendanceSitePayload('CREATE', { ...site, siteUsers: [1, '2'] }));
  for (const siteUsers of ['1', [0], ['2x'], [null]]) {
    assert.throws(() => validator.validateAttendanceSitePayload('UPDATE', { ...site, siteUsers }));
  }
});

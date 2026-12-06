const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_NAME_TEST = 'wd_beat_notification_unit_test';
const { sequelize } = require('../../src/models');
const { VisitNotificationService } = require('../../src/modules/notifications/visit/visitNotificationService');

test.after(() => sequelize.close());

test('system Visit Plan notifications do not look up or impersonate an actor', async () => {
  const lookups = [];
  const sent = [];
  const service = new VisitNotificationService({
    async findUser(hostId, userId) {
      lookups.push([hostId, userId]);
      return { id: userId };
    },
  }, {
    async findActiveDevicesByUser() { return [{ id: 1, deviceId: 'device', fcmToken: 'token' }]; },
  }, {
    async send(request) { sent.push(request); return { success: true, provider: 'FIREBASE', messageId: 'one' }; },
  }, {
    async savePushNotification() {},
  });
  await service.notifyVisitScheduled({
    id: 1, hostId: 7, assignedUserId: 2, customerId: 10, customerName: 'Customer',
    scheduledDate: 1796553000, scheduledDateFormatted: '2026-12-06', scheduledTime: '10:30',
  }, null);
  assert.deepEqual(lookups, [[7, 2]]);
  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0].payload.data, 'assignedByName'), false);
  await service.notifyVisitRescheduled({
    id: 1, hostId: 7, assignedUserId: 2, customerId: 10, customerName: 'Customer',
    scheduledDate: 1796553000, scheduledDateFormatted: '2026-12-06', scheduledTime: '11:30',
  }, null);
  assert.deepEqual(lookups, [[7, 2], [7, 2]]);
  assert.equal(sent.length, 2);
  assert.equal(Object.hasOwn(sent[1].payload.data, 'assignedByName'), false);
});

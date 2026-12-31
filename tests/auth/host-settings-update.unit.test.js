require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const { Host, HostSettings, sequelize } = require('../../src/models');
const { HostSettingsRepository } = require('../../src/modules/admin/repositories/host-settings.repository');
const { HostSettingsService } = require('../../src/modules/admin/services/host-settings.service');
const hostSettingsRepository = require('../../src/modules/admin/repositories/host-settings.repository').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const switchRepository = require('../../src/modules/auth/repositories/admin-switch-session.repository').default;
const refreshRepository = require('../../src/modules/auth/repositories/user-refresh-token.repository').default;
const hostService = require('../../src/modules/master/services/host.service').default;
const { CommonUtil } = require('../../src/shared/utils/common.util');
const { getHostSettingsValues } = require('../../src/shared/utils/host-settings.util');

test.after(() => sequelize.close());

test('validates the allowlist and serializes multiple settings without losing strings or empty arrays', async () => {
  const writes = [];
  const service = new HostSettingsService({ update: async (...args) => writes.push(args) });
  const payload = {
    allowOrderEdit: 0,
    orderShareHeaderText: '123',
    orderShareFooterText: 'Thanks\nVisit again',
    visitRequiredActions: ['IMAGE', 'ORDER', 'FEEDBACK', 'PAYMENT'],
    visitAtLeastOneRequiredActions: [],
  };
  assert.deepEqual(await service.update(7, payload), payload);
  assert.equal(writes[0][0], 7);
  assert.deepEqual(CommonUtil.convertSettingsToObject(writes[0][1]), payload);
  assert.equal(writes[0][1].find((item) => item.settingName === 'orderShareFooterText').settingValue, payload.orderShareFooterText);

  for (const invalid of [
    null, [], {}, { hostId: 99 }, { id: 1 }, { isEnabled: 1 }, { other: true },
    { allowOrderEdit: true }, { allowOrderEdit: '1' }, { allowOrderEdit: 2 },
    { orderShareHeaderText: 4 }, { orderShareFooterText: null },
    { visitRequiredActions: 'IMAGE' }, { visitRequiredActions: ['IMAGES'] },
    { visitAtLeastOneRequiredActions: [null] },
    { allowOrderEdit: 1, unknown: 'value' },
  ]) {
    await assert.rejects(service.update(7, invalid), (error) =>
      error.statusCode === 400 && error.code === 'VALIDATION_ERROR');
  }
  assert.equal(writes.length, 1);
});

test('repository updates only the latest active setting, creates missing rows with defaults, and scopes all queries', async (t) => {
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  const calls = [];
  const current = {
    settingName: 'allowOrderEdit',
    update: async (values, options) => calls.push({ values, options }),
  };
  const older = { settingName: 'allowOrderEdit', update: () => assert.fail('older row updated') };
  t.mock.method(sequelize, 'transaction', async (callback) => callback(tx));
  t.mock.method(Host, 'findOne', async (options) => {
    assert.deepEqual(options.where, { id: 7, isDeleted: 0 });
    assert.equal(options.lock, 'UPDATE');
    return { id: 7 };
  });
  t.mock.method(HostSettings, 'findAll', async (options) => {
    assert.equal(options.where.hostId, 7);
    assert.equal(options.where.isEnabled, 1);
    assert.equal(options.where.isDeleted, 0);
    assert.deepEqual(options.where.settingName[Op.in], ['allowOrderEdit', 'visitRequiredActions']);
    assert.deepEqual(options.order, [['updatedAt', 'DESC'], ['createdAt', 'DESC'], ['id', 'DESC']]);
    assert.equal(options.transaction, tx);
    return [current, older];
  });
  t.mock.method(HostSettings, 'bulkCreate', async (rows, options) => {
    assert.equal(options.transaction, tx);
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['createdAt', 'hostId', 'settingName', 'settingValue']);
    assert.deepEqual({ ...rows[0], createdAt: 0 }, {
      hostId: 7, settingName: 'visitRequiredActions', settingValue: '[]', createdAt: 0,
    });
  });
  await new HostSettingsRepository().update(7, [
    { settingName: 'allowOrderEdit', settingValue: '0' },
    { settingName: 'visitRequiredActions', settingValue: '[]' },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].values.settingValue, '0');
  assert.equal(typeof calls[0].values.updatedAt, 'number');
  assert.equal(calls[0].options.transaction, tx);
});

test('repository propagates write failures inside the transaction', async (t) => {
  let rolledBack = false;
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (callback) => {
    try { return await callback(tx); } catch (error) { rolledBack = true; throw error; }
  });
  t.mock.method(Host, 'findOne', async () => ({ id: 7 }));
  t.mock.method(HostSettings, 'findAll', async () => []);
  t.mock.method(HostSettings, 'bulkCreate', async () => { throw new Error('write failed'); });
  await assert.rejects(new HostSettingsRepository().update(7, [
    { settingName: 'allowOrderEdit', settingValue: '1' },
  ]), /write failed/);
  assert.equal(rolledBack, true);
});

test('partial writes round-trip through the existing reader without changing other hosts or settings', async (t) => {
  const rows = [
    { hostId: 7, settingName: 'allowOrderEdit', settingValue: '1', isEnabled: 1, isDeleted: 0 },
    { hostId: 7, settingName: 'orderShareHeaderText', settingValue: 'Original', isEnabled: 1, isDeleted: 0 },
    { hostId: 8, settingName: 'allowOrderEdit', settingValue: '1', isEnabled: 1, isDeleted: 0 },
  ];
  const tx = { LOCK: { UPDATE: 'UPDATE' } };
  t.mock.method(sequelize, 'transaction', async (callback) => callback(tx));
  t.mock.method(Host, 'findOne', async () => ({ id: 7 }));
  t.mock.method(HostSettings, 'findAll', async ({ where, raw }) =>
    rows.filter((row) => row.hostId === where.hostId && row.isEnabled === 1 && row.isDeleted === 0 &&
      where.settingName[Op.in].includes(row.settingName)).map((row) => raw ? row : {
      settingName: row.settingName,
      update: async (values) => Object.assign(row, values),
    }));
  t.mock.method(HostSettings, 'bulkCreate', async (newRows) => {
    rows.push(...newRows.map((row) => ({ isEnabled: 1, isDeleted: 0, ...row })));
  });
  const service = new HostSettingsService(new HostSettingsRepository());
  await service.update(7, { allowOrderEdit: 0, visitRequiredActions: [] });
  await service.update(7, { orderShareFooterText: 'true\nThank you' });
  assert.deepEqual(await getHostSettingsValues(7, [
    'allowOrderEdit', 'orderShareHeaderText', 'orderShareFooterText', 'visitRequiredActions',
  ]), {
    allowOrderEdit: 0, orderShareHeaderText: 'Original',
    orderShareFooterText: 'true\nThank you', visitRequiredActions: [],
  });
  assert.deepEqual(await getHostSettingsValues(8, ['allowOrderEdit']), { allowOrderEdit: 1 });
});

test('admin route enforces authentication, CSRF, support access and authenticated host scope', async (t) => {
  process.env.JWT_SECRET = 'test-secret';
  const writes = [];
  t.mock.method(jwt, 'verify', (token) => {
    if (token === 'support' || token === 'readonly') {
      return { userId: 2, tokenType: 'access', authContext: 'ADMIN_SWITCH', switchSessionId: token, contextVersion: 1 };
    }
    return { userId: token === 'non-admin' ? 3 : 1, tokenType: 'access' };
  });
  t.mock.method(userRepository, 'findById', async (id) => ({
    id, hostId: 7, accountStatus: 'ACTIVE', isAdminUser: id === 1 ? 1 : 0, isSuperAdmin: id === 2 ? 1 : 0,
  }));
  t.mock.method(switchRepository, 'findBySwitchSessionId', async (id) => ({
    userId: 2, switchSessionId: id, currentHostId: id === 'support' ? 8 : 9,
    originalHostId: 7, contextVersion: 1, sourceTokenFamily: 'family',
  }));
  t.mock.method(refreshRepository, 'findActiveByFamily', async () => ({}));
  t.mock.method(hostService, 'getSwitchHostContext', async (id) => ({
    accessMode: id === 8 ? 'SUPPORT_FULL' : 'SUPPORT_READ_ONLY',
  }));
  t.mock.method(hostSettingsRepository, 'update', async (hostId, settings) => writes.push({ hostId, settings }));

  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', require('../../src/routes/v1/admin').default);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({
    success: false, code: error.code, message: error.message,
  }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const request = async (token, body, csrf = true, path = '/api/v1/admin/host-settings/update') => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (csrf) {
      headers.cookie = 'wd24_admin_csrf=csrf-test';
      headers['x-csrf-token'] = 'csrf-test';
    }
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  assert.equal((await request(null, { allowOrderEdit: 1 })).status, 401);
  assert.equal((await request('non-admin', { allowOrderEdit: 1 })).status, 403);
  assert.equal((await request('admin', { allowOrderEdit: 1 }, false)).status, 401);
  assert.equal((await request('admin', { hostId: 999, allowOrderEdit: 1 })).status, 400);
  const response = await request('admin', { allowOrderEdit: 1, visitRequiredActions: [] });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true, message: 'Host settings updated successfully',
    data: { allowOrderEdit: 1, visitRequiredActions: [] },
  });
  assert.equal((await request('support', { hostId: 999, allowOrderEdit: 0 })).status, 400);
  assert.equal((await request('support', { allowOrderEdit: 0 }, true, '/api/v1/admin/HOST-SETTINGS/update/?x=1')).status, 200);
  assert.equal((await request('readonly', { allowOrderEdit: 1 })).status, 403);
  assert.deepEqual(writes.map((write) => write.hostId), [7, 8]);
});

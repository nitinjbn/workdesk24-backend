require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const models = require('../../src/models');
const authService = require('../../src/modules/auth/services/auth.service').default;
const authController = require('../../src/modules/auth/controllers/auth.controller').default;
const userRepository = require('../../src/modules/auth/repositories/user.repository').default;
const { APP_HOST_SETTINGS } = require('../../src/config/constants');
const { logger } = require('../../src/config/database');
const { getHostSettingsValues, getAppHostSettings } = require('../../src/shared/utils/host-settings.util');

const defaultQuickLinks = [
  { actionKey: 'VISIT', label: 'Visit', isVisible: true, displayOrder: 1 },
  { actionKey: 'BEAT_PLAN', label: 'Beat Plan', isVisible: true, displayOrder: 2 },
  { actionKey: 'VISIT_PLAN', label: 'Visit Plan', isVisible: true, displayOrder: 3 },
  { actionKey: 'MY_TASKS', label: 'My Tasks', isVisible: true, displayOrder: 4 },
  { actionKey: 'ORDER', label: 'Order', isVisible: true, displayOrder: 5 },
  { actionKey: 'PAYMENT', label: 'Payment', isVisible: true, displayOrder: 6 },
  { actionKey: 'FEEDBACK', label: 'Feedback', isVisible: true, displayOrder: 7 },
  { actionKey: 'IMAGES', label: 'Images', isVisible: true, displayOrder: 8 },
  { actionKey: 'LEAVE', label: 'Leave', isVisible: true, displayOrder: 9 },
];
const emptyAppSettings = Object.fromEntries(APP_HOST_SETTINGS.map((name) => [name, null]));
const authSettingNames = [...APP_HOST_SETTINGS, 'dashboardQuickLinks'];

test.after(async () => {
  await models.sequelize.close();
});

const tokens = {
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
};

const subscription = {
  status: 'ACTIVE',
  canUseApp: true,
  isReadOnly: false,
  canRenew: false,
  message: '',
};

function createUser(hostId) {
  return {
    id: 47,
    hostId,
    email: 'employee@example.com',
    name: 'Employee',
    password: 'password-hash',
    roleId: 3,
    accountStatus: 'ACTIVE',
    isFieldAppUser: 1,
  };
}

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function mockAppAuthDependencies(context, user) {
  context.mock.method(authService, 'resolveUserDeviceId', async () => 'device-47');
  context.mock.method(authService, 'createUserSessionTokens', async () => tokens);
  context.mock.method(authService, 'getPermissionsByModuleForUser', async () => []);
  context.mock.method(authService, 'getSubscriptionStatusForHost', async () => subscription);
  context.mock.method(userRepository, 'getAttendanceSitesForUser', async () => []);
  context.mock.method(userRepository, 'updateUserDeviceDetails', async () => ({}));
  context.mock.method(userRepository, 'unregisterUserOtherDevices', async () => ({}));
  context.mock.method(userRepository, 'findById', async () => user);
  context.mock.method(models.UserSettings, 'findAll', async () => [
    { settingName: 'attendanceSelfieRequired', settingValue: '1' },
  ]);
}

test('login and refresh return host settings from the current authenticated host', async (context) => {
  const hostId = 17;
  const user = createUser(hostId);
  let hostSettings = {
    orderShareHeaderText: 'Initial header',
    orderShareFooterText: 'Initial footer',
    dashboardQuickLinks: JSON.stringify({
      quickLinks: [{ actionKey: 'VISIT', label: 'My visits', isVisible: false, displayOrder: 20 }],
    }),
  };
  const queriedHostIds = [];

  mockAppAuthDependencies(context, user);
  context.mock.method(authService, 'validateCredentials', async () => user);
  context.mock.method(authService, 'verifyRefreshToken', () => ({
    userId: user.id,
    hostId: 999,
    tokenFamily: 'family-47',
    tokenType: 'refresh',
  }));
  context.mock.method(authService, 'rotateUserSessionTokens', async () => tokens);
  context.mock.method(models.HostSettings, 'findAll', async (options) => {
    queriedHostIds.push(options.where.hostId);
    assert.equal(options.where.hostId, hostId);
    assert.equal(options.where.isEnabled, 1);
    assert.equal(options.where.isDeleted, 0);
    assert.deepEqual(options.where.settingName[Op.in], authSettingNames);
    return Object.entries(hostSettings).map(([settingName, settingValue]) => ({
      settingName,
      settingValue,
    }));
  });

  const loginResponse = createResponse();
  await authController.login(
    {
      body: {
        email: user.email,
        password: 'password',
        hostId: 999,
        deviceDetails: { deviceId: 'device-47' },
      },
    },
    loginResponse,
    (error) => {
      if (error) throw error;
    }
  );

  assert.equal(loginResponse.body.success, true);
  assert.deepEqual(loginResponse.body.data.hostSettings, {
    ...emptyAppSettings,
    orderShareHeaderText: 'Initial header',
    orderShareFooterText: 'Initial footer',
    quickLinks: [
      ...defaultQuickLinks.slice(1),
      { actionKey: 'VISIT', label: 'My visits', isVisible: false, displayOrder: 20 },
    ],
  });
  assert.equal('dashboardQuickLinks' in loginResponse.body.data.hostSettings, false);
  assert.equal(loginResponse.body.data.user.settings.attendanceSelfieRequired, 1);
  assert.deepEqual(loginResponse.body.data.subscription, subscription);

  hostSettings = {
    orderShareHeaderText: 'Updated header',
    orderShareFooterText: 'Updated footer',
  };
  const refreshResponse = createResponse();
  await authController.refresh(
    { headers: { 'x-refresh-token': 'refresh-token' } },
    refreshResponse,
    (error) => {
      if (error) throw error;
    }
  );

  assert.equal(refreshResponse.body.success, true);
  assert.deepEqual(refreshResponse.body.data.hostSettings, {
    ...emptyAppSettings,
    ...hostSettings,
    quickLinks: defaultQuickLinks,
  });
  assert.equal('dashboardQuickLinks' in refreshResponse.body.data.hostSettings, false);
  assert.equal(refreshResponse.body.data.user.settings.attendanceSelfieRequired, 1);
  assert.deepEqual(refreshResponse.body.data.subscription, subscription);
  assert.deepEqual(queriedHostIds, [hostId, hostId]);
  assert.deepEqual(
    Object.keys(refreshResponse.body.data.hostSettings).sort(),
    Object.keys(loginResponse.body.data.hostSettings).sort()
  );
});

test('app refresh succeeds with invalid device details and forwards only valid fields', async (context) => {
  const user = createUser(17);
  mockAppAuthDependencies(context, user);
  context.mock.method(authService, 'verifyRefreshToken', () => ({
    userId: user.id, tokenFamily: 'family-47', tokenType: 'refresh',
  }));
  const rotation = context.mock.method(authService, 'rotateUserSessionTokens', async () => tokens);
  context.mock.method(models.HostSettings, 'findAll', async () => []);
  const warn = context.mock.method(logger, 'warn', () => logger);
  const fullDetails = {
    deviceId: 'device-47', deviceName: 'Name', deviceModel: 'Model', manufacturer: 'Maker',
    brand: 'Brand', device: 'Device', product: 'Product', hardware: 'Hardware',
    osVersion: '15', sdkInt: 35, appVersion: '1.2', storageTotalBytes: 0,
    storageAvailableBytes: 0, storageUsedBytes: 0, fcmToken: 'test-token',
  };
  const cases = [
    [undefined, undefined],
    [{}, {}],
    [fullDetails, fullDetails],
    [null, undefined],
    [[], undefined],
    [{ deviceId: '', appVersion: '1.0' }, undefined],
    [{
      deviceId: 'device-47', appVersion: '1.2', sdkInt: -1,
      storageTotalBytes: 1.5, fcmToken: 'a'.repeat(256), extra: 'ignored',
    }, { deviceId: 'device-47', appVersion: '1.2' }],
    [{ hostId: 99, deviceName: 'Name' }, { deviceName: 'Name' }],
  ];

  for (const [deviceDetails, expected] of cases) {
    const response = createResponse();
    await authController.refresh(
      { headers: { 'x-refresh-token': 'refresh-token' }, body: { deviceDetails } },
      response,
      (error) => { if (error) throw error; }
    );
    assert.equal(response.body.success, true);
    assert.equal(response.body.data.refreshToken, tokens.refreshToken);
    assert.deepEqual(rotation.mock.calls.at(-1).arguments[4], expected);
  }
  assert.ok(warn.mock.callCount() >= 4);
  assert.equal(JSON.stringify(warn.mock.calls.map((call) => call.arguments)).includes('test-token'), false);
});

test('app host settings are host-scoped and return a stable nullable shape', async (context) => {
  const keyValueRecords = new Map([
    [
      4,
      [
        { settingName: 'orderShareHeaderText', settingValue: 'Host four' },
      ],
    ],
    [
      5,
      [
        { settingName: 'orderShareFooterText', settingValue: 'Host five' },
      ],
    ],
  ]);

  context.mock.method(models.HostSettings, 'findAll', async (options) => {
    assert.equal(options.where.isEnabled, 1);
    assert.equal(options.where.isDeleted, 0);
    assert.deepEqual(options.where.settingName[Op.in], APP_HOST_SETTINGS);
    return keyValueRecords.get(options.where.hostId) || [];
  });

  const emptySettings = Object.fromEntries(APP_HOST_SETTINGS.map((name) => [name, null]));
  const hostFourSettings = await getHostSettingsValues(4, [...APP_HOST_SETTINGS]);
  const hostFiveSettings = await getHostSettingsValues(5, [...APP_HOST_SETTINGS]);
  const missingHostSettings = await getHostSettingsValues(6, [...APP_HOST_SETTINGS]);

  assert.deepEqual(hostFourSettings, {
    ...emptySettings,
    orderShareHeaderText: 'Host four',
    orderShareFooterText: null,
  });
  assert.deepEqual(hostFiveSettings, {
    ...emptySettings,
    orderShareHeaderText: null,
    orderShareFooterText: 'Host five',
  });
  assert.deepEqual(missingHostSettings, emptySettings);
});

test('verify OTP returns the same app authentication fields as login and refresh', async (context) => {
  const hostId = 24;
  const user = createUser(hostId);
  const hostSettings = {
    orderShareHeaderText: 'OTP header',
    orderShareFooterText: 'OTP footer',
    dashboardQuickLinks: '{invalid',
  };
  const warn = context.mock.method(logger, 'warn', () => logger);
  const otpEntry = {
    id: 8,
    status: 'PENDING',
    expiresAt: Math.floor(Date.now() / 1000) + 600,
    attemptCount: 1,
    maxAttempts: 5,
    async reload() {},
    async compareOtp() {
      return true;
    },
  };

  mockAppAuthDependencies(context, user);
  context.mock.method(authService, 'getUserByIdentifier', async () => user);
  context.mock.method(userRepository, 'findLatestOtpByIdentifier', async (options) => {
    assert.equal(options.hostId, hostId);
    return otpEntry;
  });
  context.mock.method(userRepository, 'incrementOtpAttempt', async () => ({}));
  context.mock.method(userRepository, 'updateOtpStatus', async () => ({}));
  context.mock.method(models.HostSettings, 'findAll', async (options) => {
    assert.equal(options.where.hostId, hostId);
    assert.deepEqual(options.where.settingName[Op.in], authSettingNames);
    return Object.entries(hostSettings).map(([settingName, settingValue]) => ({
      settingName,
      settingValue,
    }));
  });

  const response = createResponse();
  await authController.verifyOtp(
    {
      body: {
        identifier: user.email,
        otpCode: '123456',
        deviceDetails: { deviceId: 'device-47' },
      },
    },
    response,
    (error) => {
      if (error) throw error;
    }
  );

  assert.equal(response.body.success, true);
  assert.deepEqual(response.body.data.hostSettings, {
    ...emptyAppSettings,
    orderShareHeaderText: 'OTP header',
    orderShareFooterText: 'OTP footer',
    quickLinks: defaultQuickLinks,
  });
  assert.equal('dashboardQuickLinks' in response.body.data.hostSettings, false);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(response.body.data.subscription, subscription);
  assert.deepEqual(response.body.data.permissions, []);
  assert.equal(response.body.data.user.settings.attendanceSelfieRequired, 1);
});

test('merges supported actions by host and ignores duplicates and invalid properties', async (context) => {
  const warn = context.mock.method(logger, 'warn', () => logger);
  const records = new Map([
    [4, JSON.stringify({
      quickLinks: [
        { actionKey: 'PAYMENT', label: 'Collect', isVisible: false, displayOrder: 1 },
        { actionKey: 'PAYMENT', label: 'Duplicate', displayOrder: 10 },
        { actionKey: 'VISIT', label: '', isVisible: 'false', displayOrder: -1 },
        { actionKey: 'ORDER', label: 'New order' },
        { actionKey: 'UNSUPPORTED', label: 'Ignored', displayOrder: 1 },
      ],
    })],
    [5, JSON.stringify({ quickLinks: [{ actionKey: 'VISIT', label: 'Host five' }] })],
  ]);
  context.mock.method(models.HostSettings, 'findAll', async ({ where }) => {
    assert.deepEqual(where.settingName[Op.in], authSettingNames);
    const settingValue = records.get(where.hostId);
    return settingValue === undefined ? [] : [{ settingName: 'dashboardQuickLinks', settingValue }];
  });

  const four = await getAppHostSettings(4);
  const five = await getAppHostSettings(5);
  const missing = await getAppHostSettings(6);
  assert.deepEqual(four.quickLinks, [
    defaultQuickLinks[0],
    { actionKey: 'PAYMENT', label: 'Collect', isVisible: false, displayOrder: 1 },
    ...defaultQuickLinks.slice(1, 4),
    { ...defaultQuickLinks[4], label: 'New order' },
    ...defaultQuickLinks.slice(6),
  ]);
  assert.deepEqual(five.quickLinks, [
    { ...defaultQuickLinks[0], label: 'Host five' },
    ...defaultQuickLinks.slice(1),
  ]);
  assert.deepEqual(missing.quickLinks, defaultQuickLinks);
  assert.equal('dashboardQuickLinks' in four, false);
  assert.equal(warn.mock.callCount(), 4);
});

test('invalid stored quick-link shapes fall back to defaults and are logged', async (context) => {
  const warn = context.mock.method(logger, 'warn', () => logger);
  let settingValue;
  context.mock.method(models.HostSettings, 'findAll', async () => [
    { settingName: 'dashboardQuickLinks', settingValue },
  ]);

  for (const value of ['{broken', '[]', '{"quickLinks":{}}']) {
    settingValue = value;
    const settings = await getAppHostSettings(42);
    assert.deepEqual(settings.quickLinks, defaultQuickLinks);
  }
  assert.equal(warn.mock.callCount(), 3);
});

require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

test('super-admin catalog routes require authentication, super-admin access, and CSRF', async (t) => {
  const servicePath = require.resolve('../../src/modules/reporting/services/scheduled-report-catalog.service');
  let saved;
  require.cache[servicePath] = {
    id: servicePath, filename: servicePath, loaded: true,
    exports: { __esModule: true, default: { async save(value) { saved = value; return { saved: true }; } } },
  };
  const users = require('../../src/modules/auth/repositories/user.repository').default;
  const originalFind = users.findById;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret-for-catalog-tests';
  users.findById = async (id) => ({
    id, hostId: 7, roleId: 1, email: 'test@example.invalid',
    isSuperAdmin: id === 1 ? 1 : 0, accountStatus: 'ACTIVE',
  });
  t.after(() => {
    users.findById = originalFind;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/superadmin', require('../../src/routes/v1/superadmin').default);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/superadmin/report-schedules/report-types/save`;
  const token = (userId) => jwt.sign({ tokenType: 'access', userId }, process.env.JWT_SECRET);
  const request = (headers = {}) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ reportType: 'BUSINESS_SUMMARY' }),
  });
  assert.equal((await request()).status, 401);
  assert.equal((await request({ authorization: `Bearer ${token(2)}` })).status, 403);
  assert.equal((await request({ authorization: `Bearer ${token(1)}` })).status, 401);
  assert.equal(saved, undefined);
  const response = await request({
    authorization: `Bearer ${token(1)}`,
    cookie: 'wd24_super_admin_csrf=valid-csrf',
    'x-csrf-token': 'valid-csrf',
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  assert.equal(saved.reportType, 'BUSINESS_SUMMARY');
});

test('admin catalog route excludes non-full administrators', async (t) => {
  const app = express();
  app.use((req, _res, next) => {
    req.context = { isAdminUser: req.get('x-full-admin') === 'yes' };
    next();
  });
  app.use('/admin', require('../../src/routes/v1/admin/scheduled-report-catalog.routes').default);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/admin/report-schedules/report-types/list`, {
    method: 'POST',
  });
  assert.equal(response.status, 403);
});

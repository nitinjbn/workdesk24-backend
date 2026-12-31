require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const collection = require('../../Scheduled_Reports_API.postman_collection.json');
const { ScheduledReportScheduleService } = require('../../src/modules/reporting/services/scheduled-report-schedule.service');
const { ScheduledReportCatalogService } = require('../../src/modules/reporting/services/scheduled-report-catalog.service');

const values = {
  PLATFORM_HOST_ID: '1',
  SCHEDULE_ID: '1',
  RECIPIENT_ID: '2',
  EXECUTION_ID: '3',
  RECIPIENT_PHONE: '+12025550123',
  REPORT_TEMPLATE_NAME: 'daily_business_report',
};

function requests(items) {
  return items.flatMap((item) => item.request ? [item] : requests(item.item));
}

function body(item) {
  return JSON.parse(item.request.body.raw.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert.ok(Object.hasOwn(values, key), `Missing test value for ${key}`);
    return values[key];
  }));
}

test('scheduled reports collection covers every route with valid JSON examples', () => {
  const found = new Set();
  for (const role of ['admin', 'superadmin']) {
    const source = fs.readFileSync(path.join(__dirname, `../../src/routes/v1/${role}/scheduled-report-catalog.routes.ts`), 'utf8');
    const expected = [...source.matchAll(/router\.post\('([^']+)'/g)]
      .map((match) => `/api/v1/${role}${match[1]}`).sort();
    const folder = collection.item.find((item) => item.name === (role === 'admin' ? 'Admin' : 'Super Admin'));
    const items = requests(folder.item);
    const paths = [...new Set(items.map((item) => item.request.url.replace('{{BASE_URL}}', '')))].sort();
    assert.deepEqual(paths, expected);
    for (const item of items) {
      assert.equal(item.request.method, 'POST');
      assert.ok(item.request.header.some((header) => header.key === 'Content-Type' && header.value === 'application/json'));
      const input = body(item);
      for (const key of ['id', 'scheduleId', 'recipientId', 'platformHostId']) {
        if (input[key] !== undefined) assert.equal(typeof input[key], 'number');
      }
      if (input.recipient?.id !== undefined) assert.equal(typeof input.recipient.id, 'number');
      found.add(item.request.url);
    }
  }
  assert.equal(found.size, 16);
});

test('collection uses separate role credentials and sets matching CSRF cookie and header', () => {
  for (const [name, prefix, cookieName] of [
    ['Admin', 'ADMIN', 'wd24_admin_csrf'],
    ['Super Admin', 'SUPER_ADMIN', 'wd24_super_admin_csrf'],
  ]) {
    const folder = collection.item.find((item) => item.name === name);
    assert.equal(folder.auth.type, 'bearer');
    assert.equal(folder.auth.bearer[0].value, `{{${prefix}_TOKEN}}`);
    const variables = Object.fromEntries(collection.variable.map(({ key, value }) => [key, value]));
    assert.equal(variables[`${prefix}_TOKEN`], '');
    assert.equal(variables[`${prefix}_CSRF`], '');
    variables[`${prefix}_TOKEN`] = 'example-token';
    variables[`${prefix}_CSRF`] = 'example-csrf';
    const headers = {};
    vm.runInNewContext(folder.event[0].script.exec.join('\n'), {
      pm: {
        variables: { get: (key) => variables[key] },
        request: { headers: { upsert: ({ key, value }) => { headers[key] = value; } } },
      },
    });
    assert.equal(headers['x-csrf-token'], 'example-csrf');
    assert.equal(headers.Cookie, `${cookieName}=example-csrf`);
  }
});

test('schedule and catalog request examples pass service input validation', async () => {
  const all = requests(collection.item);
  const schedule = new ScheduledReportScheduleService({
    async save() { return 1; },
    async saveRecipient() {},
  });
  const catalog = new ScheduledReportCatalogService({
    async save() {},
    async savePlatformHost() {},
  });
  for (const item of all) {
    const url = item.request.url;
    if (url.endsWith('/admin/report-schedules/save')) {
      await schedule.save(1, 1, body(item));
    } else if (url.endsWith('/admin/report-schedules/recipients/save')) {
      await schedule.saveRecipient(1, body(item));
    } else if (url.endsWith('/superadmin/report-schedules/report-types/save')) {
      await catalog.save(body(item));
    } else if (url.endsWith('/superadmin/report-schedules/settings/save')) {
      await catalog.savePlatformHost(body(item));
    }
  }
});

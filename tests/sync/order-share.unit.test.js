require('ts-node/register/transpile-only');
process.env.JWT_SECRET = 'order-share-test-key';

const assert = require('node:assert/strict');
const test = require('node:test');
const { generateOrderText } = require('../../src/modules/sync/templates/order-text.template');
const { generateOrderPdfHtml } = require('../../src/modules/sync/templates/order-pdf.template');
const orderShareController = require('../../src/modules/sync/controllers/order-share.controller').default;
const orderShareService = require('../../src/modules/sync/services/order-share.service').default;
const orderShareRepository = require('../../src/modules/sync/repositories/order-share.repository').default;
const hostSettings = require('../../src/shared/utils/host-settings.util');
const pdfService = require('../../src/shared/services/pdf.service').default;

const template = {
  text: {
    header: 'WorkDesk24',
    footer: 'Thank you',
    customer: {
      visible: true,
      fields: [
        { field: 'name', visible: true, label: 'Customer' },
        { field: 'mobile', visible: true },
        { field: 'address', visible: false },
      ],
    },
    products: {
      visible: true,
      fields: [
        { field: 'productName', visible: true },
        { field: 'quantity', visible: true },
        { field: 'lineTotal', visible: true, label: 'Line Amount' },
      ],
    },
    summary: {
      visible: true,
      fields: [
        { field: 'grandTotal', visible: true, label: 'Total' },
      ],
    },
  },
  pdf: {
    companyName: 'WorkDesk24',
    header: 'Order Document',
    footer: 'Thank you',
  },
};

const order = {
  id: 2,
  orderNumber: 'ORD-2',
  orderTime: 1794969842,
  totalAmount: '150.00',
  taxAmount: '18.00',
  totalDiscount: '10.00',
  customer: {
    customerName: 'Acme',
    mobile: '9999999999',
    addressLine1: 'Main Road',
  },
  orderProducts: [
    {
      productName: 'Product A',
      quantity: '2.00',
      originalSellingPrice: '75.00',
      totalAmount: '150.00',
    },
  ],
};

test('renders configured TEXT fields and skips hidden optional fields', () => {
  const text = generateOrderText(order, template);
  assert.match(text, /^WorkDesk24/);
  assert.match(text, /Customer: Acme/);
  assert.match(text, /Mobile: 9999999999/);
  assert.match(text, /Product: Product A/);
  assert.match(text, /Line Amount: ₹150\.00/);
  assert.match(text, /Total: ₹150\.00/);
  assert.doesNotMatch(text, /Main Road/);
  assert.match(text, /Thank you$/);
});

test('generates escaped PDF HTML and omits unsafe logo URLs', () => {
  const unsafeTemplate = {
    ...template,
    pdf: {
      ...template.pdf,
      companyName: '<script>alert(1)</script>',
      companyLogoUrl: 'http://unsafe.example/logo.png',
      terms: '<img src=x onerror=alert(1)>',
    },
  };
  const html = generateOrderPdfHtml(order, unsafeTemplate);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /http:\/\/unsafe\.example/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /thead/);
});

test('PDF links valid customer coordinates to Google Maps', () => {
  const data = {
    ...order,
    customer: { ...order.customer, latitude: '28.61390000', longitude: '77.20900000' },
  };
  const html = generateOrderPdfHtml(data, template);
  assert.match(html, /href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=28\.6139%2C77\.209">View on Google Maps<\/a>/);
  const zero = generateOrderPdfHtml({
    ...data, customer: { latitude: 0, longitude: 0 },
  }, template);
  assert.match(zero, /query=0%2C0/);

  const hidden = generateOrderPdfHtml(data, {
    ...template, pdf: { ...template.pdf, customer: { visible: false } },
  });
  assert.doesNotMatch(hidden, /View on Google Maps/);
});

test('PDF omits the map link for missing or invalid coordinates', () => {
  for (const [latitude, longitude] of [
    [null, 77], [28, undefined], ['', 77], ['28" onmouseover="x', 77],
    [91, 77], [28, 181], [NaN, 77], [28, Infinity],
  ]) {
    const html = generateOrderPdfHtml({
      ...order, customer: { latitude, longitude },
    }, template);
    assert.doesNotMatch(html, /View on Google Maps/);
  }
});

test('PDF map link respects configured visibility, label, and field order', () => {
  const data = {
    ...order,
    customer: { ...order.customer, latitude: '28.6139', longitude: '77.209' },
  };
  const fields = [
    { field: 'mapLink', label: 'Find <customer>', visible: true },
    { field: 'name', label: 'Customer', visible: true },
  ];
  const configured = {
    ...template, pdf: { ...template.pdf, customer: { fields } },
  };
  const html = generateOrderPdfHtml(data, configured);
  assert.match(html, /href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=28\.6139%2C77\.209">Find &lt;customer&gt;<\/a>/);
  assert.ok(html.indexOf('Find &lt;customer&gt;') < html.indexOf('<strong>Customer:</strong>'));

  fields[0].visible = false;
  assert.doesNotMatch(generateOrderPdfHtml(data, configured), /google\.com\/maps/);
});

test('TEXT and PDF subtotal use saved MRP and quantity, not tax-inclusive totals', () => {
  const summary = {
    fields: [
      { field: 'subtotal', label: 'Subtotal (excluding tax)' },
      { field: 'taxAmount', label: 'Tax' },
      { field: 'discount', label: 'Discount' },
      { field: 'grandTotal', label: 'Total' },
    ],
  };
  const configured = {
    text: { summary },
    pdf: { summary },
  };
  const data = {
    ...order,
    totalAmount: '125.50',
    taxAmount: '10.50',
    totalDiscount: '5.00',
    orderProducts: [
      { productName: 'A', mrp: '50.00', quantity: '2.00', totalAmount: '105.00' },
      { productName: 'B', mrp: '20.00', quantity: '1.00', totalAmount: '20.50' },
    ],
  };
  const text = generateOrderText(data, configured);
  const html = generateOrderPdfHtml(data, configured);
  for (const [label, value] of [
    ['Subtotal (excluding tax)', '₹120.00'],
    ['Tax', '₹10.50'],
    ['Discount', '₹5.00'],
    ['Total', '₹125.50'],
  ]) {
    assert.ok(text.includes(`${label}: ${value}`), text);
    assert.ok(html.includes(`<span>${label}</span><strong>${value}</strong>`), html);
  }
});

test('subtotal handles fractional quantities and missing saved prices in both formats', () => {
  const configured = {
    text: { summary: { fields: [{ field: 'subtotal' }] } },
    pdf: { summary: { fields: [{ field: 'subtotal' }] } },
  };
  const data = {
    ...order,
    orderProducts: [
      { productName: 'A', mrp: '0.01', quantity: '0.50' },
      { productName: 'B', mrp: '0.01', quantity: '0.50' },
      { productName: 'Free', mrp: '0.00', quantity: '1.00' },
    ],
  };
  assert.match(generateOrderText(data, configured), /Subtotal: ₹0\.01/);
  assert.match(generateOrderPdfHtml(data, configured), /<span>Subtotal<\/span><strong>₹0\.01<\/strong>/);

  data.orderProducts[1].mrp = null;
  assert.match(generateOrderText(data, configured), /Subtotal: N\/A/);
  assert.match(generateOrderPdfHtml(data, configured), /<span>Subtotal<\/span><strong>N\/A<\/strong>/);
});

test('controller defaults missing format to TEXT and ignores client host/user', async (t) => {
  const generate = t.mock.method(orderShareService, 'generate', async (params) => {
    assert.deepEqual(params, { hostId: 42, userId: 7, orderId: 2, format: 'TEXT' });
    return { format: 'TEXT', orderId: 2, shareText: 'WorkDesk24', fileName: 'ORD-2.txt' };
  });
  let response;
  await orderShareController.share(
    { body: { orderId: 2, hostId: 99, userId: 88 }, user: { hostId: 42, id: 7 } },
    { status: () => ({ json: (payload) => { response = payload; } }), json: (payload) => { response = payload; } },
    (error) => { throw error; }
  );
  assert.equal(generate.mock.callCount(), 1);
  assert.equal(response.success, true);
  assert.equal(response.data.format, 'TEXT');
  assert.equal(response.data.shareText, 'WorkDesk24');
});

test('PDF attachment filename uses the saved order number with a safe fallback', async (t) => {
  let savedNumber = 'ORD-42';
  t.mock.method(orderShareRepository, 'findAuthorizedOrder', async () => ({
    get orderNumber() { return savedNumber; },
    toJSON: () => ({ ...order, orderNumber: savedNumber, products: [] }),
  }));
  t.mock.method(orderShareRepository, 'findTemplate', async () => null);
  t.mock.method(hostSettings, 'getHostSettingsValues', async () => ({}));
  const pdf = Buffer.from('%PDF-1.7');
  t.mock.method(pdfService, 'generate', async () => pdf);

  for (const [number, expected] of [
    ['ORD-42', 'ORD-42.pdf'],
    ['ACME/2026/42', 'ACME_2026_42.pdf'],
    ['bad"\r\nname', 'bad___name.pdf'],
    [null, 'ORD-2.pdf'],
    ['...', 'ORD-2.pdf'],
  ]) {
    savedNumber = number;
    const headers = {};
    let response;
    await orderShareController.share(
      { body: { orderId: 2, format: 'PDF' }, user: { hostId: 42, id: 7 } },
      {
        status: () => {},
        setHeader: (name, value) => { headers[name] = value; },
        send: (body) => { response = body; },
      },
      (error) => { throw error; }
    );
    assert.equal(headers['Content-Type'], 'application/pdf');
    assert.equal(headers['Content-Disposition'], `attachment; filename="${expected}"`);
    assert.equal(response, pdf);
  }
});

test('admin report share enforces trusted user scope and preserves app ownership', async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const db = require('../../src/models');
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  memory.exec(`
    CREATE TABLE orders (id INTEGER, hostId INTEGER, userId INTEGER, isDeleted INTEGER, orderNumber TEXT);
    CREATE TABLE products (orderId INTEGER, hostId INTEGER, userId INTEGER, isDeleted INTEGER, productName TEXT);
    INSERT INTO orders VALUES
      (2,42,7,0,'ORD-2'), (3,42,8,0,'ORD-3'), (4,43,7,0,'ORD-4'), (5,42,7,1,'ORD-5');
    INSERT INTO products VALUES
      (2,42,7,0,'Allowed product'), (2,42,8,0,'Other product'),
      (3,42,8,0,'Admin product');
  `);
  const generator = db.sequelize.getQueryInterface().queryGenerator;
  t.mock.method(db.Order, 'findOne', async (query) => {
    const where = generator.whereQuery(query.where);
    const row = memory.prepare(`SELECT * FROM orders ${where}`).get();
    if (!row) return null;
    const productWhere = generator.whereQuery(query.include[0].where);
    const products = memory.prepare(`SELECT * FROM products ${productWhere} AND orderId = ?`).all(row.id);
    return {
      orderNumber: row.orderNumber,
      toJSON: () => ({ ...row, totalAmount: '0.00', products: products.map((product) => ({ ...product })) }),
    };
  });
  t.mock.method(orderShareRepository, 'findTemplate', async () => null);
  t.mock.method(hostSettings, 'getHostSettingsValues', async () => ({}));
  const pdf = Buffer.from('%PDF-1.7');
  const makePdf = t.mock.method(pdfService, 'generate', async () => pdf);
  const adminRoutes = require('../../src/routes/v1/admin/reports.routes').default;
  const handler = adminRoutes.stack.find((layer) => layer.route?.path === '/reports/orders/share').route.stack[0].handle;
  const invoke = async (fn, request) => {
    const response = {
      headers: {},
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
      setHeader(key, value) { this.headers[key] = value; },
      send(body) { this.body = body; return this; },
    };
    let error;
    await fn(request, response, (caught) => { error = caught; });
    return { response, error };
  };
  const leader = {
    user: { hostId: 42, id: 100 },
    context: { isAdminUser: false, isTeamLeader: true, allowedUsers: [7] },
    body: { orderId: 2, hostId: 43, userId: 8, userAccess: { allowedUserIds: null } },
  };
  const text = await invoke(handler, leader);
  assert.equal(text.response.statusCode, 200);
  assert.equal(text.response.body.data.format, 'TEXT');
  assert.match(text.response.body.data.shareText, /Allowed product/);
  assert.doesNotMatch(text.response.body.data.shareText, /Other product/);
  for (const [orderId, context] of [
    [3, leader.context], [4, leader.context], [5, leader.context],
    [2, { ...leader.context, allowedUsers: [] }],
  ]) {
    const result = await invoke(handler, { ...leader, context, body: { orderId, format: 'PDF' } });
    assert.equal(result.error.code, 'ORDER_NOT_FOUND');
    assert.equal(result.error.statusCode, 404);
  }
  assert.equal(makePdf.mock.callCount(), 0);
  const missingContext = await invoke(handler, { ...leader, context: undefined });
  assert.equal(missingContext.error.code, 'ADMIN_ACCESS_CONTEXT_REQUIRED');
  const invalid = await invoke(handler, { ...leader, body: { orderId: 0 } });
  assert.equal(invalid.error.code, 'INVALID_ORDER_SHARE_REQUEST');
  const admin = await invoke(handler, {
    ...leader, context: { ...leader.context, isAdminUser: true }, body: { orderId: 3, format: 'PDF' },
  });
  assert.equal(admin.response.statusCode, 200);
  assert.equal(admin.response.headers['Content-Type'], 'application/pdf');
  assert.equal(admin.response.headers['Content-Disposition'], 'attachment; filename="ORD-3.pdf"');
  assert.equal(admin.response.body, pdf);
  const appAllowed = await invoke(orderShareController.share.bind(orderShareController), {
    user: { hostId: 42, id: 7 }, body: { orderId: 2 },
  });
  assert.match(appAllowed.response.body.data.shareText, /Other product/);
  const appDenied = await invoke(orderShareController.share.bind(orderShareController), {
    user: { hostId: 42, id: 7 }, body: { orderId: 3 },
  });
  assert.equal(appDenied.error.code, 'ORDER_NOT_FOUND');
});

test('admin report share is mounted behind authentication, role, CSRF, and access context', async (t) => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const jwt = require('jsonwebtoken');
  const { once } = require('node:events');
  const users = require('../../src/modules/auth/repositories/user.repository').default;
  const authService = require('../../src/modules/auth/services/auth.service').default;
  const adminRoutes = require('../../src/routes/v1/admin').default;
  const { getAdminCsrfCookieName } = require('../../src/shared/utils/auth-cookie.util');
  let teamLeader = 1;
  t.mock.method(users, 'findById', async () => ({
    id: 100, hostId: 42, isAdminUser: 0, isTeamLeader: teamLeader, accountStatus: 'ACTIVE',
  }));
  t.mock.method(authService, 'getReportHierarchyIds', async () => [7]);
  const generate = t.mock.method(orderShareService, 'generate', async (params) => ({
    format: 'TEXT', orderId: params.orderId, shareText: 'Test order', fileName: 'order.txt',
  }));
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', adminRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const token = jwt.sign({ userId: 100, tokenType: 'access' }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const send = (headers) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/reports/orders/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ orderId: 2, userAccess: { allowedUserIds: null } }),
  });
  assert.equal((await send({})).status, 401);
  const missingCsrf = await send({ Authorization: `Bearer ${token}` });
  assert.equal(missingCsrf.status, 401);
  assert.match((await missingCsrf.json()).message, /CSRF/);
  const response = await send({
    Authorization: `Bearer ${token}`, Cookie: `${getAdminCsrfCookieName()}=csrf`, 'x-csrf-token': 'csrf',
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { orderId: 2, format: 'TEXT', shareText: 'Test order' });
  assert.deepEqual(generate.mock.calls[0].arguments[0].userAccess, { allowedUserIds: [7] });
  teamLeader = 0;
  const forbidden = await send({
    Authorization: `Bearer ${token}`, Cookie: `${getAdminCsrfCookieName()}=csrf`, 'x-csrf-token': 'csrf',
  });
  assert.equal(forbidden.status, 403);
  assert.equal(generate.mock.callCount(), 1);
});

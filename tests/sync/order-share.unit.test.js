require('ts-node/register/transpile-only');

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

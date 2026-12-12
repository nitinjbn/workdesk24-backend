import type { OrderShareTemplateConfig } from '../types/order-share.types';
import { formatOrderCurrency } from './order-text.template';
import { formatOrderSubtotal } from './order-share-amounts.util';

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

interface PdfOrderData {
  id: number | string;
  orderNumber?: string;
  orderTime?: number | string;
  totalAmount?: number | string;
  taxAmount?: number | string;
  totalDiscount?: number | string;
  remarks?: string;
  customer?: {
    customerName?: string;
    mobile?: string;
    email?: string;
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    stateName?: string;
    postalCode?: string;
    gstNumber?: string;
    latitude?: number | string | null;
    longitude?: number | string | null;
  };
  orderProducts?: Array<{
    productName?: string;
    quantity?: number | string;
    mrp?: number | string;
    originalSellingPrice?: number | string;
    taxAmount?: number | string;
    discountAmount?: number | string;
    totalAmount?: number | string;
  }>;
}

const formatDate = (value: unknown): string => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || !seconds) return '';
  return new Date(seconds * 1000).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const coordinate = (value: number | string | null | undefined, limit: number): number | null => {
  if (value == null || (typeof value === 'string' && !/^[+-]?\d+(\.\d+)?$/.test(value.trim()))) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= limit ? parsed : null;
};

export function generateOrderPdfHtml(
  order: PdfOrderData,
  template: OrderShareTemplateConfig
): string {
  const config = template.pdf;
  const logoUrl = /^https:\/\//i.test(config.companyLogoUrl ?? '')
    ? escapeHtml(config.companyLogoUrl)
    : '';

  const customer = order.customer;
  const address = [
    customer?.addressLine1,
    customer?.addressLine2,
    customer?.city,
    customer?.stateName,
    customer?.postalCode,
  ].filter(Boolean).join(', ');

  const customerFields = config.customer?.fields ?? [
    { field: 'name', visible: true },
    { field: 'mobile', visible: true },
    { field: 'email', visible: true },
    { field: 'address', visible: true },
    { field: 'gstNumber', visible: true },
  ];
  const customerLabels: Record<string, string> = {
    name: 'Name',
    mobile: 'Mobile',
    email: 'Email',
    address: 'Address',
    gstNumber: 'GST Number',
  };
  const customerValues: Record<string, string> = {
    name: customer?.customerName ?? '',
    mobile: customer?.mobile ?? '',
    email: customer?.email ?? '',
    address,
    gstNumber: customer?.gstNumber ?? '',
  };
  const latitude = coordinate(customer?.latitude, 90);
  const longitude = coordinate(customer?.longitude, 180);
  // Existing templates without a map field retain the previously displayed link.
  const fieldsWithMap = customerFields.some((field) => field.field === 'mapLink')
    ? customerFields
    : [...customerFields, { field: 'mapLink', visible: true }];
  const customerRows = config.customer?.visible === false
    ? ''
    : fieldsWithMap
      .filter((field) => field.visible !== false)
      .map((field) => {
        if (field.field === 'mapLink') {
          if (latitude === null || longitude === null) return '';
          const query = encodeURIComponent(`${latitude},${longitude}`);
          return `<div class="detail"><a href="https://www.google.com/maps/search/?api=1&amp;query=${query}">${escapeHtml(field.label || 'View on Google Maps')}</a></div>`;
        }
        const value = customerValues[field.field];
        return value
          ? `<div class="detail"><strong>${escapeHtml(field.label || customerLabels[field.field] || field.field)}:</strong> ${escapeHtml(value)}</div>`
          : '';
      })
      .join('');

  const productFields = config.products?.fields ?? [
    { field: 'productName', visible: true, label: 'Product' },
    { field: 'quantity', visible: true, label: 'Qty' },
    { field: 'unitPrice', visible: true, label: 'Unit Price' },
    { field: 'lineTotal', visible: true, label: 'Amount' },
  ];
  const visibleProductFields = productFields.filter((field) => field.visible !== false);
  const productLabels: Record<string, string> = {
    productName: 'Product',
    quantity: 'Qty',
    unit: 'Unit',
    unitPrice: 'Unit Price',
    lineTotal: 'Amount',
    taxAmount: 'Tax',
  };

  const productHeader = visibleProductFields.map((field) =>
    `<th>${escapeHtml(field.label || productLabels[field.field] || field.field)}</th>`
  ).join('');
  const productRows = (order.orderProducts ?? []).map((product) => {
    const values: Record<string, string> = {
      productName: String(product.productName ?? ''),
      quantity: String(product.quantity ?? ''),
      unit: '',
      unitPrice: formatOrderCurrency(product.originalSellingPrice ?? product.mrp),
      lineTotal: formatOrderCurrency(product.totalAmount),
      taxAmount: formatOrderCurrency(product.taxAmount),
    };
    return `<tr>${visibleProductFields.map((field) =>
      `<td>${escapeHtml(values[field.field] ?? '')}</td>`
    ).join('')}</tr>`;
  }).join('');

  const summaryFields = config.summary?.fields ?? [
    { field: 'subtotal', visible: true },
    { field: 'taxAmount', visible: true },
    { field: 'discount', visible: true },
    { field: 'grandTotal', visible: true },
  ];
  const summaryLabels: Record<string, string> = {
    subtotal: 'Subtotal',
    taxAmount: 'Tax',
    discount: 'Discount',
    grandTotal: 'Grand Total',
  };
  const summaryValues: Record<string, string> = {
    subtotal: formatOrderSubtotal(order.orderProducts),
    taxAmount: formatOrderCurrency(order.taxAmount),
    discount: formatOrderCurrency(order.totalDiscount),
    grandTotal: formatOrderCurrency(order.totalAmount),
  };
  const summaryRows = config.summary?.visible === false
    ? ''
    : summaryFields
      .filter((field) => field.visible !== false)
      .map((field) => `<div class="summary-row"><span>${escapeHtml(field.label || summaryLabels[field.field] || field.field)}</span><strong>${escapeHtml(summaryValues[field.field] ?? '')}</strong></div>`)
      .join('');

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #1f2937; font-size: 12px; }
    .document { padding: 8mm; }
    .header { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #2563eb; padding-bottom: 12px; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand img { max-height: 52px; max-width: 180px; object-fit: contain; }
    h1 { margin: 0; font-size: 24px; }
    .muted { color: #64748b; }
    .details { display: flex; justify-content: space-between; margin: 18px 0; }
    .details-section { width: 48%; }
    .detail { margin: 5px 0; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th { background: #eff6ff; border: 1px solid #cbd5e1; padding: 8px; text-align: left; }
    td { border: 1px solid #e2e8f0; padding: 8px; }
    .summary { width: 250px; margin-left: auto; margin-top: 16px; }
    .summary-row { display: flex; justify-content: space-between; padding: 5px 0; }
    .terms { margin-top: 20px; border-top: 1px solid #e2e8f0; padding-top: 10px; }
    .footer { margin-top: 24px; text-align: center; color: #64748b; }
  </style>
</head>
<body>
  <div class="document">
    <div class="header">
      <div class="brand">
        ${logoUrl ? `<img src="${logoUrl}" alt="">` : ''}
        <div>
          <h1>${escapeHtml(config.companyName || 'Order')}</h1>
          ${config.companyContact ? `<div class="muted">${escapeHtml(config.companyContact)}</div>` : ''}
        </div>
      </div>
      <div><strong>${escapeHtml(order.orderNumber || `ORD-${order.id}`)}</strong></div>
    </div>
    ${config.header ? `<div class="muted">${escapeHtml(config.header)}</div>` : ''}
    <div class="details">
      <div class="details-section">${customerRows}</div>
      <div class="details-section">
        <div class="detail"><strong>Order Date:</strong> ${escapeHtml(formatDate(order.orderTime))}</div>
        ${order.remarks ? `<div class="detail"><strong>Remarks:</strong> ${escapeHtml(order.remarks)}</div>` : ''}
      </div>
    </div>
    ${config.products?.visible === false ? '' : `
      <table>
        <thead><tr>${productHeader}</tr></thead>
        <tbody>${productRows}</tbody>
      </table>
    `}
    ${summaryRows ? `<div class="summary">${summaryRows}</div>` : ''}
    ${config.terms ? `<div class="terms">${escapeHtml(config.terms)}</div>` : ''}
    ${config.footer ? `<div class="footer">${escapeHtml(config.footer)}</div>` : ''}
  </div>
</body>
</html>`;
}

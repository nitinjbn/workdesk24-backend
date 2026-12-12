import type { OrderShareTemplateConfig } from '../types/order-share.types';

interface OrderLine {
  productName?: string;
  quantity?: number | string;
  mrp?: number | string;
  originalSellingPrice?: number | string;
  taxAmount?: number | string;
  discountAmount?: number | string;
  totalAmount?: number | string;
}

interface OrderTextData {
  id: number | string;
  orderNumber?: string;
  orderTime?: number | string;
  totalAmount?: number | string;
  taxAmount?: number | string;
  totalDiscount?: number | string;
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
  };
  orderProducts?: OrderLine[];
}

const fieldLabel = (field: string, labels: Record<string, string>): string =>
  labels[field] ?? field;

const toNumber = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const formatOrderCurrency = (value: unknown): string =>
  `₹${toNumber(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const formatDate = (value: unknown): string => {
  const seconds = toNumber(value);
  if (!seconds) return '';
  return new Date(seconds * 1000).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export function generateOrderText(
  order: OrderTextData,
  template: OrderShareTemplateConfig
): string {
  const config = template.text;
  const lines: string[] = [];

  if (config.header?.trim()) lines.push(config.header.trim());

  const customerFields = config.customer?.fields ?? [
    { field: 'name', visible: true },
    { field: 'mobile', visible: true },
    { field: 'email', visible: true },
    { field: 'address', visible: true },
    { field: 'gstNumber', visible: true },
  ];
  if (config.customer?.visible !== false) {
    const customer = order.customer;
    if (customer) {
      const customerLabels: Record<string, string> = {
        name: 'Name',
        mobile: 'Mobile',
        email: 'Email',
        address: 'Address',
        gstNumber: 'GST',
      };
      const address = [
        customer.addressLine1,
        customer.addressLine2,
        customer.city,
        customer.stateName,
        customer.postalCode,
      ].filter(Boolean).join(', ');
      const values: Record<string, string> = {
        name: customer.customerName ?? '',
        mobile: customer.mobile ?? '',
        email: customer.email ?? '',
        address,
        gstNumber: customer.gstNumber ?? '',
      };
      for (const field of customerFields) {
        if (field.visible === false) continue;
        const value = values[field.field]?.trim();
        if (value) lines.push(`${field.label || fieldLabel(field.field, customerLabels)}: ${value}`);
      }
    }
  }

  lines.push(`${config.orderNumberLabel || 'Order'}: ${order.orderNumber || `ORD-${order.id}`}`);
  lines.push(`${config.orderDateLabel || 'Date'}: ${formatDate(order.orderTime)}`);

  const productFields = config.products?.fields ?? [
    { field: 'productName', visible: true },
    { field: 'quantity', visible: true },
    { field: 'unit', visible: false },
    { field: 'unitPrice', visible: true },
    { field: 'lineTotal', visible: true },
    { field: 'taxAmount', visible: false },
  ];
  if (config.products?.visible !== false) {
    const productLabels: Record<string, string> = {
      productName: 'Product',
      quantity: 'Qty',
      unit: 'Unit',
      unitPrice: 'Price',
      lineTotal: 'Amount',
      taxAmount: 'Tax',
    };
    for (const product of order.orderProducts ?? []) {
      const values: Record<string, string> = {
        productName: product.productName ?? '',
        quantity: String(product.quantity ?? ''),
        unit: '',
        unitPrice: formatOrderCurrency(product.originalSellingPrice ?? product.mrp),
        lineTotal: formatOrderCurrency(product.totalAmount),
        taxAmount: formatOrderCurrency(product.taxAmount),
      };
      const rendered = productFields
        .filter((field) => field.visible !== false)
        .map((field) =>
          values[field.field]
            ? `${field.label || fieldLabel(field.field, productLabels)}: ${values[field.field]}`
            : ''
        )
        .filter(Boolean);
      if (rendered.length) lines.push(rendered.join(' | '));
    }
  }

  const summaryFields = config.summary?.fields ?? [
    { field: 'subtotal', visible: true },
    { field: 'taxAmount', visible: true },
    { field: 'discount', visible: true },
    { field: 'grandTotal', visible: true },
  ];
  if (config.summary?.visible !== false) {
    const productSubtotal = (order.orderProducts ?? []).reduce(
      (sum, product) => sum + toNumber(product.totalAmount),
      0
    );
    const summaryLabels: Record<string, string> = {
      subtotal: 'Subtotal',
      taxAmount: 'Tax',
      discount: 'Discount',
      grandTotal: 'Grand Total',
    };
    const values: Record<string, string> = {
      subtotal: formatOrderCurrency(productSubtotal),
      taxAmount: formatOrderCurrency(order.taxAmount),
      discount: formatOrderCurrency(order.totalDiscount),
      grandTotal: formatOrderCurrency(order.totalAmount),
    };
    for (const field of summaryFields) {
      if (field.visible === false) continue;
      const value = values[field.field];
      if (value) lines.push(`${field.label || fieldLabel(field.field, summaryLabels)}: ${value}`);
    }
  }

  if (config.footer?.trim()) lines.push(config.footer.trim());
  return lines.filter(Boolean).join('\n');
}

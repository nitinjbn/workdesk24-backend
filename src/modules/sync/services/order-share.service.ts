import orderShareRepository from '../repositories/order-share.repository';
import { getHostSettingsValues } from '../../../shared/utils/host-settings.util';
import pdfService from '../../../shared/services/pdf.service';
import { generateOrderText } from '../templates/order-text.template';
import { generateOrderPdfHtml } from '../templates/order-pdf.template';
import type {
  OrderShareFormat,
  OrderShareTemplateConfig,
} from '../types/order-share.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import type { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export interface OrderShareResult {
  format: OrderShareFormat;
  orderId: number;
  shareText?: string;
  pdf?: Buffer;
  fileName: string;
}

const defaultTemplate = (
  headerText: string | null,
  footerText: string | null
): OrderShareTemplateConfig => ({
  text: {
    header: headerText || 'WorkDesk24 | Order Summary',
    footer: footerText || '',
    customer: {
      visible: true,
      fields: [
        { field: 'name', visible: true },
        { field: 'mobile', visible: true },
        { field: 'email', visible: false },
        { field: 'address', visible: true },
        { field: 'gstNumber', visible: false },
      ],
    },
    products: {
      visible: true,
      fields: [
        { field: 'productName', visible: true },
        { field: 'quantity', visible: true },
        { field: 'unitPrice', visible: true },
        { field: 'lineTotal', visible: true },
      ],
    },
    summary: {
      visible: true,
      fields: [
        { field: 'subtotal', visible: true },
        { field: 'taxAmount', visible: true },
        { field: 'discount', visible: true },
        { field: 'grandTotal', visible: true },
      ],
    },
  },
  pdf: {
    companyName: 'WorkDesk24',
    header: headerText || '',
    footer: footerText || '',
    customer: {
      visible: true,
      fields: [
        { field: 'name', visible: true },
        { field: 'mobile', visible: true },
        { field: 'email', visible: true },
        { field: 'address', visible: true },
        { field: 'gstNumber', visible: true },
      ],
    },
    orderDetails: { visible: true },
    products: {
      visible: true,
      fields: [
        { field: 'productName', visible: true },
        { field: 'quantity', visible: true },
        { field: 'unitPrice', visible: true },
        { field: 'lineTotal', visible: true },
      ],
    },
    summary: {
      visible: true,
      fields: [
        { field: 'subtotal', visible: true },
        { field: 'taxAmount', visible: true },
        { field: 'discount', visible: true },
        { field: 'grandTotal', visible: true },
      ],
    },
  },
});

const mergeTemplate = (
  defaults: OrderShareTemplateConfig,
  custom: Record<string, unknown> | null
): OrderShareTemplateConfig => {
  if (!custom) return defaults;
  const customText = custom.text && typeof custom.text === 'object'
    ? custom.text as Record<string, unknown>
    : {};
  const customPdf = custom.pdf && typeof custom.pdf === 'object'
    ? custom.pdf as Record<string, unknown>
    : {};
  return {
    text: { ...defaults.text, ...customText } as OrderShareTemplateConfig['text'],
    pdf: { ...defaults.pdf, ...customPdf } as OrderShareTemplateConfig['pdf'],
  };
};

export class OrderShareService {
  async generate(params: {
    hostId: number;
    userId: number;
    orderId: number;
    format: OrderShareFormat;
    userAccess?: UserAccessScope;
  }): Promise<OrderShareResult> {
    const order = await orderShareRepository.findAuthorizedOrder(
      params.hostId,
      params.userId,
      params.orderId,
      params.userAccess
    );
    if (!order) {
      throw createConfiguredError(
        'ORDER_NOT_FOUND',
        'Order not found or not accessible',
        404,
        'ORDER_NOT_FOUND'
      );
    }

    const settings = await getHostSettingsValues(params.hostId, [
      'orderShareHeaderText',
      'orderShareFooterText',
    ]);
    const templateRow = await orderShareRepository.findTemplate(params.hostId);
    const defaults = defaultTemplate(
      settings.orderShareHeaderText ?? null,
      settings.orderShareFooterText ?? null
    );
    const template = mergeTemplate(
      defaults,
      templateRow?.config && typeof templateRow.config === 'object'
        ? templateRow.config
        : null
    );

    const data = order.toJSON() as unknown as Record<string, unknown>;
    const preparedOrder = {
      ...data,
      orderProducts: Array.isArray(data.products) ? data.products : [],
    };

    if (params.format === 'TEXT') {
      return {
        format: 'TEXT',
        orderId: params.orderId,
        shareText: generateOrderText(preparedOrder as never, template),
        fileName: `ORD-${params.orderId}.txt`,
      };
    }

    const html = generateOrderPdfHtml(preparedOrder as never, template);
    const pdf = await pdfService.generate(html, {
      format: template.pdf.pdf?.format ?? 'A4',
      landscape: template.pdf.pdf?.landscape ?? false,
      printBackground: true,
      displayHeaderFooter: false,
    });

    const fileName = (order.orderNumber ?? '')
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '') || `ORD-${params.orderId}`;

    return {
      format: 'PDF',
      orderId: params.orderId,
      pdf,
      fileName: `${fileName}.pdf`,
    };
  }
}

export default new OrderShareService();

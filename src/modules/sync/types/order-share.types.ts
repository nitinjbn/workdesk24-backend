export type OrderShareFormat = 'TEXT' | 'PDF';

export interface OrderShareFieldConfig {
  field: string;
  label?: string;
  visible?: boolean;
}

export interface OrderTextConfig {
  header?: string;
  footer?: string;
  customer?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  products?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  summary?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  orderNumberLabel?: string;
  orderDateLabel?: string;
}

export interface OrderPdfConfig {
  companyName?: string;
  companyLogoUrl?: string;
  companyContact?: string;
  header?: string;
  footer?: string;
  terms?: string;
  customer?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  orderDetails?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  products?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  summary?: {
    visible?: boolean;
    fields?: OrderShareFieldConfig[];
  };
  pdf?: {
    format?: 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal';
    landscape?: boolean;
  };
}

export interface OrderShareTemplateConfig {
  text: OrderTextConfig;
  pdf: OrderPdfConfig;
}

export type PdfFormat = 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal';

export interface PdfMarginOptions {
  top?: string;
  right?: string;
  bottom?: string;
  left?: string;
}

export interface PdfOptions {
  format?: PdfFormat;
  landscape?: boolean;
  printBackground?: boolean;
  displayHeaderFooter?: boolean;
  margin?: PdfMarginOptions;
  headerTemplate?: string;
  footerTemplate?: string;
}

import puppeteer, { Browser, Page } from 'puppeteer';
import type { PdfOptions } from '../interfaces/PdfOptions';

class PdfService {
  private browser: Browser | null = null;
  private browserPromise: Promise<Browser> | null = null;

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.connected) return this.browser;

    if (!this.browserPromise) {
      this.browserPromise = puppeteer.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      }).catch((error: unknown) => {
        this.browserPromise = null;
        throw error;
      }).then((browser) => {
        this.browser = browser;
        this.browserPromise = null;
        browser.once('disconnected', () => {
          this.browser = null;
          this.browserPromise = null;
        });
        return browser;
      });
    }

    return this.browserPromise;
  }

  async generate(html: string, options: PdfOptions = {}): Promise<Buffer> {
    if (typeof html !== 'string' || !html.trim()) {
      throw new Error('PDF HTML content is required');
    }

    let page: Page | null = null;
    try {
      const browser = await this.getBrowser();
      page = await browser.newPage();
      await page.setDefaultTimeout(30000);
      await page.setContent(html, { waitUntil: 'load', timeout: 30000 });

      const pdf = await page.pdf({
        format: options.format ?? 'A4',
        landscape: options.landscape ?? false,
        printBackground: options.printBackground ?? true,
        displayHeaderFooter: options.displayHeaderFooter ?? false,
        margin: options.margin ?? {
          top: '12mm',
          right: '12mm',
          bottom: '12mm',
          left: '12mm',
        },
        headerTemplate: options.headerTemplate ?? '',
        footerTemplate: options.footerTemplate ?? '',
        timeout: 30000,
        preferCSSPageSize: false,
      });

      return Buffer.from(pdf);
    } catch (error) {
      if (this.browser && !this.browser.connected) {
        this.browser = null;
        this.browserPromise = null;
      }
      throw error instanceof Error ? error : new Error('PDF generation failed');
    } finally {
      if (page && !page.isClosed()) {
        await page.close().catch(() => undefined);
      }
    }
  }

  async shutdown(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    this.browserPromise = null;
    if (browser?.connected) await browser.close();
  }
}

export default new PdfService();

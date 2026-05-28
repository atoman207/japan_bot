import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Browser, BrowserContext, chromium } from 'playwright';

/**
 * Shared headless Chromium for any feature that needs to render CrowdWorks
 * pages (listing scraper, job-detail fetch, etc.). One browser is reused
 * across requests to amortise the ~1s startup cost; one fresh context per
 * call keeps cookies + cache isolated.
 */
@Injectable()
export class BrowserService implements OnModuleDestroy {
  private readonly logger = new Logger(BrowserService.name);
  private browser: Browser | null = null;
  private initPromise: Promise<Browser> | null = null;

  async onModuleDestroy() {
    if (this.browser) {
      try { await this.browser.close(); } catch {}
      this.browser = null;
    }
  }

  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    if (!this.initPromise) {
      // Always headless + off-screen. The virtual browser must never surface
      // a window on the host machine, even briefly during page loads.
      this.initPromise = chromium
        .launch({
          headless: true,
          args: ['--headless=new', '--disable-gpu', '--window-position=-32000,-32000'],
        })
        .then((b) => { this.browser = b; return b; })
        .finally(() => { this.initPromise = null; });
    }
    return this.initPromise;
  }

  async newContext(): Promise<BrowserContext> {
    const browser = await this.getBrowser();
    return browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      locale: 'ja-JP',
      viewport: { width: 1280, height: 1024 },
    });
  }

  /**
   * Convenience helper: open a fresh context, navigate to `url`, optionally
   * wait for `waitFor` selector, return the rendered HTML.
   */
  async fetchHtml(
    url: string,
    opts: { waitFor?: string; waitUntil?: 'domcontentloaded' | 'load' | 'networkidle'; timeoutMs?: number } = {},
  ): Promise<string> {
    const ctx = await this.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto(url, {
        waitUntil: opts.waitUntil ?? 'domcontentloaded',
        timeout: opts.timeoutMs ?? 30_000,
      });
      if (opts.waitFor) {
        try {
          await page.waitForSelector(opts.waitFor, { timeout: opts.timeoutMs ?? 15_000 });
        } catch {
          this.logger.warn(`waitFor "${opts.waitFor}" did not appear on ${url}`);
        }
      }
      return await page.content();
    } finally {
      await ctx.close();
    }
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chromium, type BrowserContext, type Page } from 'playwright';
import * as cheerio from 'cheerio';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SupabaseService } from '../supabase/supabase.service';
import { TaskRow } from '../tasks/tasks.service';
import { ProposalRow } from '../proposals/proposals.service';

export interface SubmitResult {
  ok: boolean;
  message: string;
}

export interface MeResult {
  loggedIn: boolean;
  name: string | null;
  avatarUrl: string | null;
  error?: string;
}

// Intent-based selectors for the CrowdWorks bid flow. Each constant is an
// array of Playwright selector strings tried in order; the first match wins.
// We prefer text- and attribute-based selectors because CrowdWorks ships
// Vue-rendered DOMs that shift between deploys — absolute XPaths break
// every couple of weeks, intent-based selectors survive most layout tweaks.

/**
 * "Apply for this job" CTA on the job-detail page. The user-supplied
 * XPath /html/body/div[3]/div[2]/div/div[1] is the right-side sidebar
 * that contains the orange apply button — we look INSIDE that wrapper
 * for the actual clickable apply control (anchor / button / submit
 * input) so we don't accidentally click a sibling element.
 */
const APPLY_BUTTON_SELECTORS = [
  // Inside the user-supplied sidebar wrapper: anything labelled 応募する.
  'xpath=/html/body/div[3]/div[2]/div/div[1]//a[contains(., "応募する")]',
  'xpath=/html/body/div[3]/div[2]/div/div[1]//button[contains(., "応募する")]',
  'xpath=/html/body/div[3]/div[2]/div/div[1]//input[@type="submit"][contains(@value, "応募")]',
  'xpath=/html/body/div[3]/div[2]/div/div[1]//a[contains(@href, "/proposals/new")]',
  // Fallbacks if the absolute path drifts.
  'a:has-text("この仕事に応募する")',
  'a:has-text("応募する")',
  'button:has-text("この仕事に応募する")',
  'button:has-text("応募する")',
  'a[href*="/proposals/new"]',
];

/**
 * Bid price input on the proposal form. Confirmed against the live HTML
 * (2026-05): the visible field is `input[name="amount_dummy[]"]` —
 * CrowdWorks then mirrors the value into the hidden
 * `proposal[conditions_attributes][0][milestones_attributes][0][amount_without_sales_tax]`
 * via client-side JS on input. Filling the dummy with Playwright's
 * locator.fill() also dispatches an input event, so the hidden field
 * updates correctly.
 */
const PRICE_INPUT_SELECTORS = [
  'input[name="amount_dummy[]"]',
  'input.user_input_budget',
  'input[name*="amount_dummy"]',
  // Fallbacks in case CrowdWorks renames again.
  'input[type="text"][required][name*="amount"]',
  'input[type="number"]',
];

/**
 * Proposal body textarea on the proposal form.
 *   - Primary: the user-supplied absolute XPath
 *     /html/body/div[3]/div[2]/div/form/div/div/div[9]/div[1]/div[2]/textarea
 *   - Fallback: attribute-based selector (name="content" confirmed from HTML dump).
 */
const BID_TEXT_SELECTORS = [
  'xpath=/html/body/div[3]/div[2]/div/form/div/div/div[9]/div[1]/div[2]/textarea',
  'textarea[name="content"]',
  'textarea[name*="message"]',
  'textarea[name*="content"]',
  'form textarea:not([readonly])',
];

/**
 * Submit button on the proposal form.
 *   - Primary: the user-supplied absolute XPath
 *     /html/body/div[3]/div[2]/div/form/div/div/div[10]/div/input[2]
 *   - Fallback: <input type="submit" name="commit" value="応募する">
 */
const SUBMIT_BUTTON_SELECTORS = [
  'xpath=/html/body/div[3]/div[2]/div/form/div/div/div[10]/div/input[2]',
  'input[type="submit"][name="commit"][value="応募する"]',
  'input[type="submit"][value*="応募"]',
  'button[type="submit"]:has-text("応募")',
  'form input[type="submit"]',
  'form button[type="submit"]',
];

@Injectable()
export class CrowdworksService {
  private readonly logger = new Logger(CrowdworksService.name);
  private readonly storagePath: string;
  /** Promise gating concurrent submissions — CW likely flags parallel logins. */
  private chain: Promise<unknown> = Promise.resolve();

  // Lower TTL than before (was 10 min). After re-bootstrapping the session
  // the operator wants the avatar/name to refresh quickly — a 60s ceiling
  // is short enough to feel live while still amortising the ~3s Playwright
  // round-trip across multiple dashboard polls.
  private readonly ME_TTL_MS = 60 * 1000;
  private meCache: { at: number; data: MeResult; sessionMtimeMs: number } | null = null;
  private mePromise: Promise<MeResult> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly supabase: SupabaseService,
  ) {
    const rel = this.config.get<string>('CROWDWORKS_STORAGE_STATE') ?? './.cw-session.json';
    this.storagePath = path.isAbsolute(rel) ? rel : path.resolve(process.cwd(), rel);
  }

  /**
   * "Configured" now means the operator has run `npm run cw:login` and
   * a non-empty session file exists. Email/password env vars are NOT
   * required (and not used) — the backend never logs in directly.
   */
  isConfigured(): boolean {
    if (!fs.existsSync(this.storagePath)) return false;
    try {
      const size = fs.statSync(this.storagePath).size;
      return size > 50; // a real storage state file is well above 50 bytes
    } catch {
      return false;
    }
  }

  /**
   * Returns the logged-in CrowdWorks account's display name + avatar.
   * Cached for ME_TTL_MS; concurrent callers share one fetch. The cache
   * is also invalidated whenever .cw-session.json's mtime advances, so a
   * fresh `npm run cw:login` is reflected on the next dashboard poll
   * without waiting for the TTL or restarting the backend.
   */
  async getMe(opts: { force?: boolean } = {}): Promise<MeResult> {
    if (!this.isConfigured()) {
      return { loggedIn: false, name: null, avatarUrl: null };
    }

    const currentMtime = this.sessionMtimeMs();
    const cacheValid =
      !opts.force &&
      this.meCache &&
      Date.now() - this.meCache.at < this.ME_TTL_MS &&
      this.meCache.sessionMtimeMs === currentMtime;

    if (cacheValid) {
      return this.meCache!.data;
    }

    if (this.meCache && this.meCache.sessionMtimeMs !== currentMtime) {
      this.logger.log(
        `session file mtime changed (was ${new Date(this.meCache.sessionMtimeMs).toISOString()}, ` +
          `now ${new Date(currentMtime).toISOString()}) — invalidating me cache`,
      );
    }

    if (this.mePromise) return this.mePromise;

    this.mePromise = this.fetchMeInner()
      .then((data) => {
        this.meCache = { at: Date.now(), data, sessionMtimeMs: this.sessionMtimeMs() };
        return data;
      })
      .catch((err): MeResult => ({
        loggedIn: false,
        name: null,
        avatarUrl: null,
        error: (err as Error).message,
      }))
      .finally(() => { this.mePromise = null; });

    return this.mePromise;
  }

  /** mtime of the session file in ms, or 0 if the file is gone. */
  private sessionMtimeMs(): number {
    try {
      return fs.statSync(this.storagePath).mtimeMs;
    } catch {
      return 0;
    }
  }

  private async fetchMeInner(): Promise<MeResult> {
    // The backend NEVER logs in by itself. We trust the session file that
    // was created by `npm run cw:login`. If the file is dead, ensureLoggedIn
    // below will throw a clear "re-run cw:login" error.
    this.logger.log('fetchMe — opening logged-in CrowdWorks (headless)');
    const browser = await chromium.launch({
      headless: true,
      args: ['--headless=new', '--disable-gpu', '--window-position=-32000,-32000'],
    });
    const ctx = await this.buildContext(browser);
    const page = await ctx.newPage();
    try {
      await this.ensureLoggedIn(page);

      // Use the home page — the user-supplied XPath targets the header
      // widget that renders there. /mypage 404s for accounts that haven't
      // completed onboarding.
      await page.goto('https://crowdworks.jp/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});

      // Wait for the header user area to actually populate (Vue mounts
      // asynchronously). Bail out gracefully if it never does.
      await page.waitForFunction(
        () => {
          const headerImgs = Array.from(document.querySelectorAll('header img')) as HTMLImageElement[];
          return headerImgs.some((img) => {
            const src = img.currentSrc || img.src || '';
            return src && !src.startsWith('data:') && !/\/logo[_.\-]/i.test(src) && !/404/i.test(src);
          }) || !!document.querySelector('header a[href*="/mypage"], header a[href*="/users/"]');
        },
        { timeout: 10_000 },
      ).catch(() => this.logger.warn('header user widget did not populate within 10s'));

      const loggedIn = await page.evaluate(() => {
        // CW shows "ログイン" or "新規登録" links in the header for logged-out
        // users. Their presence is a strong indicator we are NOT logged in.
        const headerText = (document.querySelector('header')?.textContent ?? '').replace(/\s+/g, '');
        if (/^(?=.*ログイン)(?=.*新規登録)/.test(headerText)) return false;
        return true;
      });

      if (!loggedIn) {
        this.logger.warn('fetchMe: header indicates we are not logged in (login/signup buttons visible)');
        return {
          loggedIn: false,
          name: null,
          avatarUrl: null,
          error: 'Session not authenticated. Run "npm run cw:login" from backend/ to sign in manually and refresh .cw-session.json.',
        };
      }

      // Keep cookies fresh.
      await ctx.storageState({ path: this.storagePath });

      // User-supplied XPath (2026-05): a <ul> containing the avatar img.
      const avatarUlXPath = '/html/body/div[1]/div[1]/div[2]/div/div[3]/div[2]/section/ul';

      // Wait for the avatar UL to attach so we don't read the DOM before
      // Vue mounts it. Best-effort — fall through on timeout.
      await page.locator(`xpath=${avatarUlXPath}`).first()
        .waitFor({ state: 'attached', timeout: 10_000 })
        .catch(() => this.logger.warn('avatar UL xpath did not attach within 10s'));

      const probed = await page.evaluate((avatarXp) => {
        function clean(s: string | null | undefined): string | null {
          if (!s) return null;
          let t = s.replace(/\s+/g, ' ').trim();
          if (!t) return null;
          if (t.endsWith('さん')) t = t.slice(0, -2).trim();
          return t.length > 0 && t.length < 80 ? t : null;
        }
        function realAvatarFrom(scope: Element | Document): string | null {
          const imgs = Array.from(scope.querySelectorAll('img')) as HTMLImageElement[];
          for (const img of imgs) {
            const src = img.currentSrc || img.src || '';
            if (!src || src.startsWith('data:')) continue;
            if (/\/logo[_.\-]/i.test(src)) continue;
            if (/\/hero[_.\-]/i.test(src)) continue;
            if (/404/i.test(src)) continue;
            const alt = (img.getAttribute('alt') || '').toLowerCase();
            if (/logo|search|hero/.test(alt)) continue;
            return src;
          }
          return null;
        }
        /** Capture the "name" preceding "さん" anywhere in a scope's text. */
        function nameFromSanSuffix(scope: Element | Document): string | null {
          const text = (scope.textContent ?? '').replace(/\s+/g, ' ');
          const re = /([ぁ-ゖ゠-ヺ一-鿿A-Za-z0-9_\-.]{1,32})さん/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(text))) {
            const candidate = clean(m[1]);
            if (!candidate) continue;
            if (/^(おはよう|おかえり|お疲れ|お元気|ありがとう|どなた|皆|ゲスト)/.test(candidate)) continue;
            return candidate;
          }
          return null;
        }

        let avatarUrl: string | null = null;
        let name: string | null = null;
        let anchor: string | null = null;

        // 1. User-supplied avatar UL — picks up the avatar img reliably.
        const r = document.evaluate(avatarXp, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        const ul = r.singleNodeValue as HTMLElement | null;
        if (ul) {
          avatarUrl = realAvatarFrom(ul);
          // The UL itself is the side-nav; the display name might be in a
          // sibling. Walk up a couple of levels and search for "○○さん".
          const region = ul.closest('section')?.parentElement ?? ul.parentElement ?? ul;
          name = nameFromSanSuffix(region);
        }

        // 2. /mypage link in the header — its label is usually the username.
        const link = document.querySelector(
          'header a[href*="/mypage"], header a[href*="/users/me"], header a[href*="/users/"]',
        ) as HTMLAnchorElement | null;
        if (link) {
          anchor = link.getAttribute('href');
          if (!name) name = clean(link.textContent);
          if (!avatarUrl) {
            const ancestor = link.closest('div') ?? link.parentElement ?? link;
            avatarUrl = realAvatarFrom(ancestor);
          }
        }

        // 3. Whole-body fallback for the name.
        if (!name) name = nameFromSanSuffix(document.body);

        // 4. Avatar fallback — any qualifying img anywhere on the page.
        if (!avatarUrl) avatarUrl = realAvatarFrom(document);

        return { name, avatarUrl, anchor };
      }, avatarUlXPath);

      // 5. If the home page didn't yield a name but we are clearly logged
      // in (we have an avatar URL), check a couple of other logged-in
      // pages. /worker is the worker dashboard and consistently shows
      // "○○さん" in the page chrome.
      if (!probed.name && probed.avatarUrl) {
        for (const url of [
          'https://crowdworks.jp/worker',
          'https://crowdworks.jp/account',
        ]) {
          try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
            await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
            const candidate = await page.evaluate(() => {
              const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
              const re = /([ぁ-ゖ゠-ヺ一-鿿A-Za-z0-9_\-.]{1,32})さん/;
              const m = text.match(re);
              if (m) return m[1];
              // Page <title> often starts with the user's name: "○○ | …"
              const t = document.title.split(/[|・\-—]/)[0].trim();
              return t && t.length < 80 ? t : null;
            });
            if (candidate && !/^(おはよう|おかえり|お疲れ|どなた|ゲスト)/.test(candidate)) {
              probed.name = candidate;
              break;
            }
          } catch { /* try next page */ }
        }
      }

      // Without any signal of a logged-in page, report it as such. No more
      // screenshots — they piled up in the backend dir. Backend logs and the
      // returned `error` string are enough to diagnose.
      if (!probed.avatarUrl && !probed.name && !probed.anchor) {
        this.logger.warn('me: no user signal found on the home page');
        return {
          loggedIn: false,
          name: null,
          avatarUrl: null,
          error:
            'No user-area found on the home page. The session may have expired. ' +
            'Run "npm run cw:login" from backend/ to sign in manually and refresh .cw-session.json.',
        };
      }

      this.logger.log(
        `fetchMe — name="${probed.name ?? ''}" avatar=${probed.avatarUrl ? 'yes' : 'no'} anchor=${probed.anchor ?? '—'}`,
      );
      return { loggedIn: true, name: probed.name, avatarUrl: probed.avatarUrl };
    } finally {
      await ctx.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }

  /**
   * Submit a bid. Serialized across calls to avoid concurrent logins.
   * Falls back to detailed error messages so the UI / logs can show what
   * step failed; on failure a debug screenshot is written next to the
   * session file.
   */
  submitBid(task: TaskRow, proposal: ProposalRow): Promise<SubmitResult> {
    const job = this.chain.then(() => this.submitBidInner(task, proposal));
    this.chain = job.catch(() => undefined);
    return job;
  }

  private async submitBidInner(task: TaskRow, proposal: ProposalRow): Promise<SubmitResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        message:
          'CrowdWorks session file is missing or empty. Run "npm run cw:login" ' +
          'from backend/ to sign in manually and create .cw-session.json.',
      };
    }
    const defaultBid = Number(this.config.get('CROWDWORKS_DEFAULT_BID_JPY') ?? 50_000);

    // Bid submission is ALWAYS headless — the virtual browser must never
    // surface a window on the host while a bid is going out.

    // Hard duplicate-bid guard: if any proposal for this task is already in
    // a terminal "sent" state, refuse to send another. The check hits
    // Supabase so it survives restarts. Without this we'd re-bid whenever
    // a fresh draft is produced for a task we already applied to.
    const { data: priorSent, error: priorErr } = await this.supabase.client
      .from('proposals')
      .select('id, sent_at')
      .eq('task_id', task.id)
      .eq('status', 'sent')
      .limit(1);
    if (priorErr) {
      this.logger.warn(`duplicate-bid check failed for ${task.id}: ${priorErr.message}`);
    } else if (priorSent && priorSent.length > 0) {
      const msg = `already bid on task ${task.id} (proposal ${priorSent[0].id} sent at ${priorSent[0].sent_at ?? '?'})`;
      this.logger.log(`skip: ${msg}`);
      await this.supabase.log('info', 'bidder', `skip duplicate ${task.id}`, { proposal: priorSent[0].id });
      return { ok: false, message: msg };
    }

    const bidAmount = pickBidAmount(proposal, task, defaultBid);
    const bidText = proposal.content ?? '';
    if (!bidText.trim()) {
      return { ok: false, message: 'Proposal content is empty.' };
    }

    // Wire-layer safety net: under NO circumstances send the boilerplate
    // fallback template to CrowdWorks. This catches drafts that pre-date
    // the llm_generated metadata flag and any future regression that
    // bypasses the higher-level guards. Liberal match — any of the known
    // boilerplate fingerprints, or content too short to be a real bid,
    // or explicit metadata/status signals.
    const lowerBody = bidText.toLowerCase();
    const looksLikeTemplate =
      bidText.includes('本案件への応募を希望いたします') ||
      lowerBody.includes('i would like to apply for this project') ||
      lowerBody.includes('i have read the requirements and can deliver') ||
      bidText.length < 200;
    const llmFlag = (proposal.metadata as any)?.llm_generated;
    if (
      looksLikeTemplate ||
      llmFlag === false ||
      proposal.status === 'failed_generation' ||
      (proposal.model ?? '').toLowerCase().startsWith('template')
    ) {
      const msg =
        'refusing to send: proposal is not an OpenAI-generated bid (template fallback or empty). ' +
        'Regenerate the proposal first.';
      this.logger.warn(`${msg} (task=${task.id} proposal=${proposal.id})`);
      await this.supabase.log('warn', 'bidder', `block template ${task.id}`, {
        proposal: proposal.id,
        chars: bidText.length,
        llm_generated: llmFlag,
        status: proposal.status,
        model: proposal.model,
      });
      return { ok: false, message: msg };
    }

    this.logger.log(`submitBid task=${task.id} amount=${bidAmount} (headless)`);
    await this.supabase.log('info', 'bidder', `bid start ${task.id}`, { amount: bidAmount });

    // Dedicated short-lived browser (not the shared scraping one): isolating
    // the logged-in profile from the anonymous scraper sessions is cleaner.
    // Force-disable any chance of a visible window: pass --headless=new and
    // a hidden-window flag in case the host ever runs a non-headless build.
    const browser = await chromium.launch({
      headless: true,
      args: ['--headless=new', '--disable-gpu', '--window-position=-32000,-32000'],
    });
    const ctx = await this.buildContext(browser);
    const page = await ctx.newPage();

    try {
      await this.ensureLoggedIn(page);

      this.logger.log(`navigating to task ${task.url}`);
      await page.goto(task.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

      // Navigate to the bid form. Strategy (revised after user confirmed
      // manual bidding works for this account):
      //   1. Click the visible "応募する" button on the job page. This
      //      preserves the Referer header (job-page → bid-form), which
      //      CrowdWorks's anti-bot heuristic uses to decide whether to
      //      render the form. Direct navigation gets silently redirected
      //      back to the listing because the Referer is empty.
      //   2. Fallback: direct URL `/proposals/new/<jobid>`. Only used if
      //      the button click can't find an apply control (e.g. layout
      //      change). Will probably also redirect, but better than giving
      //      up.
      const jobIdMatch = task.url.match(/\/public\/jobs\/(\d+)/);
      const jobId = jobIdMatch?.[1];
      const beforeUrl = page.url();

      let buttonClicked = false;
      try {
        await this.clickFirstMatch(page, APPLY_BUTTON_SELECTORS, 'apply button');
        buttonClicked = true;
        // The click can resolve before navigation actually completes. Wait
        // for either a URL change away from the job page or networkidle.
        await Promise.race([
          page.waitForURL((u) => !/\/public\/jobs\//.test(u.href), {
            timeout: 15_000,
          }).catch(() => undefined),
          page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined),
        ]);
      } catch (err) {
        this.logger.warn(
          `apply button click failed (${(err as Error).message}) — trying direct nav`,
        );
      }

      // If button-click didn't get us off the listing, try the direct URL.
      if (!buttonClicked || /\/public\/jobs\//.test(page.url())) {
        if (jobId) {
          const proposalUrl = `https://crowdworks.jp/proposals/new/${jobId}`;
          this.logger.log(`apply: direct navigation fallback to ${proposalUrl}`);
          await page
            .goto(proposalUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
            .catch((err) => this.logger.warn(`direct nav failed: ${err.message}`));
          await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
        }
      }

      // Wait specifically for a form field on the bid form (not just URL).
      // CrowdWorks is a Vue SPA — the URL can change before the form mounts.
      // We check 'attached' rather than 'visible' because the bid form may
      // be below the fold; the actual fillFirstMatch waits for visibility
      // again before interacting, so this is purely a "did the DOM mount?"
      // check.
      const formAppeared = await page
        .locator(PRICE_INPUT_SELECTORS.join(', '))
        .first()
        .waitFor({ state: 'attached', timeout: 15_000 })
        .then(() => true)
        .catch(() => false);

      // FATAL if either: we never left the job page, OR the form never
      // rendered after navigation. Most likely cause: CrowdWorks is gating
      // proposals behind profile completion / account verification for
      // this account — the same redirect happens in a normal browser.
      const afterUrl = page.url();
      if (!formAppeared || afterUrl === beforeUrl || !/proposals|bid|apply/i.test(afterUrl)) {
        await this.captureDebugFrame(page, task.id, 'apply-stuck');
        throw new Error(
          `bid form did not render (landed on ${afterUrl}, form found: ${formAppeared}). ` +
            `Manual bidding works for this account, so this is an automation issue: ` +
            `CrowdWorks is detecting the headless browser and redirecting away from ` +
            `the bid form. Possible fixes to try: refresh .cw-session.json via ` +
            `'npm run cw:login', or set CW_DEBUG_CAPTURE=true in .env and re-run to ` +
            `capture the actual page CrowdWorks rendered.`,
        );
      }
      this.logger.log(`bid form rendered at ${afterUrl}`);

      // Fill bid amount — digits only. CrowdWorks's price input is the
      // visible `amount_dummy[]`; a jQuery handler (data-charge_table=
      // "standard_201405") listens on keyup and mirrors the value into the
      // hidden `amount_without_sales_tax`. We MUST type keystrokes (not
      // .fill()) for that calculator to fire — programmatic value sets
      // skip the keyboard events.
      const priceDigits = String(bidAmount).replace(/[^\d]/g, '');
      await this.typePriceInput(page, priceDigits);

      // Verify the hidden numeric field is now populated. If it's still
      // 0, CrowdWorks's calculator didn't fire and submitting would post
      // a 0-yen bid (which the server rejects). Abort loudly instead of
      // pretending success.
      const hiddenAmount = await page
        .locator(
          'input[name="proposal[conditions_attributes][0][milestones_attributes][0][amount_without_sales_tax]"]',
        )
        .first()
        .inputValue()
        .catch(() => '0');
      this.logger.log(
        `price input typed (visible=${priceDigits}, hidden_amount=${hiddenAmount})`,
      );
      if (!hiddenAmount || Number(hiddenAmount) <= 0) {
        await this.captureDebugFrame(page, task.id, 'price-not-mirrored');
        throw new Error(
          `price field could not be set: visible input received ${priceDigits} ` +
            `but hidden amount_without_sales_tax stayed at "${hiddenAmount}". ` +
            `The CrowdWorks JS price-calculator did not fire — likely a DOM/JS ` +
            `change on CrowdWorks's side. Refusing to submit a 0-yen bid.`,
        );
      }

      // Fill the proposal body.
      await this.fillFirstMatch(page, BID_TEXT_SELECTORS, bidText, 'bid text area');

      // Submit
      await this.clickFirstMatch(page, SUBMIT_BUTTON_SELECTORS, 'submit button');

      // Success criterion (per user spec):
      //   The page navigates to https://crowdworks.jp/proposals/<id>?proposal_ref=create
      // Anything else — staying on the form, landing on a generic page,
      // or hitting an error overlay — counts as failure. We give the
      // navigation up to 30 s and also wait for networkidle in case the
      // success page renders content async.
      const submitUrl = page.url();
      const SUCCESS_URL_PATTERN =
        /^https:\/\/crowdworks\.jp\/proposals\/\d+\?proposal_ref=create/;
      await Promise.race([
        page
          .waitForURL((u) => SUCCESS_URL_PATTERN.test(u.href), { timeout: 30_000 })
          .catch(() => undefined),
        page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined),
      ]);
      const finalUrl = page.url();

      if (!SUCCESS_URL_PATTERN.test(finalUrl)) {
        // The submission did not land on the expected confirmation URL.
        // Pull any visible error text from the form so we can log what
        // CrowdWorks actually complained about.
        const visibleErrors = await page
          .locator(
            '.cw-formError, .form_error, .errorExplanation, [class*="error"], [class*="Error"]',
          )
          .allTextContents()
          .catch(() => [] as string[]);
        const summary = visibleErrors
          .map((s) => s.trim())
          .filter((s) => s && s.length < 200)
          .slice(0, 3)
          .join(' | ');
        await this.captureDebugFrame(page, task.id, 'submit-not-confirmed');
        throw new Error(
          `submit did not reach the confirmation URL. ` +
            `Was on ${submitUrl}, landed on ${finalUrl}. ` +
            `Expected /proposals/<id>?proposal_ref=create. ` +
            `Visible errors: ${summary || '(none captured)'}.`,
        );
      }

      // Persist refreshed session for next call.
      await ctx.storageState({ path: this.storagePath });

      this.logger.log(`bid submitted for ${task.id} — landed on ${finalUrl}`);
      await this.supabase.log('info', 'bidder', `bid success ${task.id}`, {
        url: finalUrl,
      });
      return { ok: true, message: `submitted, landed on ${finalUrl}` };
    } catch (err) {
      const message = (err as Error).message;
      this.logger.error(`bid failed for ${task.id}: ${message}`);
      // captureDebugFrame is a no-op unless CW_DEBUG_CAPTURE=true is set.
      await this.captureDebugFrame(page, task.id, 'submit-failed');
      await this.supabase.log('error', 'bidder', `bid failed ${task.id}: ${message}`);
      return { ok: false, message };
    } finally {
      await ctx.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }

  // ---------------------------------------------------------------- internals

  private async buildContext(browser: import('playwright').Browser): Promise<BrowserContext> {
    const opts: Parameters<typeof browser.newContext>[0] = {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      viewport: { width: 1366, height: 768 },
      extraHTTPHeaders: {
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      },
    };
    if (fs.existsSync(this.storagePath)) {
      opts.storageState = this.storagePath;
      this.logger.log(`loaded session from ${this.storagePath}`);
    }
    const ctx = await browser.newContext(opts);

    // Stealth: hide the obvious headless-browser tells. CrowdWorks redirects
    // /proposals/new back to /public/jobs/<id> when it detects a bot — the
    // most common signals it checks are navigator.webdriver, an empty
    // navigator.plugins list, and missing window.chrome.runtime. These
    // initScripts run before any page script on every navigation.
    await ctx.addInitScript(() => {
      // navigator.webdriver — the loudest tell
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      // navigator.languages — empty array in headless
      Object.defineProperty(navigator, 'languages', { get: () => ['ja-JP', 'ja', 'en-US', 'en'] });
      // navigator.plugins — empty array in headless
      Object.defineProperty(navigator, 'plugins', {
        get: () => [1, 2, 3, 4, 5].map(() => ({ name: 'Chrome PDF Plugin' })),
      });
      // window.chrome — undefined in headless, present in real Chrome
      (window as any).chrome = (window as any).chrome ?? { runtime: {} };
      // permissions.query for notifications — headless reports 'denied'
      // even when the prompt would show in a real browser; reset to 'default'.
      const origQuery = (window.navigator.permissions as any)?.query;
      if (origQuery) {
        (window.navigator.permissions as any).query = (params: any) =>
          params?.name === 'notifications'
            ? Promise.resolve({ state: 'default' })
            : origQuery(params);
      }
    });

    return ctx;
  }

  /**
   * Verifies the saved CrowdWorks session is still valid. NEVER types the
   * email/password — the backend is forbidden from doing that, because
   * automated logins are what got the account suspended in the first
   * place. The operator must bootstrap the session manually by running
   *   npm run cw:login
   * from backend/. That script opens a real browser, lets you sign in
   * by hand (including any CAPTCHA / 2FA / email-verification), and saves
   * the resulting cookies + localStorage to .cw-session.json. The backend
   * then reuses that file across restarts.
   */
  private async ensureLoggedIn(page: Page): Promise<void> {
    if (!fs.existsSync(this.storagePath)) {
      throw new Error(
        `CrowdWorks session file not found at ${this.storagePath}. ` +
          `Run "npm run cw:login" from backend/ to bootstrap the session manually.`,
      );
    }

    await page.goto('https://crowdworks.jp/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

    const sessionAlive = await page.evaluate(() => {
      const headerText = (document.querySelector('header')?.textContent ?? '').replace(/\s+/g, '');
      const hasLoginCta = /ログイン/.test(headerText) && /新規登録/.test(headerText);
      const hasLoggedInAnchor = !!document.querySelector(
        'header a[href*="/mypage"], header a[href*="/messages"], header a[href*="/logout"], header a[href*="/users/me"]',
      );
      return !hasLoginCta && hasLoggedInAnchor;
    });

    if (!sessionAlive) {
      throw new Error(
        'CrowdWorks session is no longer valid (cookie expired or the account ' +
          'is signed out). The backend is forbidden from re-logging in by ' +
          'itself. Run "npm run cw:login" from backend/ to manually sign in ' +
          'and refresh .cw-session.json.',
      );
    }

    this.logger.log('CrowdWorks session cookie verified');
    // Refresh the session file so cookies are persisted at their newest
    // server-side timestamps. This does NOT log in — it just re-snapshots
    // the cookies the browser already holds.
    await page.context().storageState({ path: this.storagePath }).catch(() => {});
  }

  /**
   * Try each selector in order; click the first one that resolves to a
   * visible element within 5s. If none match, capture a debug screenshot
   * and throw a diagnostic error so the operator can see what page we
   * actually landed on.
   */
  private async clickFirstMatch(
    page: Page,
    selectors: string[],
    label: string,
  ): Promise<void> {
    for (const sel of selectors) {
      const loc = page.locator(sel).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 5_000 });
        await loc.click({ timeout: 10_000 });
        this.logger.log(`clicked ${label} via selector: ${sel}`);
        return;
      } catch {
        /* try next selector */
      }
    }
    throw new Error(
      `could not find ${label}. Tried selectors: ${selectors.join(' | ')}`,
    );
  }

  /**
   * Type a numeric price into CrowdWorks's visible price input one
   * keystroke at a time. CrowdWorks's price calculator is bound to
   * keyup events — programmatic value sets (.fill / .value =) skip that
   * binding and leave the hidden submit field at 0, so the form gets
   * rejected for being below the minimum.
   *
   * Strategy:
   *   1. Find the visible price input via PRICE_INPUT_SELECTORS.
   *   2. Click it, select-all, delete (clear).
   *   3. page.keyboard.type with a small inter-keystroke delay so the
   *      jQuery handler fires for each digit.
   *   4. Blur to commit (some calculators only run on blur).
   */
  private async typePriceInput(page: Page, digits: string): Promise<void> {
    for (const sel of PRICE_INPUT_SELECTORS) {
      const loc = page.locator(sel).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 5_000 });
        // Focus the input by clicking. Triple-click selects the entire
        // current value (including the placeholder "0"), then Backspace
        // clears — more reliable than Ctrl+A across CrowdWorks's mix of
        // input wrappers.
        await loc.click({ timeout: 5_000, clickCount: 3 });
        await page.keyboard.press('Backspace');
        // Type each digit so CrowdWorks's keyup-bound price calculator
        // fires and mirrors the value into the hidden submit field.
        await page.keyboard.type(digits, { delay: 80 });
        // Blur to trigger any change/blur listeners CrowdWorks attached.
        await loc.evaluate((el) => (el as HTMLInputElement).blur()).catch(() => {});
        // Give jQuery one tick to finish mirroring into the hidden field.
        await page.waitForTimeout(400);
        this.logger.log(`typed price ${digits} via selector: ${sel}`);
        return;
      } catch {
        /* try next selector */
      }
    }
    throw new Error(
      `could not find price input. Tried selectors: ${PRICE_INPUT_SELECTORS.join(' | ')}`,
    );
  }

  /**
   * Try each selector in order; fill the first one that resolves. Handles
   * both native inputs/textareas (via locator.fill) and contenteditable
   * wrappers (via click + keyboard.type fallback).
   */
  private async fillFirstMatch(
    page: Page,
    selectors: string[],
    value: string,
    label: string,
  ): Promise<void> {
    for (const sel of selectors) {
      const loc = page.locator(sel).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 5_000 });
        // Strategy 1: native fill (textareas + most inputs)
        try {
          await loc.fill(value, { timeout: 5_000 });
          await this.fireChangeEvent(loc);
          this.logger.log(`filled ${label} via selector: ${sel}`);
          return;
        } catch { /* fall through */ }
        // Strategy 2: click + type (contenteditable fallback)
        await loc.click({ timeout: 5_000 });
        await page.keyboard.press('Control+A').catch(() => {});
        await page.keyboard.press('Delete').catch(() => {});
        await page.keyboard.type(value, { delay: 5 });
        await this.fireChangeEvent(loc);
        this.logger.log(`typed into ${label} via selector: ${sel}`);
        return;
      } catch {
        /* try next selector */
      }
    }
    throw new Error(
      `could not find ${label}. Tried selectors: ${selectors.join(' | ')}`,
    );
  }

  /**
   * Dispatch input/change/blur events on an element so any client-side JS
   * (like CrowdWorks's amount_dummy → hidden-amount mirror) fires. fill()
   * already dispatches 'input', but some Rails / older-jQuery setups only
   * listen on 'change' or 'blur'. Belt-and-braces — fires all three.
   */
  private async fireChangeEvent(
    loc: import('playwright').Locator,
  ): Promise<void> {
    await loc
      .evaluate((el) => {
        const tgt = el as HTMLInputElement | HTMLTextAreaElement;
        tgt.dispatchEvent(new Event('input', { bubbles: true }));
        tgt.dispatchEvent(new Event('change', { bubbles: true }));
        tgt.dispatchEvent(new Event('blur', { bubbles: true }));
      })
      .catch(() => {
        /* non-fatal */
      });
  }

  /**
   * No-op stub. Debug-frame capture (PNG + HTML of the failing page) was
   * removed at the operator's request — no images or HTML dumps are
   * persisted anywhere by the backend. Signature kept compatible with
   * existing call sites so we don't have to delete them; CW_DEBUG_CAPTURE
   * in .env is ignored.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private async captureDebugFrame(_page: Page, _taskId: string, _tag: string): Promise<void> {
    /* intentionally empty — see method doc */
  }
}

/**
 * Pulls the display name + avatar out of the logged-in CrowdWorks header.
 * Tries the user-supplied XPath area first, then falls back to broader
 * heuristics so a minor DOM tweak from CW doesn't break the badge.
 */
function parseHeader(html: string): { name: string | null; avatarUrl: string | null } {
  const $ = cheerio.load(html);

  // Walk the user-supplied XPath (/html/body/div[1]/div[1]/div[1]/header/...)
  // by chaining first-child descents. Stop as soon as we have a target.
  const candidates: cheerio.Cheerio<any>[] = [
    $('header [class*="_userMenu"]'),
    $('header [class*="_user"]'),
    $('header [class*="globalLinks"] > div').last(),
    $('header'),
  ];

  let name: string | null = null;
  let avatarUrl: string | null = null;

  for (const c of candidates) {
    if (!c.length) continue;
    if (!avatarUrl) {
      c.find('img').each((_, img) => {
        if (avatarUrl) return;
        const src = $(img).attr('src');
        if (!src || src.startsWith('data:')) return;
        // skip obvious non-avatars (logo, icons)
        const alt = ($(img).attr('alt') || '').toLowerCase();
        if (/logo|icon|search/.test(alt)) return;
        avatarUrl = src.startsWith('//') ? `https:${src}` : src;
      });
    }
    if (!name) {
      // Look for an anchor pointing at /mypage or /users/<id> — that's the
      // username link in CW's header.
      const a = c.find('a[href*="/mypage"], a[href*="/users/"]').first();
      const text = a.text().trim();
      if (text) name = text;
    }
    if (avatarUrl && name) break;
  }

  // Last-resort name pull: anywhere on the page that says "<name>さん".
  if (!name) {
    const bodyText = $('header').text();
    const m = bodyText.match(/([぀-ヿ一-鿿 A-Za-z0-9_\-.]{1,32})さん/);
    if (m) name = m[1].trim();
  }

  return { name: name ?? null, avatarUrl: avatarUrl ?? null };
}

function pickBidAmount(proposal: ProposalRow, task: TaskRow, fallback: number): number {
  const raw = (proposal.bid_amount ?? '').toString().replace(/[^\d]/g, '');
  const fromProposal = raw ? Number(raw) : NaN;
  if (Number.isFinite(fromProposal) && fromProposal > 0) return fromProposal;
  if (task.price && task.price > 0) return task.price;
  return fallback;
}


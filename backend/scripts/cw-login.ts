/**
 * One-shot interactive login bootstrap for CrowdWorks.
 *
 * The backend NEVER logs in on its own — every automated login is what
 * triggered the account-suspension. Instead, run this script ONCE on the
 * operator's machine. It opens a visible Chromium window, navigates to
 * CrowdWorks, and waits for you to sign in manually.
 *
 * Detection strategy (in priority order):
 *   1. AUTO: the auth cookie set by CrowdWorks after a successful login
 *      appears in the context (cookie name is matched permissively —
 *      anything that looks like a session/auth cookie counts).
 *   2. MANUAL: at any time you can press Enter in the terminal to save
 *      the current state immediately. Useful if the auto-detect doesn't
 *      fire on a layout we haven't seen before.
 *
 * The script never tries to "interpret" the page or URL — those checks
 * proved brittle on CrowdWorks' Vue-rendered dashboard. The cookie test
 * is what actually matters for the backend's later session reuse.
 *
 * Usage (from backend/):
 *   npm run cw:login
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as readline from 'node:readline';
import 'dotenv/config';
import { chromium } from 'playwright';

const STORAGE_PATH = path.resolve(
  process.cwd(),
  process.env.CROWDWORKS_STORAGE_STATE ?? './.cw-session.json',
);

/**
 * CrowdWorks's logged-in cookie name has shifted between deploys. Match
 * permissively — any cookie on a crowdworks.jp domain whose name suggests
 * "session" or "auth" and whose value is at least 16 chars is treated as
 * a real login token.
 */
const AUTH_COOKIE_NAME_PATTERN = /(_cw_session|_session|auth|token|remember|user_credentials)/i;
const AUTH_COOKIE_MIN_VALUE_LENGTH = 16;

async function main(): Promise<void> {
  console.log('===========================================================');
  console.log('CrowdWorks session bootstrap');
  console.log('===========================================================');
  console.log(`Target file: ${STORAGE_PATH}`);
  if (fs.existsSync(STORAGE_PATH)) {
    const size = fs.statSync(STORAGE_PATH).size;
    console.log(`NOTE: existing file is ${size} bytes — will be OVERWRITTEN.`);
  }
  console.log('');
  console.log('A Chromium window will open. Log in manually:');
  console.log('  1. Enter your email and password');
  console.log('  2. Clear any CAPTCHA / 2FA / email-verification prompts');
  console.log('  3. Wait until you reach a logged-in CrowdWorks page');
  console.log('');
  console.log('AUTO-SAVE: as soon as a CrowdWorks auth cookie appears, the');
  console.log('  script saves and exits automatically.');
  console.log('MANUAL SAVE: press Enter in THIS terminal at any time to save');
  console.log('  the current state immediately. Type "q" + Enter to abort.');
  console.log('===========================================================');
  console.log('');

  const browser = await chromium.launch({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 1366, height: 768 },
    extraHTTPHeaders: { 'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8' },
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['ja-JP', 'ja', 'en-US', 'en'] });
    Object.defineProperty(navigator, 'plugins', {
      get: () => [1, 2, 3, 4, 5].map(() => ({ name: 'Chrome PDF Plugin' })),
    });
    (window as any).chrome = (window as any).chrome ?? { runtime: {} };
  });

  const page = await context.newPage();
  await page.goto('https://crowdworks.jp/login', { waitUntil: 'domcontentloaded' });

  // ---- Manual trigger via stdin (Enter = save, q = abort) ----
  let manualSaveRequested = false;
  let aborted = false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', (input) => {
    const trimmed = input.trim().toLowerCase();
    if (trimmed === 'q' || trimmed === 'quit' || trimmed === 'exit') {
      console.log('Abort requested — closing browser without saving.');
      aborted = true;
    } else {
      console.log('Manual save requested.');
      manualSaveRequested = true;
    }
  });

  console.log('Waiting for login. Press Enter when you are logged in to save manually.');
  console.log('');

  // ---- Polling loop ----
  const deadline = Date.now() + 15 * 60 * 1000; // 15 min
  let saved = false;
  let lastReportedUrl = '';
  let lastReportedCookieCount = -1;

  while (Date.now() < deadline && !saved && !aborted) {
    await new Promise((r) => setTimeout(r, 1500));

    let url = '';
    try {
      url = page.url();
    } catch {
      console.error('Browser was closed before login completed. Aborting.');
      process.exit(1);
    }

    // Inspect cookies for crowdworks.jp.
    const cookies = await context.cookies('https://crowdworks.jp').catch(() => []);
    const cwCookies = cookies.filter((c) => /crowdworks\.jp$/.test(c.domain));
    const authCookies = cwCookies.filter(
      (c) =>
        AUTH_COOKIE_NAME_PATTERN.test(c.name) &&
        (c.value?.length ?? 0) >= AUTH_COOKIE_MIN_VALUE_LENGTH,
    );

    // Progress feedback: only print when state changes, so the terminal
    // doesn't get spammed every 1.5s. The operator wants to SEE that
    // the script is alive without being drowned in noise.
    if (url !== lastReportedUrl || cwCookies.length !== lastReportedCookieCount) {
      const authPart = authCookies.length
        ? ` [auth-cookies: ${authCookies.map((c) => c.name).join(', ')}]`
        : '';
      console.log(
        `… URL: ${url || '(blank)'}  cookies: ${cwCookies.length}${authPart}`,
      );
      lastReportedUrl = url;
      lastReportedCookieCount = cwCookies.length;
    }

    const onLoginPage = /\/(login|sign_in)/.test(url);

    if ((authCookies.length > 0 && !onLoginPage) || manualSaveRequested) {
      const trigger = manualSaveRequested ? 'manual save' : 'auth cookie detected';
      console.log(`Saving session (${trigger}) at ${url}…`);
      await context.storageState({ path: STORAGE_PATH });

      const size = fs.statSync(STORAGE_PATH).size;
      if (size < 200) {
        console.error(
          `Session file written but it's only ${size} bytes — probably empty. ` +
            `Refusing to declare success. Stay on the logged-in page and try again, ` +
            `or press Ctrl+C and re-run.`,
        );
        manualSaveRequested = false;
        continue;
      }

      const finalCookies = await context.cookies('https://crowdworks.jp').catch(() => []);
      const finalAuth = finalCookies.filter(
        (c) =>
          AUTH_COOKIE_NAME_PATTERN.test(c.name) &&
          (c.value?.length ?? 0) >= AUTH_COOKIE_MIN_VALUE_LENGTH,
      );
      if (finalAuth.length === 0) {
        console.warn(
          `Session file written (${size} bytes) but no auth-shaped cookie was ` +
            `seen. The backend may still treat this session as anonymous. ` +
            `If that happens, sign in again and press Enter to re-save.`,
        );
      } else {
        console.log(
          `Session written: ${size} bytes, auth cookies: ` +
            finalAuth.map((c) => c.name).join(', '),
        );
      }
      saved = true;
    }
  }

  rl.close();
  await browser.close().catch(() => {});

  if (aborted) {
    process.exit(1);
  }
  if (!saved) {
    console.error('Login did not complete within 15 minutes. Aborting.');
    process.exit(1);
  }

  console.log('');
  console.log('Done. Restart the backend (or click the refresh icon in the');
  console.log('dashboard header) — bids will use this session from now on.');
  process.exit(0);
}

main().catch((err) => {
  console.error('cw-login failed:', err);
  process.exit(1);
});

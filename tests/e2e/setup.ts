/**
 * Puppeteer E2E 테스트 설정
 * Chrome Extension 로딩 및 테스트 환경 구성
 */

import puppeteer, { Browser, Page } from 'puppeteer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const downloadProfiles = new WeakMap<Browser, string>();

/**
 * Whether the test Chrome runs without a window
 *
 * A visible Chrome takes the keyboard focus every time a test file starts,
 * which interrupts whoever is working on the machine. Chrome's current
 * headless mode loads extensions, so no window is the default; set
 * E2E_HEADFUL=1 to watch a run.
 */
export const HEADLESS = !process.env.E2E_HEADFUL;

/**
 * Wait until the page at `url` is drawing frames
 *
 * Scroll events are delivered with frames, and the fixtures mount their turns
 * on scroll. Measured 2026-11-30 in a headless run of the whole export-flow
 * file: right after a navigation one page drew 0 frames and delivered 0
 * scroll events in 300 ms (24 and 1 when the same test ran alone), so the
 * export walked a page that never answered. A page a person is looking at
 * always draws.
 */
export async function waitForFrames(browser: Browser, url: string): Promise<void> {
  const page = (await browser.pages()).find(candidate => candidate.url() === url);
  await page?.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

/**
 * Stand-in for the "SafeContentFrame" shim Gemini's visual frames load
 *
 * Read from the real page on 2026-11-30
 * (`https://<hash>-h<n>.scf.usercontent.goog/gemini-code-immersive/shim.html`):
 * it accepts one message from the origin named in its `?origin=` parameter,
 * `{ body, mimeType, salt, ... }` with a MessagePort, and, when
 * `unsafeDocumentWrite` is not set (Gemini does not set it), answers
 * `{ type: 'msg', message: 'Reloading iframe' }` on the port and navigates
 * itself to a blob: URL of the body. A message it cannot use gets
 * `{ type: 'error', message }` on its port. The real page also checks that
 * its host name is the hash of product, salt and origin; this one does not.
 */
export const SAFE_CONTENT_FRAME_SHIM = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>SafeContentFrame</title></head><body><script>
  const trusted = new URL(location.href).searchParams.get('origin');
  window.addEventListener('message', (event) => {
    const port = event.ports[0];
    try {
      if (event.origin !== trusted) throw new Error('untrusted origin');
      const { body, mimeType } = event.data;
      if (typeof body !== 'string') throw new Error('Argument body is required and must be either a string or ArrayBuffer.');
      const url = URL.createObjectURL(new Blob([body], { type: mimeType }));
      if (port) port.postMessage({ type: 'msg', message: 'Reloading iframe' });
      location.replace(url);
    } catch (error) { if (port) port.postMessage({ type: 'error', message: error.message }); }
  });
</script></body></html>`;

/**
 * Chrome Extension이 로드된 브라우저 인스턴스 생성
 */
export async function setupBrowser(downloadPath?: string): Promise<Browser> {
  // CDP's download override bypasses extension filename suggestions. Use a
  // fresh profile preference when testing actual chrome.downloads paths.
  const profile = downloadPath ? fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-profile-')) : undefined;
  if (profile) {
    fs.mkdirSync(path.join(profile, 'Default'));
    fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: {
      default_directory: downloadPath, prompt_for_download: false,
    } }));
  }
  // Extension 디렉토리 경로 (프로젝트 루트)
  const extensionPath = path.resolve(__dirname, '../../');

  const browser = await puppeteer.launch({
    headless: HEADLESS,
    ...(profile ? { userDataDir: profile } : {}),
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--no-sandbox',
      '--disable-setuid-sandbox',
    ],
  });

  if (profile) downloadProfiles.set(browser, profile);
  return browser;
}

/**
 * 새 페이지 생성 및 초기화
 */
export async function createPage(browser: Browser): Promise<Page> {
  const pages = await browser.pages();
  const page = pages.length > 0 ? pages[0] : await browser.newPage();

  // 타임아웃 설정
  page.setDefaultTimeout(5000);

  return page;
}

/**
 * 테스트용 더미 HTML 페이지 생성
 * ChatGPT/Claude/Gemini의 간단한 DOM 구조 모방
 */
export function getDummyHtml(platform: 'chatgpt' | 'claude' | 'gemini'): string {
  const platformUrls = {
    chatgpt: 'https://chatgpt.com/c/test-123',
    claude: 'https://claude.ai/chat/test-456',
    gemini: 'https://gemini.google.com/app/test-789',
  };

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <title>${platform.toUpperCase()} Test Page</title>
      </head>
      <body>
        <h1>${platform.toUpperCase()} Dummy Page</h1>
        <div id="messages">
          <div data-message-author-role="user">
            <div class="markdown">Hello, this is a test message.</div>
          </div>
          <div data-message-author-role="assistant">
            <div class="markdown">This is a test response.</div>
          </div>
        </div>
      </body>
    </html>
  `;
}

/**
 * 브라우저 정리
 */
export async function closeBrowser(browser: Browser): Promise<void> {
  if (browser) {
    await browser.close();
    const profile = downloadProfiles.get(browser);
    if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Replay a captured real page through the built extension
 *
 * A sample comes from scripts/capture-page.ts. The page is rebuilt from its
 * <main>, ancestors and stylesheet text and served at its real URL in a Chrome
 * that has the extension loaded and no network. The export is requested the
 * way tests/e2e/export-flow.test.ts does: through the service worker, which
 * injects dist/content.js and sends EXPORT_CONVERSATION.
 *
 * What a replay cannot do, because the site's scripts are not there:
 * - open Grok's source dialog: a click handler puts the captured dialog in
 *   and takes it out, following what was measured on the live page
 *   (aria-expanded flips, aria-controls names the dialog only while open)
 * - hold React fibers: Claude's captured message objects are attached at the
 *   depth and under the prop the live page had them
 * - answer any request: everything except the page itself, and for Claude
 *   the captured conversation API response, gets a 404. ChatGPT's citation
 *   badges therefore stay unresolved, with a warning each.
 * - draw a Gemini visual: when the messages Gemini sent to the visual's frame
 *   were captured too (samples/README.md), the frame's address answers with
 *   the content-frame shim and those messages are posted to it in the order
 *   and at the moments measured, so the visual is drawn by its own scripts
 */

import puppeteer, { type Browser, type HTTPRequest } from 'puppeteer';
import path from 'path';
import { fileURLToPath } from 'url';
import { HEADLESS, SAFE_CONTENT_FRAME_SHIM, waitForFrames } from './setup';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION = path.resolve(__dirname, '../../');

export interface CapturedSample {
  platform: 'chatgpt' | 'claude' | 'gemini' | 'grok';
  url: string;
  title: string;
  htmlAttrs: Record<string, string>;
  bodyAttrs: Record<string, string>;
  ancestors: Array<{ tag: string; attrs: Record<string, string> }>;
  mainHtml: string;
  innerText: string;
  css: string;
  viewport: [number, number];
  extras: Record<string, any>;
}

/** What Gemini posted to one visual's frame, as captured from the live page */
export interface CapturedGeminiVisual {
  frame: { src: string };
  toFrame: Array<{ data: Record<string, unknown>; ports: number }>;
}

export interface ReplayOptions {
  geminiVisual?: CapturedGeminiVisual;
  /** The real shim page's text. Without it a stand-in that follows its blob path is served. */
  geminiShim?: string;
}

export interface ReplayResult {
  success: boolean;
  data?: string;
  error?: string;
  warnings: string[];
  /** Clicks the Grok source buttons received, and dialogs left open afterwards */
  dialogClicks: number;
  openDialogs: number;
}

const escapeAttribute = (value: string) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const attributeText = (map: Record<string, string>) =>
  Object.entries(map || {}).map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('');

export function buildReplayHtml(sample: CapturedSample): string {
  const open = sample.ancestors.map(node => `<${node.tag}${attributeText(node.attrs)}>`).join('');
  const close = sample.ancestors.slice().reverse().map(node => `</${node.tag}>`).join('');
  const title = sample.title.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!doctype html><html${attributeText(sample.htmlAttrs)}><head><meta charset="utf-8"><title>${title}</title>`
    + `<style>${sample.css.replace(/<\/style/gi, '<\\/style')}</style></head>`
    + `<body${attributeText(sample.bodyAttrs)}>${open}${sample.mainHtml}${close}</body></html>`;
}

/** Serialized into the replayed page; keep it self-contained */
function standInForSiteScripts(platform: string, extras: Record<string, any>): void {
  document.querySelectorAll<HTMLElement>('[data-captured-style]').forEach((element) => {
    element.style.cssText += ';' + element.getAttribute('data-captured-style');
  });
  const state = window as unknown as { __dialogClicks: number };
  state.__dialogClicks = 0;
  if (platform === 'grok') {
    document.querySelectorAll<HTMLElement>('button[data-testid="conversation-response-sources"]').forEach((trigger) => {
      const response = trigger.closest('[id^="response-"]');
      const captured = (extras.dialogs || []).find((dialog: any) => dialog.response === (response && response.id));
      trigger.addEventListener('click', () => {
        state.__dialogClicks++;
        if (trigger.getAttribute('aria-expanded') === 'true') {
          const openDialog = document.getElementById(trigger.getAttribute('aria-controls') || '');
          if (openDialog) openDialog.remove();
          trigger.setAttribute('aria-expanded', 'false');
          trigger.removeAttribute('aria-controls');
          return;
        }
        trigger.setAttribute('aria-expanded', 'true');
        setTimeout(() => {
          if (!captured || !captured.html) return;
          const holder = document.createElement('div');
          holder.innerHTML = captured.html;
          const dialog = holder.firstElementChild as HTMLElement;
          document.body.append(dialog);
          trigger.setAttribute('aria-controls', dialog.id);
        }, 60);
      });
    });
  }
  if (platform === 'gemini' && extras.visual) {
    // Measured 2026-11-30: Gemini posts the visual's document with a port once
    // the shim has loaded, and the rest (data, state, theme) 108 ms later, at
    // the moment the drawn visual first reports its size.
    const frame = document.querySelector<HTMLIFrameElement>('mini-app iframe');
    const origin: string = extras.visual.origin;
    const revive = (value: any): any => {
      if (Array.isArray(value)) return value.map(revive);
      if (value && typeof value === 'object') {
        if (typeof value.__arrayBuffer === 'string') return Uint8Array.from(atob(value.__arrayBuffer), char => char.charCodeAt(0)).buffer;
        if (value.__undefined) return undefined;
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, revive(inner)]));
      }
      return value;
    };
    const [first, ...rest] = (extras.visual.messages as unknown[]).map(revive);
    // 0: the shim has not taken the document, 1: it has, 2: the rest is sent
    let stage = 0;
    const sendRest = () => {
      if (stage !== 1) return;
      stage = 2;
      rest.forEach(message => frame!.contentWindow!.postMessage(message, origin));
    };
    if (frame) {
      // The shim may or may not have loaded by now, and its load event may
      // already have fired. Offer the document until the shim says on the
      // port that it took it ({ type: 'msg' }); an offer made too early is
      // dropped. An earlier version reloaded the frame and posted on its load
      // event: in some runs the frame then never left the shim (the first
      // load's event arriving after the reload began would explain it).
      const offer = () => {
        if (stage !== 0) return;
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => {
          if (stage !== 0 || !event.data || event.data.type !== 'msg') return;
          stage = 1;
          clearInterval(offering);
        };
        frame.contentWindow!.postMessage(first, origin, [channel.port2]);
      };
      const offering = setInterval(offer, 200);
      offer();
      window.addEventListener('message', (event) => { if (event.origin === origin) sendRest(); });
      frame.addEventListener('load', () => { if (stage === 1) setTimeout(sendRest, 1000); });
    }
  }
  if (platform === 'claude') {
    const messages = new Map<string, unknown>((extras.pageCitations || []).map((message: any) => [message.uuid, {
      uuid: message.uuid,
      sender: 'assistant',
      content: message.blocks.map((block: any) => ({ type: 'text', text: block.text, citations: block.citations })),
    }]));
    Array.from(document.querySelectorAll('[data-is-streaming]')).forEach((element, index) => {
      const measured = (extras.fiberDepths || [])[index];
      if (!measured) return;
      let fiber: Record<string, unknown> = { memoizedProps: { [measured.prop]: messages.get(measured.uuid) }, return: null };
      for (let depth = 0; depth < measured.depth; depth++) fiber = { memoizedProps: { className: 'x' }, return: fiber };
      (element as unknown as Record<string, unknown>)['__reactFiber$replay'] = fiber;
    });
  }
}

export async function launchOfflineBrowser(): Promise<Browser> {
  return puppeteer.launch({
    headless: HEADLESS,
    protocolTimeout: 300000,
    args: [
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
      '--no-sandbox',
      '--disable-setuid-sandbox',
      // Nothing the page or the extension requests may reach a real site.
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
}

async function requestExport(browser: Browser, url: string): Promise<{ success: boolean; data?: string; error?: string; warnings?: string[] }> {
  const isWorker = (target: { type(): string; url(): string }) =>
    target.type() === 'service_worker' && target.url().startsWith('chrome-extension://');
  const target = browser.targets().find(isWorker) ?? await browser.waitForTarget(isWorker, { timeout: 15000 });
  const worker = await target.worker();
  if (!worker) throw new Error('Extension service worker was not available');
  return await worker.evaluate(async (expectedUrl: string) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find(candidate => candidate.url === expectedUrl);
    if (!tab?.id) throw new Error(`Could not find the active replay tab for ${expectedUrl}`);
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'PING_EXPORTER' });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/content.js'] });
    }
    return await chrome.tabs.sendMessage(tab.id, { type: 'EXPORT_CONVERSATION' });
  }, url) as { success: boolean; data?: string; error?: string; warnings?: string[] };
}

export async function replayThroughExtension(browser: Browser, sample: CapturedSample, options: ReplayOptions = {}): Promise<ReplayResult> {
  const page = await browser.newPage();
  const shimUrl = options.geminiVisual ? new URL(options.geminiVisual.frame.src) : null;
  try {
    await page.setViewport({ width: sample.viewport[0], height: sample.viewport[1] });
    await page.setRequestInterception(true);
    page.on('request', (request: HTTPRequest) => {
      // The visual's own document, which its frame navigates to
      if (request.url().startsWith('blob:')) {
        void request.continue();
        return;
      }
      const url = new URL(request.url());
      if (shimUrl && url.origin === shimUrl.origin && url.pathname === shimUrl.pathname) {
        void request.respond({ status: 200, contentType: 'text/html', body: options.geminiShim ?? SAFE_CONTENT_FRAME_SHIM });
        return;
      }
      if (request.isNavigationRequest() && request.frame() === page.mainFrame() && url.origin + url.pathname === sample.url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: buildReplayHtml(sample) });
        return;
      }
      if (sample.platform === 'claude' && url.origin === 'https://claude.ai') {
        if (url.pathname === '/api/organizations') {
          void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify([{ uuid: 'captured-org' }]) });
          return;
        }
        if (url.pathname === `/api/organizations/captured-org/chat_conversations/${sample.url.split('/').pop()}`) {
          void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(sample.extras.api) });
          return;
        }
      }
      void request.respond({ status: 404, contentType: 'text/plain', body: '' });
    });
    await page.goto(sample.url, { waitUntil: 'domcontentloaded' });
    const extras = sample.platform === 'claude'
      ? { pageCitations: sample.extras.pageCitations, fiberDepths: sample.extras.fiberDepths }
      : shimUrl
        ? { ...sample.extras, visual: { origin: shimUrl.origin, messages: options.geminiVisual!.toFrame.map(message => message.data) } }
        : sample.extras;
    await page.evaluate(standInForSiteScripts, sample.platform, extras);
    if (shimUrl) {
      // The visual is on screen once its frame has left the shim and drawn.
      const deadline = Date.now() + 10000;
      while (!page.frames().some(frame => frame.url().startsWith(`blob:${shimUrl.origin}/`)) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    await waitForFrames(browser, page.url());
    const response = await requestExport(browser, page.url());
    const state = await page.evaluate(() => ({
      dialogClicks: (window as unknown as { __dialogClicks: number }).__dialogClicks,
      openDialogs: document.querySelectorAll('[role="dialog"]').length,
    }));
    return { success: !!response?.success, data: response?.data, error: response?.error, warnings: response?.warnings ?? [], ...state };
  } finally {
    await page.close();
  }
}

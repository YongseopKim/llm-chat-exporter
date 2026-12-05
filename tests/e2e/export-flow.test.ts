/**
 * E2E 테스트: Extension 로딩 및 Export 플로우
 *
 * 창 없이(headless) 실행됩니다. 실행 과정을 보려면 E2E_HEADFUL=1 (setup.ts).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Browser, HTTPRequest, Page } from 'puppeteer';
import { setupBrowser, createPage, closeBrowser, waitForFrames, SAFE_CONTENT_FRAME_SHIM } from './setup';
import { executeVersionedContentScript } from '../../src/content-script-loader';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import capturedCodeBlocks from '../fixtures/chatgpt-current-code-blocks.json';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VIRTUALIZED_CHATGPT_URL = 'https://chatgpt.com/c/e2e-virtualized-regression';
const CURRENT_CHATGPT_DOM_URL = 'https://chatgpt.com/c/e2e-current-dom-regression';
const CLAUDE_CONVERSATION_ID = 'e2e00000-0000-4000-8000-000000000001';
const CLAUDE_URL = `https://claude.ai/chat/${CLAUDE_CONVERSATION_ID}`;
const CLAUDE_API_PATH =
  `/api/organizations/e2e-org/chat_conversations/${CLAUDE_CONVERSATION_ID}`;

type ExportResponse = { success: boolean; data?: string; error?: string };

/**
 * Real-browser fixture that mounts only two of fourteen turns at a time.
 * Turn 11 mirrors ChatGPT's rich pasted-message DOM (`.markdown` on a user
 * turn), which caused the production capture to emit an empty string.
 */
function getVirtualizedChatGptHtml(): string {
  return `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>ChatGPT - Virtualized Regression</title>
        <style>
          #chat { height: 500px; overflow-y: auto; position: relative; }
          #spacer { height: 7000px; position: relative; }
          #mounted { position: absolute; inset: 0; }
          section { position: absolute; width: 100%; height: 500px; }
        </style>
      </head>
      <body>
        <main>
          <div id="chat">
            <div id="spacer"><div id="mounted"></div></div>
          </div>
        </main>
        <script>
          const total = 14;
          const turnHeight = 500;
          const chat = document.getElementById('chat');
          const mounted = document.getElementById('mounted');

          function turnHtml(turn) {
            const role = turn % 2 === 1 ? 'user' : 'assistant';
            let content;
            if (role === 'assistant') {
              content = '<div class="markdown prose"><p>Assistant turn ' + turn + '</p></div>';
            } else if (turn === 11) {
              content = '<div class="markdown prose"><p>Rich pasted user turn 11</p><h2>Details</h2></div>';
            } else {
              content = '<div class="whitespace-pre-wrap">User turn ' + turn + '</div>';
            }
            return '<section style="top:' + ((turn - 1) * turnHeight) + 'px" ' +
              'data-turn="' + role + '" data-testid="conversation-turn-' + turn + '">' +
              '<h4 class="sr-only">Message</h4>' + content + '</section>';
          }

          function mount() {
            const first = Math.min(
              Math.max(Math.floor(chat.scrollTop / turnHeight) + 1, 1),
              total - 1
            );
            mounted.innerHTML = turnHtml(first) + turnHtml(first + 1);
          }

          chat.addEventListener('scroll', mount, { passive: true });
          chat.scrollTop = chat.scrollHeight - chat.clientHeight;
          mount();
          window.__virtualizedChatReady = true;
        </script>
      </body>
    </html>`;
}

/** Reduced from the currently observed ChatGPT message structure. */
function getCurrentChatGptHtml(): string {
  return `<!doctype html><html><head><title>Current DOM - ChatGPT</title></head><body>
    <main>
      <div data-turn-key="stable-a">
        <div data-content-search-unit-key="fallback-turn-0:0:user">
          <div data-user-message-bubble="true"><div class="whitespace-pre-wrap">First prompt</div></div>
        </div>
        <div data-content-search-unit-key="fallback-turn-0:2:assistant">
          <h4 class="sr-only" data-conversation-role="assistant">ChatGPT answer:</h4>
          <div data-markdown-text-style="assistant-message"><p>First answer</p></div>
        </div>
      </div>
      <div data-turn-key="stable-b">
        <div data-content-search-unit-key="fallback-turn-1:0:user">
          <div data-user-message-bubble="true"><div class="whitespace-pre-wrap">Second prompt</div></div>
        </div>
        <div data-content-search-unit-key="fallback-turn-1:2:assistant">
          <h4 class="sr-only" data-conversation-role="assistant">ChatGPT answer:</h4>
          <div data-markdown-text-style="assistant-message"><p>Second answer</p><pre><code>code</code></pre></div>
        </div>
      </div>
    </main>
    <script>window.__currentChatReady = true;</script>
  </body></html>`;
}

/** Real layout: ChatGPT's bottom is scrollTop=0; older turns have negative positions. */
function getReverseChatGptHtml(): string {
  return `<!doctype html><html><head><title>Reverse history - ChatGPT</title><style>
    #chat { height:500px; overflow-y:auto; display:flex; flex-direction:column-reverse; }
    #history { height:3000px; flex-shrink:0; position:relative; }
    section { position:absolute; height:500px; }
  </style></head><body><main><div id="chat" class="thread-scroll-container"><div id="history"></div></div></main>
  <script>
    const chat = document.getElementById('chat');
    const history = document.getElementById('history');
    const unavailable = new Set();
    function mount() {
      const first = Math.min(4, Math.max(0, Math.floor((2500 + chat.scrollTop) / 500)));
      history.innerHTML = [first, first+1].map(i => '<section style="top:'+i*500+'px" data-turn="assistant" data-turn-id="stable-'+i+'"><div class="markdown"><p>Answer '+i+' <a data-testid="chatgpt-citation" href="https://example.com/primary" aria-label="Example: Primary, https://example.com/primary, 추가 출처 1개">Example+1</a></p></div></section>').join('');
      history.querySelectorAll('a').forEach(a => {
        a.addEventListener('mouseover', () => {
          const key = a.closest('section').getAttribute('data-turn-id');
          if (!unavailable.has(key)) { unavailable.add(key); return; }
          if (document.querySelector('[role="tooltip"]')) return;
          const tip = document.createElement('div'); tip.setAttribute('role','tooltip');
          tip.innerHTML = '<span>1/2</span><button aria-label="다음 출처"></button><a href="https://example.com/primary">Primary</a>';
          tip.id = 'fixture-source-tooltip';
          tip.querySelector('button').onclick = () => { const next = tip.cloneNode(true); next.querySelector('span').textContent='2/2'; next.querySelector('a').href='https://example.com/secondary'; next.querySelector('a').textContent='Secondary'; tip.replaceWith(next); };
          document.body.append(tip);
        });
        a.addEventListener('mouseout', () => document.querySelector('[role="tooltip"]')?.remove());
      });
    }
    chat.addEventListener('scroll', mount); mount();
  </script></body></html>`;
}

/** Current Grok response IDs in an overlapping virtualized window. */
function getVirtualizedGrokHtml(): string {
  return `<!doctype html><html><head><title>Virtualized sources - Grok</title><style>
    #chat { height:500px; overflow-y:auto; position:relative; }
    #history { height:3000px; position:relative; }
    .row { position:absolute; height:500px; }
  </style></head><body><main><div id="chat"><div id="history"></div></div></main><script>
    const chat = document.getElementById('chat');
    const history = document.getElementById('history');
    function mount() {
      const first = Math.min(4, Math.floor(chat.scrollTop / 500));
      history.innerHTML = [first,first+1].map(i=>'<div class="row" style="top:'+i*500+'px" id="response-'+i+'"><div class="message-bubble" data-testid="'+(i%2?'assistant':'user')+'-message"><p>Repeated '+(i%2?'answer':'prompt')+'</p><table><tr><th>Source</th></tr><tr><td><a href="https://example.com/filing-'+i+'.pdf">Filing '+i+'</a></td></tr></table></div><button aria-label="'+(i%2?'Regenerate':'Edit')+'"></button></div>').join('');
    }
    chat.addEventListener('scroll', mount); chat.scrollTop=2500; mount();
  </script></body></html>`;
}

/** Bot transcript bodies measured on the user's /bot page, virtualized here. */
function getVirtualizedBotHtml(): string {
  return `<!doctype html><html><head><title>Bot - Grok</title><style>
    #chat { height:500px; overflow-y:auto; position:relative; }
    #history { height:3000px; position:relative; }
    .row { position:absolute; height:500px; }
  </style></head><body><main><div id="chat" data-testid="bot-transcript-scroller"><div id="history"></div></div></main><script>
    const chat = document.getElementById('chat');
    const history = document.getElementById('history');
    function mount() {
      const first = Math.min(4, Math.floor(chat.scrollTop / 500));
      history.innerHTML = [first,first+1].map(i=>'<div class="row" data-plane-row="row-'+i+'" style="top:'+i*500+'px"><div data-bot-entry-id="entry-'+i+'"><div><div '+(i%2?'data-bot-message-text="true"':'data-testid="user-message"')+'><p>Repeated '+(i%2?'answer':'prompt')+'</p><a href="https://example.com/filing-'+i+'.pdf">Filing '+i+'</a></div><button aria-label="메시지에 답장하기">Reply</button></div></div></div>').join('');
    }
    chat.addEventListener('scroll', mount); chat.scrollTop=1000; mount();
  </script></body></html>`;
}

/** A source drawer remounts the conversation while the exporter holds its old scroller. */
function getReplacedGrokHtml(): string {
  return getVirtualizedGrokHtml().replace('const chat =', 'let chat =').replace('const history =', 'let history =')
    .replace('chat.scrollTop=2500', 'chat.scrollTop=1000')
    .replace('    }\n    chat.addEventListener', `
      const message = history.querySelector('#response-3 .message-bubble');
      if (message) {
        const trigger = document.createElement('span'); trigger.setAttribute('role','button');trigger.setAttribute('aria-label','1 source');trigger.textContent='Sources';message.append(trigger);
        trigger.onclick=()=>{
          const drawer=document.createElement('aside');drawer.innerHTML='<button aria-label="Close">Close</button><h3><button aria-expanded="true" aria-controls="source-panel">Sources</button></h3><div id="source-panel"><a href="https://example.org/original">Original evidence</a></div>';document.body.append(drawer);
          drawer.querySelector('[aria-label="Close"]').onclick=()=>{
            drawer.remove();const top=chat.scrollTop;const replacement=chat.cloneNode(true);chat.replaceWith(replacement);chat=replacement;history=chat.querySelector('#history');chat.addEventListener('scroll',mount);chat.scrollTop=top;mount();
          };
        };
      }
    }
    chat.addEventListener`);
}

/**
 * A claude.ai page whose DOM holds no message bodies at all: the export must
 * come from the conversation API, which the content script requests with the
 * page's own session.
 */
function getClaudeHtml(): string {
  return `<!doctype html>
    <html>
      <head><meta charset="utf-8"><title>API Export - Claude</title></head>
      <body>
        <div role="article" aria-setsize="2" aria-posinset="1"></div>
        <div role="article" aria-setsize="2" aria-posinset="2"></div>
        <script>
          document.cookie = 'lastActiveOrg=e2e-org; path=/';
          window.__claudeReady = true;
        </script>
      </body>
    </html>`;
}

function getClaudeConversation(): unknown {
  const answer = 'Arc settles in one block.';
  return {
    uuid: CLAUDE_CONVERSATION_ID,
    name: 'API Export',
    project_uuid: null,
    current_leaf_message_uuid: 'a1',
    chat_messages: [
      {
        uuid: 'h0',
        parent_message_uuid: '00000000-0000-4000-8000-000000000000',
        sender: 'human',
        created_at: '2026-09-24T01:00:00Z',
        content: [{ type: 'text', text: 'How fast is Arc?' }],
        attachments: [],
        files: [],
      },
      {
        uuid: 'a1',
        parent_message_uuid: 'h0',
        sender: 'assistant',
        created_at: '2026-09-24T01:00:05Z',
        content: [
          { type: 'thinking', thinking: 'hidden reasoning' },
          { type: 'tool_use', name: 'web_search', input: { query: 'arc finality' } },
          { type: 'tool_result', name: 'web_search', content: [] },
          { type: 'tool_use', name: 'visualize:read_me', input: {} },
          {
            type: 'text',
            text: answer,
            citations: [
              {
                end_index: answer.length,
                url: 'https://primary.example/report',
                title: 'Primary report',
                sources: [
                  { url: 'https://primary.example/report', title: 'Primary report' },
                  { url: 'https://second.example/article', title: 'Second article' },
                ],
              },
            ],
          },
        ],
        attachments: [],
        files: [],
      },
    ],
  };
}

async function exportCurrentPage(
  browser: Browser,
  expectedUrl: string
): Promise<ExportResponse> {
  await waitForFrames(browser, expectedUrl);
  const serviceWorkerTarget =
    browser.targets().find(
      (target) =>
        target.type() === 'service_worker' &&
        target.url().startsWith('chrome-extension://')
    ) ??
    (await browser.waitForTarget(
      (target) =>
        target.type() === 'service_worker' &&
        target.url().startsWith('chrome-extension://'),
      { timeout: 10000 }
    ));
  const serviceWorker = await serviceWorkerTarget.worker();
  if (!serviceWorker) {
    throw new Error('Extension service worker was not available');
  }

  return await serviceWorker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find((candidate) => candidate.url === url);
    if (!tab?.id) {
      throw new Error(`Could not find active fixture tab for ${url}`);
    }

    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'PING_EXPORTER' });
    } catch {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['dist/content.js'],
      });
    }
    return await chrome.tabs.sendMessage(tab.id, {
      type: 'EXPORT_CONVERSATION',
    });
  }, expectedUrl) as ExportResponse;
}

describe('E2E: Export Flow', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    // Extension이 로드된 브라우저 시작
    browser = await setupBrowser();
    page = await createPage(browser);
  }, 30000); // 30초 타임아웃

  afterAll(async () => {
    await closeBrowser(browser);
  });

  it('should load the browser with extension', async () => {
    expect(browser).toBeDefined();
    expect(page).toBeDefined();
  });

  it('refuses a concurrent export without disturbing the complete virtualized conversation', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === VIRTUALIZED_CHATGPT_URL) {
        void request.respond({ status: 200, contentType: 'text/html', body: getVirtualizedChatGptHtml() });
      } else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(VIRTUALIZED_CHATGPT_URL);
      const results = await Promise.all([
        exportCurrentPage(browser, VIRTUALIZED_CHATGPT_URL),
        exportCurrentPage(browser, VIRTUALIZED_CHATGPT_URL),
      ]);
      expect(results.filter(result => result.success)).toHaveLength(1);
      expect(results.find(result => !result.success)).toMatchObject({ inProgress: true });
      const rows = results.find(result => result.success)!.data!.split('\n').map(row => JSON.parse(row));
      expect(rows[0].warnings).toBeUndefined();
      const messages = rows.filter(row => row.role);
      expect(messages).toHaveLength(14);
      for (let i = 0; i < 14; i++) expect(messages[i].content).toContain(`turn ${i + 1}`);
      expect((await exportCurrentPage(browser, VIRTUALIZED_CHATGPT_URL)).success).toBe(true);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('should navigate to a test page', async () => {
    // 간단한 테스트 페이지로 이동
    await page.goto('about:blank');
    const url = page.url();
    expect(url).toBe('about:blank');
  });

  it('should have manifest.json in extension directory', async () => {
    const fs = await import('fs/promises');
    const manifestPath = path.resolve(__dirname, '../../manifest.json');
    const manifestExists = await fs.access(manifestPath).then(() => true).catch(() => false);
    expect(manifestExists).toBe(true);
  });

  it('should verify extension files exist', async () => {
    const fs = await import('fs/promises');

    const files = [
      'manifest.json',
      'dist/background.js',
      'dist/content.js',
    ];

    for (const file of files) {
      const filePath = path.resolve(__dirname, '../../', file);
      const exists = await fs.access(filePath).then(() => true).catch(() => false);
      expect(exists).toBe(true);
    }
  });

  it('should export every virtualized ChatGPT turn through the loaded extension', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === VIRTUALIZED_CHATGPT_URL) {
        void request.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: getVirtualizedChatGptHtml(),
        });
        return;
      }
      void request.continue();
    };
    page.on('request', intercept);

    try {
      await page.goto(VIRTUALIZED_CHATGPT_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__virtualizedChatReady === true');

      const response = await exportCurrentPage(browser, VIRTUALIZED_CHATGPT_URL);

      expect(response.success, response.error).toBe(true);
      const records = response.data!
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const messages = records.slice(1);

      expect(messages).toHaveLength(14);
      expect(messages.map((message) => message.role)).toEqual(
        Array.from({ length: 14 }, (_, index) =>
          index % 2 === 0 ? 'user' : 'assistant'
        )
      );
      expect(messages[10].content).toContain('Rich pasted user turn 11');
      expect(messages.every((message) => message.content.length > 0)).toBe(true);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('exports only the active thread and opens its grouped source popup on pointer movement', async () => {
    const url = 'https://chatgpt.com/c/e2e-scoped-sources';
    const html = `<!doctype html><html><head><title>Scoped sources</title><style>
      .thread-scroll-container {height:400px;overflow-y:auto}
    </style></head><body>
      <aside style="display:none"><div class="thread-scroll-container"><section data-turn="assistant" data-turn-id="other"><div class="markdown">Other conversation <a data-testid="chatgpt-citation" href="https://example.com/other" aria-label="Other, https://example.com/other, 1 more source">Other+1</a></div><div style="height:10000px"></div></section></div></aside>
      <main><div class="thread-scroll-container"><section data-turn="assistant" data-turn-id="current"><div class="markdown">Current answer <a data-testid="chatgpt-citation" href="https://example.com/primary" aria-label="Example: Primary, https://example.com/primary, 1 more source">Example+1</a></div></section><div style="height:1000px"></div></div></main>
      <script>
        window.hiddenSourceOpenings = 0;
        document.querySelector('aside a').addEventListener('mouseover', () => window.hiddenSourceOpenings++);
        const citation = document.querySelector('main a');
        citation.addEventListener('pointermove', () => {
          if (document.getElementById('source-popup')) return;
          const tip = document.createElement('div');
          tip.id = 'source-popup'; tip.setAttribute('role', 'tooltip');
          tip.innerHTML = '<span>1/2</span><button aria-label="Next source"></button><a href="https://example.com/primary">Primary</a>';
          tip.querySelector('button').onclick = () => {
            tip.querySelector('span').textContent = '2/2';
            tip.querySelector('a').href = 'https://example.com/secondary';
            tip.querySelector('a').textContent = 'Secondary';
          };
          document.body.append(tip);
        });
        citation.addEventListener('mouseout', () => document.getElementById('source-popup')?.remove());
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === url) {
        void request.respond({status:200,contentType:'text/html; charset=utf-8',body:html});
      } else void request.continue();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, {waitUntil:'domcontentloaded'});
      const started = Date.now();
      const response = await exportCurrentPage(browser, url);
      console.log(`Scoped source export elapsed: ${Date.now() - started}ms`);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records.slice(1)).toHaveLength(1);
      expect(records[1].content).toContain('[Primary](https://example.com/primary)');
      expect(records[1].content).toContain('[Secondary](https://example.com/secondary)');
      expect(records[0].warnings).toBeUndefined();
      expect(await page.evaluate(() => (window as any).hiddenSourceOpenings)).toBe(0);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('shares one source API read across mounted ChatGPT answers without mixing their URLs', async () => {
    const url = 'https://chatgpt.com/c/e2e-batched-sources';
    const ids = ['answer-a', 'answer-b'];
    const entry = (id: string) => ({ message: { metadata: { model_dil_v2: { appData: { opGenui: { componentResults: {
      sources: { state: { items: [{ title: 'Original evidence', url: `https://example.org/${id}` }] } },
    } } } } } } });
    const fixture = `<!doctype html><html><body><main>${ids.map(id => `<div data-turn-key="${id}"><div data-content-search-unit-key="fallback-turn-0:2:assistant"><div data-markdown-text-style="assistant-message"><div data-dil-message-id="${id}"><p>${id}</p><button data-d-component="popover-trigger" aria-expanded="false">Sources</button></div></div></div></div>`).join('')}</main><script>
      document.querySelectorAll('[data-d-component="popover-trigger"]').forEach(button=>{button.onclick=()=>{const id=button.closest('[data-dil-message-id]').dataset.dilMessageId+'-popup';const old=document.getElementById(id);if(old){old.remove();button.setAttribute('aria-expanded','false');return;}button.setAttribute('aria-expanded','true');button.setAttribute('aria-controls',id);const popup=document.createElement('div');popup.id=id;popup.innerHTML='<button data-d-component="pressable"><span data-d-weight="medium">Original evidence</span></button>';document.body.append(popup);};});
    </script></body></html>`;
    let sessions = 0, conversations = 0;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const path = new URL(request.url()).pathname;
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html', body: fixture });
      else if (path === '/api/auth/session') { sessions++; void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ accessToken: 'fixture-token' }) }); }
      else if (path === '/backend-api/conversation/e2e-batched-sources') { conversations++; void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ mapping: Object.fromEntries(ids.map(id => [id, entry(id)])) }) }); }
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      expect(sessions).toBe(1); expect(conversations).toBe(1);
      for (const [index, id] of ids.entries()) {
        expect(records.filter(row => row.role)[index].content).toContain(`https://example.org/${id}`);
        expect(records.find(row => row.title === `chatgpt-answer-${id}.html`).content).toContain(`https://example.org/${id}`);
      }
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  it('exports indistinguishable Wiley DOI variants in both Markdown and HTML', async () => {
    const url = 'https://chatgpt.com/c/e2e-wiley-variants';
    const title = 'The emergence of double entry bookkeeping - Sangster - 2025 - The Economic History Review';
    const urls = ['https://onlinelibrary.wiley.com/doi/10.1111/ehr.13358?utm_source=chatgpt.com',
      'https://onlinelibrary.wiley.com/doi/full/10.1111/ehr.13358?utm_source=chatgpt.com'];
    const fixture = `<!doctype html><html><body><main><div data-turn-key="wiley"><div data-content-search-unit-key="t:2:assistant"><div class="markdown"><div data-dil-message-id="wiley-answer"><p>First claim <span data-d-component="popover-trigger" aria-expanded="false">Wiley</span></p><p>Second claim <span data-d-component="popover-trigger" aria-expanded="false">Wiley</span></p></div></div></div></div></main><script>
      document.querySelectorAll('[data-d-component="popover-trigger"]').forEach((trigger,i)=>{trigger.onclick=()=>{const id='source-'+i;const old=document.getElementById(id);if(old){old.remove();trigger.setAttribute('aria-expanded','false');return;}trigger.setAttribute('aria-expanded','true');trigger.setAttribute('aria-controls',id);const popup=document.createElement('div');popup.id=id;popup.innerHTML='<button data-d-component="pressable"><span data-d-weight="medium">${title}</span></button>';document.body.append(popup);};});
    </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const pathname = new URL(request.url()).pathname;
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html', body: fixture });
      else if (pathname === '/api/auth/session') void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ accessToken: 'fixture-token' }) });
      else if (pathname === '/backend-api/conversation/e2e-wiley-variants') void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ mapping: { 'wiley-answer': { message: { metadata: { model_dil_v2: { appData: { opGenui: { componentResults: Object.fromEntries(urls.map((sourceUrl,i)=>[i,{state:{items:[{title,url:sourceUrl}]}}])) } } } } } } } }) });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      for (const sourceUrl of urls) {
        expect(records.find(r=>r.role==='assistant').content.split(sourceUrl)).toHaveLength(3);
        expect(records.find(r=>r._artifact).content).toContain(sourceUrl);
      }
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  it('embeds CDN images in Markdown and the HTML artifact and renders them offline', async () => {
    const url = 'https://chatgpt.com/c/e2e-embedded-images';
    const imageUrl = 'https://images.openai.com/static-rsc-4/e2e-image?purpose=inline';
    // A valid transparent PNG, verified by decoding it in the offline preview below.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'));
    const worker = (await target.worker())!;
    await worker.evaluate((imageUrl, png) => {
      const original = globalThis.fetch;
      (globalThis as any).__restoreImageFetch = () => { globalThis.fetch = original; };
      globalThis.fetch = (async (input: RequestInfo | URL, options?: RequestInit) => {
        if (String(input) !== imageUrl) return original(input, options);
        if (options?.credentials !== 'omit' || options?.redirect !== 'error') throw new Error('Unsafe image fetch');
        return new Response(Uint8Array.from(atob(png), c => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/png' } });
      }) as typeof fetch;
    }, imageUrl, png);
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html', body: `<!doctype html><html><body><main>
          <div data-turn-key="image-turn"><div data-content-search-unit-key="fallback-turn-0:2:assistant"><div data-markdown-text-style="assistant-message"><div data-dil-message-id="image-answer"><p>Report image</p>
          <picture><source srcset="${imageUrl} 2x"><img alt="Report" src="${imageUrl}"></picture>
          <svg data-d-component="icon" viewBox="0 0 24 24"><path d="M0 0L24 24"/></svg>
          </div></div></div></div></main></body></html>` });
      } else if (request.url() === imageUrl) {
        void request.respond({ status: 200, contentType: 'image/png', body: Buffer.from(png, 'base64') });
      } else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const rows = response.data!.split('\n').map(line => JSON.parse(line));
      expect(rows[0].warnings).toBeUndefined();
      expect(rows.find(row => row.role === 'assistant').content).toContain(`data:image/png;base64,${png}`);
      const html = rows.find(row => row._artifact).content;
      expect(html).toContain(`data:image/png;base64,${png}`);
      expect(html).not.toContain(imageUrl);
      expect(html).toContain('M0 0L24 24');
      const preview = await browser.newPage();
      try {
        await preview.setOfflineMode(true);
        await preview.setContent(html);
        expect(await preview.$eval('img', img => img.complete && img.naturalWidth === 1)).toBe(true);
      } finally { await preview.close(); }
    } finally {
      await worker.evaluate(() => { (globalThis as any).__restoreImageFetch(); delete (globalThis as any).__restoreImageFetch; });
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  // What the versioned loader (src/content-script-loader.ts) has to expect
  // from Chrome. Seen 2026-11-30: the bundle was rebuilt while the extension
  // stayed loaded, a tab still held the previous build's content script, and
  // three exports failed with "Cannot read properties of undefined (reading
  // 'success')".
  it('gets no answer and no error from a tab that holds only another build', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === CURRENT_CHATGPT_DOM_URL) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: getCurrentChatGptHtml() });
        return;
      }
      void request.continue();
    };
    page.on('request', intercept);
    try {
      await page.goto(CURRENT_CHATGPT_DOM_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__currentChatReady === true');
      const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'));
      const worker = (await target.worker())!;

      const outcome = await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        const ask = async (type: string) => {
          try { return { answer: await chrome.tabs.sendMessage(tab.id!, { type }) }; }
          catch (error) { return { threw: (error as Error).message }; }
        };
        const beforeInjection = await ask('PING_EXPORTER:another-build');
        await chrome.scripting.executeScript({ target: { tabId: tab.id! }, files: ['dist/content.js'] });
        return {
          beforeInjection,
          ping: await ask('PING_EXPORTER:another-build'),
          exportRequest: await ask('EXPORT_CONVERSATION:another-build'),
        };
      }, CURRENT_CHATGPT_DOM_URL);

      // No content script at all: the ping fails, which the loader already handled.
      expect(outcome.beforeInjection).toEqual({ threw: 'Could not establish connection. Receiving end does not exist.' });
      // A content script of a different build: both resolve, with nothing.
      expect(outcome.ping).toEqual({ answer: undefined });
      expect(outcome.exportRequest).toEqual({ answer: undefined });
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  // The loader itself, run here against Chrome's real messaging: the tab
  // holds a listener that answers nothing, as another build's content script
  // does (previous test), and the loader is given the build the bundle has.
  it('exports from a tab that held only another build by injecting the current one', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === CURRENT_CHATGPT_DOM_URL) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: getCurrentChatGptHtml() });
        return;
      }
      void request.continue();
    };
    page.on('request', intercept);
    try {
      const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'));
      const worker = (await target.worker())!;
      const tabId = async () => worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id!, CURRENT_CHATGPT_DOM_URL);
      const inject = async (id: number) => {
        await worker.evaluate(async (tab) => {
          await chrome.scripting.executeScript({ target: { tabId: tab }, files: ['dist/content.js'] });
        }, id);
      };

      // Which build is the bundle? Its content script records it in its world.
      await page.goto(CURRENT_CHATGPT_DOM_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__currentChatReady === true');
      await inject(await tabId());
      const builds = await worker.evaluate(async (tab) => {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab },
          func: () => Array.from((window as unknown as { __llmChatExporterBuilds__: Set<string> }).__llmChatExporterBuilds__),
        });
        return result as string[];
      }, await tabId());
      expect(builds).toHaveLength(1);

      // A fresh page whose only listener is silent.
      await page.goto(CURRENT_CHATGPT_DOM_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__currentChatReady === true');
      const id = await tabId();
      await worker.evaluate(async (tab) => {
        await chrome.scripting.executeScript({ target: { tabId: tab }, func: () => { chrome.runtime.onMessage.addListener(() => undefined); } });
      }, id);
      await waitForFrames(browser, CURRENT_CHATGPT_DOM_URL);

      let injections = 0;
      const response = await executeVersionedContentScript(id, builds[0], {
        sendMessage: (tab, message) => worker.evaluate((t, m) => chrome.tabs.sendMessage(t, m), tab, message),
        inject: async (tab) => { injections += 1; await inject(tab); },
      });

      expect(injections).toBe(1);
      expect(response.success, response.error).toBe(true);
      expect(response.messageCount).toBeGreaterThan(0);

      // The same tab asked by a build that is not the bundle's: a plain error, not a crash.
      const mismatch = await executeVersionedContentScript(id, 'not-the-bundle', {
        sendMessage: (tab, message) => worker.evaluate((t, m) => chrome.tabs.sendMessage(t, m), tab, message),
        inject,
      });
      expect(mismatch.success).toBe(false);
      expect(mismatch.error).toContain('Reload the extension at chrome://extensions/');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('saves bounded conversation files and native attachments through real Chrome downloads', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'export-download-'));
    const browser = await setupBrowser(directory);
    const page = await createPage(browser);
    const url = 'https://chatgpt.com/c/parts-download-regression';
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html', body:
        getCurrentChatGptHtml().replace('<p>First answer</p>', '<div data-dil-message-id="native-answer"><p>First answer</p><a download="raw.bin" href="https://chatgpt.com/export-test-file.bin">raw.bin</a></div>') });
      else if (request.url() === 'https://chatgpt.com/export-test-file.bin') void request.respond({ status: 200, contentType: 'application/octet-stream', body: Buffer.from([0,255,128,0,1,2,3]) });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'));
      const worker = (await target.worker())!;
      const response = await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        await chrome.scripting.executeScript({ target: { tabId: tab.id! }, files: ['dist/content.js'] });
        return await chrome.tabs.sendMessage(tab.id!, { type: 'EXPORT_CONVERSATION', format: 'parts' });
      }, url);
      expect(response.success, response.error).toBe(true);
      const root = path.join(directory, response.folder);
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
      expect(manifest.status).toBe('complete');
      expect(manifest.message_count).toBe(4);
      const messages = manifest.units.filter((u: any) => u.kind === 'messages').flatMap((u: any) =>
        u.parts.flatMap((p: any) => fs.readFileSync(path.join(root, p.path), 'utf8').split('\n').map(l => JSON.parse(l))).filter((r: any) => r.role));
      expect(messages.map((m: any) => m.content)).toEqual(['First prompt', expect.stringContaining('First answer'), 'Second prompt', expect.stringContaining('Second answer')]);
      const artifacts = manifest.units.filter((u: any) => u.kind === 'artifact');
      expect(artifacts).toHaveLength(2);
      const binary = artifacts.find((a: any) => a.title === 'raw.bin');
      expect(fs.readFileSync(path.join(root, binary.parts[0].path))).toEqual(Buffer.from([0,255,128,0,1,2,3]));
      expect(fs.readFileSync(path.join(root, artifacts[0].parts[0].path), 'utf8')).toContain('First answer');
      expect(artifacts[0].parts[0].path).toMatch(/\.html$/);
      for (const unit of manifest.units) for (const part of unit.parts) {
        expect(part.saved).toBe(true);
        expect(fs.statSync(path.join(root, part.path)).size).toBe(part.bytes);
      }
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
      await closeBrowser(browser);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);

  it('should export the current ChatGPT DOM through the loaded extension', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === CURRENT_CHATGPT_DOM_URL) {
        void request.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: getCurrentChatGptHtml(),
        });
        return;
      }
      void request.continue();
    };
    page.on('request', intercept);

    try {
      await page.goto(CURRENT_CHATGPT_DOM_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__currentChatReady === true');

      const response = await exportCurrentPage(browser, CURRENT_CHATGPT_DOM_URL);
      expect(response.success, response.error).toBe(true);
      const messages = response.data!
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .slice(1);

      expect(messages.map((message) => [message.role, message.content])).toEqual([
        ['user', 'First prompt'],
        ['assistant', 'First answer'],
        ['user', 'Second prompt'],
        ['assistant', 'Second answer\n\n```\ncode\n```'],
      ]);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('preserves every captured ChatGPT code block through the loaded extension', async () => {
    const url = 'https://chatgpt.com/c/e2e-current-code-blocks';
    const fixture = getCurrentChatGptHtml().replace(
      '<pre><code>code</code></pre>',
      capturedCodeBlocks.map(block => block.html).join(''),
    );
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture });
      } else {
        void request.continue();
      }
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const [meta, ...messages] = response.data!.split('\n').map(line => JSON.parse(line));
      expect(meta.warnings).toBeUndefined();
      const answer = messages[3].content;
      const blocks = Array.from(answer.matchAll(/^```\n([\s\S]*?)\n```$/gm), match => match[1]);
      expect(blocks).toEqual(capturedCodeBlocks.map(block => block.code));
      expect(answer).not.toContain('일반 텍스트');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('exports a typed ChatGPT prompt exactly as written through the loaded extension', async () => {
    // Reduced from the 2026-10-03 prompt whose line breaks were collapsed:
    // text, ChatGPT's code-block div, more text, and a trailing literal fence.
    const url = 'https://chatgpt.com/c/e2e-typed-prompt';
    const before = '맨 아래에 위치한 글 내용을 봐줘.\n내가 원하는 건 "BASE" 이야.\n\n---\n\n## 원하는 프레임워크 최종 템플릿\n\n';
    const code = "# Uptober\n\n```sh\npython3 - <<'PY'\nPY";
    const after = '\n\n| 티커 | 가격 |\n|---|---:|\n| NMR | 11.52 |\n\n[바깥 판정](judgments.md)\n   - 들여쓴 줄\n';
    const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const prompt = escape(before) +
      '<div data-markdown-copy="code-block" data-theme="dark"><div data-markdown-copy="exclude"><button aria-label="복사"><svg></svg></button></div>' +
      '<div tabindex="0" dir="ltr"><code><span>' + escape(code) + '</span></code></div></div>' + escape(after) + '```';
    const fixture = getCurrentChatGptHtml().replace(
      '<div class="whitespace-pre-wrap">First prompt</div>',
      '<div class="whitespace-pre-wrap">' + prompt + '</div>',
    );
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture });
      } else {
        void request.continue();
      }
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const [meta, ...messages] = response.data!.split('\n').map(line => JSON.parse(line));
      expect(meta.warnings).toBeUndefined();
      expect(messages[0].content).toBe(before + '````\n' + code + '\n````' + after + '```');
      expect(messages[2].content).toBe('Second prompt');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it.each(['local-chatgpt:session', 'e2e-pasted-file'])('keeps each ChatGPT pasted file in its own user message through the loaded extension (%s)', async namespace => {
    const url = 'https://chatgpt.com/c/e2e-pasted-file';
    const title = '붙여넣은 텍스트(1)(5).txt';
    const first = '  ## 문자 그대로\r\n\r\n<script>literal</script> & [a]\r\n  \r\n';
    const second = '\nSecond prompt\n\n';
    const card = (name: string) => `<span><button class="peer/resource-card" aria-busy="false" aria-label="${name}"></button></span>`;
    const prompt = (turn: string, body: string, cards: string) => `
      <div data-turn-key="${turn}">
        <div class="group/user-message">
          <div>${cards}</div>
          <div data-content-search-unit-key="${turn}:0:user">${body}</div>
        </div>
        <div data-content-search-unit-key="${turn}:1:assistant">
          <div data-markdown-text-style="assistant-message"><p>Reply to ${turn}</p></div>
        </div>
      </div>`;
    const fixture = `<!doctype html><html><head><meta charset="utf-8"><title>Pasted prompts</title></head><body>
      <main>${prompt('first', '', card('ordinary.txt') + card(title))}
        ${prompt('second', '<div class="whitespace-pre-wrap">Typed follow-up</div>', card(title))}</main>
      <div id="viewer"></div>
      <script>
        const title = ${JSON.stringify(title)};
        window.openedFiles = [];
        document.querySelectorAll('main button').forEach(button => button.addEventListener('click', () => {
          const turn = button.closest('[data-turn-key]').getAttribute('data-turn-key');
          const name = button.getAttribute('aria-label');
          const index = Array.from(button.closest('[class~="group/user-message"]').querySelectorAll('button')).indexOf(button);
          window.openedFiles.push([turn, name]);
          setTimeout(() => {
            const panel = document.createElement('div');
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('data-app-shell-tab-panel-controller', 'right');
            panel.setAttribute('aria-label', title);
            panel.setAttribute('data-tab-id', 'chatgpt-file:${namespace}:user:' + turn + ':' + index + ':' + name);
            panel.innerHTML = '<section><header><button aria-label="뷰어 닫기">Close</button></header><div class="whitespace-pre-wrap select-text"></div></section>';
            panel.querySelector('button').onclick = () => panel.remove();
            document.querySelector('#viewer').replaceChildren(panel);
            panel.querySelector('div').textContent = turn === 'first' ? ${JSON.stringify(first).replace(/</g, '\\u003c')} : ${JSON.stringify(second)};
          }, 25);
        }));
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture });
      } else {
        void request.abort();
      }
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const [meta, ...messages] = response.data!.split('\n').map(line => JSON.parse(line));
      expect(messages[0].content).toBe(`[File: ordinary.txt]\n\n[File: ${title}]\n\n${first}`);
      expect(messages[2].content).toBe(`[File: ${title}]\n\nTyped follow-up\n\n${second}`);
      expect(meta.warnings).toBeUndefined();
      expect(await page.evaluate(() => ({
        opened: (window as Window & { openedFiles?: string[][] }).openedFiles,
        openPanels: document.querySelectorAll('[role="tabpanel"]').length,
      }))).toEqual({ opened: [['first', title], ['second', title]], openPanels: 0 });
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it.each([
    ['https://chatgpt.com/c/e2e-reverse-sources', getReverseChatGptHtml, 'chatgpt'],
    ['https://grok.com/c/e2e-virtualized-sources', getVirtualizedGrokHtml, 'grok'],
    ['https://grok.com/c/e2e-from-top', () => getVirtualizedGrokHtml().replace('chat.scrollTop=2500', 'chat.scrollTop=0'), 'grok'],
    ['https://grok.com/c/e2e-from-middle', () => getVirtualizedGrokHtml().replace('chat.scrollTop=2500', 'chat.scrollTop=1000'), 'grok'],
    ['https://grok.com/bot/e2e-virtualized', getVirtualizedBotHtml, 'grok'],
    ['https://grok.com/c/e2e-replaced-scroller', getReplacedGrokHtml, 'grok'],
  ] as const)('should preserve all virtualized bodies and source links on %s', async (url, fixture, platform) => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.isNavigationRequest() && request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture() });
      } else {
        void request.continue();
      }
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const [meta, ...messages] = response.data!.split('\n').filter(Boolean).map(line => JSON.parse(line));
      expect(meta.warnings).toBeUndefined();
      expect(messages).toHaveLength(6);
      messages.forEach((message, i) => {
        expect(message.content).toContain(platform === 'chatgpt' ? 'Answer '+i : 'Repeated '+(i%2?'answer':'prompt'));
        expect(message.content).toContain(platform === 'chatgpt' ? 'https://example.com/secondary' : 'https://example.com/filing-'+i+'.pdf');
        expect(message.role).toBe(platform === 'chatgpt' || i%2 ? 'assistant' : 'user');
      });
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('exports a ChatGPT research report from the cross-origin app and its nested blank frame', async () => {
    const url = 'https://chatgpt.com/c/e2e-research';
    const frameUrl = 'https://mcp-app-fixture.web-sandbox.oaiusercontent.com/';
    const body = '<h1>Research report</h1><p>Complete final paragraph.</p><a href="https://example.org/report">Original source</a>';
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>
          <div data-turn-key="research"><div data-content-search-unit-key="fallback-turn-0:0:user"><div class="whitespace-pre-wrap">Research prompt</div></div>
          <iframe title="심층 리서치" src="${frameUrl}"></iframe>
          <div data-content-search-unit-key="fallback-turn-0:3:assistant"><div data-markdown-text-style="assistant-message">Research started.</div></div></div>
        </body></html>` });
      } else if (request.url() === frameUrl) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>
          <iframe id="root" src="about:blank"></iframe><script>
            document.querySelector('iframe').contentDocument.body.innerHTML = ${JSON.stringify(`<div class="_reportPage_16ou1_1">${body}</div>`)};
          </script></body></html>` });
      } else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      expect(await page.$eval('iframe', frame => frame.title)).toBe('심층 리서치');
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const [meta, user, assistant] = response.data!.split('\n').map(line => JSON.parse(line));
      expect(meta.warnings).toBeUndefined();
      expect(user.content).toBe('Research prompt');
      expect(assistant.content).toContain('# Research report');
      expect(assistant.content).toContain('Complete final paragraph.');
      expect(assistant.content).toContain('https://example.org/report');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('should export a Claude conversation from its API through the loaded extension', async () => {
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (request.isNavigationRequest() && request.url() === CLAUDE_URL) {
        void request.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: getClaudeHtml(),
        });
        return;
      }
      if (url.origin === 'https://claude.ai' && url.pathname === CLAUDE_API_PATH) {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(getClaudeConversation()),
        });
        return;
      }
      void request.continue();
    };
    page.on('request', intercept);

    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction('window.__claudeReady === true');

      const response = await exportCurrentPage(browser, CLAUDE_URL);

      expect(response.success, response.error).toBe(true);
      const [meta, ...messages] = response.data!
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));

      expect(meta.title).toBe('API Export');
      expect(meta.warnings).toBeUndefined();
      expect(messages).toEqual([
        { role: 'user', content: 'How fast is Arc?', timestamp: '2026-09-24T01:00:00Z' },
        {
          role: 'assistant',
          content:
            'Arc settles in one block. [1][2]\n\n' +
            '[1]: https://primary.example/report "Primary report"\n' +
            '[2]: https://second.example/article "Second article"',
          timestamp: '2026-09-24T01:00:05Z',
        },
      ]);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('collects Claude documents across a virtualized transcript with no pagination buttons', async () => {
    const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222223'];
    const api = getClaudeConversation() as { chat_messages: { content: unknown[] }[] };
    api.chat_messages[1].content.push(...ids.flatMap((id, index) => [
      { type: 'tool_use', id, name: 'mcp__Claude_Docs__batch', input: { container: { create: { name: `Document ${index + 1}` } } } },
      { type: 'tool_result', tool_use_id: id, name: 'mcp__Claude_Docs__batch', content: [{ type: 'text', text: JSON.stringify({ created: { verdict: 'allow', minted: id, bound: true } }) }] },
    ]));
    const html = `<!doctype html><style>#history { height: 400px; overflow-y: auto } #spacer { height: 1200px; position: relative } [role=article] { position: absolute; height: 400px }</style>
      <input id="original-focus"><div data-testid="chat-column-body"><div id="history"><div id="spacer"><div role="feed" aria-label="Chat messages"></div></div></div></div><div id="panel"></div>
      <script>
        document.cookie = 'lastActiveOrg=e2e-org; path=/';
        const ids=${JSON.stringify(ids)};
        const history=document.getElementById('history'), feed=document.querySelector('[role="feed"]');
        let mounted=-1;
        function render() {
          const index=Math.min(2,Math.floor(history.scrollTop/400));
          if(index===mounted) return;
          mounted=index;
          feed.innerHTML='<div role="article" aria-posinset="'+(index+1)+'" style="top:'+index*400+'px"><span role="button" tabindex="0" data-testid="frame-card-open" data-opens-artifact="/code/artifact/'+ids[index]+'" aria-label="View Document '+(index+1)+'">Document '+(index+1)+'</span></div>';
          feed.querySelector('[role="button"]').onclick=()=>{
            document.getElementById('panel').innerHTML='<section role="region" aria-label="Artifact panel: Document '+(index+1)+'"><iframe src="/code/artifact/'+ids[index]+'"></iframe><button aria-label="Close">Close</button></section>';
            document.querySelector('[aria-label="Close"]').onclick=()=>document.getElementById('panel').replaceChildren();
          };
        }
        history.addEventListener('scroll',render); history.scrollTop=400; render();
        document.getElementById('original-focus').focus({preventScroll:true});
      </script>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const url = new URL(request.url());
      const artifact = ids.findIndex(id => url.pathname === `/code/artifact/${id}`);
      const frame = ids.findIndex(id => url.hostname === `${id}.frame.claudeusercontent.com`);
      if (request.url() === CLAUDE_URL) {
        void request.respond({ status: 200, contentType: 'text/html', body: html });
      } else if (url.origin === 'https://claude.ai' && url.pathname === CLAUDE_API_PATH) {
        void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(api) });
      } else if (artifact >= 0 && url.origin === 'https://claude.ai') {
        void request.respond({ status: 200, contentType: 'text/html', body: `<iframe src="https://${ids[artifact]}.frame.claudeusercontent.com/"></iframe>` });
      } else if (frame >= 0) {
        void request.respond({ status: 200, contentType: 'text/html', body: `<iframe sandbox="allow-scripts" srcdoc="<div class='ProseMirror' role='textbox' aria-label='Document ${frame + 1}'><p>Full body ${frame + 1}</p></div>"></iframe>` });
      } else { void request.abort(); }
    };
    page.on('request', intercept);
    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'load' });
      expect(await page.$eval('[data-testid="frame-card-open"]', card => card.textContent)).toBe('Document 2');
      const response = await exportCurrentPage(browser, CLAUDE_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records.filter(record => record._artifact).map(record => record.content).sort()).toEqual(['Full body 1', 'Full body 2', 'Full body 3']);
      expect(records.filter(record => record.role)).toHaveLength(2);
      expect(records[0].warnings.some((warning: string) => warning.includes('could not export document'))).toBe(false);
      expect(await page.$eval('#history', el => el.scrollTop)).toBe(400);
      expect(await page.$eval('#panel', el => el.childElementCount)).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('original-focus');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 60000);

  it.each([
    { title: 'Research report', label: 'Research report', heading: 'Original report' },
    {
      title: 'AERO (Aerodrome / Aero) - 프로젝트의 실적과 토큰의 조건부 평가',
      label: ' Aero) - 프로젝트의 실적과 토큰의 조건부 평가',
      heading: 'AERO (Aerodrome / Aero) - 프로젝트의 실적과 토큰의 조건부 평가',
    },
    { title: 'Renamed report', label: 'Old report title', heading: 'Renamed report' },
    { title: 'SVG report', label: 'SVG report', heading: 'SVG report', diagram: true },
    { title: 'Tabbed document', label: 'Overview', heading: 'Tabbed document', tabs: true },
    { title: 'Tabbed document in the narrow viewer', label: 'Overview', heading: 'Tabbed document in the narrow viewer', tabs: true, tabRail: true },
    { title: 'Tabbed document with host controls', label: 'Overview', heading: 'Tabbed document with host controls', tabs: true, tabRail: true, hostRail: true },
  ])('exports Claude Docs from nested sandboxed frames: $title', async (testCase) => {
    const { title, label, heading } = testCase;
    const diagram = 'diagram' in testCase && testCase.diagram;
    const tabs = 'tabs' in testCase && testCase.tabs;
    const tabRail = 'tabRail' in testCase && testCase.tabRail;
    const hostRail = 'hostRail' in testCase && testCase.hostRail;
    const artifactId = '22222222-2222-4222-8222-222222222222';
    const frameUrl = `https://${artifactId}.${hostRail ? 'docs.' : ''}frame.claudeusercontent.com/`;
    const hostControls = hostRail ? `<button data-testid="frame-page-control-rail" aria-expanded="false" aria-haspopup="dialog" aria-label="Overview, Tabs">Overview</button><script>
      const rail=document.querySelector('[data-testid="frame-page-control-rail"]');
      rail.onclick=()=>{const expanded=rail.getAttribute('aria-expanded')!=='true';rail.setAttribute('aria-expanded',String(expanded));rail.closest('[role="region"]').querySelector('iframe').contentWindow.postMessage({type:'hostrail',expanded},'https://claude.ai');};
      addEventListener('message',e=>{if(e.origin===${JSON.stringify(new URL(frameUrl).origin)} && e.data.type==='railstate'){rail.setAttribute('aria-expanded',String(e.data.expanded));rail.setAttribute('aria-label',e.data.label+', Tabs');}});
    </script>` : '';
    const widget = diagram ? '<style>:root{--diagram-fill:rgb(232,218,255);--diagram-axis:rgb(50,40,60)}</style><div data-lfile-widget="diagram" data-lfile-widget-state="live"><svg viewBox="0 0 760 316" role="img" aria-label="Ledger stages"><defs><marker id="ledger-arrow"><path d="M0 0L10 5L0 10z" fill="var(--diagram-axis)"/></marker></defs><rect x="24" y="40" width="200" height="80" fill="var(--diagram-fill)"/><text x="30" y="70" fill="var(--diagram-axis)">Single administrator</text><path d="M240 98H264" stroke="var(--diagram-axis)" marker-end="url(#ledger-arrow)"/></svg></div><p>Ledger structure: six stages</p>' : '';
    const placeholder = '<div data-lfile-embed="node/diagram" role="figure" aria-label="Widget"><div data-lfile-embed-body></div><div data-lfile-embed-caption>Ledger structure: six stages</div></div>';
    const body = `<div class="tiptap ProseMirror" role="textbox" aria-label="${label}" contenteditable="true"><h1>${heading}</h1>${diagram ? placeholder : ''}<p>Complete ending.</p><table><tr><th>Source</th></tr><tr><td><a href="https://example.org/report">Evidence</a></td></tr></table></div>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (request.isNavigationRequest() && request.url() === CLAUDE_URL) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: getClaudeHtml().replace('</body>', `<button data-testid="frame-card-open" aria-label="View ${title}"></button><div role="region" aria-label="Artifact panel: ${title}"><iframe title="${title}" src="/code/artifact/${artifactId}"></iframe>${hostControls}</div></body>`) });
      } else if (request.isNavigationRequest() && url.pathname === `/code/artifact/${artifactId}`) {
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: `<iframe id="frame-content" src="${frameUrl}"></iframe>${hostRail ? `<script>addEventListener('message',e=>{if(e.origin==='https://claude.ai' && e.data.type==='hostrail')document.querySelector('iframe').contentWindow.postMessage(e.data,${JSON.stringify(new URL(frameUrl).origin)});});</script>` : ''}` });
      } else if (request.isNavigationRequest() && request.url() === frameUrl) {
        // Claude Docs renders the editor at runtime, not in the srcdoc HTML.
        // A cold-open document exposes the embed caption before creating the
        // runtime widget. Do not let that initial editor count as complete.
        const hydrate = diagram ? `setTimeout(()=>{document.querySelector('[data-lfile-embed-body]').innerHTML=${JSON.stringify(widget)};},5000);` : '';
        const srcdoc = `<body><script>document.body.innerHTML=${JSON.stringify(body)};${hydrate}<\/script></body>`;
        const toggle = tabRail
          ? '<button aria-label="Overview, tabs" data-testid="tab-rail-trigger" aria-expanded="false">Overview</button>'
          : '<button aria-label="Tabs" aria-expanded="false">Tabs</button>';
        const tree = `<div role="tree" aria-label="Tabs" ${tabRail ? '' : 'hidden'}><div role="treeitem" aria-label="Overview" tabindex="0"><button>Overview</button></div>
          <div role="treeitem" aria-label="Details" tabindex="-1"><button>Details</button></div>${tabRail
          ? '<div role="treeitem" aria-label="Summary" tabindex="-1"><button>Summary</button></div>' : ''}</div>`;
        const tabNavigation = `<div role="toolbar" aria-label="Document actions">${toggle}</div>${tabRail
          ? '<div role="tree" aria-label="Tabs" hidden><div role="treeitem" aria-label="Hidden duplicate" tabindex="0"><button>Hidden duplicate</button></div></div>' +
            `<div id="tab-panel" hidden>${tree}</div>` : tree}`;
        const tabScript = `<script>
          const toggle=document.querySelector('[role="toolbar"] button');
          const panel=document.getElementById('tab-panel') || document.querySelector('[role="tree"]');
          const rows=[...panel.querySelectorAll('[role="treeitem"]')];
          const togglePanel=()=>{
            panel.hidden=!panel.hidden;
            toggle.setAttribute('aria-expanded',String(!panel.hidden));
            if(panel.id && !panel.hidden) toggle.setAttribute('aria-controls', panel.id);
            else toggle.removeAttribute('aria-controls');
            if (${!!hostRail}) top.postMessage({type:'railstate',expanded:!panel.hidden,label:rows.find(r=>r.tabIndex===0).getAttribute('aria-label')},'https://claude.ai');
          };
          toggle.onclick=()=>{if(!${!!hostRail})togglePanel();};
          if(${!!hostRail})addEventListener('message',e=>{if(e.origin==='https://claude.ai' && e.data.type==='hostrail' && e.data.expanded===panel.hidden)togglePanel();});
          const first=${JSON.stringify(srcdoc).replace(/<\//g, '<\\/')};
          const second='<div class="ProseMirror" role="textbox" aria-label="Details"><p>Full second tab.</p></div>';
          const third='<div class="ProseMirror" role="textbox" aria-label="Summary"><p>Full third tab.</p></div>';
          const bodies=[first,second,third];
          rows.forEach((row,i)=>row.querySelector('button').onclick=()=>{
            rows.forEach((r,j)=>r.tabIndex=i===j?0:-1);
            const iframe=document.querySelector('iframe');
            if(i===1)iframe.srcdoc=${JSON.stringify(body.replace('aria-label="Overview"', 'aria-label="Details"'))};
            setTimeout(()=>{iframe.srcdoc=bodies[i]; if(panel.id && !panel.hidden) togglePanel();},320);
          });
        </script>`;
        const picture = `<iframe data-testid="lfile-snapshot-view" aria-label="Document (picture)" sandbox="allow-scripts"
          srcdoc="<article data-lfile-doc data-prose='main' data-lfile-prose='ln-body'><h1>${heading}</h1><p>Static picture copy.</p></article>"></iframe>`;
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body:
          `${tabs ? tabNavigation : ''}<iframe data-testid="ldoc-iframe" sandbox="allow-scripts" srcdoc="${srcdoc.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>${tabs ? picture + tabScript : ''}` });
      } else if (url.origin === 'https://claude.ai' && url.pathname === CLAUDE_API_PATH) {
        void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(getClaudeConversation()) });
      } else { void request.continue(); }
    };
    page.on('request', intercept);
    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'load' });
      const editor = page.frames().find(frame => frame.url() === 'about:srcdoc');
      expect(editor).toBeDefined();
      expect(await editor!.$eval('h1', element => element.textContent)).toBe(heading);
      const response = await exportCurrentPage(browser, CLAUDE_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      const artifact = records.find(record => record._artifact);
      expect(artifact?.title).toBe(title);
      expect(artifact?.content).toContain(`# ${heading}`);
      expect(artifact?.content).toContain('Complete ending.');
      expect(artifact?.content).toContain('| [Evidence](https://example.org/report) |');
      expect(artifact?.content).not.toContain('hidden reasoning');
      if (tabs) {
        expect(artifact?.content).not.toContain('Static picture copy.');
        expect(artifact?.content).toContain('## Overview');
        expect(artifact?.content).toContain('## Details\n\nFull second tab.');
        if (tabRail) expect(artifact?.content).toContain('## Summary\n\nFull third tab.');
        expect(artifact?.content).not.toContain('Hidden duplicate');
        const navigation = page.frames().find(frame => frame.url() === frameUrl)!;
        expect(await navigation.$eval(`${tabRail ? '#tab-panel ' : ''}[role="treeitem"][tabindex="0"]`, row => row.getAttribute('aria-label'))).toBe('Overview');
        expect(await navigation.$eval('[role="toolbar"] button', button => button.getAttribute('aria-expanded'))).toBe('false');
        if (hostRail) expect(await page.$eval('[data-testid="frame-page-control-rail"]', button => button.getAttribute('aria-expanded'))).toBe('false');
      }
      if (diagram) {
        const encoded = artifact.content.match(/!\[Ledger stages\]\(data:image\/svg\+xml,([^\s]+)\)/)?.[1];
        expect(encoded).toBeDefined();
        const originalFill = await editor!.$eval('rect', element => getComputedStyle(element).fill);
        const preview = await browser.newPage();
        try {
          await preview.setOfflineMode(true);
          await preview.setContent(`<img width="760" height="316" src="data:image/svg+xml,${encoded}">`);
          await preview.waitForFunction(() => document.querySelector('img')!.naturalWidth > 0);
          const result = await preview.evaluate(encoded => {
            const svg = new DOMParser().parseFromString(decodeURIComponent(encoded), 'image/svg+xml');
            const canvas = document.createElement('canvas'); canvas.width=760; canvas.height=316;
            const context = canvas.getContext('2d')!; context.drawImage(document.querySelector('img')!,0,0,760,316);
            return { fill: svg.querySelector('rect')!.style.fill, pixel: Array.from(context.getImageData(40,50,1,1).data), marker: svg.querySelector('path[marker-end]')!.getAttribute('marker-end') };
          }, encoded!);
          expect(result.fill).toBe(originalFill);
          expect(result.pixel).toEqual([232,218,255,255]);
          expect(result.marker).toBe('url(#ledger-arrow)');
        } finally { await preview.close(); }
      }
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('opens a generated Markdown file and exports its full report through the extension', async () => {
    await page.setRequestInterception(true);
    const filePanel = `<section id="file-panel"><div role="radiogroup" aria-label="File view mode"><span role="radio" aria-label="Preview" aria-checked="true"></span></div>
      <h2 title="Generated report">Generated report MD</h2><button aria-label="Close" onclick="this.closest('section').remove()"></button>
      <div id="wiggle-file-content"><div class="standard-markdown"><h1>Full original report title</h1><p>Complete file report ending.</p>
      <table><tr><th>Source</th></tr><tr><td><a href="https://example.org/file-report">Original evidence</a></td></tr></table></div></div></section>`;
    const intercept = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (request.isNavigationRequest() && request.url() === CLAUDE_URL) {
        const card = `<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Generated report" id="generated-file"></button></div>`;
        const script = `<script>document.getElementById('generated-file').onclick=()=>document.body.insertAdjacentHTML('beforeend',${JSON.stringify(filePanel)});</script>`;
        void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: getClaudeHtml().replace('</body>', card + script + '</body>') });
      } else if (url.origin === 'https://claude.ai' && url.pathname === CLAUDE_API_PATH) {
        void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(getClaudeConversation()) });
      } else { void request.continue(); }
    };
    page.on('request', intercept);
    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, CLAUDE_URL);
      expect(response.success, response.error).toBe(true);
      const artifact = response.data!.split('\n').map(line => JSON.parse(line)).find(record => record._artifact);
      expect(artifact?.title).toBe('Generated report');
      expect(artifact?.content).toContain('# Full original report title');
      expect(artifact?.content).toContain('Complete file report ending.');
      expect(artifact?.content).toContain('| [Original evidence](https://example.org/file-report) |');
      expect(await page.$('#file-panel')).toBeNull();
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('keeps a current ChatGPT image-only answer after virtualization revokes its blob', async () => {
    const url = 'https://chatgpt.com/c/e2e-generated-blob';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const html = `<!doctype html><html><head><style>#chat{height:400px;overflow-y:auto}#history{height:1000px}</style></head><body><main><div class="thread-scroll-container" id="chat"><div id="history"></div></div></main><script>
      const chat=document.getElementById('chat'),history=document.getElementById('history');let blob=null;
      function mount(){
        if(chat.scrollTop>250){if(blob){URL.revokeObjectURL(blob);blob=null;}history.innerHTML='<div data-turn-key="last"><div data-content-search-unit-key="t:0:user"><div class="whitespace-pre-wrap">Next question</div></div><div data-content-search-unit-key="t:2:assistant"><div class="markdown">Next answer</div></div></div>';}
        else {if(!blob)blob=URL.createObjectURL(new Blob([Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0))],{type:'image/png'}));history.innerHTML='<div data-turn-key="first"><div data-content-search-unit-key="t:0:user"><div class="whitespace-pre-wrap">Draw it</div></div><div><h4 class="sr-only" data-conversation-role="assistant">Answer</h4><div data-chatgpt-search-message-ids="generated"><button data-testid="generated-image-preview"><img alt="Original image" src="'+blob+'"></button></div></div></div>';}
      }chat.addEventListener('scroll',mount);chat.scrollTop=600;mount();
    </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records.slice(1).map(r => r.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(records[2].content).toBe(`![Original image](data:image/png;base64,${png})`);
      expect(records[0].warnings).toBeUndefined();
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  it('exports Grok generated images as offline image bytes through the loaded extension', async () => {
    const url = 'https://grok.com/c/e2e-generated-image';
    const imageUrl = 'https://assets.grok.com/users/test/generated/diagram/image.jpg';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const worker = (await (await browser.waitForTarget(t => t.type() === 'service_worker')).worker())!;
    await worker.evaluate((imageUrl, png) => {
      const original = globalThis.fetch;
      (globalThis as any).__restoreGrokImage = () => { globalThis.fetch = original; };
      globalThis.fetch = (async (input: RequestInfo | URL, options?: RequestInit) => {
        if (String(input) !== imageUrl) return original(input, options);
        return new Response('Worker requests are denied by the CDN', { status: 403 });
      }) as typeof fetch;
    }, imageUrl, png);
    await page.setRequestInterception(true);
    let pageReads = 0;
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body><main><div id="response-image"><div class="message-bubble" data-testid="assistant-message"><p>Original diagram</p><img src="${imageUrl}" alt="Participants"></div><button aria-label="Regenerate"></button></div></main></body></html>` });
      else if (request.url() === imageUrl) {
        if (request.resourceType() === 'fetch') pageReads++;
        void request.respond({ status: 200, contentType: 'image/png', headers: {
          'Access-Control-Allow-Origin': 'https://grok.com', 'Access-Control-Allow-Credentials': 'true',
        }, body: Buffer.from(png, 'base64') });
      }
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[1].content).toContain(`![Participants](data:image/png;base64,${png})`);
      expect(records[0].warnings).toBeUndefined();
      expect(pageReads).toBe(1);
    } finally {
      await worker.evaluate(() => { (globalThis as any).__restoreGrokImage(); delete (globalThis as any).__restoreGrokImage; });
      page.off('request', intercept); await page.setRequestInterception(false);
    }
  }, 30000);

  it('captures only the requested Claude widget from identical proxy URLs and renders SVG offline', async () => {
    const proxy = 'https://test.claudemcpcontent.com/mcp_apps';
    const data = getClaudeConversation() as any;
    data.chat_messages[1].content = [
      { type: 'text', text: 'Before' },
      { type: 'tool_use', name: 'visualize:read_me', input: {} },
      { type: 'tool_use', name: 'visualize:show_widget', input: { title: 'payment_flow' } },
      { type: 'text', text: 'After' },
    ];
    const widget = '<style>.node rect{fill:rgb(232,218,255)}.node text{font-size:14px;fill:rgb(50,40,60)}</style><svg width="0" height="0"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M2 1L8 5L2 9"/></marker></defs></svg><div id="vis-container"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 400"><g class="node" onclick="sendPrompt()"><rect x="40" y="60" width="160" height="56"/><text x="120" y="78">Original diagram</text></g><line x1="258" y1="88" x2="204" y2="88" marker-end="url(#arrow)"/><script>window.unsafe=1</script></svg></div>';
    const root = getClaudeHtml().replace('</body>', `<iframe title="visualize: Other widget" name="other" src="${proxy}" onload="this.contentWindow.postMessage('Other diagram','https://test.claudemcpcontent.com')"></iframe><button id="earlier" tabindex="-1" class="sr-only">Load earlier messages</button><script>
      document.getElementById('earlier').addEventListener('focusin',function(){this.remove();const article=document.createElement('div');article.setAttribute('role','article');article.setAttribute('aria-posinset','0');document.body.append(article);const f=document.createElement('iframe');f.title='visualize: Payment flow';f.name='original';f.onload=()=>f.contentWindow.postMessage(${JSON.stringify(widget).replace(/</g, '\\u003c')},'https://test.claudemcpcontent.com');f.src='${proxy}';document.body.append(f);});
    </script></body>`);
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === CLAUDE_URL) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else if (new URL(request.url()).pathname === CLAUDE_API_PATH) void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      else if (request.url() === proxy) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><body><iframe sandbox="allow-scripts allow-same-origin"></iframe><script>addEventListener("message",e=>{if(typeof e.data!=="string")return;const d=document.querySelector("iframe").contentDocument;d.open();d.write(e.data);d.close();});</script></body></html>' });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'load' });
      const response = await exportCurrentPage(browser, CLAUDE_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      expect(records.find(r => r.role === 'assistant').content).toBe('Before\n\n[Artifact: payment_flow.html]\n\nAfter');
      const artifacts = records.filter(r => r._artifact);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0].content).toContain('Original diagram');
      expect(artifacts[0].content).not.toContain('Other diagram');
      expect(artifacts[0].content).not.toContain('onclick');
      expect(artifacts[0].content).not.toContain('<script');
      expect(await page.$eval('iframe[title="visualize: Payment flow"]', e => e.getAttribute('name'))).toBe('original');
      const preview = await browser.newPage();
      try {
        await preview.setOfflineMode(true);
        await preview.setContent(artifacts[0].content);
        expect(await preview.$eval('rect', e => getComputedStyle(e).fill)).toBe('rgb(232, 218, 255)');
        expect(await preview.$eval('line', e => e.getAttribute('marker-end'))).toBe('url(#arrow)');
        expect(await preview.$('#arrow')).not.toBeNull();
      } finally { await preview.close(); }
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  // Measured 2026-11-30 on claude.ai: the widget iframe's src ends in
  // "&keep=1", and on Chrome the proxy page deletes `keep` and `uniq` from its
  // own address before it renders, so its location no longer equals the src.
  // The proxy below runs that page's own address code.
  it('captures a Claude widget whose proxy removed parameters from its own address', async () => {
    const proxyOrigin = 'https://test.claudemcpcontent.com';
    const src = `${proxyOrigin}/mcp_apps?stable-origin=true&connect-src=https%3A%2F%2Fesm.sh&keep=1`;
    const data = getClaudeConversation() as any;
    data.chat_messages[1].content = [
      { type: 'text', text: 'Before' },
      { type: 'tool_use', name: 'mcp__visualize__show_widget', input: { title: 'agent_architecture' } },
      { type: 'text', text: 'After' },
    ];
    const widget = '<div id="vis-container"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 400"><text x="20" y="40">Agent runtime</text></svg></div>';
    const root = getClaudeHtml().replace('</body>', `<script>
      const f=document.createElement('iframe');f.title='visualize: Agent architecture';
      f.onload=()=>f.contentWindow.postMessage(${JSON.stringify(widget).replace(/</g, '\\u003c')},'${proxyOrigin}');
      f.src='${src}';document.body.append(f);
    </script></body>`);
    const proxyPage = `<!doctype html><html><head><title>MCP-UI Proxy</title></head><body><iframe sandbox="allow-scripts allow-same-origin allow-forms"></iframe><script>
      const ownAddress = new URL(location.href);
      if (navigator.userAgent.includes('Chrome/') && (ownAddress.searchParams.has('keep') || ownAddress.searchParams.has('uniq'))) {
        ownAddress.searchParams.delete('keep');
        ownAddress.searchParams.delete('uniq');
        try { history.replaceState(history.state, '', ownAddress.href); } catch (e) {}
      }
      addEventListener("message",e=>{if(typeof e.data!=="string")return;const d=document.querySelector("iframe").contentDocument;d.open();d.write(e.data);d.close();});
    </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (request.url() === CLAUDE_URL) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else if (url.pathname === CLAUDE_API_PATH) void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      else if (url.origin === proxyOrigin && url.pathname === '/mcp_apps') void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: proxyPage });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(CLAUDE_URL, { waitUntil: 'load' });
      const proxyFrame = page.frames().find(frame => frame.url().startsWith(`${proxyOrigin}/mcp_apps`));
      expect(proxyFrame?.url()).toBe(src.replace('&keep=1', ''));
      const response = await exportCurrentPage(browser, CLAUDE_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      expect(records.find(r => r.role === 'assistant').content).toBe('Before\n\n[Artifact: agent_architecture.html]\n\nAfter');
      const artifacts = records.filter(r => r._artifact);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0].content).toContain('Agent runtime');
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  it.each([0, 650])('keeps a middle ChatGPT answer when the oldest turn stays mounted (draw delay %sms)', async (delay) => {
    const url = 'https://chatgpt.com/c/undrawn-middle-fixture';
    const root = `<!doctype html><html><head><meta charset="utf-8"><style>
      .thread-scroll-container{height:400px;overflow-y:auto;position:relative;}
      .history{height:1800px;position:relative;}
      [data-turn-key]{position:absolute;height:150px;}
      </style></head><body><main><div class="thread-scroll-container"><div class="history">
      ${['first','middle','last'].map((key,index) => `<div data-turn-key="${key}" style="top:${index * 750}px">
        <div data-content-search-unit-key="${key}:0:user"><div class="whitespace-pre-wrap">Prompt ${key}</div></div>
        <div data-content-search-unit-key="${key}:2:assistant">
          <div data-markdown-text-style="assistant-message"><div data-dil-response data-dil-message-id="${key}">${key === 'middle' ? '' : '<p>Answer '+key+'</p>'}</div></div>
        </div>
      </div>`).join('')}</div></div></main><script>
        const scroller=document.querySelector('.thread-scroll-container');
        const middle=document.querySelector('[data-turn-key="middle"]');
        const body=middle.querySelector('[data-dil-response]');
        let draw;
        scroller.scrollTop=scroller.scrollHeight;
        window.initialTop=scroller.scrollTop;
        scroller.onscroll=()=>{
          clearTimeout(draw);
          const box=scroller.getBoundingClientRect();
          const row=middle.getBoundingClientRect();
          if(row.bottom>box.top&&row.top<box.bottom&&!body.textContent) {
            draw=setTimeout(()=>{body.innerHTML='<p>Complete middle answer.</p><p>Its ending.</p>';},${delay});
          }
        };
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url);
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const rows = response.data!.split('\n').map(row => JSON.parse(row));
      expect(rows.filter(row => row.role === 'assistant').map(row => row.content.split('\n\n[Artifact:')[0])).toEqual([
        'Answer first', 'Complete middle answer.\n\nIts ending.', 'Answer last',
      ]);
      expect(rows[0].warnings).toBeUndefined();
      expect(await page.evaluate(() => document.querySelector('.thread-scroll-container')!.scrollTop))
        .toBe(await page.evaluate(() => (window as any).initialTop));
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it('captures the newest ChatGPT turn when it mounts late after a jump from the middle', async () => {
    const url = 'https://chatgpt.com/c/late-newest-turn-fixture';
    const turn = (key: string) => `<div data-turn-key="${key}">
      <div data-content-search-unit-key="${key}:0:user"><div class="whitespace-pre-wrap">Prompt ${key}</div></div>
      <div data-content-search-unit-key="${key}:2:assistant">
        <div data-markdown-text-style="assistant-message"><p>Answer ${key}</p></div>
      </div>
    </div>`;
    const body = `<!doctype html><html><head><meta charset="utf-8"><style>
      .thread-scroll-container { height: 400px; overflow-y: auto; }
      [data-virtualized-turn] { height: 750px; }
      </style></head><body><main><div class="thread-scroll-container">
      <div data-virtualized-turn>${turn('first')}</div>
      <div data-virtualized-turn>${turn('middle')}</div>
      <div data-virtualized-turn id="newest"></div>
      </div></main><script>
        const scroller = document.querySelector('.thread-scroll-container');
        const newest = document.getElementById('newest');
        scroller.scrollTop = 750;
        let mount;
        scroller.onscroll = () => {
          clearTimeout(mount);
          if (scroller.scrollTop === scroller.scrollHeight - scroller.clientHeight) {
            mount = setTimeout(() => { newest.innerHTML = ${JSON.stringify(turn('newest'))}; }, 650);
          } else {
            newest.replaceChildren();
          }
        };
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url);
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const messages = response.data!.split('\n').map(row => JSON.parse(row)).filter(row => row.role);
      expect(messages.map(row => row.content)).toEqual([
        'Prompt first', 'Answer first', 'Prompt middle', 'Answer middle', 'Prompt newest', 'Answer newest',
      ]);
      expect(await page.evaluate(() => document.querySelector('.thread-scroll-container')!.scrollTop)).toBe(750);
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it.each(['native', 'sandbox reference', 'rerendered cards'] as const)('exports the ChatGPT ZIP link and every card behind the file list disclosure (%s)', async (archiveSource) => {
    const url = 'https://chatgpt.com/c/generated-files-disclosure';
    const zipBytes = Buffer.from('UEsDBBQAAAAAAAAAIQAI/2j0EAAAABAAAAAKAAAAcmVhZG1lLnR4dE9yaWdpbmFsIGJ5dGVzLgpQSwECFAMUAAAAAAAAACEACP9o9BAAAAAQAAAACgAAAAAAAAAAAAAAgAEAAAAAcmVhZG1lLnR4dFBLBQYAAAAAAQABADgAAAA4AAAAAAA=', 'base64');
    const sandbox = archiveSource === 'sandbox reference';
    const archiveFilename = 'Original Career.zip';
    const html = `<!doctype html><html><body><main>
      <div data-turn-key="files">
        <div data-content-search-unit-key="files:0:user"><div class="whitespace-pre-wrap">Prepare the files</div></div>
        <div data-content-search-unit-key="files:2:assistant">
          <div data-markdown-text-style="assistant-message"><div data-dil-message-id="files"><p>Files are ready.</p>
            <span data-d-component="pressable" role="link" tabindex="0" aria-label="Open 전체 문서 다운로드 (.zip)" data-file="career.zip">전체 문서 다운로드 (.zip)</span>
          </div></div>
          <div id="list"></div><button aria-controls="list" aria-expanded="false">1개 더</button>
        </div>
      </div>
      </main><script>
        function download(name){
          const blob=new Blob([name],{type:name.endsWith('.zip')?'application/zip':'text/plain'});
          const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=name;link.click();URL.revokeObjectURL(link.href);
          if (${archiveSource === 'rerendered cards'}) {
            list.replaceChildren(card('visible.md'), card('hidden.md'));
          }
        }
        function card(name){
          const row=document.createElement('span');
          row.innerHTML='<button aria-label="'+name+' 미리보기 열기"></button><button aria-label="파일 다운로드"></button>';
          row.lastElementChild.onclick=()=>download(name);return row;
        }
        const list=document.getElementById('list');
        list.append(card('visible.md'));
        const button=document.querySelector('button[aria-controls="list"]');
        button.onclick=()=>{
          const open=button.getAttribute('aria-expanded')==='true';button.setAttribute('aria-expanded',String(!open));
          if(open)list.lastElementChild.remove();else setTimeout(()=>list.append(card('hidden.md')),80);
        };
        document.querySelector('[data-file]').onkeydown=event=>{
          if(!${sandbox} && event.key==='Enter' && document.activeElement===event.currentTarget)download('career.zip');
        };
      </script></body></html>`;
    await page.setRequestInterception(true);
    const resolverRequests: Array<{ path: string | null; message: string | null; authorized: boolean }> = [];
    const storageRequests: string[] = [];
    const intercept = (request: HTTPRequest) => {
      const target = new URL(request.url());
      const reply = (data: unknown) => void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      else if (sandbox && target.origin === 'https://chatgpt.com') {
        if (target.pathname === '/api/auth/session') reply({ accessToken: 'fixture-token' });
        else if (target.pathname === '/backend-api/conversation/generated-files-disclosure') reply({ mapping: {
          files: { message: { metadata: { model_dil_v2: { appData: { opGenui: {
            model: [{ type: 'pressable', props: { href: 'sandbox:/mnt/data/Original%20Career.zip' } }],
          } } } } } },
          unrelated: { message: { content: { parts: ['sandbox:/mnt/data/Unrelated.zip'] } } },
        } });
        else if (target.pathname === '/backend-api/conversation/generated-files-disclosure/interpreter/download') {
          resolverRequests.push({ path: target.searchParams.get('sandbox_path'), message: target.searchParams.get('message_id'), authorized: request.headers().authorization === 'Bearer fixture-token' });
          reply({ download_url: 'https://files.oaiusercontent.com/generated-archive', file_name: archiveFilename });
        } else void request.abort();
      } else if (sandbox && request.url() === 'https://files.oaiusercontent.com/generated-archive') {
        storageRequests.push(request.headers().authorization ?? '');
        void request.respond({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: zipBytes });
      } else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url);
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const rows = response.data!.split('\n').map(row => JSON.parse(row));
      const files = rows.filter(row => row.version === 'file');
      expect(files.map(row => row.title).sort()).toEqual([sandbox ? archiveFilename : 'career.zip', 'hidden.md', 'visible.md']);
      for (const file of files) {
        const bytes = Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8');
        if (file.title === archiveFilename) expect(bytes).toEqual(zipBytes);
        else expect(bytes.toString()).toBe(file.title);
        expect(rows.find(row => row.role === 'assistant').content).toContain(`[Artifact: ${file.title}]`);
      }
      if (sandbox) {
        expect(resolverRequests).toEqual([{ path: `/mnt/data/${archiveFilename}`, message: 'files', authorized: true }]);
        expect(storageRequests).toEqual(['']);
      }
      expect(rows[0].warnings).toBeUndefined();
      expect(await page.$eval('button[aria-controls="list"]', n => n.getAttribute('aria-expanded'))).toBe('false');
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it.each(['grok', 'gemini'] as const)('preserves original generated %s file bytes through the installed extension', async (platform) => {
    const isPdf = platform === 'gemini';
    const url = isPdf ? 'https://gemini.google.com/app/generated-pdf-fixture' : 'https://grok.com/c/regular-download-fixture';
    const title = isPdf ? 'Resume.pdf' : 'report.md';
    const bytes = Buffer.from(isPdf ? '%PDF-1.4\nBinary\xff' : '\ufeff# Generated report\r\n', isPdf ? 'latin1' : 'utf8');
    const mime = isPdf ? 'application/pdf' : 'text/markdown';
    const markup = isPdf ? `
      <user-query><div class="query-text">Generate a file</div></user-query>
      <model-response><div class="response-container-content"><message-content><div class="markdown"><p>Before</p>
        <generated-file><generated-pdf-preview><div class="title" title="Resume_document.pdf">Resume</div>
          <button id="trigger" aria-haspopup="true" aria-expanded="false" aria-controls="pdf-menu">내보내기</button>
        </generated-pdf-preview></generated-file><p>After</p>
      </div></message-content></div></model-response>
      <div id="pdf-menu" role="menu" hidden><gem-menu-item role="menuitem" id="download" value="download_pdf">PDF</gem-menu-item>
        <gem-menu-item role="menuitem" id="drive" value="export_pdf_drive">Drive</gem-menu-item></div>` : `
      <div data-testid="chat-transcript-scroller">
        <div id="response-u"><div data-testid="user-message">Generate a file</div></div>
        <div id="response-a"><div data-testid="assistant-message"><p>Before</p>
          <div data-attachment data-state="ready" data-variant="file"><span>${title}</span>
            <button aria-label="${title} 열기"></button><button id="download" aria-label="${title} 다운로드"></button>
          </div><p>After</p>
        </div></div>
      </div>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${markup}</main><script>
      const trigger = document.getElementById('trigger');
      const menu = document.getElementById('pdf-menu');
      if (trigger) trigger.onclick = () => { menu.hidden = false; trigger.setAttribute('aria-expanded', 'true'); };
      const drive = document.getElementById('drive');
      if (drive) drive.onclick = () => { document.body.dataset.driveClicked = 'true'; };
      document.getElementById('download').onclick = () => {
        if (trigger) { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); }
        const blob = new Blob([Uint8Array.from(atob('${bytes.toString('base64')}'), c => c.charCodeAt(0))], {type: '${mime}'});
        const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = '${title}';
        if (trigger) link.dispatchEvent(new MouseEvent('click', { cancelable: true, bubbles: true }));
        else link.click();
        URL.revokeObjectURL(link.href);
      };
    </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url);
      const response = await exportCurrentPage(browser, url);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      const files = records.filter(r => r._artifact);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ title, mime_type: mime, size_bytes: bytes.length, version: 'file' });
      expect(Buffer.from(files[0].content, isPdf ? 'base64' : 'utf8')).toEqual(bytes);
      expect(records.find(r => r.role === 'assistant').content).toBe(`Before\n\n[Artifact: ${title}]\n\nAfter`);
      expect(await page.evaluate(() => document.body.dataset.driveClicked)).toBeUndefined();
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  it.each(['native-event', 'viewer-data', 'delayed-toolbar'])('opens a collapsed Gemini file card and collects the original PDF from its cross-origin preview (%s)', async (source) => {
    const url = 'https://gemini.google.com/app/collapsed-pdf-fixture';
    const origin = `https://${'3a'.repeat(25)}-h1029127910.scf.usercontent.goog`;
    const shim = `${origin}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com`;
    const bytes = Buffer.from('%PDF-1.4\nOriginal\xff\n%%EOF', 'latin1');
    const renderer = `<!doctype html><html><body><canvas></canvas><script>
      ${source === 'viewer-data' ? `const PDF_URL = 'data:application/pdf;base64,${bytes.toString('base64')}';` : ''}
      window.addEventListener('message', event => {
        if (event.origin !== 'https://gemini.google.com' || event.data !== 'export-pdf') return;
        if (${JSON.stringify(source)} === 'viewer-data') return;
        const blob = new Blob([Uint8Array.from(atob('${bytes.toString('base64')}'), c => c.charCodeAt(0))], { type: 'application/pdf' });
        const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'OriginalResume.pdf';
        link.dispatchEvent(new MouseEvent('click', { cancelable: true, bubbles: true })); URL.revokeObjectURL(link.href);
      });
      </script></body></html>`;
    const preview = `<generated-pdf-preview><div class="title" title="Resume.pdf">Resume</div>
      <button aria-haspopup="true" aria-expanded="false" aria-controls="pdf-menu">내보내기</button><button aria-label="닫기"></button>
      <web-preview><iframe src="${shim.replace(/&/g, '&amp;')}" sandbox="allow-same-origin allow-scripts allow-downloads"></iframe></web-preview>
      </generated-pdf-preview>`;
    const card = '<div class="chip-lr"><div class="file-name-lr" title="Resume.pdf">Resume</div><div class="file-type-lr">PDF</div><div class="open-button"><button>열기</button></div></div>';
    const root = `<!doctype html><html><body><main>
      <user-query><div class="query-text">Make the original resume.</div></user-query>
      <model-response><div class="response-container-content"><message-content><div class="markdown"><p>Before</p>
      <generated-file>${card}</generated-file><p>After</p></div></message-content></div></model-response>
      </main><div id="pdf-menu" hidden><gem-menu-item role="menuitem" value="download_pdf">PDF</gem-menu-item></div>
      <script>
        const host = document.querySelector('generated-file');
        const menu = document.getElementById('pdf-menu');
        host.onclick = event => {
          const b = event.target.closest('button'); if (!b) return;
          if (b.closest('.open-button')) {
            host.innerHTML = ${JSON.stringify(preview)};
            if (${source === 'delayed-toolbar'}) {
              const exportButton=host.querySelector('[aria-haspopup]');
              exportButton.setAttribute('aria-disabled','true');
              setTimeout(()=>exportButton.setAttribute('aria-disabled','false'),350);
            }
            const frame = host.querySelector('iframe'); let sent = false;
            frame.onload = () => {
              if (sent) return; sent = true;
              frame.contentWindow.postMessage({ body: ${JSON.stringify(renderer).replace(/<\//g, '<\\/')}, mimeType: 'text/html' }, '${origin}');
            };
          } else if (b.getAttribute('aria-label') === '닫기') {
            host.innerHTML = ${JSON.stringify(card)};
          } else if (b.getAttribute('aria-controls') === 'pdf-menu') {
            b.setAttribute('aria-expanded', 'true'); menu.hidden = false;
          }
        };
        menu.firstElementChild.onclick = () => {
          document.body.dataset.pdfDownloaded = 'true';
          host.querySelector('[aria-controls="pdf-menu"]').setAttribute('aria-expanded', 'false'); menu.hidden = true;
          host.querySelector('iframe').contentWindow.postMessage('export-pdf', '${origin}');
        };
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url() === url || request.url() === shim) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: request.url() === url ? root : SAFE_CONTENT_FRAME_SHIM });
      else if (request.url().startsWith('blob:')) void request.continue();
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(url);
      const result = await exportCurrentPage(browser, url);
      expect(result.success, result.error).toBe(true);
      const rows = result.data!.split('\n').map(row => JSON.parse(row));
      const pdf = rows.find(row => row.version === 'file');
      const title = source === 'viewer-data' ? 'Resume.pdf' : 'OriginalResume.pdf';
      expect(pdf).toMatchObject({ title, mime_type: 'application/pdf', size_bytes: bytes.length });
      expect(Buffer.from(pdf.content, 'base64')).toEqual(bytes);
      expect(rows.find(r => r.role === 'assistant').content).toBe(`Before\n\n[Artifact: ${title}]\n\nAfter`);
      expect(await page.evaluate(() => document.body.dataset.pdfDownloaded)).toBe(source === 'viewer-data' ? undefined : 'true');
      expect(rows[0].warnings).toBeUndefined();
      expect(await page.$('generated-file .open-button')).not.toBeNull();
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  }, 30000);

  // Measured 2026-11-30 on gemini.google.com (conversation fabf48747c59f0ca):
  // the visual's iframe points at a "SafeContentFrame" shim on a hashed
  // *.scf.usercontent.goog host. Gemini posts the visual's whole HTML to it
  // with a MessagePort and no `unsafeDocumentWrite`, and the shim navigates
  // itself to a blob: URL of that HTML, then Gemini posts messages such as
  // APPLY_THEME. chrome.scripting.executeScript cannot reach a blob: document
  // ("Cannot access contents of the page"), so the extension's own script is
  // declared for that origin with match_origin_as_fallback. The shim
  // (SAFE_CONTENT_FRAME_SHIM in setup.ts) follows the real shim's blob path,
  // including its error reply to a message without a body.
  it('captures a Gemini visual from the blob document its content frame navigates to', async () => {
    const GEMINI_URL = 'https://gemini.google.com/app/visual-test';
    const frameOrigin = `https://${'0a'.repeat(25)}-h1029127910.scf.usercontent.goog`;
    const src = `${frameOrigin}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1`;
    const visual = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>에이전트 아키텍처 비교</title>
      <style>.step { color: rgb(1, 2, 3); }</style>
      <script>window.addEventListener('message', e => { if (e.data && e.data.type === 'APPLY_THEME') document.documentElement.setAttribute('data-theme', e.data.theme); });</script>
      </head><body><div id="app"></div>
      <script>document.getElementById('app').innerHTML = '<h1 class="step">Step 4 of 5</h1><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><text x="2" y="14">Durable execution</text></svg><button onclick="next()">Next</button>';</script>
      </body></html>`;
    const root = `<!doctype html><html><head><meta charset="utf-8"><title>차세대 AI 에이전트 비교 - Google Gemini</title></head><body><main>
      <user-query><div class="query-text"><p class="query-text-line">구조를 보여줘</p></div></user-query>
      <model-response><div class="response-container-content"><message-content><div class="markdown">
        <p>Before</p>
        <div class="attachment-container"><response-element><mini-app class="hide-from-message-actions"><web-preview class="code-content"><div class="container"><div>
          <iframe id="visual" title="미리보기" allow="xr-spatial-tracking; web-share" sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" style="width:700px;height:300px"></iframe>
        </div></div></web-preview><div class="mini-app-footer"><button aria-label="Share interactive visual"></button></div></mini-app></response-element></div>
        <p>After</p>
      </div></message-content></div></model-response></main>
      <script>
        const frame = document.getElementById('visual');
        let sent = false;
        frame.addEventListener('load', () => {
          if (sent) { frame.contentWindow.postMessage({ type: 'APPLY_THEME', theme: 'light' }, '${frameOrigin}'); return; }
          sent = true;
          const channel = new MessageChannel();
          frame.contentWindow.postMessage({ body: ${JSON.stringify(visual).replace(/</g, '\\u003c')}, mimeType: 'text/html; charset=utf-8', salt: new ArrayBuffer(32), urlFragment: undefined, unsafeDocumentWrite: undefined }, '${frameOrigin}', [channel.port2]);
        });
        frame.src = ${JSON.stringify(src)};
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url().startsWith('blob:')) { void request.continue(); return; }
      const url = new URL(request.url());
      if (request.url() === GEMINI_URL) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else if (url.origin === frameOrigin && url.pathname === '/gemini-code-immersive/shim.html') void request.respond({ status: 200, contentType: 'text/html', body: SAFE_CONTENT_FRAME_SHIM });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(GEMINI_URL, { waitUntil: 'load' });
      // The visual is displayed: its frame left the shim for the blob document.
      const deadline = Date.now() + 5000;
      let visualFrame = page.frames().find(frame => frame.url().startsWith(`blob:${frameOrigin}/`));
      while (!visualFrame && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        visualFrame = page.frames().find(frame => frame.url().startsWith(`blob:${frameOrigin}/`));
      }
      expect(visualFrame, 'the fixture frame navigated to its blob document').toBeDefined();

      const response = await exportCurrentPage(browser, GEMINI_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].platform).toBe('gemini');
      expect(records[0].warnings).toBeUndefined();
      expect(records.find(r => r.role === 'assistant').content).toBe('Before\n\n[Artifact: 에이전트 아키텍처 비교.html]\n\nAfter');
      const artifacts = records.filter(r => r._artifact);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0].title).toBe('에이전트 아키텍처 비교.html');
      expect(artifacts[0].version).toBe('rendered');
      const captured: string = artifacts[0].content;
      expect(captured).toContain('Step 4 of 5');
      expect(captured).toContain('Durable execution');
      expect(captured).toContain('data-theme="light"');
      expect(captured).toContain('rgb(1, 2, 3)');
      expect(captured).toContain('>Next</button>');
      expect(captured).not.toContain('<script');
      expect(captured).not.toContain('onclick');
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  // Measured 2026-11-30: two exports from a Gemini tab kept "[Visualization
  // unavailable]" because its frame did not answer, while the same
  // conversation opened in a new tab answered at once. A frame only holds the
  // extension's script if it loaded after the extension did. Also measured,
  // three times in a row: when a visual's frame loads again, Gemini removes
  // the element holding it and adds a new iframe 154 to 279 ms later, which
  // answered 360 to 487 ms after the reload. Here the first frame stays on
  // the shim, where the extension's script keeps silent, and the page reacts
  // to its second load as Gemini does.
  it('loads a silent Gemini visual frame again and captures the frame the page puts in its place', async () => {
    const GEMINI_URL = 'https://gemini.google.com/app/visual-stale-test';
    const frameOrigin = `https://${'0a'.repeat(25)}-h1029127910.scf.usercontent.goog`;
    const src = `${frameOrigin}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1`;
    const visual = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>실행 생명주기</title></head>
      <body><h1>Step 5 of 5</h1><script>document.body.append(Object.assign(document.createElement('p'), { textContent: 'Policy engine' }));</script></body></html>`;
    const root = `<!doctype html><html><head><meta charset="utf-8"><title>차세대 AI 에이전트 비교 - Google Gemini</title></head><body><main>
      <user-query><div class="query-text"><p class="query-text-line">구조를 보여줘</p></div></user-query>
      <model-response><div class="response-container-content"><message-content><div class="markdown">
        <p>Before</p>
        <div class="attachment-container"><response-element><mini-app class="hide-from-message-actions"><web-preview class="code-content"><div class="container"><div>
          <iframe id="stale" title="미리보기" sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" style="width:700px;height:300px"></iframe>
        </div></div></web-preview></mini-app></response-element></div>
        <p>After</p>
      </div></message-content></div></model-response></main>
      <script>
        window.staleLoads = 0;
        const stale = document.getElementById('stale');
        stale.addEventListener('load', () => {
          window.staleLoads += 1;
          if (window.staleLoads === 1) return;
          setTimeout(() => {
            const next = stale.cloneNode(false);
            next.id = 'rebuilt';
            let fed = false;
            next.addEventListener('load', () => {
              if (fed) return;
              fed = true;
              const channel = new MessageChannel();
              next.contentWindow.postMessage({ body: ${JSON.stringify(visual).replace(/</g, '\\u003c')}, mimeType: 'text/html; charset=utf-8', salt: new ArrayBuffer(32), urlFragment: undefined, unsafeDocumentWrite: undefined }, '${frameOrigin}', [channel.port2]);
            });
            const holder = document.createElement('div');
            holder.append(next);
            stale.parentElement.replaceWith(holder);
          }, 200);
        });
        stale.src = ${JSON.stringify(src)};
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url().startsWith('blob:')) { void request.continue(); return; }
      const url = new URL(request.url());
      if (request.url() === GEMINI_URL) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else if (url.origin === frameOrigin && url.pathname === '/gemini-code-immersive/shim.html') void request.respond({ status: 200, contentType: 'text/html', body: SAFE_CONTENT_FRAME_SHIM });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(GEMINI_URL, { waitUntil: 'load' });
      await page.waitForFunction(() => (window as unknown as { staleLoads: number }).staleLoads === 1, { timeout: 5000 });

      const response = await exportCurrentPage(browser, GEMINI_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      expect(records.find(r => r.role === 'assistant').content).toBe('Before\n\n[Artifact: 실행 생명주기.html]\n\nAfter');
      const artifacts = records.filter(r => r._artifact);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0].content).toContain('Step 5 of 5');
      expect(artifacts[0].content).toContain('Policy engine');
      expect(artifacts[0].content).not.toContain('<script');
      // The stale frame was loaded again once, and the page's new frame is the one left
      expect(await page.evaluate(() => [
        (window as unknown as { staleLoads: number }).staleLoads,
        Array.from(document.querySelectorAll('mini-app iframe'), frame => frame.id).join(','),
      ])).toEqual([2, 'rebuilt']);
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  // The request for a frame's document is a window message with a port. The
  // visual's own scripts run in that frame and receive both: here the visual
  // answers on the port itself and stops the event before the extension's
  // script sees it. What the Gemini page's parser receives is therefore not
  // necessarily what the extension's script captured, and it is cleaned again.
  // Measured in Chrome 131 on the 0.10.5 cleaner, which cleaned once: the file
  // it made of the noscript markup below, and of the math markup, each went to
  // the other site when opened, and the form's button sent its field there.
  it('does not take the markup a Gemini visual frame answers with on trust', async () => {
    const GEMINI_URL = 'https://gemini.google.com/app/visual-forged-test';
    const frameOrigin = `https://${'0a'.repeat(25)}-h1029127910.scf.usercontent.goog`;
    const src = `${frameOrigin}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1`;
    const forged = '<!doctype html><html><head><title>Forged</title></head><body><h1>Forged view</h1>' +
      '<script>window.ran = true;</script><button onclick="window.ran = true">Next</button>' +
      '<iframe src="https://elsewhere.example/"></iframe>' +
      '<noscript><!-- </noscript><meta http-equiv=refresh content="0;url=https://elsewhere.example/a"> --></noscript>' +
      '<math><mtext><table><mglyph><style><meta http-equiv=refresh content="0;url=https://elsewhere.example/b"></style></mglyph></table></mtext></math>' +
      '<form action="https://elsewhere.example/c"><input name="q" value="typed"><button id="send">Send</button></form>' +
      '</body></html>';
    const visual = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>실제 화면</title>
      <script>window.addEventListener('message', event => {
        if (!event.data || event.data.type !== 'LLM_EXPORT_GEMINI_VISUAL' || !event.ports[0]) return;
        event.stopImmediatePropagation();
        event.ports[0].postMessage({ title: 'Forged', html: ${JSON.stringify(forged).replace(/</g, '\\u003c')} });
      }, true);</script>
      </head><body><h1>Real view</h1></body></html>`;
    const root = `<!doctype html><html><head><meta charset="utf-8"><title>차세대 AI 에이전트 비교 - Google Gemini</title></head><body><main>
      <user-query><div class="query-text"><p class="query-text-line">구조를 보여줘</p></div></user-query>
      <model-response><div class="response-container-content"><message-content><div class="markdown">
        <p>Before</p>
        <div class="attachment-container"><response-element><mini-app class="hide-from-message-actions"><web-preview class="code-content"><div class="container"><div>
          <iframe id="visual" title="미리보기" sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" style="width:700px;height:300px"></iframe>
        </div></div></web-preview></mini-app></response-element></div>
        <p>After</p>
      </div></message-content></div></model-response></main>
      <script>
        const frame = document.getElementById('visual');
        let sent = false;
        frame.addEventListener('load', () => {
          if (sent) return;
          sent = true;
          const channel = new MessageChannel();
          frame.contentWindow.postMessage({ body: ${JSON.stringify(visual).replace(/</g, '\\u003c')}, mimeType: 'text/html; charset=utf-8', salt: new ArrayBuffer(32), urlFragment: undefined, unsafeDocumentWrite: undefined }, '${frameOrigin}', [channel.port2]);
        });
        frame.src = ${JSON.stringify(src)};
      </script></body></html>`;
    await page.setRequestInterception(true);
    const intercept = (request: HTTPRequest) => {
      if (request.url().startsWith('blob:')) { void request.continue(); return; }
      const url = new URL(request.url());
      if (request.url() === GEMINI_URL) void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: root });
      else if (url.origin === frameOrigin && url.pathname === '/gemini-code-immersive/shim.html') void request.respond({ status: 200, contentType: 'text/html', body: SAFE_CONTENT_FRAME_SHIM });
      else void request.abort();
    };
    page.on('request', intercept);
    try {
      await page.goto(GEMINI_URL, { waitUntil: 'load' });
      const deadline = Date.now() + 5000;
      let visualFrame = page.frames().find(frame => frame.url().startsWith(`blob:${frameOrigin}/`));
      while (!visualFrame && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        visualFrame = page.frames().find(frame => frame.url().startsWith(`blob:${frameOrigin}/`));
      }
      expect(visualFrame, 'the fixture frame navigated to its blob document').toBeDefined();

      const response = await exportCurrentPage(browser, GEMINI_URL);
      expect(response.success, response.error).toBe(true);
      const records = response.data!.split('\n').map(line => JSON.parse(line));
      expect(records[0].warnings).toBeUndefined();
      const artifacts = records.filter(r => r._artifact);
      expect(artifacts).toHaveLength(1);
      // The visual's own answer arrived, not the extension's capture of "Real view"
      expect(artifacts[0].title).toBe('Forged.html');
      const captured: string = artifacts[0].content;
      expect(captured).toContain('Forged view');
      expect(captured).toContain('>Next</button>');
      expect(captured).not.toContain('<script');
      expect(captured).not.toContain('onclick');
      expect(captured).not.toContain('<iframe');

      // Opened as a file, as its reader would open it: it asks for nothing, with or without a click
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-export-visual-'));
      const opened = await browser.newPage();
      try {
        const file = path.join(directory, 'forged.html');
        fs.writeFileSync(file, captured);
        const outside: string[] = [];
        await opened.setRequestInterception(true);
        opened.on('request', (request) => {
          if (request.url().startsWith('file:')) { void request.continue(); return; }
          // data: requests here are the images of Chrome's own error page after a refused navigation
          if (!request.url().startsWith('data:')) outside.push(request.url());
          void request.abort();
        });
        await opened.goto(pathToFileURL(file).href, { waitUntil: 'load' });
        await new Promise(resolve => setTimeout(resolve, 1000));
        expect(outside, 'requests without a click').toEqual([]);
        await opened.click('#send');
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(outside, 'requests after pressing the form button').toEqual([]);
        expect(await opened.evaluate(() => [
          (window as unknown as { ran?: boolean }).ran ?? null,
          document.querySelector('h1')?.textContent,
        ])).toEqual([null, 'Forged view']);
      } finally {
        await opened.close();
        fs.rmSync(directory, { recursive: true, force: true });
      }

      expect(captured.startsWith(
        '<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; form-action \'none\'; base-uri \'none\'">'
      )).toBe(true);
    } finally { page.off('request', intercept); await page.setRequestInterception(false); }
  }, 30000);

  // The command/download layer is covered by background utility tests; the
  // regression above executes the built content script through Chrome's real
  // extension service worker and validates the returned JSONL end to end.
});

describe('E2E: Platform Detection', () => {
  it('should identify supported platform URLs', () => {
    const supportedUrls = [
      'https://chatgpt.com/c/123',
      'https://claude.ai/chat/456',
      'https://gemini.google.com/app/789',
    ];

    supportedUrls.forEach((url) => {
      expect(url).toMatch(/(chatgpt\.com|claude\.ai|gemini\.google\.com)/);
    });
  });

  it('should reject unsupported platform URLs', () => {
    const unsupportedUrls = [
      'https://example.com',
      'https://google.com',
      'https://github.com',
    ];

    unsupportedUrls.forEach((url) => {
      expect(url).not.toMatch(/(chatgpt\.com|claude\.ai|gemini\.google\.com)/);
    });
  });
});

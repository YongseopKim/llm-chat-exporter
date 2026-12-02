import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatGPTParser } from '../../../src/content/parsers/chatgpt';
import { createDOMFromHTML } from './shared/fixtures';
import { buildJsonl } from '../../../src/content/serializer';

// Reduced from the observed chatgpt.com/c/6ab8f152-73c4-83e9-9ed1-9e99736dc186 DOM.
// Its old data-turn, data-message-author-role, conversation-turn, and .markdown
// markers are absent. One data-turn-key contains both a user and assistant message.
function pair(key: string, position: number): string {
  return `
    <div data-turn-key="${key}">
      <div data-content-search-turn-key="fallback-turn-${position}">
        <div data-content-search-unit-key="fallback-turn-${position}:0:user">
          <div data-user-message-bubble="true">
            <div class="whitespace-pre-wrap">User ${position}</div>
          </div>
        </div>
        <div data-content-search-unit-key="fallback-turn-${position}:2:assistant"
             data-chatgpt-search-message-ids="answer-${position}">
          <h4 class="sr-only" data-conversation-role="assistant">ChatGPT answer:</h4>
          <div data-chatgpt-selection-message-id="answer-${position}">
            <div data-markdown-text-style="assistant-message">
              <p>Assistant ${position}</p><pre><code>code ${position}</code></pre>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

describe('ChatGPTParser - current ChatGPT DOM', () => {
  let originalDocument: Document;
  let originalWindow: Window & typeof globalThis;

  beforeEach(() => {
    originalDocument = global.document;
    originalWindow = global.window;
    const doc = createDOMFromHTML(
      `<html><body>${pair('stable-a', 0)}${pair('stable-b', 1)}</body></html>`,
      'https://chatgpt.com/c/current-dom-regression'
    );
    global.document = doc as any;
    global.window = doc.defaultView as any;
    global.window.scrollTo = () => {};
  });

  afterEach(() => {
    vi.restoreAllMocks();
    global.document = originalDocument;
    global.window = originalWindow;
  });

  it('collects mixed legacy and current turns without duplicating nested role nodes', () => {
    document.body.innerHTML = `<section data-turn="assistant" data-turn-id="legacy"><div data-message-author-role="assistant"><div class="markdown">Legacy</div></div></section>${pair('current', 1)}`;
    const parser = new ChatGPTParser();
    expect(parser.getMessageNodes().map(node => parser.parseNode(node).role)).toEqual(['assistant', 'user', 'assistant']);
  });

  it('keeps an attachment-only prompt and an empty identified answer outside search-unit wrappers', async () => {
    // A compatibility fixture using the existing heading, bubble and message-ID
    // attributes. The live attachment omission is known; its exact wrapper is
    // not available in the saved export.
    document.body.innerHTML = `${pair('before', 0)}<div data-turn-key="files">
      <div><h4 class="sr-only" data-conversation-role="user">You said:</h4>
        <div data-user-message-bubble><button>붙여넣은 텍스트(1)(10).txt</button></div>
      </div>
      <div><h4 class="sr-only" data-conversation-role="assistant">ChatGPT said:</h4>
        <div data-chatgpt-search-message-ids="empty-answer"></div>
      </div></div>${pair('after', 2)}`;
    const parser = new ChatGPTParser();
    const conversation = await parser.readConversation();
    const rows = (await buildJsonl(conversation.messages, { platform: 'chatgpt', url: window.location.href, exported_at: '2026-11-05' })).split('\n').map(row => JSON.parse(row));
    expect(rows.filter(row => row.role).map(row => [row.role, row.content])).toEqual([
      ['user', 'User 0'], ['assistant', 'Assistant 0\n\n```\ncode 0\n```'],
      ['user', '[File: 붙여넣은 텍스트(1)(10).txt]'], ['assistant', ''],
      ['user', 'User 2'], ['assistant', 'Assistant 2\n\n```\ncode 2\n```'],
    ]);
  });

  it('keeps the pasted-text file when its card is next to an empty user search unit', async () => {
    document.body.innerHTML = `<div data-turn-key="attached-prompt">
      <h4 class="sr-only" data-conversation-role="user">You said:</h4>
      <div class="group/user-message">
        <span><button aria-label="붙여넣은 텍스트(1)(5).txt"></button></span>
        <div data-content-search-unit-key="paired:0:user"></div>
      </div>
      <div data-content-search-unit-key="paired:2:assistant">
        <div data-markdown-text-style="assistant-message"><p>Answer body</p><button aria-label="generated.pdf"></button></div>
      </div>
    </div>`;
    const conversation = await new ChatGPTParser().readConversation();
    const output = await buildJsonl(conversation.messages, { platform: 'chatgpt', url: window.location.href, exported_at: '2026-12-02' });
    const rows = output.split('\n').map(row => JSON.parse(row));
    expect(rows.filter(row => row.role === 'user').map(row => row.content)).toEqual(['[File: 붙여넣은 텍스트(1)(5).txt]']);
  });

  it('preserves generated file names and warns when the page hides their download URLs', async () => {
    document.body.innerHTML = `<div data-turn-key="files"><div data-content-search-unit-key="t:2:assistant"><div data-markdown-text-style="assistant-message">Download the results.</div>
      <button aria-label="crypto_etf_backtest_partial_2024_2026.xlsx 미리보기 열기"></button>
      <button aria-label="crypto_etf_backtest_reproduce.py 미리보기 열기"></button></div></div>`;
    const result = await new ChatGPTParser().readConversation();
    const rows = (await buildJsonl(result.messages, { platform: 'chatgpt', url: window.location.href, exported_at: '2026-11-05', warnings: result.warnings }, result.artifacts)).split('\n').map(row => JSON.parse(row));
    expect(rows[1].content).toContain('[Artifact: crypto_etf_backtest_partial_2024_2026.xlsx]');
    expect(rows[1].content).toContain('[Artifact: crypto_etf_backtest_reproduce.py]');
    expect(rows[0].warnings).toEqual([
      expect.stringContaining('crypto_etf_backtest_partial_2024_2026.xlsx'),
      expect.stringContaining('crypto_etf_backtest_reproduce.py'),
    ]);
  });

  it('exports a generated binary file while leaving user attachment downloads alone', async () => {
    document.body.innerHTML = `<div data-turn-key="downloads">
      <div data-content-search-unit-key="t:0:user"><div class="whitespace-pre-wrap">Use the attachment</div><a href="/uploaded" download="private.zip">private.zip</a></div>
      <div data-content-search-unit-key="t:2:assistant"><div data-markdown-text-style="assistant-message">Results</div><a href="/generated" download="results.xlsx">Workbook</a></div></div>`;
    const original = new Uint8Array([0x50, 0x4b, 3, 4, 255, 0, 128]);
    const fetch = vi.spyOn(global, 'fetch').mockResolvedValue(new Response(original, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } }));
    const result = await new ChatGPTParser().readConversation();
    const rows = (await buildJsonl(result.messages, { platform: 'chatgpt', url: window.location.href, exported_at: '2026-11-05' }, result.artifacts)).split('\n').map(row => JSON.parse(row));
    const file = rows.find(row => row._artifact);
    expect(file.title).toBe('results.xlsx');
    expect(file.encoding).toBe('base64');
    expect(Buffer.from(file.content, 'base64')).toEqual(Buffer.from(original));
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe('https://chatgpt.com/generated');
    expect(result.warnings).toEqual([]);
  });

  it('keeps an explicitly empty assistant body', () => {
    document.body.innerHTML = '<section data-turn="assistant" data-turn-id="empty"><div class="markdown"></div></section>';
    const parser = new ChatGPTParser();
    expect(parser.getMessageNodes().map(node => parser.parseNode(node))).toEqual([{ role: 'assistant', contentHtml: '' }]);
  });

  // Reduced from the user's 2026-10-14 conversation: the image answer has
  // an assistant heading and a message ID, but no search-unit wrapper.
  it('keeps an image-only assistant answer between current text turns without duplicating either prompt', async () => {
    document.body.innerHTML = `${pair('before', 0)}<div data-turn-key="image-turn">
      <div data-content-search-unit-key="t:0:user"><div data-user-message-bubble><div class="whitespace-pre-wrap">Draw the participants</div></div></div>
      <div><h4 class="sr-only" data-conversation-role="assistant">ChatGPT answer:</h4>
        <div data-chatgpt-search-message-ids="image-answer"><button data-testid="generated-image-preview"><img alt="Generated diagram" src="blob:https://chatgpt.com/generated"></button></div>
      </div></div>${pair('after', 2)}`;
    vi.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, blob: async () => new Blob(['diagram'], { type: 'image/png' }) }) as Response);
    const conversation = await new ChatGPTParser().readConversation();
    expect(conversation.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    const rows = (await buildJsonl(conversation.messages, { platform: 'chatgpt', url: window.location.href, exported_at: '2026-10-14' })).split('\n').map(JSON.parse);
    expect(rows[4].content).toContain('![Generated diagram](data:image/png;base64,');
    expect(conversation.warnings).toEqual([]);
  });

  it('finds and reads each message in order with its full body', async () => {
    const parser = new ChatGPTParser();
    const conversation = await parser.readConversation();

    expect(conversation.messages.map((m) => m.role)).toEqual([
      'user', 'assistant', 'user', 'assistant',
    ]);
    expect(conversation.messages.map((m) => m.contentHtml.trim())).toEqual([
      '<div data-export-verbatim="">User 0</div>', '<p>Assistant 0</p><pre><code>code 0</code></pre>',
      '<div data-export-verbatim="">User 1</div>', '<p>Assistant 1</p><pre><code>code 1</code></pre>',
    ]);
    expect(conversation.warnings).toEqual([]);
  });

  // Reduced from chatgpt.com/g/g-p-6abfe4fae.../c/6ac0b518-62d0-83ec-8eb6-12d1a217baed
  // (2026-10-03). ChatGPT shows a typed prompt unrendered, with line breaks
  // kept by white-space: pre-wrap, and splits out only its fenced code block.
  // The prompt's text held 670 line breaks; the export kept 87, and the
  // 26,801 characters after the code block became a single escaped line.
  it('exports a typed prompt exactly as written, with its line breaks and Markdown characters', async () => {
    const before = [
      '맨 아래에 위치한 글 내용을 봐줘. ',
      '내가 원하는 건 "BASE" 이야.',
      '',
      '---',
      '',
      '## 원하는 프레임워크 최종 템플릿',
      '',
      '### 조건부 평가(==Valuation)',
      '',
      '---',
      '',
      '',
    ].join('\n');
    const code = "# Uptober 워치리스트\n\n| 티커 | 가격 |\n|---|---:|\n\n```sh\npython3 - <<'PY'\nprint(1)\nPY";
    const after = [
      '',
      '',
      '모델의 연환산액은 [저장본](../pages/defillama.md)과 *다르다*.',
      '',
      '| 티커 | 확인할 원문 |',
      '|---|---|',
      '| NMR | 매출_원문 \\| 공시 |',
      '',
      '## 개정에서 바뀐 판단',
      '',
      '1. 첫째',
      '   - 들여쓴 항목',
      '',
    ].join('\n');
    const escape = (value: string) =>
      value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const doc = createDOMFromHTML(
      `<html><body><div data-turn-key="typed"><div data-content-search-turn-key="t">
        <div data-content-search-unit-key="t:0:user"><div data-user-message-bubble="true"><div class="whitespace-pre-wrap">${escape(before)}<div data-markdown-copy="code-block" data-theme="dark"><div data-markdown-copy="exclude"><div></div><div><div><span data-state="closed"><button type="button" aria-label="복사" inert="" aria-hidden="true"><svg></svg></button></span></div></div></div><div tabindex="0" dir="ltr" inert="" aria-hidden="true"><code><span>${escape(code)}</span></code></div></div>${escape(after)}\`\`\`</div></div></div>
        <div data-content-search-unit-key="t:2:assistant"><div data-markdown-text-style="assistant-message"><p>Answer</p></div></div>
      </div></div></body></html>`,
      'https://chatgpt.com/c/typed-prompt'
    );
    global.document = doc as any;
    global.window = doc.defaultView as any;
    global.window.scrollTo = () => {};

    const conversation = await new ChatGPTParser().readConversation();
    const jsonl = await buildJsonl(conversation.messages, {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/typed-prompt',
      exported_at: '2026-10-03T10:39:10.841Z',
    });
    const prompt = JSON.parse(jsonl.split('\n')[1]).content;

    expect(prompt).toBe(before + '````\n' + code + '\n````' + after + '```');
    expect(conversation.warnings).toEqual([]);
  });

  it('walks the chat scroller and keeps both messages in each virtualized pair', async () => {
    const doc = createDOMFromHTML(
      '<html><body><div id="sidebar"></div><div id="chat"></div></body></html>',
      'https://chatgpt.com/c/current-dom-virtualized'
    );
    global.document = doc as any;
    global.window = doc.defaultView as any;

    const sidebar = doc.getElementById('sidebar') as HTMLElement;
    sidebar.style.overflowY = 'auto';
    Object.defineProperty(sidebar, 'scrollHeight', { value: 2000 });
    Object.defineProperty(sidebar, 'clientHeight', { value: 500 });

    const chat = doc.getElementById('chat') as HTMLElement;
    chat.style.overflowY = 'auto';
    Object.defineProperty(chat, 'scrollHeight', { value: 1000 });
    Object.defineProperty(chat, 'clientHeight', { value: 500 });
    let top = 500;
    Object.defineProperty(chat, 'scrollTop', {
      get: () => top,
      set: (value: number) => {
        top = value;
        chat.innerHTML = top > 250 ? pair('stable-b', 1) : pair('stable-a', 0);
      },
    });
    chat.innerHTML = pair('stable-b', 1);

    const parser = new ChatGPTParser();
    await parser.loadAllMessages({ stepDelay: 0, quietPeriod: 0, stableSteps: 1 });

    expect(parser.getMessageNodes().map((node) => parser.parseNode(node).contentHtml.trim())).toEqual([
      '<div data-export-verbatim="">User 0</div>', '<p>Assistant 0</p><pre><code>code 0</code></pre>',
      '<div data-export-verbatim="">User 1</div>', '<p>Assistant 1</p><pre><code>code 1</code></pre>',
    ]);
    expect(top).toBe(500);
  });
});

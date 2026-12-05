import { JSDOM } from 'jsdom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { captureDilHtml } from '../../../src/content/parsers/chatgpt-dil';
import { ChatGPTParser } from '../../../src/content/parsers/chatgpt';
import { htmlToMarkdown } from '../../../src/content/converter';

// Reduced from the user's 6ac89493 conversation DOM, observed 2026-10-09.
const body = `<div data-dil-message-id="answer">
<h1 data-d-component="title">Report</h1>
<p data-d-component="text"><span data-d-default-strong data-d-inline>Legal rights</span> matter.</p>
<div data-d-component="box" data-d-direction="col"><p>Issuer</p>
<svg data-d-component="icon" viewBox="0 0 24 24"><path d="M12 6v12l5-5"/></svg>
<div data-d-component="grid"><p>Wallet A</p><p>Wallet B</p></div></div>
<div data-d-component="row"><button data-d-component="checkbox" role="checkbox" aria-checked="true" id="choice"></button><label for="choice"><p>Asset backing</p></label></div>
<button data-d-component="button">Copy checklist</button>
<div data-d-component="favicon"><img src="https://www.google.com/s2/favicons?domain=example.com"></div>
<table><tbody><tr><th>Model</th><th>Rights</th></tr><tr><td>Custody</td><td>Claim</td></tr></tbody></table>
</div>`;
function node() {
  document.body.innerHTML = `<div data-turn-key="turn"><div data-content-search-unit-key="fallback-turn-0:2:assistant"><div data-markdown-text-style="assistant-message">${body}</div></div></div>`;
  return document.querySelector<HTMLElement>('[data-content-search-unit-key]')!;
}

describe('ChatGPT rich response rendering', () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });
  it('shares identical styles without changing their resolved appearance or the live DOM', () => {
    const message = node();
    const rich = message.querySelector('[data-dil-message-id]')!;
    rich.insertAdjacentHTML('beforeend', '<section>' + '<span style="color:rgb(20, 30, 40);font-size:17px">Repeated</span>'.repeat(100) + '</section>');
    const before = message.outerHTML;
    const view = new JSDOM(captureDilHtml(message)).window;
    const spans = Array.from(view.document.querySelectorAll('section span'));
    expect(view.document.querySelector('style')).not.toBeNull();
    expect(view.document.querySelector('[style]')).toBeNull();
    expect(new Set(spans.map(span => span.className)).size).toBe(1);
    for (const span of spans) {
      expect(view.getComputedStyle(span).color).toBe(getComputedStyle(rich.querySelector('section span')!).color);
      expect(view.getComputedStyle(span).fontSize).toBe('17px');
    }
    expect(message.outerHTML).toBe(before);
  });

  it('keeps HTML delimiters in captured CSS inert', () => {
    const message = node();
    const box = message.querySelector<HTMLElement>('[data-d-component="box"]')!;
    box.style.fontFamily = '"</style><script>alert(1)</script>"';
    const saved = new DOMParser().parseFromString(captureDilHtml(message), 'text/html');
    expect(saved.querySelector('script')).toBeNull();
    expect(saved.querySelectorAll('style')).toHaveLength(1);
    expect(saved.querySelector('style')!.textContent).toContain('\\3c /style>');
    expect(saved.querySelectorAll('[data-d-component="box"]')).toHaveLength(1);
  });

  it('preserves resolved diagram borders without the original page stylesheet', () => {
    const message = node();
    const box = message.querySelector<HTMLElement>('[data-d-component="box"]')!;
    box.style.border = '1px solid rgb(20, 30, 40)';
    box.style.borderRadius = '12px';
    const expected = getComputedStyle(box).borderTop;
    const view = new JSDOM(captureDilHtml(message)).window;
    const saved = view.document;
    const savedBox = saved.querySelector<HTMLElement>('[data-d-component="box"]')!;
    expect(view.getComputedStyle(savedBox).borderTop).toBe(expected);
    expect(view.getComputedStyle(savedBox).borderRadius).toBe(getComputedStyle(box).borderRadius);
  });

  it('keeps image cropping, clipping and overlay stacking from the live styles', () => {
    const message = node();
    const rich = message.querySelector<HTMLElement>('[data-dil-message-id]')!;
    rich.insertAdjacentHTML('beforeend', '<div data-d-component="image" style="position:relative;overflow:hidden;aspect-ratio:5 / 4"><img src="https://images.openai.com/example" style="object-fit:cover;object-position:70.9% 50%;z-index:1"><div data-overlay style="position:absolute;top:0px;left:0px;opacity:0;z-index:2"></div></div>');
    const view = new JSDOM(captureDilHtml(message)).window;
    const saved = view.document;
    for (const selector of ['[data-d-component="image"]', 'img[src]', '[data-overlay]']) {
      const original = rich.querySelector<HTMLElement>(selector)!;
      const copy = saved.querySelector<HTMLElement>(selector)!;
      for (const name of ['aspect-ratio', 'overflow', 'object-fit', 'object-position', 'top', 'left', 'opacity', 'z-index']) {
        const value = getComputedStyle(original).getPropertyValue(name);
        if (value) expect(view.getComputedStyle(copy).getPropertyValue(name)).toBe(value);
      }
    }
  });

  it('preserves emphasis and checked state, drops controls and favicons', () => {
    const parser = new ChatGPTParser();
    const md = htmlToMarkdown(parser.parseNode(node()).contentHtml!);
    expect(md).toContain('**Legal rights**');
    expect(md).toContain('- [x] Asset backing');
    expect(md).toContain('Asset backing');
    const svg = md.match(/data:image\/svg\+xml,([^)]*)/)?.[1];
    expect(decodeURIComponent(svg!)).toContain('M12 6v12l5-5');
    expect(md).not.toContain('Copy checklist');
    expect(md).not.toContain('favicons');
    expect(md).toContain('| Custody | Claim |');
  });

  // Measured 2026-11-30 on conversation 6b0d3a34: a default-strong text
  // component now holds a real <strong> (80 on that page) and every title
  // holds one (46). The export read "****문제 발견****" and "## **Mode 1**".
  it('writes emphasis once where the page marks it twice', () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend',
      '<p data-d-component="text"><span data-d-text-flow="" data-d-component="text" data-d-default-strong="" data-d-inline=""><strong>문제 발견</strong></span>을 먼저 한다.</p>'
      + '<h2 data-d-text-flow="" data-d-component="title" data-d-size="lg" data-d-weight="semibold"><strong>Mode 1. Memory Activation</strong></h2>'
      + '<h3 data-d-component="title" data-d-size="md" data-d-weight="semibold">Partly <strong>bold</strong> title</h3>'
      // one title on that page was two <strong> elements side by side
      + '<h2 data-d-component="title" data-d-size="xl" data-d-tabular-nums="" data-d-weight="semibold"><strong>8</strong><strong>. Conclusion</strong></h2>');
    const before = message.outerHTML;

    const md = htmlToMarkdown(new ChatGPTParser().parseNode(message).contentHtml!);

    expect(md).toContain('**문제 발견**을 먼저 한다.');
    expect(md).not.toContain('****');
    expect(md).toMatch(/^## Mode 1\. Memory Activation$/m);
    expect(md).toMatch(/^### Partly \*\*bold\*\* title$/m);
    // (the converter escapes a leading "8." everywhere, so that it is not read as a list item)
    expect(md).toMatch(/^## 8\\\. Conclusion$/m);
    expect(md).toContain('**Legal rights**');
    expect(message.outerHTML).toBe(before);
  });

  // Reduced from the same conversation: a "writing block" is a boxed draft
  // inside the answer. Its header is a toolbar ("페이지로 저장" holding the
  // placeholder title "제목 없음", "복사", "편집기 열기"); its text is under
  // [data-markdown-copy-content]. The export read "제목 없음" before each of
  // the three blocks and ran their text into the answer around them.
  const writingBlock = (header = '') => `<div data-client-defined-widget="writing_block" data-id="61421"><div data-oai-writing-block-surface="" data-writing-block-variant="standard" data-markdown-copy="rich-block" data-markdown-copy-text="You are a facilitator." data-testid="chatgpt-writing-block">`
    + `<div aria-hidden="true"></div><div><header><div><div>${header}<button type="button" aria-label="페이지로 저장" data-state="closed"><span aria-hidden="true"><span><span><span><svg aria-hidden="true" height="20" width="20"><use href="/cdn/assets/icons.svg#plus" fill="currentColor"></use></svg></span></span></span><span class="min-w-0 truncate"><span class="text-tertiary">제목 없음</span></span></span></button></div></div>`
    + `<div><div><div><button type="button" aria-label="복사" data-state="closed"><svg aria-hidden="true"><use href="/cdn/assets/icons.svg#copy"></use></svg></button></div></div><button type="button" aria-label="편집기 열기" data-state="closed"><svg aria-hidden="true"><use href="/cdn/assets/icons.svg#open"></use></svg></button></div></header>`
    + `<div><div></div><div><div class="relative"><div data-markdown-copy-content="true" dir="auto"><div class="editor writing-block-editor"><div contenteditable="true" aria-label="작성을 시작하세요" aria-multiline="true" role="textbox" translate="no" class="ProseMirror">`
    + `<p dir="auto"><span>You are a facilitator.</span></p><p dir="auto"><span>Follow these rules.</span></p><ul data-spread="false"><li><p dir="auto"><span>Do not interview me.</span></p></li><li><p dir="auto"><span>Offer keywords.</span></p></li></ul>`
    + `</div></div></div></div></div></div></div></div></div>`;

  it('exports a writing block as a quoted block without its toolbar', () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend',
      '<p data-d-component="text">Before the block.</p>' + writingBlock() + '<p data-d-component="text">After the block.</p>');
    const before = message.outerHTML;

    const md = htmlToMarkdown(new ChatGPTParser().parseNode(message).contentHtml!);
    const lines = md.split('\n').map(line => line.trimEnd());

    expect(md).not.toContain('제목 없음');
    const first = lines.indexOf('> You are a facilitator.');
    expect(first).toBeGreaterThan(lines.indexOf('Before the block.'));
    const quoted = lines.slice(first, lines.indexOf('After the block.')).filter(line => line.startsWith('>'));
    expect(quoted.filter(line => line !== '>')).toEqual([
      '> You are a facilitator.',
      '> Follow these rules.',
      '> -   Do not interview me.',
      '> -   Offer keywords.',
    ]);
    expect(lines).toContain('After the block.');
    expect(message.outerHTML).toBe(before);
  });

  // Not observed: every block on the measured page was untitled, with the
  // placeholder inside an aria-hidden span. Header text the page does expose
  // is kept, so a real title is not dropped without a trace.
  it('keeps header text of a writing block that is not hidden from assistive technology', () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend', writingBlock('<span>Interview prompt</span>'));

    const md = htmlToMarkdown(new ChatGPTParser().parseNode(message).contentHtml!);

    expect(md).toContain('> **Interview prompt**');
    expect(md).not.toContain('제목 없음');
  });

  // The layout capture of that answer kept the three toolbars: 9 buttons whose
  // icons point at the site's sprite sheet (/cdn/assets/icons-*.svg), the
  // placeholder title, and text that could be edited in the saved file.
  it('keeps a writing block in the layout capture without its toolbar or its editor', () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend', writingBlock() + writingBlock('<span>Interview prompt</span>'));
    const before = message.outerHTML;

    const saved = new JSDOM(captureDilHtml(message)).window.document;
    const blocks = Array.from(saved.querySelectorAll('[data-oai-writing-block-surface]'));

    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(block.textContent).toContain('You are a facilitator.');
      expect(block.textContent).toContain('Offer keywords.');
      expect(block.textContent).not.toContain('제목 없음');
      expect(block.querySelector('use, [contenteditable]')).toBeNull();
      expect(Array.from(block.querySelectorAll('button')).filter(button => !button.textContent!.trim())).toEqual([]);
    }
    expect(blocks[0].querySelector('header')).toBeNull();
    expect(blocks[1].querySelector('header')!.textContent!.trim()).toBe('Interview prompt');
    expect(message.outerHTML).toBe(before);
  });

  it('keeps unchecked state and toolbar code language without changing the live answer', () => {
    const message = node();
    message.querySelector('[role="checkbox"]')!.setAttribute('aria-checked', 'false');
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend',
      '<div data-markdown-copy="code-block"><div data-markdown-copy="exclude"><div class="truncate">solidity</div><button>Copy</button></div><code>  mint(wallet, 1000);\n</code></div>');
    const before = message.outerHTML;
    const md = htmlToMarkdown(new ChatGPTParser().parseNode(message).contentHtml!);
    expect(md).toContain('- [ ] Asset backing');
    expect(md).toContain('```solidity\n  mint(wallet, 1000);\n');
    expect(message.outerHTML).toBe(before);
  });

  it('keeps diagram SVG and layout in a standalone HTML artifact through JSONL', async () => {
    node();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const parser = new ChatGPTParser();
    const result = await parser.readConversation();
    expect(result.artifacts).toHaveLength(1);
    const artifact = result.artifacts![0];
    expect(artifact.title).toMatch(/\.html$/);
    expect(artifact.content).toContain('<svg');
    expect(artifact.content).toContain('M12 6v12l5-5');
    expect(artifact.content).toContain('flex-direction: column');
    expect(artifact.content).toContain('Wallet A');
    expect(artifact.content).not.toContain('Copy checklist');
    expect(artifact.content).not.toContain('favicons');
    const { buildJsonl } = await import('../../../src/content/serializer');
    const lines = (await buildJsonl(result.messages, { platform: 'chatgpt', url: 'https://chatgpt.com/c/test', exported_at: '2026-10-09' }, result.artifacts)).split('\n').map(s => JSON.parse(s));
    expect(lines.at(-1).content).toBe(artifact.content);
    expect(lines[1].content).toContain(`[Artifact: ${artifact.title}]`);
  });
  it('reuses unchanged mounted layouts and recaptures changed answers', async () => {
    const message = node();
    const rich = message.querySelector<HTMLElement>('[data-dil-message-id]')!;
    const child = rich.querySelector('h1')!;
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const style = vi.spyOn(window, 'getComputedStyle');
    const parser = new ChatGPTParser();
    // The real scroller calls this at every mounted window, including restore.
    const snapshot = () => (parser as unknown as { snapshotMountedMessages(): Promise<void> }).snapshotMountedMessages();
    await snapshot();
    const firstReads = style.mock.calls.filter(([element]) => element === child).length;
    expect(firstReads).toBeGreaterThan(0);
    await snapshot();
    expect(style.mock.calls.filter(([element]) => element === child)).toHaveLength(firstReads);
    rich.querySelector('h1')!.textContent = 'Updated report';
    await snapshot();
    expect(style.mock.calls.filter(([element]) => element === child)).toHaveLength(firstReads * 2);
    expect((await parser.readConversation()).artifacts![0].content).toContain('Updated report');
  });

  // Measured 2026-12-01 on chatgpt.com/c/6b0d8982: walking up, one stop had
  // the first two turns mounted with an empty answer element (no children,
  // height 0). The last snapshot replaced the full one taken earlier, and the
  // export kept only the artifact marker (68 of 21,802 characters) with a
  // 1,368-character layout capture and no warning.
  const walkWith = (parser: ChatGPTParser, onStep: () => void) => {
    const original = parser.loadAllMessages.bind(parser);
    vi.spyOn(parser, 'loadAllMessages').mockImplementation(() => original({ timeout: 0, onStep: async () => onStep() }));
  };

  it('keeps a full answer when a later stop finds its element empty', async () => {
    const rich = node().querySelector<HTMLElement>('[data-dil-message-id]')!;
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const parser = new ChatGPTParser();
    walkWith(parser, () => rich.replaceChildren());

    const result = await parser.readConversation();

    const md = htmlToMarkdown(result.messages[0].contentHtml!);
    expect(md).toContain('**Legal rights**');
    expect(md).toContain('Wallet A');
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts![0].content).toContain('Wallet A');
    expect(result.warnings).toEqual([
      expect.stringContaining('could not revisit messages 1 for attachments and sources'),
    ]);
  });

  it('warns about an answer whose element was empty at every stop', async () => {
    node().querySelector<HTMLElement>('[data-dil-message-id]')!.replaceChildren();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const parser = new ChatGPTParser();
    walkWith(parser, () => {});

    const result = await parser.readConversation();

    expect(result.warnings).toEqual([
      'Message 1 (assistant): ChatGPT did not draw this answer while it was read; its text is missing from this export.',
    ]);
  });

  it('reads sources for all mounted rich answers in one background request', async () => {
    const first = node();
    first.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend', '<span data-d-component="popover-trigger">Sources</span>');
    const second = first.parentElement!.cloneNode(true) as HTMLElement;
    second.setAttribute('data-turn-key', 'second-turn');
    second.querySelector('[data-dil-message-id]')!.setAttribute('data-dil-message-id', 'second-answer');
    document.body.append(second);
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const source = { groups: [[{ title: 'Evidence', url: 'https://example.org/evidence' }]], warnings: [] };
    vi.mocked(chrome.runtime.sendMessage).mockReset().mockResolvedValue({ success: true, ...source,
      answers: { answer: source, 'second-answer': source } });
    const result = await new ChatGPTParser().readConversation();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(1);
    expect(result.artifacts).toHaveLength(2);
    for (const artifact of result.artifacts!) expect(artifact.content).toContain('https://example.org/evidence');
  });

  it('writes popup source URLs into both the readable answer and its HTML artifact', async () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend',
      '<p>Evidence <span data-d-component="popover-trigger">SEC +1</span></p>');
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, groups: [[
      { title: 'Release', url: 'https://www.sec.gov/release' },
      { title: 'Statement', url: 'https://www.sec.gov/statement' },
    ]], warnings: [] });
    const result = await new ChatGPTParser().readConversation();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'READ_RICH_SOURCES', id: 'answer' });
    expect(result.messages[0].contentHtml).toContain('https://www.sec.gov/statement');
    expect(result.artifacts![0].content).toContain('<a href="https://www.sec.gov/statement">Statement</a>');
    expect(result.warnings).toEqual([]);
    expect(message.textContent).toContain('SEC +1');
  });

  it('keeps file citation line ranges in both the answer and its HTML artifact', async () => {
    const message = node();
    message.querySelector('[data-dil-message-id]')!.insertAdjacentHTML('beforeend',
      '<p>Evidence <span data-d-component="popover-trigger">Career.md</span></p>');
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true,
      groups: [[{ title: 'Career.md', fileLocation: 'Lines 27-35' }]], warnings: [] });
    const result = await new ChatGPTParser().readConversation();
    expect(result.messages[0].contentHtml).toContain('[File: Career.md, Lines 27-35]');
    expect(result.artifacts![0].content).toContain('[File: Career.md, Lines 27-35]');
    expect(result.warnings).toEqual([]);
  });

});

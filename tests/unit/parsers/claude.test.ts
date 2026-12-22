/**
 * ClaudeParser - reads the conversation from claude.ai's own conversation API
 *
 * The page's web app loads every conversation from
 *   /api/organizations/<org>/chat_conversations/<id>?tree=True&rendering_mode=messages&render_all_tools=true
 * and the parser reads the same endpoint instead of the rendered DOM. The DOM
 * approach broke repeatedly (virtualized rows, paginated history, collapsed
 * thinking detected from inline styles); on 2026-09-24 it exported every
 * assistant turn of seven live conversations as an empty string.
 *
 * The fixture below mirrors the response shape measured on 2026-09-24:
 * - `chat_messages` holds every branch; `current_leaf_message_uuid` names the
 *   branch the page shows, walked back through `parent_message_uuid`
 * - assistant `content` interleaves thinking, tool_use, tool_result and text
 * - text blocks carry `citations` with offsets into that block's text
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeParser } from '../../../src/content/parsers/claude';
import { createDOMFromHTML } from './shared/fixtures';

const ORG = 'org-1';
const CONVERSATION = '11111111-2222-4333-8444-555555555555';
const PROJECT = 'project-1';
const ROOT = '00000000-0000-4000-8000-000000000000';

type Json = Record<string, unknown>;

function message(overrides: Json): Json {
  return {
    uuid: 'm',
    text: '',
    content: [],
    sender: 'human',
    index: 0,
    created_at: '2026-09-24T01:00:00.000000Z',
    updated_at: '2026-09-24T01:00:00.000000Z',
    truncated: false,
    attachments: [],
    files: [],
    parent_message_uuid: ROOT,
    ...overrides,
  };
}

function text(value: string, citations: Json[] = []): Json {
  return { type: 'text', text: value, citations, citations_grouping_mode: 'paragraph_end' };
}

function citation(
  start: number,
  end: number,
  url: string,
  title: string,
  sources?: Array<{ url: string; title: string }>
): Json {
  return {
    start_index: start,
    end_index: end,
    url,
    title,
    origin_tool_name: 'web_search',
    sources: (sources ?? [{ url, title }]).map((s) => ({ ...s, source: 'site', uuid: 'u' })),
  };
}

function conversation(overrides: Json = {}): Json {
  return {
    uuid: CONVERSATION,
    name: 'Arc explained',
    project_uuid: null,
    current_leaf_message_uuid: 'a1',
    chat_messages: [
      message({ uuid: 'h0', index: 0, content: [text('What is Arc?')] }),
      message({
        uuid: 'a1',
        index: 1,
        sender: 'assistant',
        parent_message_uuid: 'h0',
        created_at: '2026-09-24T01:00:05.000000Z',
        content: [
          { type: 'thinking', thinking: 'private reasoning' },
          // A tool whose blocks are skipped. Not a web search: an answer that
          // searched the web and cites nothing gets a missing-sources warning.
          { type: 'tool_use', name: 'conversation_search', input: { query: 'arc' } },
          { type: 'tool_result', name: 'conversation_search', content: [{ type: 'text', text: 'raw results' }] },
          text('Arc is a layer-1 chain.'),
        ],
      }),
    ],
    ...overrides,
  };
}

interface FetchCall {
  url: string;
}

function mockFetch(routes: Record<string, { status: number; body?: unknown }>): FetchCall[] {
  const calls: FetchCall[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push({ url });
    const path = new URL(url).pathname;
    const route = routes[path] ?? { status: 404, body: { error: 'not found' } };
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => route.body,
    } as Response;
  }) as typeof fetch;
  return calls;
}

const conversationPath = `/api/organizations/${ORG}/chat_conversations/${CONVERSATION}`;

describe('ClaudeParser', () => {
  let parser: ClaudeParser;
  let originalDocument: Document;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    parser = new ClaudeParser();
    originalDocument = global.document;
    originalFetch = global.fetch;
    vi.mocked(chrome.runtime.sendMessage).mockReset();
    const doc = createDOMFromHTML('<html><body></body></html>', `https://claude.ai/chat/${CONVERSATION}`);
    doc.cookie = `lastActiveOrg=${ORG}`;
    global.document = doc as any;
  });

  afterEach(() => {
    global.document = originalDocument;
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('canHandle', () => {
    it('handles claude.ai only', () => {
      expect(parser.canHandle('claude.ai')).toBe(true);
      expect(parser.canHandle('www.claude.ai')).toBe(true);
      expect(parser.canHandle('chatgpt.com')).toBe(false);
      expect(parser.canHandle('')).toBe(false);
    });
  });

  describe('isGenerating', () => {
    it('is true while a response is streaming', () => {
      global.document = createDOMFromHTML('<div data-is-streaming="true"></div>') as any;
      expect(parser.isGenerating()).toBe(true);
    });

    it('is false once streaming has finished', () => {
      global.document = createDOMFromHTML('<div data-is-streaming="false"></div>') as any;
      expect(parser.isGenerating()).toBe(false);
    });
  });

  describe('readConversation', () => {
    it('preserves a displayed visualization as an HTML artifact at the original point in the answer', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', content: [text('Draw it')] }),
        message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [
          { type: 'tool_use', name: 'visualize:read_me', input: {} },
          text('Before'),
          { type: 'tool_use', id: 'widget-1', name: 'visualize:show_widget', input: { title: 'payment_flow' } },
          text('After'),
        ] }),
      ] }) } });
      document.body.innerHTML = '<iframe title="visualize: Payment flow" src="https://test.claudemcpcontent.com/mcp_apps" name="original-frame"></iframe>';
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html: '<!doctype html><html><body><svg><text>Original diagram</text></svg></body></html>' });
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Before\n\n[Artifact: payment_flow.html]\n\nAfter');
      expect(result.artifacts).toEqual([expect.objectContaining({ title: 'payment_flow.html', version: 'rendered', content: expect.stringContaining('Original diagram') })]);
      expect(document.querySelector('iframe')!.name).toBe('original-frame');
      expect(result.warnings).toEqual([]);
    });

    it('focuses the history control to mount an earlier visualization', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', content: [text('Draw it')] }),
        message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [
          { type: 'tool_use', name: 'visualize:show_widget', input: { title: 'payment_flow' } },
        ] }),
      ] }) } });
      document.body.innerHTML = '<input id="original-focus"><div role="article" aria-posinset="2"></div><button tabindex="-1">Load earlier messages</button>';
      const input = document.querySelector<HTMLInputElement>('input')!; input.focus();
      document.querySelector('button')!.addEventListener('focus', () => {
        document.querySelector('button')!.remove();
        document.body.insertAdjacentHTML('beforeend', '<iframe title="visualize: Payment flow" src="https://test.claudemcpcontent.com/mcp_apps"></iframe>');
      });
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html: '<!doctype html><html><body>Original diagram</body></html>' });
      const result = await parser.readConversation();
      expect(result.warnings).toEqual([]);
      expect(result.artifacts).toHaveLength(1);
      expect(document.activeElement).toBe(input);
    });

    it('keeps the text and reports a failed visualization capture without changing the frame', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', content: [text('Draw it')] }),
        message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [text('Before'), { type: 'tool_use', name: 'visualize:show_widget', input: { title: 'payment_flow' } }, text('After')] }),
      ] }) } });
      document.body.innerHTML = '<iframe title="visualize: Payment flow" src="https://test.claudemcpcontent.com/mcp_apps"></iframe>';
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: false, error: 'Frame unavailable' });
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Before\n\n[Visualization unavailable: payment_flow]\n\nAfter');
      expect(result.artifacts).toEqual([]);
      expect(result.warnings).toEqual([expect.stringContaining('Frame unavailable')]);
      expect(document.querySelector('iframe')!.hasAttribute('name')).toBe(false);
    });

    // Tool names, input keys and frame title as measured on conversation
    // 889f3439-0e26-421e-851b-70dd42616870 (2026-11-30).
    const mcpVisualization = () => message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [
      { type: 'tool_use', id: 'readme-1', name: 'mcp__visualize__read_me', input: { modules: [], platform: 'web' } },
      { type: 'tool_result', tool_use_id: 'readme-1', name: 'mcp__visualize__read_me', content: [] },
      text('Before'),
      { type: 'tool_use', id: 'widget-1', name: 'mcp__visualize__show_widget', input: { loading_messages: [], title: 'always_on_agent_reference_architecture', widget_code: '<svg></svg>' } },
      { type: 'tool_result', tool_use_id: 'widget-1', name: 'mcp__visualize__show_widget', content: [] },
      text('After'),
    ] });

    it('preserves a visualization drawn by the MCP-named visualize tool', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', content: [text('Draw it')] }), mcpVisualization(),
      ] }) } });
      document.body.innerHTML = '<iframe title="visualize: Always on agent reference architecture" src="https://test.claudemcpcontent.com/mcp_apps"></iframe>';
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html: '<!doctype html><html><body>Original diagram</body></html>' });
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Before\n\n[Artifact: always_on_agent_reference_architecture.html]\n\nAfter');
      expect(result.artifacts).toEqual([expect.objectContaining({ title: 'always_on_agent_reference_architecture.html', version: 'rendered', content: expect.stringContaining('Original diagram') })]);
      expect(result.warnings).toEqual([]);
    });

    it('marks and reports an MCP-named visualization whose frame cannot be read', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', content: [text('Draw it')] }), mcpVisualization(),
      ] }) } });
      document.body.innerHTML = '';
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Before\n\n[Visualization unavailable: always_on_agent_reference_architecture]\n\nAfter');
      expect(result.warnings).toEqual([expect.stringContaining('always_on_agent_reference_architecture')]);
    });

    // Measured on the same conversation (2026-11-30): the API returned
    // citations [] for every text block of all three answers, which had used
    // WebSearch and WebFetch, while the page showed 17, 28 and 6 source chips.
    // Blocks carry citations_grouping_mode "paragraph_end" whether or not they
    // have sources, so only "searched but nothing cited" is a usable signal.
    const search = (id: string) => [
      { type: 'tool_use', id, name: 'WebSearch', input: { query: 'grok bot' } },
      { type: 'tool_result', tool_use_id: id, name: 'WebSearch', content: [{ type: 'text', text: '#### Grok Bot\nhttps://docs.x.ai/grok-bot/overview.md' }] },
    ];

    const chip = (url: string) => `<span data-citations><span data-copy-unwrap><a href="${url}">example.com</a></span></span>`;
    const row = (uuid: string, html: string) => `<article data-perf-row="assistant" data-of="${uuid}">
      <div data-testid="assistant-message"><div class="standard-markdown">${html}</div></div></article>`;

    it('recovers visible links at the matching Markdown offsets even when the page reported no citations', async () => {
      const answer = '**공고**를 확인하세요. 다음 문장입니다.\n\n다른 요건입니다.';
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'a1', sender: 'assistant', content: [...search('s'), text(answer)] }),
      ] }) } });
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, messages: [
        { uuid: 'a1', blocks: [{ text: answer, citations: [] }] },
      ] });
      document.body.innerHTML = row('a1', `<li><strong>공고</strong>를 확인하세요. ${chip('https://example.com/1')} 다음 문장입니다.</li>
        <p>다른 요건입니다. ${chip('https://example.com/2')} ${chip('javascript:void(0)')}</p><a href="https://other.test">ordinary</a>`);
      const result = await parser.readConversation();
      expect(result.warnings).toEqual([]);
      expect(result.messages[0].contentMarkdown).toBe('**공고**를 확인하세요. [1] 다음 문장입니다.\n\n다른 요건입니다. [2]\n\n[1]: https://example.com/1 "example.com"\n[2]: https://example.com/2 "example.com"');
    });

    it('supplements a partially cited answer without duplicating the API source', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'a1', sender: 'assistant', content: [text('First. Second.', [citation(0, 6, 'https://example.com/1', 'First')])] }),
      ] }) } });
      document.body.innerHTML = row('a1', `<p>First. ${chip('https://example.com/1')} Second. ${chip('https://example.com/2')}</p>`);
      const result = await parser.readConversation();
      expect(result.messages[0].contentMarkdown).toBe('First. [1] Second. [2]\n\n[1]: https://example.com/1 "First"\n[2]: https://example.com/2 "example.com"');
    });

    it('does not guess an offset in repeated text or attach sources from another answer', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'a1', sender: 'assistant', content: [text('Repeated. Repeated. Unique.')] }),
      ] }) } });
      document.body.innerHTML = row('a1', `<p>Repeated. ${chip('https://example.com/1')}</p>`)
        + row('other', `<p>Unique. ${chip('https://example.com/2')}</p>`);
      const result = await parser.readConversation();
      expect(result.messages[0].contentMarkdown).toBe('Repeated. Repeated. Unique.');
      expect(result.warnings).toContainEqual(expect.stringContaining('unique position'));
    });

    it('warns when answers that searched the web came back with no sources', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ current_leaf_message_uuid: 'a3', chat_messages: [
        message({ uuid: 'h0', content: [text('Compare them')] }),
        message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [...search('s1'), text('Intro'), text('Cited paragraph')] }),
        message({ uuid: 'h2', parent_message_uuid: 'a1', content: [text('More')] }),
        message({ uuid: 'a3', sender: 'assistant', parent_message_uuid: 'h2', content: [...search('s2'), text('Another')] }),
      ] }) } });
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Intro\n\nCited paragraph');
      expect(result.warnings).toEqual([
        'Claude: messages 2 and 4 used web search, but the conversation API returned no source links for them. If the page shows source chips for them, those sources are missing from this export.',
      ]);
    });

    const pageCitation = {
      start_index: 0, end_index: 5, url: 'https://docs.x.ai/grok-bot/overview.md', title: '#### Grok Bot',
      sources: [{ url: 'https://docs.x.ai/grok-bot/overview.md', title: '#### Grok Bot' }],
    };
    const searchingAnswers = () => conversation({ current_leaf_message_uuid: 'a3', chat_messages: [
      message({ uuid: 'h0', content: [text('Compare them')] }),
      message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [...search('s1'), text('Intro'), text('Cited paragraph')] }),
      message({ uuid: 'h2', parent_message_uuid: 'a1', content: [text('More')] }),
      message({ uuid: 'a3', sender: 'assistant', parent_message_uuid: 'h2', content: [...search('s2'), text('Another')] }),
    ] });

    it('fills sources the API omitted from the message objects the page renders', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: searchingAnswers() } });
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request: any) => request.type === 'READ_CLAUDE_CITATIONS'
        ? { success: true, messages: [{ uuid: 'a1', blocks: [{ text: 'Intro', citations: [] }, { text: 'Cited paragraph', citations: [pageCitation] }] }] }
        : undefined);
      const result = await parser.readConversation();
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'READ_CLAUDE_CITATIONS' });
      expect(result.messages[1].contentMarkdown).toBe(
        'Intro\n\nCited [1] paragraph\n\n[1]: https://docs.x.ai/grok-bot/overview.md "#### Grok Bot"');
      // a3 was not mounted, so its sources stay missing and are reported.
      expect(result.warnings).toEqual([
        'Claude: message 4 used web search, but the conversation API returned no source links for it. If the page shows source chips for it, those sources are missing from this export.',
      ]);
    });

    it('applies page sources only to a block whose text is identical', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: searchingAnswers() } });
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request: any) => request.type === 'READ_CLAUDE_CITATIONS'
        ? { success: true, messages: [{ uuid: 'a1', blocks: [{ text: 'Intro', citations: [] }, { text: 'Cited paragraph, edited', citations: [pageCitation] }] }] }
        : undefined);
      const result = await parser.readConversation();
      expect(result.messages[1].contentMarkdown).toBe('Intro\n\nCited paragraph');
      expect(result.warnings).toEqual([expect.stringContaining('messages 2 and 4 used web search')]);
    });

    // Measured 2026-12-01 on claude.ai/chat/642ff8f0: the sixth message
    // searched and read 12 pages, and cited none of them. The page's own
    // message object held 0 citations and the page showed no source chips,
    // yet the export warned that its sources were missing.
    it('does not warn about an answer the page holds with the same text and no sources', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: searchingAnswers() } });
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request: any) => request.type === 'READ_CLAUDE_CITATIONS'
        ? { success: true, messages: [
          { uuid: 'a1', blocks: [{ text: 'Intro', citations: [] }, { text: 'Cited paragraph', citations: [pageCitation] }] },
          { uuid: 'a3', blocks: [{ text: 'Another', citations: [] }] },
        ] }
        : undefined);
      const result = await parser.readConversation();
      expect(result.messages[3].contentMarkdown).toBe('Another');
      expect(result.warnings).toEqual([]);
    });

    it('keeps the warning when the page holds the answer with different text', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: searchingAnswers() } });
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request: any) => request.type === 'READ_CLAUDE_CITATIONS'
        ? { success: true, messages: [
          { uuid: 'a1', blocks: [{ text: 'Intro', citations: [] }, { text: 'Cited paragraph', citations: [pageCitation] }] },
          { uuid: 'a3', blocks: [{ text: 'Another, edited', citations: [] }] },
        ] }
        : undefined);
      const result = await parser.readConversation();
      expect(result.warnings).toEqual([expect.stringContaining('message 4 used web search')]);
    });

    it('does not ask the page when the API already has the sources', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      await parser.readConversation();
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({ type: 'READ_CLAUDE_CITATIONS' });
    });

    it('does not warn when a searching answer has sources or an answer did not search', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ current_leaf_message_uuid: 'a3', chat_messages: [
        message({ uuid: 'h0', content: [text('Hi')] }),
        message({ uuid: 'a1', sender: 'assistant', parent_message_uuid: 'h0', content: [...search('s1'), text('Cited', [citation(0, 5, 'https://docs.x.ai/grok-bot/overview.md', 'Grok Bot')])] }),
        message({ uuid: 'h2', parent_message_uuid: 'a1', content: [text('Thanks')] }),
        message({ uuid: 'a3', sender: 'assistant', parent_message_uuid: 'h2', content: [text('Plain answer')] }),
      ] }) } });
      expect((await parser.readConversation()).warnings).toEqual([]);
    });

    it('exports a generated Markdown file report and preserves its tables and sources', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = `<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View File report"></button></div>
        <section><div role="radiogroup" aria-label="File view mode"><span role="radio" aria-label="Preview" aria-checked="true"></span></div>
        <h2 title="File report">File report MD</h2><button aria-label="Close"></button>
        <div id="wiggle-file-content"><div class="standard-markdown"><h1>Full document title</h1><p>Complete report ending.</p>
        <table><tr><th>Source</th></tr><tr><td><a href="https://example.org/file-report">Original evidence</a></td></tr></table></div></div></section>`;
      const { artifacts: [artifact], warnings } = await parser.readConversation();
      expect(artifact?.title).toBe('File report');
      expect(artifact?.content).toContain('# Full document title');
      expect(artifact?.content).toContain('Complete report ending.');
      expect(artifact?.content).toContain('| [Original evidence](https://example.org/file-report) |');
      expect(warnings).toContain('Claude: the document source was not available in the conversation API; exported the rendered Markdown document.');
    });

    it('opens the requested file instead of exporting an unrelated open viewer, then restores it', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = `<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Earlier"></button><button data-testid="file-card-open" aria-label="View Latest"></button></div>
        <section><div role="radiogroup" aria-label="File view mode"></div><h2 title="Earlier"></h2><button aria-label="Close"></button>
        <div id="wiggle-file-content"><div class="standard-markdown"><p>Unrelated body.</p></div></div></section>`;
      const header = global.document.querySelector('h2')!;
      const body = global.document.querySelector('.standard-markdown')!;
      global.document.querySelector('[aria-label="View Latest"]')!.addEventListener('click', () => {
        header.setAttribute('title', 'Latest'); body.innerHTML = '<p>Latest complete body.</p>';
      });
      const restore = vi.fn(() => { header.setAttribute('title', 'Earlier'); });
      global.document.querySelector('[aria-label="View Earlier"]')!.addEventListener('click', restore);
      const { artifacts: [artifact] } = await parser.readConversation();
      expect(artifact?.content).toBe('Latest complete body.');
      expect(restore).toHaveBeenCalledOnce();
    });

    it('restores Code mode after reading the file preview', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = `<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Report"></button></div>
        <section><div role="radiogroup" aria-label="File view mode"><span role="radio" aria-label="Code" aria-checked="true"></span><span role="radio" aria-label="Preview" aria-checked="false"></span></div>
        <h2 title="Report"></h2><button aria-label="Close"></button><div id="wiggle-file-content"><pre>Code view</pre></div></section>`;
      const content = global.document.querySelector('#wiggle-file-content')!;
      global.document.querySelector('[aria-label="Preview"]')!.addEventListener('click', () => {
        content.innerHTML = '<div class="standard-markdown"><p>Original preview body.</p></div>';
      });
      const restore = vi.fn();
      global.document.querySelector('[aria-label="Code"]')!.addEventListener('click', restore);
      expect((await parser.readConversation()).artifacts[0]?.content).toBe('Original preview body.');
      expect(restore).toHaveBeenCalledOnce();
    });

    it('opens Preview when the file panel header mounts before its content container', async () => {
      vi.useFakeTimers();
      try {
        mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
        global.document.body.innerHTML = `<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Report"></button></div>
          <section><div data-pane-header><div><span><div role="radiogroup" aria-label="File view mode"><span role="radio" aria-label="Code" aria-checked="true"></span><span role="radio" aria-label="Preview" aria-checked="false"></span></div></span>
          <h2 title="Report"></h2></div><button aria-label="Close"></button></div></section>`;
        const preview = vi.fn(() => {
          global.document.querySelector('section')!.insertAdjacentHTML('beforeend', '<div id="wiggle-file-content"><div class="standard-markdown"><p>Complete report.</p></div></div>');
        });
        global.document.querySelector('[aria-label="Preview"]')!.addEventListener('click', preview);
        const pending = parser.readConversation().then(value => ({ value }), error => ({ error }));
        await vi.advanceTimersByTimeAsync(10100);
        expect(await pending).toMatchObject({ value: { artifacts: [{ title: 'Report', content: 'Complete report.' }] } });
        expect(preview).toHaveBeenCalledOnce();
      } finally { vi.useRealTimers(); }
    });

    it('identifies the requested Markdown file when its panel never opens', async () => {
      vi.useFakeTimers();
      try {
        mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
        global.document.body.innerHTML = '<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Report"></button></div>';
        const pending = parser.readConversation().then(value => ({ value }), error => ({ error }));
        await vi.advanceTimersByTimeAsync(10100);
        expect(await pending).toMatchObject({ error: new Error('Claude: could not open the Markdown file panel "Report". Open its file card and export again.') });
      } finally { vi.useRealTimers(); }
    });

    it('fails when the generated file never provides readable content and closes its panel', async () => {
      vi.useFakeTimers();
      try {
        mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
        global.document.body.innerHTML = '<div data-sheet-kind="markdown"><button data-testid="file-card-open" aria-label="View Report"></button></div>';
        const close = vi.fn();
        global.document.querySelector('button')!.addEventListener('click', () => {
          global.document.body.insertAdjacentHTML('beforeend', '<section><div role="radiogroup" aria-label="File view mode"></div><h2 title="Report"></h2><button aria-label="Close"></button><div id="wiggle-file-content"></div></section>');
          global.document.querySelector('[aria-label="Close"]')!.addEventListener('click', close);
        });
        const pending = expect(parser.readConversation()).rejects.toThrow('could not read the Markdown file');
        await vi.advanceTimersByTimeAsync(10100);
        await pending;
        expect(close).toHaveBeenCalledOnce();
      } finally { vi.useRealTimers(); }
    });

    it('downloads a generated file directly from its card without requiring a Code/Preview viewer', async () => {
      vi.useFakeTimers();
      try {
        mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
        document.body.innerHTML = '<div><button data-testid="file-card-open" aria-label="View Fetch crypto"></button><button aria-label="Download Fetch crypto"></button></div>';
        vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, download: {
          title: 'fetch_crypto.py', base64: 'cHJpbnQoMSkK', mime_type: 'text/x-python', size_bytes: 9,
        } });
        const pending = parser.readConversation();
        await vi.advanceTimersByTimeAsync(10100);
        const result = await pending;
        expect(result.artifacts).toContainEqual(expect.objectContaining({ title: 'fetch_crypto.py', version: 'file', content: 'print(1)\n' }));
        expect(result.warnings).toEqual([]);
      } finally { vi.useRealTimers(); }
    });

    it('reads a generated code file exactly from its Code viewer and restores Preview', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      document.body.innerHTML = `<button data-testid="file-card-open" aria-label="View Fetch crypto"></button>
        <section><div data-pane-header><h2 title="Fetch crypto"></h2>
        <div role="radiogroup" aria-label="File view mode"><button role="radio" aria-label="Code"></button><button role="radio" aria-label="Preview" aria-checked="true"></button></div></div>
        <div id="wiggle-file-content"></div><button aria-label="Close"></button></section>`;
      const source = '# Source\n\ndef fetch():\n    return "BTC"\n';
      document.querySelector('[aria-label="Code"]')!.addEventListener('click', () => {
        const pre = document.createElement('pre'); const code = document.createElement('code');
        code.textContent = source; pre.append(code); document.querySelector('#wiggle-file-content')!.replaceChildren(pre);
      });
      const restore = vi.fn();
      document.querySelector('[aria-label="Preview"]')!.addEventListener('click', restore);
      const result = await parser.readConversation();
      expect(result.artifacts).toContainEqual({ title: 'Fetch crypto', version: 'rendered', content: source });
      expect(result.warnings).toContainEqual(expect.stringContaining('Code view'));
      expect(restore).toHaveBeenCalledOnce();
    });

    it('reports unsupported file cards instead of silently omitting them', async () => {
      vi.useFakeTimers();
      try {
        mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
        document.body.innerHTML = '<button data-testid="file-card-open" aria-label="View result.xlsx"></button>';
        const pending = parser.readConversation();
        await vi.advanceTimersByTimeAsync(10100);
        const result = await pending;
        expect(result.warnings).toContainEqual(expect.stringContaining('result.xlsx'));
      } finally { vi.useRealTimers(); }
    });

    it('exports a Claude Docs frame card instead of silently omitting its document', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = `<button data-testid="frame-card-open" aria-label="View Research report"></button>
        <div role="region" aria-label="Artifact panel: Research report">
          <iframe title="Research report" src="/code/artifact/22222222-2222-4222-8222-222222222222"></iframe>
        </div>`;
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({
        success: true, html: '<h1>Original research document</h1><p>Complete ending.</p><a href="https://example.org/report">Evidence</a>',
      });

      const { artifacts: [artifact], warnings } = await parser.readConversation();

      expect(artifact).toEqual({ title: 'Research report', version: 'rendered', content: '# Original research document\n\nComplete ending.\n\n[Evidence](https://example.org/report)' });
      expect(warnings).toContain('Claude: the document source was not available in the conversation API; exported the rendered Markdown document.');
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'READ_CLAUDE_DOC', artifactId: '22222222-2222-4222-8222-222222222222', title: 'Research report' });
    });

    it('reads distinct Claude Docs IDs once, even when multiple documents share a title', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      const resume = '22222222-2222-4222-8222-222222222221';
      const portfolio = '22222222-2222-4222-8222-222222222222';
      const unavailable = '22222222-2222-4222-8222-222222222223';
      const ids = [resume, unavailable, portfolio, portfolio];
      document.body.innerHTML = ids.map(id => `<button data-testid="frame-card-open" data-opens-artifact="https://claude.ai/code/artifact/${id}" aria-label="View Report"></button>`).join('')
        + `<div role="region" aria-label="Artifact panel: Report"><iframe src="/code/artifact/${portfolio}"></iframe></div>`;
      const panel = document.querySelector('[role="region"]')!;
      for (const [index, card] of Array.from(document.querySelectorAll('button')).entries()) {
        card.addEventListener('click', () => panel.querySelector('iframe')!.setAttribute('src', `/code/artifact/${ids[index]}`));
      }
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request) => {
        if (request.artifactId === unavailable) return { success: false, error: 'Document inaccessible' };
        return { success: true, html: request.artifactId === resume ? '<p>Resume body</p>' : '<p>Portfolio body</p>' };
      });

      const result = await parser.readConversation();

      expect(result.artifacts.map(artifact => artifact.content)).toEqual(['Resume body', 'Portfolio body']);
      expect(result.warnings).toContainEqual(expect.stringContaining('Document inaccessible'));
      expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([request]) => request.type === 'READ_CLAUDE_DOC')
        .map(([request]) => request.artifactId)).toEqual([resume, unavailable, portfolio, unavailable]);
      expect(panel.querySelector('iframe')!.getAttribute('src')).toBe(`/code/artifact/${portfolio}`);
    });

    it('finds Claude Docs in the activity panel when the conversation cards are unmounted', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222'];
      document.body.innerHTML = `<button data-chorus-callout="activity-panel" aria-pressed="false" aria-label="Activity panel"></button>
        <aside data-testid="activity-panel" inert aria-hidden="true"><div data-tab-section>
          ${ids.map((id, index) => `<button data-opens-artifact="/code/artifact/${id}"><span><span data-artifact-mark="document"></span></span><span class="truncate">Document ${index + 1}</span><span>Claude Docs</span></button>`).join('')}
        </div></aside>
        <div role="region" aria-label="Artifact panel: Document 2"><iframe src="/code/artifact/${ids[1]}"></iframe></div>`;
      const panel = document.querySelector('[role="region"]')!;
      const activity = document.querySelector('aside')!;
      const trigger = document.querySelector('button')!;
      trigger.onclick = () => {
        const open = trigger.getAttribute('aria-pressed') === 'true';
        trigger.setAttribute('aria-pressed', String(!open));
        activity.toggleAttribute('inert', open);
      };
      for (const [index, card] of Array.from(activity.querySelectorAll('button')).entries()) {
        card.onclick = () => {
          if (activity.hasAttribute('inert')) return;
          panel.setAttribute('aria-label', `Artifact panel: Document ${index + 1}`);
          panel.querySelector('iframe')!.setAttribute('src', `/code/artifact/${ids[index]}`);
          trigger.click();
        };
      }
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async request =>
        ({ success: true, html: `<p>Body ${ids.indexOf(request.artifactId) + 1}</p>` }));

      const result = await parser.readConversation();

      expect(result.artifacts).toEqual([
        { title: 'Document 1', version: 'rendered', content: 'Body 1' },
        { title: 'Document 2', version: 'rendered', content: 'Body 2' },
      ]);
      expect(panel.querySelector('iframe')!.getAttribute('src')).toBe(`/code/artifact/${ids[1]}`);
      expect(activity.hasAttribute('inert')).toBe(true);
    });

    // Measured 2026-12-05: an export of a 13-document conversation held 8
    // documents and warned about 1; the other 4 left no trace. The conversation
    // API names every document the conversation created, so each one is
    // exported or warned about even when the page shows no card for it.
    it.each([false, true])('accounts for a Claude Docs card absent from the mounted history (loadable=%s)', async loadable => {
      const id = '22222222-2222-4222-8222-222222222224';
      // The measured result text: JSON, then guidance for the model
      const created = `{"verdict":"allow","acks":[{"verdict":"allow","minted":"cafe79eb-58b7"}],"created":{"verdict":"allow","minted":"${id}","bound":true},"frame":{"slug":"${id}","url":"https://claude.ai/artifact/AbCdEf","artifactUrl":"https://claude.ai/artifact/AbCdEf"}}\n\nOpen the doc right after its birth.`;
      mockFetch({ [conversationPath]: { status: 200, body: conversation({
        chat_messages: [
          message({ uuid: 'h0', index: 0, content: [text('Write my ledger')] }),
          message({
            uuid: 'a1', index: 1, sender: 'assistant', parent_message_uuid: 'h0',
            content: [
              { type: 'tool_use', id: 'toolu_1', name: 'mcp__Claude_Docs__batch', input: { container: { kind: 'project', create: { name: 'Career ledger', doc: { markdown: '# Career ledger' } } }, batch: [] } },
              { type: 'tool_result', tool_use_id: 'toolu_1', name: 'mcp__Claude_Docs__batch', is_error: false, content: [{ type: 'text', text: created }] },
              text('The ledger is up.'),
            ],
          }),
        ],
      }) } });

      if (loadable) {
        document.body.innerHTML = '<button id="earlier">Load earlier messages</button>';
        document.getElementById('earlier')!.addEventListener('focusin', event => {
          (event.target as HTMLElement).remove();
          document.body.insertAdjacentHTML('beforeend', `<button data-testid="frame-card-open" data-opens-artifact="/code/artifact/${id}" aria-label="View Career ledger"></button>`);
          document.querySelector<HTMLButtonElement>('[data-testid="frame-card-open"]')!.onclick = () => {
            document.body.insertAdjacentHTML('beforeend', `<section role="region" aria-label="Artifact panel: Career ledger"><iframe src="/code/artifact/${id}"></iframe><button aria-label="Close"></button></section>`);
            document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.onclick = () => document.querySelector('[role="region"]')!.remove();
          };
        });
        vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html: '<p>Original ledger body</p>' });
      }
      const result = await parser.readConversation();

      if (loadable) {
        expect(result.artifacts).toContainEqual({ title: 'Career ledger', version: 'rendered', content: 'Original ledger body' });
        expect(result.warnings.some(warning => warning.includes('could not export document'))).toBe(false);
      } else {
        expect(result.artifacts).toEqual([]);
        expect(result.warnings).toContain('Claude: could not export document "Career ledger": the document card is unavailable');
      }
    });

    it.each(['focus then click', 'scroll without pagination'])('collects documents between history endpoints: %s', async mode => {
      const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222223'];
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ chat_messages: [
        message({ uuid: 'h0', index: 0, content: [text('Write documents')] }),
        message({ uuid: 'a1', index: 1, sender: 'assistant', parent_message_uuid: 'h0', content: ids.flatMap((id, index) => [
          { type: 'tool_use', id, name: 'mcp__Claude_Docs__batch', input: { container: { create: { name: `Document ${index + 1}` } } } },
          { type: 'tool_result', tool_use_id: id, name: 'mcp__Claude_Docs__batch', content: [{ type: 'text', text: JSON.stringify({ created: { verdict: 'allow', minted: id, bound: true } }) }] },
        ]) }),
      ] }) } });
      document.body.innerHTML = '<input id="original-focus"><div data-testid="chat-column-body"><div id="history" style="overflow-y:auto"><div role="feed" aria-label="Chat messages"></div></div></div>';
      const history = document.getElementById('history')!;
      const feed = history.querySelector('[role="feed"]')!;
      const originalFocus = document.getElementById('original-focus')!;
      originalFocus.focus();
      const mount = (index: number) => {
        feed.innerHTML = `<div role="article" aria-posinset="${index + 1}"><span role="button" tabindex="0" data-testid="frame-card-open" data-opens-artifact="/code/artifact/${ids[index]}" aria-label="View Document ${index + 1}"></span></div>`;
        feed.querySelector<HTMLElement>('[data-testid="frame-card-open"]')!.onclick = () => {
          document.querySelector('[role="region"]')?.remove();
          document.body.insertAdjacentHTML('beforeend', `<section role="region" aria-label="Artifact panel: Document ${index + 1}"><iframe src="/code/artifact/${ids[index]}"></iframe><button aria-label="Close"></button></section>`);
          document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.onclick = () => document.querySelector('[role="region"]')!.remove();
        };
      };
      let top = 600;
      if (mode === 'focus then click') {
        mount(2);
        history.insertAdjacentHTML('beforeend', '<button tabindex="-1">Load earlier messages</button>');
        const earlier = history.querySelector<HTMLButtonElement>('button')!;
        // Exercise a control that survives focus and advances again on click;
        // the range loaded by focus must be read before the second action.
        earlier.onfocus = () => mount(1);
        earlier.onclick = () => { mount(0); earlier.remove(); };
      } else {
        Object.defineProperties(history, {
          clientHeight: { get: () => 600 }, scrollHeight: { get: () => 1800 },
          scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(1200, value)); mount(Math.min(2, Math.floor(top / 600))); } },
        });
        mount(1);
      }
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async request => ({ success: true, html: `<p>Body ${ids.indexOf(request.artifactId) + 1}</p>` }));

      const result = await parser.readConversation();

      expect(result.artifacts.map(artifact => artifact.content).sort()).toEqual(['Body 1', 'Body 2', 'Body 3']);
      expect(result.warnings.some(warning => warning.includes('could not export document'))).toBe(false);
      expect(result.messages).toHaveLength(2);
      expect(document.activeElement).toBe(originalFocus);
      if (mode === 'scroll without pagination') expect(top).toBe(600);
    });

    it('exports each listed document even when the page reuses its card for another document', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222'];
      const card = (id: string, title: string) => `<button data-opens-artifact="/code/artifact/${id}"><span><span data-artifact-mark="document"></span></span><span class="truncate">${title}</span><span>Claude Docs</span></button>`;
      document.body.innerHTML = `<aside data-testid="activity-panel"><div data-tab-section>${card(ids[0], 'Document 1')}${card(ids[1], 'Document 2')}</div></aside>
        <div role="region" aria-label="Artifact panel: Document 1"><iframe src="/code/artifact/${ids[0]}"></iframe></div>`;
      const panel = document.querySelector('[role="region"]')!;
      const section = document.querySelector('[data-tab-section]')!;
      const open = (button: Element) => {
        const id = button.getAttribute('data-opens-artifact')!.split('/').pop()!;
        panel.setAttribute('aria-label', `Artifact panel: ${button.querySelector('.truncate')!.textContent}`);
        panel.querySelector('iframe')!.setAttribute('src', `/code/artifact/${id}`);
      };
      section.addEventListener('click', event => {
        const button = (event.target as Element).closest('button');
        if (button) open(button);
      });
      vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (request) => {
        if (request.artifactId === ids[0]) {
          // The list re-renders in place: the second card's element now
          // shows the first document, and a new element shows the second.
          const second = section.querySelectorAll('button')[1];
          second.setAttribute('data-opens-artifact', `/code/artifact/${ids[0]}`);
          second.querySelector('.truncate')!.textContent = 'Document 1';
          section.insertAdjacentHTML('beforeend', card(ids[1], 'Document 2'));
        }
        return { success: true, html: `<p>Body ${ids.indexOf(request.artifactId) + 1}</p>` };
      });

      const result = await parser.readConversation();

      expect(result.artifacts.map(artifact => artifact.content)).toEqual(['Body 1', 'Body 2']);
    });

    it('keeps a Dashboard frame as HTML rather than flattening its chart into Markdown', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      document.body.innerHTML = `<button data-testid="frame-card-open" aria-label="View Crypto backtest"></button>
        <div role="region" aria-label="Artifact panel: Crypto backtest"><iframe src="/code/artifact/6397aa2c-16c9-4e9a-8143-da9a4201dc5d"></iframe></div>`;
      const html = '<!doctype html><html><body><h1>Crypto backtest</h1><svg><path d="M1 1L9 9"/></svg></body></html>';
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html });
      const result = await parser.readConversation();
      expect(result.artifacts).toContainEqual({ title: 'Crypto backtest.html', version: 'rendered', content: html });
      expect(result.warnings).toContain('Claude: the dashboard was exported as a static HTML snapshot of its current view.');
    });

    it('fails on inaccessible Claude Docs content and closes a panel it opened', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = '<button data-testid="frame-card-open" aria-label="View Report"></button>';
      const card = global.document.querySelector('button')!;
      const close = vi.fn();
      card.addEventListener('click', () => {
        global.document.body.insertAdjacentHTML('beforeend', '<div role="region" aria-label="Artifact panel: Report"><button aria-label="Close"></button><iframe src="/code/artifact/22222222-2222-4222-8222-222222222222"></iframe></div>');
        global.document.querySelector('[aria-label="Close"]')!.addEventListener('click', close);
      });
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: false, error: 'Document inaccessible' });
      await expect(parser.readConversation()).rejects.toThrow('Document inaccessible');
      expect(close).toHaveBeenCalledOnce();
    });

    it('restores another document panel after reading the latest Claude Docs card', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = '<button data-testid="frame-card-open" aria-label="View Earlier"></button><button data-testid="frame-card-open" aria-label="View Latest"></button><div role="region" aria-label="Artifact panel: Earlier"></div>';
      const region = global.document.querySelector('[role="region"]')!;
      const [earlier, latest] = Array.from(global.document.querySelectorAll('button'));
      const restore = vi.fn(() => region.setAttribute('aria-label', 'Artifact panel: Earlier'));
      earlier.addEventListener('click', restore);
      latest.addEventListener('click', () => {
        region.setAttribute('aria-label', 'Artifact panel: Latest');
        region.innerHTML = '<iframe src="/code/artifact/22222222-2222-4222-8222-222222222222"></iframe>';
      });
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true, html: '<p>Latest body</p>' });
      const { artifacts: [artifact] } = await parser.readConversation();
      expect(artifact?.content).toBe('Latest body');
      expect(restore).toHaveBeenCalledOnce();
      expect(region.getAttribute('aria-label')).toBe('Artifact panel: Earlier');
    });

    it('reads the conversation of the current URL from the active organization', async () => {
      const calls = mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      await parser.readConversation();

      const url = new URL(calls[0].url);
      expect(url.origin).toBe('https://claude.ai');
      expect(url.pathname).toBe(conversationPath);
      expect(url.searchParams.get('tree')).toBe('True');
      expect(url.searchParams.get('rendering_mode')).toBe('messages');
      expect(url.searchParams.get('render_all_tools')).toBe('true');
    });

    it('exports only the text the page shows, not thinking or tool traffic', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      const { messages, title } = await parser.readConversation();

      expect(title).toBe('Arc explained');
      expect(messages).toEqual([
        { role: 'user', contentMarkdown: 'What is Arc?', timestamp: '2026-09-24T01:00:00.000000Z' },
        {
          role: 'assistant',
          contentMarkdown: 'Arc is a layer-1 chain.',
          timestamp: '2026-09-24T01:00:05.000000Z',
        },
      ]);
    });

    it('joins every text block of a turn, including interim notes between tool calls', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({ uuid: 'h0', content: [text('Check it')] }),
              message({
                uuid: 'a1',
                sender: 'assistant',
                parent_message_uuid: 'h0',
                content: [
                  text('Let me fetch the terms.'),
                  { type: 'tool_use', name: 'web_fetch', input: {} },
                  { type: 'tool_result', name: 'web_fetch', content: [] },
                  text('## Answer\n\nFinal body.'),
                ],
              }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages[1].contentMarkdown).toBe('Let me fetch the terms.\n\n## Answer\n\nFinal body.');
    });

    it('follows the branch the page shows when a message was edited or retried', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            current_leaf_message_uuid: 'a3b',
            chat_messages: [
              message({ uuid: 'h0', index: 0, content: [text('Q0')] }),
              message({ uuid: 'a1', index: 1, sender: 'assistant', parent_message_uuid: 'h0', content: [text('A1')] }),
              message({ uuid: 'h2a', index: 2, parent_message_uuid: 'a1', content: [text('Q2 first try')] }),
              message({ uuid: 'a3a', index: 3, sender: 'assistant', parent_message_uuid: 'h2a', content: [text('A3 first try')] }),
              message({ uuid: 'h2b', index: 2, parent_message_uuid: 'a1', content: [text('Q2 edited')] }),
              message({ uuid: 'a3b', index: 3, sender: 'assistant', parent_message_uuid: 'h2b', content: [text('A3 edited')] }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages.map((m) => m.contentMarkdown)).toEqual(['Q0', 'A1', 'Q2 edited', 'A3 edited']);
    });

    /**
     * Markers are reference-style links: plain text reads as "[1]" with the
     * URL listed under the turn, and a Markdown viewer renders them as links.
     */
    it('marks each citation where it ends and lists its sources once', async () => {
      const body = 'Arc launched in 2026. Validators include banks.\n\nUSDC is the gas token.';
      const first = body.indexOf('.') + 1;
      const second = body.indexOf('banks.') + 'banks.'.length;
      const third = body.length;
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({ uuid: 'h0', content: [text('Q')] }),
              message({
                uuid: 'a1',
                sender: 'assistant',
                parent_message_uuid: 'h0',
                content: [
                  text(body, [
                    citation(0, first, 'https://news.example/arc', 'Arc launches'),
                    citation(first + 1, second, 'https://block.example/validators', 'Validators', [
                      { url: 'https://block.example/validators', title: 'Validators' },
                      { url: 'https://news.example/arc', title: 'Arc launches' },
                    ]),
                    citation(second + 2, third, 'https://docs.example/gas', 'Gas "fees"'),
                  ]),
                ],
              }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages[1].contentMarkdown).toBe(
        'Arc launched in 2026. [1] Validators include banks. [2][1]\n\n' +
          'USDC is the gas token. [3]\n\n' +
          '[1]: https://news.example/arc "Arc launches"\n' +
          '[2]: https://block.example/validators "Validators"\n' +
          '[3]: https://docs.example/gas "Gas \\"fees\\""'
      );
    });

    it('keeps the full Claude paste and names ordinary files attached to the same turn', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            current_leaf_message_uuid: 'h0',
            chat_messages: [
              message({
                uuid: 'h0',
                content: [text('Summarize these')],
                attachments: [
                  { file_name: 'notes.md', file_type: 'text/markdown', extracted_content: 'secret body' },
                  { file_name: '', file_type: 'txt', extracted_content: '  ## pasted body\r\n\r\nend\n' },
                ],
                files: [{ file_name: 'chart.png', file_kind: 'image' }],
              }),
            ],
          }),
        },
      });

      const { messages, warnings } = await parser.readConversation();

      expect(messages[0].contentMarkdown).toBe(
        'Summarize these\n\n[File: notes.md]\n\n[File: Pasted text]\n\n  ## pasted body\r\n\r\nend\n\n\n[File: chart.png]'
      );
      expect(warnings).toEqual([]);
    });

    it('keeps an unavailable visualization marker at its original position and warns', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({ uuid: 'h0', content: [text('Draw it')] }),
              message({
                uuid: 'a1',
                sender: 'assistant',
                parent_message_uuid: 'h0',
                content: [
                  text('Here is the flow:'),
                  { type: 'tool_use', name: 'visualize', input: { title: 'Payment flow' } },
                  text('It settles in one block.'),
                ],
              }),
            ],
          }),
        },
      });

      const { messages, warnings } = await parser.readConversation();

      expect(messages[1].contentMarkdown).toBe(
        'Here is the flow:\n\n[Visualization unavailable: Payment flow]\n\nIt settles in one block.'
      );
      expect(warnings).toEqual([expect.stringContaining('could not preserve visualization')]);
    });

    it('rebuilds the latest artifact from its create and update commands', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            current_leaf_message_uuid: 'a3',
            chat_messages: [
              message({ uuid: 'h0', content: [text('Write a doc')] }),
              message({
                uuid: 'a1',
                sender: 'assistant',
                parent_message_uuid: 'h0',
                content: [
                  {
                    type: 'tool_use',
                    name: 'artifacts',
                    input: { id: 'doc', command: 'create', title: 'Plan', content: '# Plan\n\nStep one' },
                  },
                  text('Created.'),
                ],
              }),
              message({ uuid: 'h2', parent_message_uuid: 'a1', content: [text('Add a step')] }),
              message({
                uuid: 'a3',
                sender: 'assistant',
                parent_message_uuid: 'h2',
                content: [
                  {
                    type: 'tool_use',
                    name: 'artifacts',
                    input: { id: 'doc', command: 'update', old_str: 'Step one', new_str: 'Step one\nStep two' },
                  },
                  text('Updated.'),
                ],
              }),
            ],
          }),
        },
      });

      const { messages, artifacts: [artifact] } = await parser.readConversation();

      expect(messages[1].contentMarkdown).toBe('[Artifact: Plan]\n\nCreated.');
      expect(messages[3].contentMarkdown).toBe('[Artifact: Plan]\n\nUpdated.');
      expect(artifact).toEqual({ title: 'Plan', version: 'v2', content: '# Plan\n\nStep one\nStep two' });
    });

    it('preserves a visible research document when the API does not carry artifact commands', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });
      global.document.body.innerHTML = `<button data-testid="artifact-card-open" aria-label="View Research report"></button>
        <div role="region" aria-label="Artifact panel: Research report"><div id="markdown-artifact"><div class="standard-markdown">
          <h1>Original research document</h1><p>Complete last paragraph.</p><a href="https://example.org/report">Evidence</a>
        </div></div></div>`;
      const { artifacts: [artifact] } = await parser.readConversation();
      expect(artifact?.title).toBe('Research report');
      expect(artifact?.content).toContain('# Original research document');
      expect(artifact?.content).toContain('Complete last paragraph.');
      expect(artifact?.content).toContain('https://example.org/report');
    });

    it('retains the API artifact body and supplements its missing rendered research sources', async () => {
      // The downloaded v1 artifact contains the full Markdown body but none
      // of the citation links shown in this matching document panel.
      const originalBody = '# Research report\n\nExact API body.\n\n```\n  code\n```';
      mockFetch({ [conversationPath]: { status: 200, body: conversation({
        chat_messages: [message({ uuid: 'a1', sender: 'assistant', content: [{
          type: 'tool_use', name: 'artifacts', input: {
            id: 'report', command: 'create', title: 'Research report', content: originalBody,
          },
        }] })],
      }) } });
      global.document.body.innerHTML = `<button data-testid="artifact-card-open" aria-label="View Research report"></button>
        <button data-testid="artifact-card-open" aria-label="View Other report"></button>
        <div role="region" aria-label="Artifact panel: Research report"><div id="markdown-artifact"><div class="standard-markdown">
          <h1>Research report</h1><p>Exact API body.
          <span class="inline-flex"><a class="group/tag" href="https://example.org/evidence">Evidence<svg></svg></a></span>
          <a href="https://example.org/second">Second source</a><a href="https://example.org/evidence">Evidence again</a></p>
        </div></div></div>
        <div role="region" aria-label="Artifact panel: Other report"><div id="markdown-artifact"><div class="standard-markdown">
          <a href="https://example.org/unrelated">Unrelated</a>
        </div></div></div>`;
      const { artifacts: [artifact], warnings } = await parser.readConversation();
      expect(artifact?.version).toBe('v1');
      expect(artifact?.content.startsWith(originalBody + '\n\n')).toBe(true);
      expect(artifact?.content).toContain('## Research sources');
      expect(artifact?.content).toContain('https://example.org/second');
      expect(artifact?.content.match(/https:\/\/example.org\/evidence/g)).toHaveLength(1);
      expect(artifact?.content).not.toContain('https://example.org/unrelated');
      expect(warnings).toEqual([]);
    });

    it('reports no artifact when the conversation made none', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      const { artifacts } = await parser.readConversation();

      expect(artifacts).toEqual([]);
    });

    // Reduced from claude.ai/chat/fa31b6c6-55d0-4c68-a088-67c56e3e8d9c
    // (2026-10-03). Claude asked which "BASE" to research and the user picked
    // an option inside the same assistant turn; the export dropped the choice.
    it('records a question Claude asked and the answer the user picked', async () => {
      const question = '"BASE"를 어떤 대상으로 조사할까요?';
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({ uuid: 'h0', content: [text('Research BASE')] }),
              message({
                uuid: 'a1',
                sender: 'assistant',
                parent_message_uuid: 'h0',
                content: [
                  text('제 추천은 A입니다.'),
                  {
                    type: 'tool_use',
                    id: 'toolu_ask',
                    name: 'AskUserQuestion',
                    input: {
                      questions: [{
                        question,
                        header: '조사 대상',
                        multiSelect: false,
                        options: [
                          { label: 'Base 네트워크 (Recommended)', description: 'Coinbase L2' },
                          { label: 'AERO (Aerodrome)', description: 'Base 생태계 토큰' },
                        ],
                      }],
                    },
                  },
                  {
                    type: 'tool_result',
                    tool_use_id: 'toolu_ask',
                    name: 'AskUserQuestion',
                    content: [{
                      type: 'text',
                      text: `Your questions have been answered: "${question}"="Base 네트워크 (Recommended)". You can now continue with these answers in mind.`,
                    }],
                  },
                  text('Base 리포트를 저장했습니다.'),
                ],
              }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages[1].contentMarkdown).toBe(
        '제 추천은 A입니다.\n\n' +
          `[Question: ${question}]\n` +
          '- Base 네트워크 (Recommended): Coinbase L2\n' +
          '- AERO (Aerodrome): Base 생태계 토큰\n' +
          '[User answer: Base 네트워크 (Recommended)]\n\n' +
          'Base 리포트를 저장했습니다.'
      );
    });

    it('keeps the answer to each of several questions apart', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({
                uuid: 'a1',
                sender: 'assistant',
                content: [
                  {
                    type: 'tool_use',
                    id: 'toolu_ask',
                    name: 'AskUserQuestion',
                    input: { questions: [{ question: 'Scope?', options: [] }, { question: 'Depth?', options: [] }] },
                  },
                  {
                    type: 'tool_result',
                    tool_use_id: 'toolu_ask',
                    content: [{
                      type: 'text',
                      text: 'Your questions have been answered: "Scope?"="Base, "the chain"", "Depth?"="Deep". You can now continue with these answers in mind.',
                    }],
                  },
                ],
              }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages[0].contentMarkdown).toBe(
        '[Question: Scope?]\n[User answer: Base, "the chain"]\n\n[Question: Depth?]\n[User answer: Deep]'
      );
    });

    it('keeps the tool result as written when the answers cannot be told apart', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            chat_messages: [
              message({
                uuid: 'a1',
                sender: 'assistant',
                content: [
                  { type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions: [{ question: 'Scope?' }] } },
                  { type: 'tool_result', tool_use_id: 'toolu_ask', is_error: true, content: [{ type: 'text', text: 'User declined to answer.' }] },
                ],
              }),
            ],
          }),
        },
      });

      const { messages } = await parser.readConversation();

      expect(messages[0].contentMarkdown).toBe('[Question: Scope?]\n[User answer: User declined to answer.]');
    });

    // Same conversation: the report was written to the project with the
    // Projects tool. The page shows its card after the answer, and the file's
    // text lives only in the project, not in the conversation API.
    it('exports a project file the answer presented, from the project', async () => {
      const report = '# BASE - Base\n\n**기준일은 2026-10-03이다.**\n';
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            project_uuid: PROJECT,
            chat_messages: [
              message({
                uuid: 'a1',
                sender: 'assistant',
                content: [
                  {
                    type: 'tool_use',
                    id: 'toolu_scratch',
                    name: 'Projects',
                    input: { method: 'project_write', path: 'claude/scratch.md', present_to_user: false },
                  },
                  {
                    type: 'tool_result',
                    tool_use_id: 'toolu_scratch',
                    name: 'Projects',
                    content: [{ type: 'text', text: JSON.stringify({ method: 'project_write', path: 'claude/scratch.md', doc_uuid: 'doc-scratch' }) }],
                  },
                  {
                    type: 'tool_use',
                    id: 'toolu_write',
                    name: 'Projects',
                    input: {
                      local_path: '/home/claude/BASE (Base) 조건부 평가 리포트.md',
                      method: 'project_write',
                      path: 'claude/BASE (Base) 조건부 평가 리포트.md',
                      present_to_user: true,
                    },
                  },
                  {
                    type: 'tool_result',
                    tool_use_id: 'toolu_write',
                    name: 'Projects',
                    is_error: false,
                    content: [{
                      type: 'text',
                      text: JSON.stringify({
                        method: 'project_write',
                        path: 'claude/BASE (Base) 조건부 평가 리포트.md',
                        doc_uuid: 'doc-1',
                        replaced: false,
                        present_to_user: true,
                      }),
                    }],
                  },
                  text('리포트를 저장했습니다.'),
                ],
              }),
            ],
          }),
        },
        [`/api/organizations/${ORG}/projects/${PROJECT}/docs/doc-1`]: {
          status: 200,
          body: { uuid: 'doc-1', file_name: 'claude/BASE (Base) 조건부 평가 리포트.md', content: report },
        },
      });

      const { messages, artifacts, warnings } = await parser.readConversation();

      expect(messages[0].contentMarkdown).toBe(
        '리포트를 저장했습니다.\n\n[Artifact: claude/BASE (Base) 조건부 평가 리포트.md]'
      );
      expect(artifacts).toEqual([
        { title: 'claude/BASE (Base) 조건부 평가 리포트.md', version: 'file', content: report },
      ]);
      expect(warnings).toEqual([]);
    });

    it('warns and keeps the marker when a presented project file cannot be read', async () => {
      mockFetch({
        [conversationPath]: {
          status: 200,
          body: conversation({
            project_uuid: PROJECT,
            chat_messages: [
              message({
                uuid: 'a1',
                sender: 'assistant',
                content: [
                  { type: 'tool_use', id: 'toolu_write', name: 'Projects', input: { method: 'project_write', path: 'report.md', present_to_user: true } },
                  { type: 'tool_result', tool_use_id: 'toolu_write', content: [{ type: 'text', text: '{"method":"project_write","path":"report.md","doc_uuid":"gone"}' }] },
                ],
              }),
            ],
          }),
        },
      });

      const { messages, artifacts, warnings } = await parser.readConversation();

      expect(messages[0].contentMarkdown).toBe('[Artifact: report.md]');
      expect(artifacts).toEqual([]);
      expect(warnings).toEqual(['Claude: could not read the project file "report.md" (HTTP 404).']);
    });

    it('does not duplicate a rendered source already present in the API document', async () => {
      const originalBody = '# Report\n\n[Evidence](https://example.org/evidence)';
      mockFetch({ [conversationPath]: { status: 200, body: conversation({
        chat_messages: [message({ uuid: 'a1', sender: 'assistant', content: [{
          type: 'tool_use', name: 'artifacts', input: {
            id: 'report', command: 'create', title: 'Report', content: originalBody,
          },
        }] })],
      }) } });
      global.document.body.innerHTML = `<button data-testid="artifact-card-open" aria-label="View Report"></button>
        <div role="region" aria-label="Artifact panel: Report"><div id="markdown-artifact"><div class="standard-markdown">
          <a href="https://example.org/evidence">Evidence</a>
        </div></div></div>`;
      const { artifacts: [artifact] } = await parser.readConversation();
      expect(artifact?.content).toBe(originalBody);
    });

    it('warns and retains the API document when rendered source acquisition fails', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({
        chat_messages: [message({ uuid: 'a1', sender: 'assistant', content: [{
          type: 'tool_use', name: 'artifacts', input: {
            id: 'report', command: 'create', title: 'Report', content: '# Complete API body',
          },
        }] })],
      }) } });
      vi.spyOn(parser as any, 'readRenderedDocument').mockRejectedValue(new Error('Document panel unavailable'));
      const { artifacts: [artifact], warnings } = await parser.readConversation();
      expect(artifact?.content).toBe('# Complete API body');
      expect(warnings).toEqual(["Claude: could not verify the artifact's rendered source links: Document panel unavailable"]);
    });

    it('names the project the conversation belongs to', async () => {
      mockFetch({
        [conversationPath]: { status: 200, body: conversation({ project_uuid: PROJECT }) },
        [`/api/organizations/${ORG}/projects/${PROJECT}`]: {
          status: 200,
          body: { uuid: PROJECT, name: 'CIRCLE' },
        },
      });

      const { project } = await parser.readConversation();

      expect(project).toEqual({ id: PROJECT, name: 'CIRCLE' });
    });

    it('keeps the project id when its name cannot be read', async () => {
      mockFetch({ [conversationPath]: { status: 200, body: conversation({ project_uuid: PROJECT }) } });

      const { project } = await parser.readConversation();

      expect(project).toEqual({ id: PROJECT, name: PROJECT });
    });

    it('finds the organization holding the conversation when no active one is recorded', async () => {
      global.document.cookie = 'lastActiveOrg=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      mockFetch({
        '/api/organizations': { status: 200, body: [{ uuid: 'other' }, { uuid: ORG }] },
        [conversationPath]: { status: 200, body: conversation() },
      });

      const { messages } = await parser.readConversation();

      expect(messages).toHaveLength(2);
    });

    it('fails loudly instead of exporting a partial page when the API refuses', async () => {
      mockFetch({ [conversationPath]: { status: 403, body: {} } });

      await expect(parser.readConversation()).rejects.toThrow(/Claude: could not load .*HTTP 403/);
    });

    it('fails loudly outside a conversation page', async () => {
      global.document = createDOMFromHTML('<html></html>', 'https://claude.ai/new') as any;
      mockFetch({});

      await expect(parser.readConversation()).rejects.toThrow(/Claude: open a conversation/);
    });

    it('warns when the page lists a different number of messages than the export holds', async () => {
      global.document.body.innerHTML = '<div role="article" aria-setsize="4" aria-posinset="4"></div>';
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      const { warnings } = await parser.readConversation();

      expect(warnings).toEqual(['The page lists 4 messages but the export holds 2.']);
    });

    // The page loads history in pages: on 2026-12-05 a 135-message
    // conversation listed aria-setsize 32 before earlier messages were loaded.
    it('does not warn when the page has loaded fewer messages than the export holds', async () => {
      global.document.body.innerHTML = '<div role="article" aria-setsize="1" aria-posinset="1"></div>';
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      const { warnings } = await parser.readConversation();

      expect(warnings).toEqual([]);
    });

    it('does not warn when the page agrees with the export', async () => {
      global.document.body.innerHTML = '<div role="article" aria-setsize="2" aria-posinset="2"></div>';
      mockFetch({ [conversationPath]: { status: 200, body: conversation() } });

      const { warnings } = await parser.readConversation();

      expect(warnings).toEqual([]);
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectClaudeDoc, readClaudeDocFrame } from '../../src/claude-doc-frames';
import { JSDOM } from 'jsdom';
import { htmlToMarkdown } from '../../src/content/converter';
import { reportHtml } from '../../src/content/parsers/report-html';

const id = '22222222-2222-4222-8222-222222222222';
const originalAncestors = Object.getOwnPropertyDescriptor(document.location, 'ancestorOrigins');

afterEach(() => {
  document.body.innerHTML = '';
  if (originalAncestors) Object.defineProperty(document.location, 'ancestorOrigins', originalAncestors);
  else delete (document.location as any).ancestorOrigins;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Claude Docs frame acquisition', () => {
  it('opens the host tab rail only for the matching artifact panel', () => {
    const doc = new JSDOM(`<section role="region" aria-label="Artifact panel: Report">
      <button data-testid="frame-page-control-rail" aria-haspopup="dialog" aria-expanded="false" aria-label="Overview, Tabs"></button>
      <iframe src="/code/artifact/${id}"></iframe></section>`, { url: 'https://claude.ai/chat/test' }).window.document;
    vi.stubGlobal('document', doc);
    const button = doc.querySelector('button')!;
    button.onclick = () => button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
    expect(readClaudeDocFrame('33333333-3333-4333-8333-333333333333', 'Report', { expanded: true })).toBeNull();
    expect(readClaudeDocFrame(id, 'Report', { expanded: true })).toEqual({ hostRail: true, expanded: true, label: 'Overview' });
    expect(readClaudeDocFrame(id, 'Report', { expanded: false })).toEqual({ hostRail: true, expanded: false, label: 'Overview' });
  });
  it('waits for a widget embed before its runtime widget element exists', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = `<div class="ProseMirror" role="textbox" aria-label="Report"><h1>Report</h1>
      <div data-lfile-embed="node/diagram" role="figure" aria-label="Widget">
        <div data-lfile-embed-body></div><div data-lfile-embed-caption>Diagram caption</div>
      </div><p>Complete ending.</p></div>`;
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
    const body = document.querySelector('[data-lfile-embed-body]')!;
    body.setAttribute('data-lfile-widget', 'diagram');
    body.setAttribute('data-lfile-widget-state', 'loading');
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
    body.setAttribute('data-lfile-widget-state', 'live');
    body.innerHTML = '<p>Rendered widget content.</p>';
    expect(readClaudeDocFrame(id, 'Report')).toContain('Rendered widget content.');
  });

  it('waits for document widgets instead of exporting their loading caption', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = '<div class="ProseMirror" role="textbox" aria-label="Report"><h1>Report</h1><div data-lfile-widget="diagram" data-lfile-widget-state="loading">Diagram caption</div></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
  });

  it('preserves a document SVG widget through report cleanup and Markdown conversion', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = `<style>.diagram-node { fill: rgb(12, 34, 56); }</style>
      <div class="ProseMirror" role="textbox" aria-label="Report"><h1>Report</h1>
        <div role="figure" aria-label="Widget" data-lfile-embed="node/diagram">
          <div data-lfile-widget="diagram" data-lfile-widget-state="live">
            <svg viewBox="0 0 760 316" role="img" aria-label="Ledger stages">
              <defs><marker id="ledger-arrow"><path d="M0 0L10 5L0 10z"/></marker></defs>
              <rect class="diagram-node" x="24" y="40" width="200" height="80"/>
              <path d="M240 98H264" marker-end="url(#ledger-arrow)"/>
              <text x="30" y="60">Single administrator</text><text x="270" y="60">Shared ledger</text>
            </svg>
          </div><p>Ledger structure: six stages</p>
        </div><p>Complete ending.</p><button>Comment</button><svg aria-hidden="true"><path d="M1 1"/></svg>
      </div>`;
    const original = document.querySelector('svg[role="img"]')!.outerHTML;
    const html = readClaudeDocFrame(id, 'Report')!;
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const markdown = htmlToMarkdown(reportHtml(body));
    const encoded = markdown.match(/!\[Ledger stages\]\(data:image\/svg\+xml,([^\s]+)\)/)?.[1];
    expect(encoded).toBeDefined();
    const svg = new DOMParser().parseFromString(decodeURIComponent(encoded!), 'image/svg+xml');
    expect(svg.querySelector('rect')?.getAttribute('style')).toContain('fill: rgb(12, 34, 56)');
    expect(svg.querySelector('path[marker-end]')?.getAttribute('d')).toBe('M240 98H264');
    expect(svg.querySelector('marker')?.id).toBe('ledger-arrow');
    expect(svg.documentElement.textContent).toContain('Single administrator');
    expect(svg.documentElement.textContent).toContain('Shared ledger');
    expect(markdown).toContain('Ledger structure: six stages');
    expect(markdown).toContain('Complete ending.');
    expect(markdown).not.toContain('Comment');
    expect(body.querySelectorAll('img')).toHaveLength(1);
    expect(document.querySelector('svg[role="img"]')!.outerHTML).toBe(original);
  });

  it('reads only the matching editor in the requested artifact origin', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = '<aside>Private comment</aside><div class="ProseMirror" role="textbox" aria-label="Report"><h1>Original body</h1><p>Ending.<svg></svg></p><img class="ProseMirror-separator"><br class="ProseMirror-trailingBreak"></div>';
    expect(readClaudeDocFrame(id, 'Other report')).toBeNull();
    expect(readClaudeDocFrame('wrong-id', 'Report')).toBeNull();
    expect(readClaudeDocFrame(id, 'Report')).toBe('<h1>Original body</h1><p>Ending.</p>');
  });

  // Measured 2026-12-05: the document panel's frame moved to
  // <id>.docs.frame.claudeusercontent.com, with the editor in a child frame.
  it('reads an editor whose artifact frame is on the docs subdomain', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.docs.frame.claudeusercontent.com`, 'https://claude.ai', 'https://claude.ai'] });
    document.body.innerHTML = '<div class="ProseMirror" role="textbox" aria-label="Report"><h1>Report</h1><p>Body.</p></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBe('<h1>Report</h1><p>Body.</p>');
    expect(readClaudeDocFrame('33333333-3333-4333-8333-333333333333', 'Report')).toBeNull();
  });

  it.each([
    ['AERO (Aerodrome / Aero) - 프로젝트의 실적과 토큰의 조건부 평가', ' Aero) - 프로젝트의 실적과 토큰의 조건부 평가'],
    ['Renamed report', 'Old report title'],
    ['Report without an accessible label', null],
  ])('reads the original heading when the accessible label differs: %s', (title, label) => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = '<div class="ProseMirror" role="textbox"><h1></h1><p>Complete ending.</p></div>';
    const editor = document.querySelector('.ProseMirror')!;
    if (label !== null) editor.setAttribute('aria-label', label);
    editor.querySelector('h1')!.textContent = title;

    expect(readClaudeDocFrame(id, title)).toBe(editor.innerHTML);
    expect(readClaudeDocFrame('wrong-id', title)).toBeNull();
    expect(readClaudeDocFrame(id, 'Another report')).toBeNull();
  });

  it('keeps label-only documents and rejects empty or ambiguous matching editors', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = '<div class="ProseMirror" role="textbox" aria-label="Report"><p>Original body.</p></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBe('<p>Original body.</p>');
    document.body.innerHTML += '<div class="ProseMirror" role="textbox" aria-label="Stale label"><h1>Report</h1><p>Second body.</p></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
    document.body.innerHTML = '<div class="ProseMirror" role="textbox" aria-label="Report"><p> </p></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
  });

  it('does not use a later section heading to accept an unrelated document', () => {
    Object.defineProperty(document.location, 'ancestorOrigins', { configurable: true, value: [`https://${id}.frame.claudeusercontent.com`] });
    document.body.innerHTML = '<div class="ProseMirror" role="textbox" aria-label="Other report"><h1>Other report</h1><p>Other body.</p><h1>Report</h1></div>';
    expect(readClaudeDocFrame(id, 'Report')).toBeNull();
  });

  it('rejects an invalid artifact ID before injecting', async () => {
    vi.mocked(chrome.scripting.executeScript).mockClear();
    await expect(collectClaudeDoc(1, '../other', 'Report')).rejects.toThrow(/invalid/);
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('waits for the editor to mount and fails explicitly if it never appears', async () => {
    vi.useFakeTimers();
    vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 0, result: null }]);
    const pending = expect(collectClaudeDoc(1, id, 'Report')).rejects.toThrow(/could not read the Claude Docs document/);
    await vi.advanceTimersByTimeAsync(10100);
    await pending;
  });

  it('retries initial empty frames and rejects ambiguous editors', async () => {
    vi.useFakeTimers();
    vi.mocked(chrome.scripting.executeScript)
      .mockResolvedValueOnce([{ frameId: 0, result: null }])
      .mockResolvedValueOnce([{ frameId: 4, result: '<p>Original body</p>' }]);
    const pending = collectClaudeDoc(1, id, 'Report');
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toBe('<p>Original body</p>');
    vi.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { frameId: 4, result: '<p>One</p>' }, { frameId: 5, result: '<p>Two</p>' },
    ]);
    await expect(collectClaudeDoc(1, id, 'Report')).rejects.toThrow(/multiple matching/);
  });

  it('keeps a document that finishes loading while its tab selector is unavailable', async () => {
    vi.useFakeTimers();
    const navigation = { frameId: 3, result: { expanded: false, selected: -1, labels: [] } };
    const editor = { frameId: 4, result: { html: '<p>Complete portfolio.</p>', text: 'Complete portfolio.' } };
    vi.mocked(chrome.scripting.executeScript).mockResolvedValueOnce([navigation]).mockResolvedValue([navigation, editor]);
    const pending = collectClaudeDoc(1, id, 'Portfolio');
    await vi.advanceTimersByTimeAsync(2100);
    await expect(pending).resolves.toBe('<p>Complete portfolio.</p>');
  });
});

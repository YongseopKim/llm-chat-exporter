import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectClaudeVisualization, readClaudeVisualizationFrame, prepareClaudeVisualizationFrame, clearClaudeVisualizationFrame, describeClaudeVisualizationFrame } from '../../src/claude-visualization-frames';

const name = 'llm-export-visualization-test';
const url = 'https://test.claudemcpcontent.com/mcp_apps';
const originalDocument = global.document;
const originalWindow = global.window;
afterEach(() => { global.document = originalDocument; global.window = originalWindow; vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Claude visualization frames', () => {
  it('accepts only the parent Claude handshake and removes all temporary markers', async () => {
    vi.useFakeTimers();
    const dom = new JSDOM('<body></body>', { url });
    global.document = dom.window.document as any; global.window = dom.window as any;
    prepareClaudeVisualizationFrame(name, url);
    const event = (origin: string, token: string) => new dom.window.MessageEvent('message', { origin, source: dom.window.parent, data: { type: 'LLM_EXPORT_VISUALIZATION', token } });
    window.dispatchEvent(event('https://evil.test', name));
    window.dispatchEvent(event('https://claude.ai', 'other-token'));
    expect(document.documentElement.hasAttribute('data-llm-export-visualization')).toBe(false);
    window.dispatchEvent(event('https://claude.ai', name));
    expect(document.documentElement.getAttribute('data-llm-export-visualization')).toBe(name);
    clearClaudeVisualizationFrame(name);
    expect(document.documentElement.hasAttribute('data-llm-export-visualization')).toBe(false);
    prepareClaudeVisualizationFrame(name, url);
    await vi.advanceTimersByTimeAsync(5100);
    expect(document.documentElement.hasAttribute('data-llm-export-preparing')).toBe(false);
  });
  it('reads only the named proxy and retains SVG paths, text and global marker definitions', () => {
    const dom = new JSDOM('<body><svg><defs><marker id="arrow"><path d="M2 1L8 5L2 9"/></marker></defs></svg><div id="vis-container"><svg viewBox="0 0 680 400"><g onclick="sendPrompt()"><text>Original participant</text><line marker-end="url(#arrow)"/></g><script>unsafe()</script></svg></div><aside>Unrelated UI</aside></body>', { url });
    global.document = dom.window.document as any; global.window = dom.window as any; document.documentElement.setAttribute('data-llm-export-visualization', name);
    expect(readClaudeVisualizationFrame('different', url)).toBeNull();
    expect(readClaudeVisualizationFrame(name, 'https://other.claudemcpcontent.com/mcp_apps')).toBeNull();
    const html = readClaudeVisualizationFrame(name, url)!;
    expect(html).toContain('Original participant');
    expect(html).toContain('M2 1L8 5L2 9');
    expect(html).toContain('url(#arrow)');
    expect(html).not.toContain('Unrelated UI');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('<script');
  });

  it.each(['https://evil.test/mcp_apps', 'https://test.claudemcpcontent.com.evil.test/mcp_apps', 'https://test.claudemcpcontent.com/other', 'http://test.claudemcpcontent.com/mcp_apps', 'https://user@test.claudemcpcontent.com/mcp_apps'])('rejects unsupported frame URLs before injection: %s', async frameUrl => {
    vi.mocked(chrome.scripting.executeScript).mockClear();
    await expect(collectClaudeVisualization(1, name, frameUrl)).rejects.toThrow('invalid');
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('retries loading frames, rejects ambiguous captures, and fails explicitly on missing content', async () => {
    vi.useFakeTimers();
    let reads = 0;
    vi.mocked(chrome.scripting.executeScript).mockImplementation(async options => options.func !== readClaudeVisualizationFrame ? [] : [{ frameId: 1, result: reads++ === 0 ? null : '<html>Diagram</html>' }]);
    const pending = collectClaudeVisualization(1, name, url);
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toBe('<html>Diagram</html>');
    expect(reads).toBe(2);
    vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 1, result: 'One' }, { frameId: 2, result: 'Two' }]);
    await expect(collectClaudeVisualization(1, name, url)).rejects.toThrow('ambiguous');
    vi.mocked(chrome.scripting.executeScript).mockResolvedValue([]);
    const failed = expect(collectClaudeVisualization(1, name, url)).rejects.toThrow('did not finish');
    await vi.advanceTimersByTimeAsync(5100);
    await failed;
  });

  // 2026-11-30: a displayed MCP widget failed with only "did not finish
  // loading". The failure now says which step never happened.
  it('says which step failed when the visualization cannot be read', async () => {
    vi.useFakeTimers();
    vi.mocked(chrome.scripting.executeScript).mockImplementation(async options =>
      options.func === describeClaudeVisualizationFrame
        ? [{ frameId: 1, result: { handshake: false, containers: 0 } }, { frameId: 0, result: null }]
        : []);
    const failed = expect(collectClaudeVisualization(1, name, url)).rejects.toThrow(
      'Claude: the visualization did not finish loading (proxy frames 1, handshakes 0, #vis-container 0).');
    await vi.advanceTimersByTimeAsync(5100);
    await failed;
  });

  it('describes only proxy frames on the requested origin and path', () => {
    const frameUrl = `${url}?stable-origin=1&keep=1`;
    const dom = new JSDOM('<body><div id="vis-container"><svg></svg></div></body>', { url: frameUrl });
    global.document = dom.window.document as any; global.window = dom.window as any;
    document.documentElement.setAttribute('data-llm-export-visualization', name);
    expect(describeClaudeVisualizationFrame(name, frameUrl)).toEqual({ handshake: true, containers: 1 });
    expect(describeClaudeVisualizationFrame('other', url)).toEqual({ handshake: false, containers: 1 });
    expect(describeClaudeVisualizationFrame(name, 'https://other.claudemcpcontent.com/mcp_apps')).toBeNull();
  });

  // Measured 2026-11-30: the widget iframe's src ended in "&keep=1", and on
  // Chrome the proxy page ("MCP-UI Proxy") deletes `keep` and `uniq` from its
  // own address with history.replaceState. Its location (434 characters) no
  // longer equalled the src (441), so a displayed widget failed with "proxy
  // frames 2, URL matches 0, handshakes 0, #vis-container 2".
  it('prepares and reads a proxy that removed parameters from its own address', () => {
    vi.useFakeTimers();
    const address = `${url}?stable-origin=true&connect-src=https%3A%2F%2Fesm.sh`;
    const src = `${address}&keep=1`;
    const dom = new JSDOM('<body><div id="vis-container"><svg><text>Kept diagram</text></svg></div></body>', { url: address });
    global.document = dom.window.document as any; global.window = dom.window as any;
    prepareClaudeVisualizationFrame(name, src);
    window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'https://claude.ai', source: dom.window.parent, data: { type: 'LLM_EXPORT_VISUALIZATION', token: name } }));
    expect(document.documentElement.getAttribute('data-llm-export-visualization')).toBe(name);
    expect(readClaudeVisualizationFrame(name, src)).toContain('Kept diagram');
  });

  it('leaves a frame on another path of the proxy origin alone', () => {
    vi.useFakeTimers();
    const dom = new JSDOM('<body><div id="vis-container"><svg><text>Other page</text></svg></div></body>', { url: 'https://test.claudemcpcontent.com/other' });
    global.document = dom.window.document as any; global.window = dom.window as any;
    prepareClaudeVisualizationFrame(name, url);
    window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'https://claude.ai', source: dom.window.parent, data: { type: 'LLM_EXPORT_VISUALIZATION', token: name } }));
    expect(document.documentElement.hasAttribute('data-llm-export-visualization')).toBe(false);
    document.documentElement.setAttribute('data-llm-export-visualization', name);
    expect(readClaudeVisualizationFrame(name, url)).toBeNull();
  });
});

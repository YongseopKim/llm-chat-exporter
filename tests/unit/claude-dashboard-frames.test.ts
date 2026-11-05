import { afterEach, describe, expect, it } from 'vitest';
import { readClaudeDocFrame } from '../../src/claude-doc-frames';
import { createDOMFromHTML } from './parsers/shared/fixtures';

const id = '6397aa2c-16c9-4e9a-8143-da9a4201dc5d';
const originalDocument = global.document;
const originalWindow = global.window;

function install(body: string, frameId = id) {
  const doc = createDOMFromHTML(`<html><head><title>Dashboard</title><style>.gain { color: rgb(12, 34, 56); display: grid; grid-template-columns: 1fr 1fr; }</style></head><body>${body}</body></html>`, `https://${frameId}.frame.claudeusercontent.com/_f/render/`);
  global.document = doc;
  global.window = doc.defaultView as any;
}

afterEach(() => { global.document = originalDocument; global.window = originalWindow; });

describe('Claude rendered Dashboard frame', () => {
  it('captures the actual frame as portable static HTML, including SVG and form state', () => {
    install('<main class="gain"><h1>Backtest</h1><svg viewBox="0 0 10 10"><defs><marker id="arrow"><path d="M0 0L10 5"/></marker></defs><path d="M1 1L9 9" marker-end="url(#arrow)"/></svg><input value="old"><button onclick="alert(1)">BTC</button><script>privateRuntime()</script><a href="javascript:alert(1)">Bad</a></main>');
    document.querySelector('input')!.value = 'current';
    const original = document.body.innerHTML;
    // The injected function must work after serialization without imports.
    const capture = new Function(`return (${readClaudeDocFrame.toString()})`)() as typeof readClaudeDocFrame;
    const html = capture(id, 'Crypto backtest');
    expect(html).toMatch(/^<!doctype html>/i);
    const saved = new DOMParser().parseFromString(html!, 'text/html');
    expect(saved.querySelector('main')!.style.color).toBe('rgb(12, 34, 56)');
    expect(saved.querySelector('main')!.style.gridTemplateColumns).toBe('1fr 1fr');
    expect(saved.querySelector('path[marker-end]')!.getAttribute('d')).toBe('M1 1L9 9');
    expect(saved.querySelector('marker')!.id).toBe('arrow');
    expect(saved.querySelector('input')!.value).toBe('current');
    expect(saved.querySelector('button')!.disabled).toBe(true);
    expect(saved.querySelector('script, [onclick], a[href^="javascript:"]')).toBeNull();
    expect(saved.querySelector('meta[http-equiv="Content-Security-Policy"]')).not.toBeNull();
    expect(document.body.innerHTML).toBe(original);
  });

  it('reads renamed and nested artifact documents without depending on the Dashboard title', () => {
    install('<h1>Complete backtest</h1><svg><path d="M1 1L9 9"/></svg>');
    document.title = 'Crypto backtest';
    expect(readClaudeDocFrame(id, 'Crypto backtest')).toContain('Complete backtest');
    const doc = createDOMFromHTML('<html><body><h1>Nested backtest</h1><p>Actual rendered ending.</p></body></html>', 'about:srcdoc');
    Object.defineProperty(doc.location, 'ancestorOrigins', { value: ['https://nested.example', `https://${id}.frame.claudeusercontent.com`] });
    global.document = doc;
    global.window = doc.defaultView as any;
    expect(readClaudeDocFrame(id, 'Crypto backtest')).toContain('Actual rendered ending.');
  });

  it('ignores hidden support frames and does not export a script-only bootstrap', () => {
    install('<h1>Backtest</h1><iframe hidden src="about:blank"></iframe>');
    expect(readClaudeDocFrame(id, 'Backtest')).toContain('Backtest');
    install('<div id="root"></div><script>mountDashboard("source code, not rendered data")</script>');
    expect(readClaudeDocFrame(id, 'Backtest')).toBeNull();
  });

  it('does not capture another artifact, a loading dashboard or the outer frame shell', () => {
    install('<h1>Other data</h1>', '22222222-2222-4222-8222-222222222222');
    expect(readClaudeDocFrame(id, 'Backtest')).toBeNull();
    install('<p>Claude is working...</p>');
    expect(readClaudeDocFrame(id, 'Backtest')).toBeNull();
    install('<iframe srcdoc="editor bootstrap"></iframe>');
    expect(readClaudeDocFrame(id, 'Backtest')).toBeNull();
  });
});

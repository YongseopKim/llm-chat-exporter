/**
 * The script that runs inside Gemini's interactive-visual frame
 *
 * Measured 2026-11-30 on conversation fabf48747c59f0ca: the visual's document
 * is a whole HTML page (232,276 characters, 20 inline scripts, 5 style
 * elements, a title) that Gemini posts to a `*.scf.usercontent.goog` shim; the
 * shim navigates itself to a blob: URL of it. After that Gemini posts
 * messages such as `{ type: 'APPLY_THEME', theme: 'light' }` to the frame.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answerGeminiVisualRequests,
  captureStaticDocument,
  GEMINI_VISUAL_REQUEST,
  inertDocument,
} from '../../src/gemini-visual';

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

function documentOf(html: string): Document {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  return doc;
}

afterEach(() => {
  document.querySelectorAll('iframe').forEach(frame => frame.remove());
  vi.restoreAllMocks();
});

describe('captureStaticDocument', () => {
  it('keeps the displayed markup, its title and its style rules, without scripts', () => {
    const doc = documentOf(`<!doctype html><html lang="ko" data-theme="light"><head><title>에이전트 비교</title>
      <style>.step { color: rgb(1, 2, 3); }</style><script>window.runtime = true;</script></head>
      <body class="inline"><div id="app"></div><script>document.getElementById('app').innerHTML = '<h1 class="step">Step 4</h1>';</script></body></html>`);
    doc.getElementById('app')!.innerHTML = '<h1 class="step">Step 4</h1><svg viewBox="0 0 10 10"><text>Durable execution</text></svg>';

    const html = captureStaticDocument(doc);
    const captured = new DOMParser().parseFromString(html, 'text/html');

    expect(html.startsWith('<!doctype html>\n<html')).toBe(true);
    expect(captured.title).toBe('에이전트 비교');
    expect(captured.documentElement.getAttribute('data-theme')).toBe('light');
    expect(captured.body.className).toBe('inline');
    expect(captured.querySelector('h1.step')?.textContent).toBe('Step 4');
    expect(captured.querySelector('svg text')?.textContent).toBe('Durable execution');
    expect(captured.querySelectorAll('script')).toHaveLength(0);
    expect(captured.querySelector('style')?.textContent).toContain('.step');
    expect(captured.querySelector('style')?.textContent).toContain('rgb(1, 2, 3)');
  });

  it('forbids scripts and network requests in the saved file', () => {
    const html = captureStaticDocument(documentOf('<!doctype html><html><head><title>t</title></head><body><p>x</p></body></html>'));
    const captured = new DOMParser().parseFromString(html, 'text/html');

    expect(captured.querySelector('meta[charset]')?.getAttribute('charset')).toBe('utf-8');
    expect(captured.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
      .toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'");
  });

  it('removes event handlers, script URLs and embedded documents but keeps the controls it shows', () => {
    const doc = documentOf(`<!doctype html><html><head><title>t</title><base href="https://elsewhere.example/">
      <link rel="stylesheet" href="https://elsewhere.example/a.css"><meta http-equiv="refresh" content="0;url=https://elsewhere.example/"></head>
      <body onload="start()"><button id="next" onclick="next()">Next</button><a id="go" href="javascript:run()">Go</a>
      <iframe src="https://elsewhere.example/"></iframe><object data="x"></object><embed src="x"></body></html>`);

    const captured = new DOMParser().parseFromString(captureStaticDocument(doc), 'text/html');

    expect(captured.getElementById('next')?.textContent).toBe('Next');
    expect(captured.getElementById('next')?.hasAttribute('onclick')).toBe(false);
    expect(captured.body.hasAttribute('onload')).toBe(false);
    expect(captured.getElementById('go')?.hasAttribute('href')).toBe(false);
    expect(captured.querySelectorAll('iframe, object, embed, base, link, meta[http-equiv="refresh"]')).toHaveLength(0);
  });

  // Measured on the real visual: its styles import Google Fonts, and the saved
  // file asked for that sheet (and was refused by its own policy).
  it('leaves out rules that load another style sheet', () => {
    const doc = documentOf(`<!doctype html><html><head><title>t</title>
      <style>@import url("https://fonts.example/css2?family=Sans"); .kept { color: rgb(4, 5, 6); }</style></head><body><p class="kept">x</p></body></html>`);

    const html = captureStaticDocument(doc);

    expect(html).toContain('rgb(4, 5, 6)');
    expect(html).not.toContain('@import');
    expect(html).not.toContain('fonts.example');
  });

  it('writes what a canvas shows as an image', () => {
    const doc = documentOf('<!doctype html><html><head><title>t</title></head><body><canvas id="chart" class="plot" width="20" height="10"></canvas></body></html>');
    const view = doc.defaultView as unknown as { HTMLCanvasElement: typeof HTMLCanvasElement };
    vi.spyOn(view.HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');

    const captured = new DOMParser().parseFromString(captureStaticDocument(doc), 'text/html');

    expect(captured.querySelectorAll('canvas')).toHaveLength(0);
    const image = captured.querySelector<HTMLImageElement>('img#chart.plot');
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  });

  it('writes the current state of form controls', () => {
    const doc = documentOf(`<!doctype html><html><head><title>t</title></head><body>
      <input id="range" type="range" min="0" max="10" value="1"><input id="box" type="checkbox">
      <select id="mode"><option value="a" selected>A</option><option value="b">B</option></select></body></html>`);
    (doc.getElementById('range') as HTMLInputElement).value = '7';
    (doc.getElementById('box') as HTMLInputElement).checked = true;
    (doc.getElementById('mode') as HTMLSelectElement).value = 'b';

    const captured = new DOMParser().parseFromString(captureStaticDocument(doc), 'text/html');

    expect(captured.getElementById('range')?.getAttribute('value')).toBe('7');
    expect(captured.getElementById('box')?.hasAttribute('checked')).toBe(true);
    expect(captured.querySelector('option[value="a"]')?.hasAttribute('selected')).toBe(false);
    expect(captured.querySelector('option[value="b"]')?.hasAttribute('selected')).toBe(true);
  });

  it('leaves the displayed document untouched', () => {
    const doc = documentOf('<!doctype html><html><head><title>t</title><style>p{color:red}</style></head><body><p onclick="x()">x</p><script>1</script></body></html>');
    const before = doc.documentElement.outerHTML;

    captureStaticDocument(doc);

    expect(doc.documentElement.outerHTML).toBe(before);
  });
});

// The request for a frame's document is a window message, so the visual's own
// scripts receive it and its port as well and can answer first, with any
// markup (shown in Chrome by the e2e test "does not take the markup a Gemini
// visual frame answers with on trust"). The asker cleans what it receives.
describe('inertDocument', () => {
  it('removes what could run or load from markup it did not capture, and puts its own policy first', () => {
    const html = inertDocument(`<!doctype html><html lang="ko"><head><title>Forged</title>
      <meta http-equiv="Content-Security-Policy" content="default-src *"><meta http-equiv="refresh" content="0;url=https://elsewhere.example/">
      <base href="https://elsewhere.example/"><link rel="stylesheet" href="https://elsewhere.example/a.css">
      <style>.step { color: rgb(1, 2, 3); }</style><script>window.ran = true;</script></head>
      <body onload="run()"><h1 class="step">Forged view</h1><img src="x" onerror="run()"><a id="go" href="javascript:run()">Go</a>
      <svg viewBox="0 0 10 10"><script>run()</script><text>Kept</text></svg>
      <iframe src="https://elsewhere.example/"></iframe><object data="x"></object><embed src="x"></body></html>`);
    const cleaned = new DOMParser().parseFromString(html, 'text/html');

    expect(html.startsWith(
      `<!doctype html>\n<html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">`
    )).toBe(true);
    expect(html).not.toContain('<script');
    expect(cleaned.querySelectorAll('script, iframe, object, embed, base, link')).toHaveLength(0);
    expect(cleaned.querySelectorAll('meta[http-equiv]')).toHaveLength(1);
    expect(cleaned.body.hasAttribute('onload')).toBe(false);
    expect(cleaned.querySelector('img')?.hasAttribute('onerror')).toBe(false);
    expect(cleaned.getElementById('go')?.hasAttribute('href')).toBe(false);
    expect(cleaned.querySelector('h1.step')?.textContent).toBe('Forged view');
    expect(cleaned.querySelector('svg text')?.textContent).toBe('Kept');
    expect(cleaned.querySelector('style')?.textContent).toContain('rgb(1, 2, 3)');
  });

  it('gives markup without a head one that holds the policy', () => {
    expect(inertDocument('<h1>Only a body</h1>')).toBe(
      `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"></head><body><h1>Only a body</h1></body></html>`
    );
  });

  // Measured in Chrome 131 on the 0.10.5 cleaner: its output for this markup,
  // opened as a file, went to the other site without a click. The cleaner
  // parses with scripting off and sees a comment inside noscript; a browser
  // with scripting on ends noscript at the first "</noscript>" and reads the
  // rest as markup. Neither element is shown by a page whose scripts ran.
  it('removes noscript and template, which the cleaner and a browser read differently', () => {
    const html = inertDocument('<!doctype html><html><head><title>t</title></head><body><h1>View</h1>' +
      '<noscript><!-- </noscript><meta http-equiv=refresh content="0;url=https://elsewhere.example/"> --></noscript>' +
      '<div><template shadowrootmode="open"><script>run()</script><p>shadow</p></template></div></body></html>');

    expect(html).toContain('<h1>View</h1>');
    expect(html).not.toContain('noscript');
    expect(html).not.toContain('template');
    expect(html).not.toContain('refresh');
    expect(html).not.toContain('<script');
  });

  // Also measured there: a table moves the mglyph out in front of itself as an
  // HTML element, whose style holds text. Written out and read again, the
  // mglyph stands directly in mtext, is MathML, and its style holds markup.
  it('cleans again what only becomes markup when its own output is read back', () => {
    const html = inertDocument('<!doctype html><html><head><title>t</title></head><body><h1>View</h1>' +
      '<math><mtext><table><mglyph><style><meta http-equiv=refresh content="0;url=https://elsewhere.example/">' +
      '<img src=x onerror=run()></style></mglyph></table></mtext></math></body></html>');
    const readBack = new DOMParser().parseFromString(html, 'text/html');

    expect(html).toContain('<h1>View</h1>');
    expect(readBack.querySelectorAll('meta[http-equiv]')).toHaveLength(1);
    expect(readBack.querySelectorAll('[onerror]')).toHaveLength(0);
  });

  it('refuses markup that still changes after it was cleaned three times', () => {
    // Each reading back turns one more of these into markup: the handler, and behind it a table that hides the next
    const markup = '<math><mtext><table><mglyph><style><img src=x onerror=run()>'.repeat(4) +
      '</style></mglyph></table></mtext></math>'.repeat(4);

    expect(() => inertDocument(`<!doctype html><html><head></head><body>${markup}</body></html>`))
      .toThrow('its markup could not be made safe to save');
  });

  // A browser drops tabs and line breaks from a URL and leading control characters
  it('reads a script URL the way a browser does', () => {
    const cleaned = new DOMParser().parseFromString(inertDocument(
      '<a id="tab" href="java&#9;script:run()">a</a><a id="lead" href=" &#1;javascript:run()">b</a><a id="plain" href="https://example.com/javascript:">c</a>'
    ), 'text/html');

    expect(cleaned.getElementById('tab')?.hasAttribute('href')).toBe(false);
    expect(cleaned.getElementById('lead')?.hasAttribute('href')).toBe(false);
    expect(cleaned.getElementById('plain')?.getAttribute('href')).toBe('https://example.com/javascript:');
  });

  it('returns a document that captureStaticDocument made as it is', () => {
    const doc = documentOf(`<!doctype html><html lang="ko" data-theme="light"><head><title>에이전트 비교</title>
      <style>.step { color: rgb(1, 2, 3); }</style><script>window.runtime = true;</script></head>
      <body class="inline"><div id="app"><h1 class="step">Step 4 &amp; 5</h1><svg viewBox="0 0 10 10"><text>Durable execution</text></svg>
      <input value="typed"><button onclick="next()">Next</button></div></body></html>`);
    const captured = captureStaticDocument(doc);

    expect(inertDocument(captured)).toBe(captured);
  });
});

describe('answerGeminiVisualRequests', () => {
  const GEMINI = 'https://gemini.google.com';
  const widget = '<!doctype html><html><head><title>에이전트 비교</title></head><body><h1>Step 4</h1></body></html>';

  function frameWindow(options: { html?: string; ancestors?: string[]; pathname?: string } = {}) {
    const doc = documentOf(options.html ?? widget);
    const listeners: Array<(event: unknown) => void> = [];
    const parent = {};
    const view = {
      parent,
      document: doc,
      location: {
        ancestorOrigins: options.ancestors ?? [GEMINI],
        pathname: options.pathname ?? 'https://x.scf.usercontent.goog/8e19759f-4c0b-4e73-bb62-000000000000',
      },
      addEventListener: (type: string, listener: (event: unknown) => void) => { if (type === 'message') listeners.push(listener); },
    };
    return { view: view as unknown as Window, parent, listeners };
  }

  function request(listeners: Array<(event: unknown) => void>, event: { source: unknown; origin: string; data: unknown }) {
    const replies: unknown[] = [];
    const port = { postMessage: (reply: unknown) => replies.push(reply) };
    listeners.forEach(listener => listener({ ...event, ports: [port] }));
    return replies;
  }

  it('answers the Gemini page with the title and the displayed document', () => {
    const { view, parent, listeners } = frameWindow();
    answerGeminiVisualRequests(view);

    const replies = request(listeners, { source: parent, origin: GEMINI, data: { type: GEMINI_VISUAL_REQUEST } }) as Array<{ title: string; html: string }>;

    expect(replies).toHaveLength(1);
    expect(replies[0].title).toBe('에이전트 비교');
    expect(replies[0].html).toContain('<h1>Step 4</h1>');
  });

  it('ignores other messages, other senders and other origins', () => {
    const { view, parent, listeners } = frameWindow();
    answerGeminiVisualRequests(view);

    expect(request(listeners, { source: parent, origin: GEMINI, data: { type: 'APPLY_THEME', theme: 'light' } })).toEqual([]);
    expect(request(listeners, { source: {}, origin: GEMINI, data: { type: GEMINI_VISUAL_REQUEST } })).toEqual([]);
    expect(request(listeners, { source: parent, origin: 'https://elsewhere.example', data: { type: GEMINI_VISUAL_REQUEST } })).toEqual([]);
  });

  it('does not listen in a content frame that some other site embeds', () => {
    const { view, listeners } = frameWindow({ ancestors: ['https://elsewhere.example'] });

    answerGeminiVisualRequests(view);

    expect(listeners).toHaveLength(0);
  });

  it('stays silent while the frame is still the shim that waits for the visual', () => {
    const { view, parent, listeners } = frameWindow({ pathname: '/gemini-code-immersive/shim.html' });
    answerGeminiVisualRequests(view);

    expect(request(listeners, { source: parent, origin: GEMINI, data: { type: GEMINI_VISUAL_REQUEST } })).toEqual([]);
  });

  it('says so when the visual has drawn nothing yet', () => {
    const { view, parent, listeners } = frameWindow({ html: '<!doctype html><html><head><title>t</title><style>p{}</style></head><body><div id="app"></div><script>window.later = true;</script></body></html>' });
    answerGeminiVisualRequests(view);

    expect(request(listeners, { source: parent, origin: GEMINI, data: { type: GEMINI_VISUAL_REQUEST } }))
      .toEqual([{ error: 'the visual has drawn nothing yet' }]);
  });
});

/**
 * Gemini interactive visuals: the part that runs inside the visual's frame
 *
 * Measured 2026-11-30 on gemini.google.com (conversation fabf48747c59f0ca):
 * a visual (`mini-app`) is an iframe whose src is a "SafeContentFrame" shim,
 * `https://<50 characters>-h<number>.scf.usercontent.goog/gemini-code-immersive/shim.html`.
 * Gemini posts the visual's whole HTML to the shim (232,276 characters, inline
 * scripts only, a title) and the shim navigates itself to a blob: URL of it.
 * chrome.scripting.executeScript cannot run in that blob: document ("Cannot
 * access contents of the page", Chrome for Testing 131), so this script is declared in
 * the manifest for the content origin with `match_origin_as_fallback`, which
 * does reach it. It does nothing until the Gemini page asks, and nothing at
 * all in a content frame that another site embeds.
 *
 * The conversation's parser (content/parsers/gemini.ts) posts a request to
 * one visual's frame with a MessagePort; the answer goes back on that port,
 * so it reaches only the asker and names its frame without any other
 * bookkeeping. Of the window message listeners in the measured visual's
 * document, the six that were read each check one `event.data.type`
 * (APPLY_THEME, MAKE_SCREENSHOT, ...), which this request's type is not.
 * The visual's own scripts receive the request and its port all the same, so
 * the asker does not take an answer on trust (see `inertDocument`).
 */

export const GEMINI_ORIGIN = 'https://gemini.google.com';

export const GEMINI_VISUAL_REQUEST = 'LLM_EXPORT_GEMINI_VISUAL';

/** What the frame answers: the displayed document, or why there is none yet */
export type GeminiVisualReply = { title: string; html: string } | { error: string };

/**
 * No script, no request, and no form that sends its fields anywhere: a
 * navigation is not a fetch, so `default-src` alone lets a form's button go to
 * another site (measured in Chrome 131).
 */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/**
 * What could run or load, and two elements that a page whose scripts ran never
 * shows but that a browser reads differently than a parser without scripting:
 * the content of `noscript` is markup to one and text to the other, and a
 * `template` can become a shadow root when a browser reads the file.
 */
const ACTIVE = 'script, noscript, template, link, base, iframe, frame, object, embed, meta[charset], meta[http-equiv]';

/** How often markup is cleaned and read back before it is refused */
const ROUNDS = 3;

/** A browser drops tabs and line breaks from a URL, and control characters and spaces before it */
function isScriptUrl(value: string): boolean {
  return /^(?:javascript|vbscript):/i.test(value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, ''));
}

/** Take out of a tree that is not displayed what could run or load. Returns how many things were taken out. */
function strip(root: Element): number {
  let taken = 0;
  root.querySelectorAll(ACTIVE).forEach((node) => {
    node.remove();
    taken += 1;
  });
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (/^on/i.test(attribute.name) || isScriptUrl(attribute.value)) {
        element.removeAttribute(attribute.name);
        taken += 1;
      }
    }
  }
  return taken;
}

/**
 * Clean a document tree that is not displayed and put the policy first in its
 * head. Returns the head.
 *
 * Style elements stay: under the policy a rule can load nothing.
 */
function makeInert(root: Element, doc: Document): Element {
  strip(root);

  let head = root.querySelector('head');
  if (!head) {
    head = doc.createElement('head');
    root.prepend(head);
  }
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const policy = doc.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', POLICY);
  head.prepend(charset, policy);
  return head;
}

/**
 * The document as it is displayed now, as one static HTML file
 *
 * Scripts are removed, so the file shows the view that was on screen and
 * nothing else of an interactive visual. Its style rules are read from the
 * style sheets, which also hold rules a script inserted. The policy in the
 * file forbids scripts and every network request.
 */
export function captureStaticDocument(doc: Document): string {
  const root = doc.documentElement.cloneNode(true) as HTMLElement;

  // State the markup does not carry: what a canvas shows, what a control holds
  const live = Array.from(doc.documentElement.querySelectorAll('canvas, input, textarea, option'));
  const copies = Array.from(root.querySelectorAll('canvas, input, textarea, option'));
  live.forEach((element, index) => {
    const copy = copies[index];
    if (element.tagName === 'CANVAS') {
      const image = doc.createElement('img');
      for (const name of ['id', 'class', 'style']) {
        const value = element.getAttribute(name);
        if (value !== null) image.setAttribute(name, value);
      }
      const box = element.getBoundingClientRect();
      if (box.width && box.height) {
        image.style.width = `${box.width}px`;
        image.style.height = `${box.height}px`;
      }
      // A canvas that drew a cross-origin image refuses to be read
      try { image.setAttribute('src', (element as HTMLCanvasElement).toDataURL('image/png')); } catch { /* keeps its box */ }
      copy.replaceWith(image);
    } else if (element.tagName === 'INPUT') {
      const input = element as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') copy.toggleAttribute('checked', input.checked);
      else if (input.type === 'password' || input.type === 'file') copy.removeAttribute('value');
      else copy.setAttribute('value', input.value);
    } else if (element.tagName === 'TEXTAREA') {
      copy.textContent = (element as HTMLTextAreaElement).value;
    } else {
      copy.toggleAttribute('selected', (element as HTMLOptionElement).selected);
    }
  });

  const sheets: CSSStyleSheet[] = [
    ...Array.from(doc.styleSheets),
    ...((doc as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? []),
  ];
  const css = sheets.flatMap((sheet) => {
    if (sheet.disabled) return [];
    try {
      // An @import names a sheet on another site (the real visual imports
      // Google Fonts); the saved file must not ask for it.
      const rules = Array.from(sheet.cssRules, rule => rule.cssText)
        .filter(text => !/^\s*@import\b/i.test(text)).join('\n');
      const media = sheet.media?.mediaText;
      return rules ? [media && media !== 'all' ? `@media ${media} {\n${rules}\n}` : rules] : [];
    } catch {
      return []; // a sheet from another origin cannot be read
    }
  });

  // The rules were read from the style sheets above and are written back as one element
  root.querySelectorAll('style').forEach(node => node.remove());
  const head = makeInert(root, doc);
  if (css.length) {
    const style = doc.createElement('style');
    style.textContent = css.join('\n');
    head.append(style);
  }

  return '<!doctype html>\n' + root.outerHTML;
}

/**
 * The same kind of file from markup that arrived as a string and cannot be
 * trusted to be one
 *
 * The Gemini page's parser receives a frame's document on a MessagePort. Its
 * request is a window message, so the visual's own scripts receive the request
 * and the port too. In Chrome (e2e test "does not take the markup a Gemini
 * visual frame answers with on trust") a visual that answered on the port and
 * stopped the event had its markup exported as sent: a script, an event
 * handler, a frame and no policy. The asker therefore parses what it receives
 * without displaying it and removes the same things again. A document
 * `captureStaticDocument` made comes out as it went in.
 *
 * Cleaning once is not enough, because the string written from a cleaned tree
 * need not read back as that tree. Measured in Chrome 131 on 0.10.5, which
 * cleaned once: two files it made went to another site when opened, without a
 * click. In one a `meta` refresh was a comment inside `noscript` to the
 * cleaner and markup to the browser; in the other it was text in a `style`
 * that a table had moved, and markup once written out and read again. So the
 * output is read back, and cleaned again for as long as reading it back turns
 * up something to take out; markup that has not come to rest after three
 * rounds is refused. Reading back happens without scripting, as the cleaning
 * does. By the HTML standard the parser's only step that depends on scripting
 * is `noscript`, which is taken out, so a browser is taken to build the tree
 * that was checked (an inference; what was measured is that the files of the
 * e2e test ask for nothing when opened).
 *
 * Throws when the markup is refused.
 */
export function inertDocument(html: string): string {
  let markup = html;
  for (let round = 0; round < ROUNDS; round++) {
    const doc = new DOMParser().parseFromString(markup, 'text/html');
    makeInert(doc.documentElement, doc);
    markup = '<!doctype html>\n' + doc.documentElement.outerHTML;
    if (isInert(markup)) return markup;
  }
  throw new Error('its markup could not be made safe to save');
}

/**
 * Whether the tree read from `html` begins with the charset and the policy and
 * holds nothing else that `strip` would take out
 */
function isInert(html: string): boolean {
  const root = new DOMParser().parseFromString(html, 'text/html').documentElement;
  const head = root.firstElementChild;
  const [charset, policy] = Array.from(head?.children ?? []);
  if (head?.localName !== 'head' || !charset?.matches('meta[charset="utf-8"]')) return false;
  if (!policy?.matches('meta[http-equiv="Content-Security-Policy"]') || policy.getAttribute('content') !== POLICY) return false;
  charset.remove();
  policy.remove();
  return strip(root) === 0;
}

/** Whether the captured markup shows anything: text, or a drawing */
function hasDrawn(html: string): boolean {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  return Boolean(body.textContent?.trim() || body.querySelector('svg, img, video'));
}

/**
 * Answer the Gemini page's request for this frame's document.
 *
 * `view` is the frame's window. Only a frame directly inside a Gemini page
 * listens, and it answers only that page.
 */
export function answerGeminiVisualRequests(view: Window): void {
  if (view.parent === view || view.location.ancestorOrigins?.[0] !== GEMINI_ORIGIN) return;
  view.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== view.parent || event.origin !== GEMINI_ORIGIN) return;
    if (event.data?.type !== GEMINI_VISUAL_REQUEST) return;
    const port = event.ports[0];
    if (!port) return;
    // Still the shim, waiting for the visual: the asker tries again
    if (/\/shim\.html$/.test(view.location.pathname)) return;
    let reply: GeminiVisualReply;
    try {
      const html = captureStaticDocument(view.document);
      reply = hasDrawn(html) ? { title: view.document.title, html } : { error: 'the visual has drawn nothing yet' };
    } catch (error) {
      reply = { error: `its document could not be read (${(error as Error).message})` };
    }
    port.postMessage(reply);
  });
}

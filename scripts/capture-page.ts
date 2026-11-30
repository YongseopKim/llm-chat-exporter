/**
 * Capture the open conversation page for offline replay
 *
 * `npm run capture:build` bundles this into dist/capture-page.js. Run that
 * file's text in the conversation page (DevTools console) on ChatGPT, Claude,
 * Gemini or Grok. It downloads llm-export-sample-<platform>.json; move the
 * file into samples/captured/ and run `npm run test:captured`.
 *
 * The file holds the conversation as the page shows it, and on Gemini the
 * sidebar's chat titles too (they sit inside <main>), which is why
 * samples/captured/ is not committed.
 *
 * What is stored, and why:
 * - mainHtml: the page's <main> (or [role="main"]) without scripts, plus the
 *   tag and attributes of each ancestor, so selectors see the same context
 * - css: every stylesheet rule the page lets a script read (cssSkipped lists
 *   the rest)
 * - data-captured-style on elements whose computed white-space, display,
 *   visibility or overflow-y the parsers consult: a replay without the site's
 *   scripts and blocked stylesheets cannot compute them
 * - innerText: what the page showed, to compare an export against
 * - Grok: each source dialog, opened and closed again
 * - Claude: the conversation API response the parser reads, and what the real
 *   citation reader (src/claude-page-citations.ts) returns on this page
 *
 * Use a fresh tab per capture, and keep the tab on the page until the file
 * has arrived. Measured 2026-11-30: a second script-started download in the
 * same tab never arrived (three attempts on Gemini), and navigating away
 * right after the click lost the file.
 */

import { readClaudePageCitations } from '../src/claude-page-citations';

const PLATFORMS: Record<string, string> = {
  'chatgpt.com': 'chatgpt',
  'claude.ai': 'claude',
  'gemini.google.com': 'gemini',
  'grok.com': 'grok',
};

const KEEPS_LINE_BREAKS = new Set(['pre', 'pre-wrap', 'pre-line', 'break-spaces']);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const attributes = (element: Element) => Object.fromEntries(Array.from(element.attributes).map(a => [a.name, a.value]));

/** Tag and attributes of every ancestor below <body>, outermost first */
function ancestorChain(element: Element): Array<{ tag: string; attrs: Record<string, string> }> {
  const chain = [];
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    chain.unshift({ tag: node.tagName.toLowerCase(), attrs: attributes(node) });
  }
  return chain;
}

async function grokDialogs() {
  const dialogs = [];
  for (const trigger of Array.from(document.querySelectorAll<HTMLElement>('button[data-testid="conversation-response-sources"]'))) {
    trigger.click();
    let dialog: HTMLElement | null = null;
    for (let attempt = 0; attempt < 150 && !dialog; attempt++) {
      const id = trigger.getAttribute('aria-controls');
      const panel = id ? document.getElementById(id) : null;
      dialog = panel?.querySelector('ul[data-testid="tool-call-source-list"] > li') ? panel : null;
      if (!dialog) await sleep(20);
    }
    dialogs.push({
      response: trigger.closest('[id^="response-"]')?.id ?? null,
      label: trigger.textContent?.trim() ?? '',
      html: dialog?.outerHTML ?? null,
    });
    if (trigger.getAttribute('aria-expanded') === 'true') trigger.click();
    await sleep(250);
  }
  await sleep(500);
  return dialogs;
}

async function claudeData() {
  let org = document.cookie.match(/(?:^|; )lastActiveOrg=([^;]+)/)?.[1];
  if (!org) {
    const organizations = await (await fetch('/api/organizations', { credentials: 'include' })).json();
    org = organizations?.[0]?.uuid;
  }
  const id = location.pathname.split('/').pop();
  const response = await fetch(
    new URL(`/api/organizations/${org}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`, location.origin).href,
    { credentials: 'include' }
  );
  // Where each answer's message object sits, so a replay can put it back.
  const fiberDepths = Array.from(document.querySelectorAll('[data-is-streaming]')).map((element) => {
    const key = Object.keys(element).find(name => name.startsWith('__reactFiber'));
    let fiber = key ? (element as unknown as Record<string, any>)[key] : null;
    for (let depth = 0; fiber && depth < 60; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const hit = Object.entries(props).find(([, value]: [string, any]) => value && typeof value === 'object'
        && typeof value.uuid === 'string' && typeof value.sender === 'string' && Array.isArray(value.content)) as [string, any] | undefined;
      if (hit) return { depth, prop: hit[0], uuid: hit[1].uuid };
    }
    return null;
  });
  return {
    apiStatus: response.status,
    api: response.ok ? await response.json() : null,
    pageCitations: readClaudePageCitations(),
    fiberDepths,
  };
}

async function capture() {
  const platform = PLATFORMS[location.hostname];
  const main = document.querySelector('main') || document.querySelector('[role="main"]');
  if (!platform || !main) throw new Error('capture-page: not a supported conversation page');

  const extras = platform === 'grok' ? { dialogs: await grokDialogs() }
    : platform === 'claude' ? await claudeData() : {};

  const live = [main, ...Array.from(main.querySelectorAll('*'))];
  const copy = main.cloneNode(true) as Element;
  const copies = [copy, ...Array.from(copy.querySelectorAll('*'))];
  live.forEach((element, index) => {
    const style = getComputedStyle(element);
    const kept = [];
    if (KEEPS_LINE_BREAKS.has(style.whiteSpace)) kept.push(`white-space:${style.whiteSpace}`);
    if (style.display === 'none') kept.push('display:none');
    if (style.visibility !== 'visible') kept.push(`visibility:${style.visibility}`);
    if (/^(auto|scroll|overlay)$/.test(style.overflowY)) kept.push(`overflow-y:${style.overflowY}`);
    if (kept.length) copies[index].setAttribute('data-captured-style', kept.join(';'));
  });
  copy.querySelectorAll('script').forEach(script => script.remove());

  let css = '';
  const cssSkipped: string[] = [];
  for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css += rule.cssText + '\n';
    } catch {
      cssSkipped.push(sheet.href || 'inline');
    }
  }

  const sample = {
    platform,
    url: location.origin + location.pathname,
    capturedAt: new Date().toISOString(),
    title: document.title,
    htmlAttrs: attributes(document.documentElement),
    bodyAttrs: attributes(document.body),
    ancestors: ancestorChain(main),
    mainHtml: copy.outerHTML,
    innerText: (main as HTMLElement).innerText,
    css,
    cssSkipped,
    viewport: [innerWidth, innerHeight],
    extras,
  };
  const json = JSON.stringify(sample);
  // Not attached to the page: no click handler of the site sees it.
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  link.download = `llm-export-sample-${platform}.json`;
  link.click();
  return { platform, bytes: json.length, mainHtml: sample.mainHtml.length, css: css.length, cssSkipped: cssSkipped.length };
}

(globalThis as any).__llmExportCapture = capture();
(globalThis as any).__llmExportCapture.then(
  (summary: unknown) => console.log('capture-page: saved', summary),
  (error: unknown) => console.error('capture-page: failed', error)
);

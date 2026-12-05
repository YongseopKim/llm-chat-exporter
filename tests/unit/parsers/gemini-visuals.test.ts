/**
 * Gemini interactive visuals and follow-up suggestions
 *
 * The markup mirrors conversation fabf48747c59f0ca (2026-11-30): an
 * interactive visual (`mini-app`) renders in a cross-origin
 * `*.scf.usercontent.goog` frame inside the answer's Markdown, and Gemini's
 * follow-up suggestions (`elicitations`) sit in the same Markdown container.
 *
 * The frame is asked for its document over a MessagePort; the script that
 * answers inside it is covered by tests/unit/gemini-visual.test.ts and, in a
 * real Chrome, by tests/e2e/export-flow.test.ts.
 *
 * A frame that holds no script of ours never answers: its page was opened
 * before the extension could put one in. Measured the same day, three times
 * in a row: when a visual's frame loads again, Gemini removes the element
 * that held it and adds a new iframe (154 to 279 ms later), and the new frame
 * answered 360 to 487 ms after the reload with the same view.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GeminiParser } from '../../../src/content/parsers/gemini';
import { htmlToMarkdown } from '../../../src/content/converter';

/** The shim's own host check: 50 characters, "-h" and a number */
const FRAME_ORIGIN = `https://${'0a'.repeat(25)}-h1029127910.scf.usercontent.goog`;

const intro = '<p dir="ltr" data-path-to-node="30">아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.</p>';

const miniApp = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><mini-app class="hide-from-message-actions"><div class="mini-app-placeholder shell-style-luminous"><div class="mini-app-container shell-style-luminous"><div class="floating-action-buttons"></div><web-preview class="code-content"><div class="container"><div><iframe title="미리보기" sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" src="${FRAME_ORIGIN}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&amp;cache=1"></iframe></div></div></web-preview><div class="mini-app-footer"><gem-icon-button><button aria-label="Share interactive visual"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></button></gem-icon-button><gem-icon-button><button aria-label="대화형 시각 자료 옵션 더보기"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></button></gem-icon-button><mat-menu></mat-menu></div></div></div></mini-app></response-element></div>`;

const elicitations = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><elicitations class="lm-enabled"><div hide-from-message-actions="" class="elicitations-container hide-from-message-actions"><div aria-level="2" role="heading" class="elicitations-message gds-headline-s">아키텍처의 특정 영역을 더 깊이 파고들어 볼까요?</div><button class="elicitation-item lm-enabled"><div class="elicitation-label gds-body-m">영구 실행(Durable Execution)과 클라우드 VM 비용 최적화 구조</div><div class="elicitation-button-icon"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></div></button></div></elicitations></response-element></div>`;

/**
 * An HTML report Gemini made in conversation 7afdaa2b0cf83cf3 (2026-12-01):
 * not a `mini-app` but an `immersive-entry-chip` whose inline preview holds
 * the same kind of content frame, under the report's title and an export
 * menu. Trimmed from the captured page: Angular attributes, ripples and the
 * version buttons' icons are left out.
 */
const REPORT_TITLE = "10년차 이상 한국 개발자의 이직: 축소가 아니라 '양극화와 재정의'다";
/** The file it is saved as: a colon is not allowed in a file name */
const REPORT_FILE = "10년차 이상 한국 개발자의 이직_ 축소가 아니라 '양극화와 재정의'다.html";
const reportChip = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><immersive-entry-chip class="ng-star-inserted"><inline-preview class="ng-star-inserted"><div class="inline-preview-container"><div class="title-container"><div class="title-wrapper"><div class="title gds-body-l">${REPORT_TITLE}</div><gem-icon-button arialabel="변경사항이 저장됨"><button aria-label="변경사항이 저장됨"><gem-icon><mat-icon role="img" aria-hidden="true" fonticon="cloud_done"></mat-icon></gem-icon></button></gem-icon-button><gem-icon-button arialabel="이전 버전"><button aria-label="이전 버전" disabled="true"></button></gem-icon-button></div><gem-button arialabel="내보내기" data-test-id="export-web-button"><button aria-label="내보내기"><span class="mdc-button__label"><span class="export-button-content"><span>내보내기</span></span></span></button></gem-button></div><gem-popover></gem-popover><web-preview class="code-content"><div class="container"><div><iframe allow="xr-spatial-tracking; web-share" title="${REPORT_TITLE.replace(/'/g, '&#39;')}" sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" src="${FRAME_ORIGIN}/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&amp;cache=1"></iframe></div></div></web-preview></div></inline-preview></immersive-entry-chip></response-element></div>`;

function conversation(answerHtml: string): string {
  return `<user-query><div class="query-text"><h5 class="cdk-visually-hidden">말씀하신 내용 구조를 보여줘</h5><p class="query-text-line">구조를 보여줘</p></div></user-query>
    <model-response><div class="response-container-content"><message-content><div class="markdown">${answerHtml}</div></message-content></div></model-response>`;
}

type Answer = { title?: string; html?: string; error?: string } | null;
/** One frame's answer, or a function of how many times it has been asked */
type Reply = Answer | ((attempt: number) => Answer);

/** What each visual's frame was asked, in page order */
let asked: Array<{ data: unknown; targetOrigin: string }>;

/** How many times each visual's frame was loaded again, in page order */
let reloads: number[];

/** Give a frame a stand-in window that answers with `reply` (null: never) */
function answerWith(frame: Element, reply: Reply, onFirstAsk: (data: unknown, targetOrigin: string) => void = () => {}): void {
  let attempts = 0;
  Object.defineProperty(frame, 'contentWindow', {
    configurable: true,
    value: {
      postMessage(data: unknown, targetOrigin: string, transfer: MessagePort[]) {
        attempts += 1;
        if (attempts === 1) onFirstAsk(data, targetOrigin);
        const answer = typeof reply === 'function' ? reply(attempts) : reply;
        if (answer) transfer[0].postMessage(answer);
      },
    },
  });
}

/**
 * Read the conversation with one stand-in frame window per visual. A reply of
 * null is a frame that never answers (no script of ours inside it).
 *
 * `rebuilt` is Gemini's measured reaction to a frame that loads again: the
 * element holding it is replaced by one with a new iframe, which answers with
 * the reply given for that visual. Without it a frame loaded again stays as
 * silent as before.
 */
async function read(answerHtml: string, replies: Reply[] = [], timeoutMs = 60, rebuilt: Reply[] = []) {
  document.body.innerHTML = conversation(answerHtml);
  asked = [];
  reloads = [];
  document.querySelectorAll('mini-app iframe, immersive-entry-chip web-preview iframe').forEach((frame, index) => {
    reloads.push(0);
    answerWith(frame, replies[index], (data, targetOrigin) => asked.push({ data, targetOrigin }));
    const setAttribute = frame.setAttribute.bind(frame);
    frame.setAttribute = (name: string, value: string) => {
      setAttribute(name, value);
      if (name !== 'src') return;
      reloads[index] += 1;
      if (rebuilt[index] === undefined) return;
      setTimeout(() => {
        const next = frame.cloneNode(false) as Element;
        answerWith(next, rebuilt[index]);
        const holder = frame.parentElement!;
        const fresh = holder.cloneNode(false) as Element;
        fresh.append(next);
        holder.replaceWith(fresh);
      }, 5);
    };
  });
  const parser = new GeminiParser();
  parser.visualTimeoutMs = timeoutMs;
  parser.visualReloadAfterMs = 20;
  parser.visualRetryMs = 10;
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();
  return parser.readConversation();
}

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/** A document as the frame's script captures it: nothing that runs, the policy first */
const staticPage = (text: string) => `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>t</title></head><body><h1>${text}</h1></body></html>`;

let original: string;
beforeEach(() => { original = document.body.innerHTML; });
afterEach(() => { document.body.innerHTML = original; vi.restoreAllMocks(); });

it('exports an interactive visual as an artifact named after its title', async () => {
  const html = staticPage('Step 4');
  const result = await read(intro + miniApp + '<p>After</p>', [{ title: '에이전트 아키텍처 및 실행 생명주기 비교', html }]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n' +
      '[Artifact: 에이전트 아키텍처 및 실행 생명주기 비교.html]\n\nAfter'
  );
  expect(result.artifacts).toEqual([
    { title: '에이전트 아키텍처 및 실행 생명주기 비교.html', version: 'rendered', content: html },
  ]);
  expect(result.warnings).toEqual([]);
});

it('opens a collapsed Canvas code card and restores it after saving the frame', async () => {
  const closed = `<gem-processing-card class="completed"><mat-icon data-mat-icon-name="code_blocks"></mat-icon>
    <span class="card-title">Architecture</span><div class="open-button"><button>Open</button></div></gem-processing-card>`;
  document.body.innerHTML = conversation(`<p>Before</p><immersive-entry-chip>${closed}</immersive-entry-chip><p>After</p>`);
  const chip = document.querySelector('immersive-entry-chip')!;
  chip.addEventListener('click', event => {
    const button = (event.target as Element).closest('button');
    if (button?.matches('.open-button button')) {
      chip.innerHTML = `<inline-preview><web-preview><iframe src="${FRAME_ORIGIN}/gemini-code-immersive/shim.html"></iframe></web-preview>
        <button aria-label="Close"></button></inline-preview>`;
      answerWith(chip.querySelector('iframe')!, { title: 'Architecture', html: staticPage('Complete view') });
    } else if (button?.getAttribute('aria-label') === 'Close') chip.innerHTML = closed;
  });
  const parser = new GeminiParser();
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();
  const result = await parser.readConversation();
  expect(result.artifacts).toEqual([{ title: 'Architecture.html', version: 'rendered', content: staticPage('Complete view') }]);
  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe('Before\n\n[Artifact: Architecture.html]\n\nAfter');
  expect(chip.querySelector('.open-button')).not.toBeNull();
});

// The request is a window message, so the visual's own scripts receive its
// port too and can answer before the extension's script does (shown in Chrome
// by the e2e test "does not take the markup a Gemini visual frame answers
// with on trust"). What arrives is cleaned again before it is exported.
it('does not take the markup a frame answers with on trust', async () => {
  const forged = '<!doctype html><html><head><title>Forged</title></head><body><h1>Forged view</h1>' +
    '<script>window.ran = true;</script><img src="https://elsewhere.example/x.png" onerror="run()">' +
    '<iframe src="https://elsewhere.example/"></iframe></body></html>';
  const result = await read(intro + miniApp, [{ title: 'Forged', html: forged }]);

  const content = result.artifacts![0].content;
  expect(content.startsWith(
    `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">`
  )).toBe(true);
  expect(content).toContain('<h1>Forged view</h1>');
  expect(content).not.toContain('<script');
  expect(content).not.toContain('onerror');
  expect(content).not.toContain('<iframe');
  expect(result.warnings).toEqual([]);
});

it('keeps the marker and says why when the markup a frame answers with cannot be made safe', async () => {
  // Each reading back turns one more of these into markup: the handler, and behind it a table that hides the next
  const markup = '<math><mtext><table><mglyph><style><img src=x onerror=run()>'.repeat(4) +
    '</style></mglyph></table></mtext></math>'.repeat(4);
  const result = await read(intro + miniApp, [{ title: 'Layers', html: `<!doctype html><html><head></head><body>${markup}</body></html>` }]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toContain('[Visualization unavailable: Untitled]');
  expect(result.artifacts ?? []).toEqual([]);
  expect(result.warnings).toEqual([
    'Gemini: a visualization in message 2 could not be exported: its markup could not be made safe to save.',
  ]);
});

it("asks only the visual's own frame, addressed to its content origin", async () => {
  await read(intro + miniApp, [{ title: 'One', html: staticPage('one') }]);

  expect(asked).toEqual([{ data: { type: 'LLM_EXPORT_GEMINI_VISUAL' }, targetOrigin: FRAME_ORIGIN }]);
});

it('gives each visual of one answer its own artifact, in page order', async () => {
  const result = await read(intro + miniApp + '<p>Between</p>' + miniApp, [
    { title: 'Lifecycle', html: staticPage('first') },
    { title: 'Lifecycle', html: staticPage('second') },
  ]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n' +
      '[Artifact: Lifecycle.html]\n\nBetween\n\n[Artifact: Lifecycle-2.html]'
  );
  expect(result.artifacts).toEqual([
    { title: 'Lifecycle.html', version: 'rendered', content: staticPage('first') },
    { title: 'Lifecycle-2.html', version: 'rendered', content: staticPage('second') },
  ]);
  expect(result.warnings).toEqual([]);
});

it('names a file safely when the title has path characters or is empty', async () => {
  const result = await read(intro + miniApp + miniApp, [
    { title: 'A/B: <draft> & "more"', html: staticPage('one') },
    { title: '  ', html: staticPage('two') },
  ]);

  expect(result.artifacts?.map(artifact => artifact.title)).toEqual(['A_B_ _draft_ & _more_.html', 'visualization.html']);
  expect(htmlToMarkdown(result.messages[1].contentHtml)).toContain('[Artifact: A_B_ _draft_ & _more_.html]');
});

it('loads a frame that does not answer again and reads the frame Gemini puts in its place', async () => {
  const html = staticPage('Step 5');
  const result = await read(intro + miniApp + '<p>After</p>', [null], 60, [{ title: 'Lifecycle', html }]);

  expect(reloads).toEqual([1]);
  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n[Artifact: Lifecycle.html]\n\nAfter'
  );
  expect(result.artifacts).toEqual([{ title: 'Lifecycle.html', version: 'rendered', content: html }]);
  expect(result.warnings).toEqual([]);
});

it('waits for the new frame to draw after loading a silent one again', async () => {
  const html = staticPage('ready');
  const result = await read(intro + miniApp, [null], 200, [
    attempt => (attempt < 3 ? { error: 'the visual has drawn nothing yet' } : { title: 'Ready', html }),
  ]);

  expect(reloads).toEqual([1]);
  expect(result.artifacts).toEqual([{ title: 'Ready.html', version: 'rendered', content: html }]);
  expect(result.warnings).toEqual([]);
});

it('marks a visual whose frame never answers, loaded again once, and says why', async () => {
  const result = await read(intro + miniApp, [null]);

  expect(reloads).toEqual([1]);
  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n[Visualization unavailable: Untitled]'
  );
  expect(result.artifacts ?? []).toEqual([]);
  expect(result.warnings).toEqual([
    'Gemini: a visualization in message 2 could not be exported: its frame did not answer, ' +
      'also after it was loaded again (reloading the Gemini page may help).',
  ]);
});

it('does not load a frame again when it answers at once', async () => {
  await read(intro + miniApp, [{ title: 'One', html: staticPage('one') }]);

  expect(reloads).toEqual([0]);
});

it('keeps asking while the visual is still drawing', async () => {
  const html = staticPage('ready');
  const result = await read(intro + miniApp, [
    attempt => (attempt < 2 ? { error: 'the visual has drawn nothing yet' } : { title: 'Ready', html }),
  ], 2000);

  // It holds our script and is only not done drawing: nothing to load again
  expect(reloads).toEqual([0]);
  expect(result.artifacts).toEqual([{ title: 'Ready.html', version: 'rendered', content: html }]);
  expect(result.warnings).toEqual([]);
});

it('reports what the frame last said when the visual never becomes ready', async () => {
  const result = await read(intro + miniApp, [{ error: 'the visual has drawn nothing yet' }]);

  expect(reloads).toEqual([0]);
  expect(result.warnings).toEqual(['Gemini: a visualization in message 2 could not be exported: the visual has drawn nothing yet.']);
});

it('exports the visuals that answer and marks the one that does not', async () => {
  const result = await read(intro + miniApp + '<p>Between</p>' + miniApp, [null, { title: 'Second', html: staticPage('second') }]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n' +
      '[Visualization unavailable: Untitled]\n\nBetween\n\n[Artifact: Second.html]'
  );
  expect(result.artifacts).toEqual([{ title: 'Second.html', version: 'rendered', content: staticPage('second') }]);
  expect(result.warnings).toHaveLength(1);
});

it('says so when the visual has no frame on the page', async () => {
  const result = await read(intro + miniApp.replace(/<iframe\b[^>]*><\/iframe>/, ''), []);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toContain('[Visualization unavailable: Untitled]');
  expect(result.warnings).toEqual(['Gemini: a visualization in message 2 could not be exported: its frame is not on the page.']);
});

it('does not ask a frame that is not a Gemini content frame', async () => {
  const elsewhere = miniApp.replace(FRAME_ORIGIN, 'https://elsewhere.example');
  const result = await read(intro + elsewhere, [{ title: 'X', html: staticPage('x') }]);

  expect(asked).toEqual([]);
  expect(result.warnings).toEqual(['Gemini: a visualization in message 2 could not be exported: its frame is not a Gemini content frame.']);
});

it('drops the follow-up suggestions Gemini shows under an answer', async () => {
  const result = await read(intro + elicitations);

  const markdown = htmlToMarkdown(result.messages[1].contentHtml);
  expect(markdown).toBe('아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.');
  expect(result.warnings).toEqual([]);
});

// A second suggestion component: one question and a "예" button, measured on
// the third answer of the same conversation (2026-11-30).
const followUp = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><follow-up class="lm-enabled"><div class="follow-up-container hide-from-message-actions"><div class="follow-up-text gds-headline-s">본인의 주간 업무나 일상에서 에이전트에 맡길 만한 숨은 포인트가 있는지 점검해 볼까요?</div><div class="follow-up-button-container"><button class="follow-up-button lm-enabled"><gem-icon><mat-icon class="mat-icon notranslate" role="img"></mat-icon></gem-icon><span class="gds-body-m">예</span></button></div></div></follow-up></response-element></div>`;

it('drops the single follow-up question Gemini shows under an answer', async () => {
  const result = await read('<p>억지로 도입해도 관리 피로도만 높아질 뿐입니다.</p>' + followUp);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe('억지로 도입해도 관리 피로도만 높아질 뿐입니다.');
  expect(result.warnings).toEqual([]);
});

it('leaves the page untouched while exporting', async () => {
  await read(intro + miniApp + elicitations);

  expect(document.querySelectorAll('mini-app')).toHaveLength(1);
  expect(document.querySelectorAll('elicitations')).toHaveLength(1);
});

it('exports an HTML report shown in an answer as an artifact, without its title bar', async () => {
  const html = staticPage('사례 14건');
  const result = await read(intro + reportChip + '<p>After</p>', [{ title: REPORT_TITLE, html }]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n' +
      `[Artifact: ${REPORT_FILE}]\n\nAfter`
  );
  expect(result.artifacts).toEqual([{ title: REPORT_FILE, version: 'rendered', content: html }]);
  expect(result.warnings).toEqual([]);
  expect(asked).toEqual([{ data: { type: 'LLM_EXPORT_GEMINI_VISUAL' }, targetOrigin: FRAME_ORIGIN }]);
});

it('marks an HTML report whose frame never answers with the title the page shows', async () => {
  const result = await read(reportChip, [null]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(`[Visualization unavailable: ${REPORT_TITLE}]`);
  expect(result.artifacts ?? []).toEqual([]);
  expect(result.warnings).toEqual([
    'Gemini: a visualization in message 2 could not be exported: its frame did not answer, also after it was loaded again (reloading the Gemini page may help).',
  ]);
});

it('exports a report and a visual of one answer in page order', async () => {
  const report = staticPage('report');
  const visual = staticPage('visual');
  const result = await read(reportChip + miniApp, [{ title: 'Report', html: report }, { title: 'Visual', html: visual }]);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe('[Artifact: Report.html]\n\n[Artifact: Visual.html]');
  expect(result.artifacts?.map(artifact => artifact.title)).toEqual(['Report.html', 'Visual.html']);
});

it.each(['ready', 'delayed toolbar', 'initially disabled', 'controls after opening'])('exports the PDF option belonging to its card (%s)', async state => {
  const name = 'Yongseop_Kim_Ideal_AI_AX_Resume.pdf';
  document.body.innerHTML = conversation(`<p>Before</p>
    <generated-file><generated-pdf-preview><div class="title" title="${name}">Resume</div>
      <button aria-controls="pdf-menu" aria-expanded="false" aria-haspopup="true">내보내기</button>
    </generated-pdf-preview></generated-file><p>After</p>`);
  const trigger = document.querySelector<HTMLButtonElement>('button')!;
  if (state === 'delayed toolbar') {
    trigger.remove();
    setTimeout(() => document.querySelector('generated-pdf-preview')!.append(trigger), 50);
  }
  if (state === 'initially disabled') {
    trigger.setAttribute('aria-disabled', 'true');
    setTimeout(() => trigger.setAttribute('aria-disabled', 'false'), 50);
  }
  if (state === 'controls after opening') trigger.removeAttribute('aria-controls');
  trigger.onclick = () => {
    trigger.setAttribute('aria-controls', 'pdf-menu');
    trigger.setAttribute('aria-expanded', 'true');
    document.body.insertAdjacentHTML('beforeend', '<div id="pdf-menu" role="menu"><gem-menu-item role="menuitem" value="download_pdf">PDF</gem-menu-item><gem-menu-item role="menuitem" value="export_pdf_drive">Drive</gem-menu-item></div>');
  };
  const payload = 'JVBERi0xLjQK/w==';
  const send = vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(async (request) => {
    const control = document.querySelector(`[data-llm-export-download="${request.token}"]`);
    if (control?.getAttribute('value') !== 'download_pdf') return { success: false, error: 'Wrong menu item' };
    trigger.setAttribute('aria-expanded', 'false');
    document.getElementById('pdf-menu')!.remove();
    return { success: true, download: { title: 'Resume.pdf', base64: payload, mime_type: 'application/pdf', size_bytes: 10 } };
  });
  const parser = new GeminiParser();
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();

  const result = await parser.readConversation();

  expect(result.artifacts).toEqual([{ title: 'Resume.pdf', version: 'file', content: payload, encoding: 'base64', mime_type: 'application/pdf', size_bytes: 10 }]);
  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe('Before\n\n[Artifact: Resume.pdf]\n\nAfter');
  expect(result.warnings).toEqual([]);
  expect(send).toHaveBeenCalledOnce();
  expect(document.getElementById('pdf-menu')).toBeNull();
});

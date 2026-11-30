/**
 * Gemini interactive visuals and follow-up suggestions
 *
 * The markup mirrors conversation fabf48747c59f0ca (2026-11-30): an
 * interactive visual (`mini-app`) renders in a cross-origin
 * `*.scf.usercontent.goog` frame inside the answer's Markdown, and Gemini's
 * follow-up suggestions (`elicitations`) sit in the same Markdown container.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GeminiParser } from '../../../src/content/parsers/gemini';
import { htmlToMarkdown } from '../../../src/content/converter';

const intro = '<p dir="ltr" data-path-to-node="30">아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.</p>';

const miniApp = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><mini-app class="hide-from-message-actions"><div class="mini-app-placeholder shell-style-luminous"><div class="mini-app-container shell-style-luminous"><div class="floating-action-buttons"></div><web-preview class="code-content"><div class="container"><div><iframe title="미리보기" src="https://example.scf.usercontent.goog/gemini-code-immersive/shim.html"></iframe></div></div></web-preview><div class="mini-app-footer"><gem-icon-button><button aria-label="Share interactive visual"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></button></gem-icon-button><gem-icon-button><button aria-label="대화형 시각 자료 옵션 더보기"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></button></gem-icon-button><mat-menu></mat-menu></div></div></div></mini-app></response-element></div>`;

const elicitations = `<div class="attachment-container unknown md-has-block-component"><response-element class="no-md"><elicitations class="lm-enabled"><div hide-from-message-actions="" class="elicitations-container hide-from-message-actions"><div aria-level="2" role="heading" class="elicitations-message gds-headline-s">아키텍처의 특정 영역을 더 깊이 파고들어 볼까요?</div><button class="elicitation-item lm-enabled"><div class="elicitation-label gds-body-m">영구 실행(Durable Execution)과 클라우드 VM 비용 최적화 구조</div><div class="elicitation-button-icon"><gem-icon><mat-icon role="img"></mat-icon></gem-icon></div></button></div></elicitations></response-element></div>`;

function conversation(answerHtml: string): string {
  return `<user-query><div class="query-text"><h5 class="cdk-visually-hidden">말씀하신 내용 구조를 보여줘</h5><p class="query-text-line">구조를 보여줘</p></div></user-query>
    <model-response><div class="response-container-content"><message-content><div class="markdown">${answerHtml}</div></message-content></div></model-response>`;
}

async function read(answerHtml: string) {
  document.body.innerHTML = conversation(answerHtml);
  const parser = new GeminiParser();
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();
  return parser.readConversation();
}

let original: string;
beforeEach(() => { original = document.body.innerHTML; });
afterEach(() => { document.body.innerHTML = original; vi.restoreAllMocks(); });

it('marks an interactive visual where it stood and warns that it was not exported', async () => {
  const result = await read(intro + miniApp);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n[Visualization unavailable: Untitled]'
  );
  expect(result.warnings).toEqual([
    'Gemini: message 2 has a visualization that could not be exported (Gemini renders it in a cross-origin frame).',
  ]);
});

it('counts every visual in one answer in a single warning', async () => {
  const result = await read(intro + miniApp + '<p>Between</p>' + miniApp);

  expect(htmlToMarkdown(result.messages[1].contentHtml)).toBe(
    '아래 다이어그램에서 세 가지 아키텍처 모드를 전환할 수 있습니다.\n\n' +
      '[Visualization unavailable: Untitled]\n\nBetween\n\n[Visualization unavailable: Untitled]'
  );
  expect(result.warnings).toEqual([
    'Gemini: message 2 has 2 visualizations that could not be exported (Gemini renders them in a cross-origin frame).',
  ]);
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

/**
 * Gemini: the characters-on-the-page check measures what the export is meant to hold
 *
 * Measured 2026-12-01 on conversation 7afdaa2b0cf83cf3: the answer's
 * `model-response` held 1,314 characters (whitespace removed), of which 982
 * were its thinking steps (`spark-thinking-steps`, before `message-content`)
 * and 321 the answer body. The export held 344, all of the body, yet warned
 * "exported 344 of the 1314 characters on the page". Thinking is left out of
 * the export on purpose, so it is left out of the page's count as well.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GeminiParser } from '../../../src/content/parsers/gemini';

const steps = Array.from({ length: 40 }, (_, i) => `<div class="step-row"><span>검색 단계 ${i + 1}: 개발자 이직 사례와 채용 시장 데이터를 정리함.</span></div>`).join('');
const thinking = `<spark-thinking-steps><div class="spark-thinking-container"><div role="button" class="thinking-header" aria-label="개발자 이직 사례와 채용 시장 데이터를 정리함."><span aria-hidden="true">개발자 이직 사례와 채용 시장 데이터를 정리함.</span></div><div class="thinking-collapsible collapsed" aria-hidden="true" inert=""><div class="steps-list">${steps}</div></div></div></spark-thinking-steps>`;
const body = '<p>10년 차 이상 개발자의 이직은 대부분 추천과 헤드헌터를 거쳐 이루어졌고, 공개 채용으로 옮긴 사례는 적었다. 아래 보고서에 사례별 경력, 이동한 회사, 걸린 기간을 정리했다.</p>';

function page(answerBody: string): string {
  return `<user-query><div class="query-text"><p class="query-text-line">한국 개발자 이직 사례를 조사해줘</p></div></user-query>
    <model-response><div class="response-container"><div>${thinking}</div><div class="response-container-content"><message-content><div class="markdown">${answerBody}</div></message-content></div></div></model-response>`;
}

async function read(answerBody: string) {
  document.body.innerHTML = page(answerBody);
  const parser = new GeminiParser();
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();
  return parser.readConversation();
}

let original: string;
beforeEach(() => { original = document.body.innerHTML; });
afterEach(() => { document.body.innerHTML = original; vi.restoreAllMocks(); });

it('does not count thinking steps as answer text the export missed', async () => {
  const result = await read(body);
  // The fixture reproduces the measured shape: thinking outweighs the body
  // enough to trip the check when it is counted.
  const length = (text: string | null) => (text || '').replace(/\s+/g, '').length;
  const response = document.querySelector('model-response')!;
  expect(length(response.textContent)).toBeGreaterThan(2 * length(document.querySelector('.markdown')!.textContent));
  expect(length(response.textContent)).toBeGreaterThanOrEqual(200);

  expect(result.warnings).toEqual([]);
});

it('still warns when answer text sits outside the body the export reads', async () => {
  const moved = `<message-content><div class="markdown"></div></message-content><div class="moved">${body.repeat(4)}</div>`;
  document.body.innerHTML = page('');
  document.querySelector('message-content')!.outerHTML = moved;
  const parser = new GeminiParser();
  vi.spyOn(parser, 'loadAllMessages').mockResolvedValue();

  expect((await parser.readConversation()).warnings).toEqual([
    expect.stringMatching(/^Message 2 \(assistant\) exported 0 of the \d+ characters on the page\.$/),
  ]);
});

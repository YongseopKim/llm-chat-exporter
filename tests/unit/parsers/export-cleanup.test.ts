import { afterEach, expect, it, vi } from 'vitest';
import { GeminiParser } from '../../../src/content/parsers/gemini';
import { SurfParser } from '../../../src/content/parsers/surf';
import { htmlToMarkdown } from '../../../src/content/converter';

const original = document.body.innerHTML;
afterEach(() => { document.body.innerHTML = original; vi.restoreAllMocks(); });

it('keeps Gemini prompt text once and excludes its accessible heading summary', () => {
  document.body.innerHTML = '<user-query><div class="query-text"><h5 class="cdk-visually-hidden">말씀하신 내용 좋아 이제 백테스팅 진행</h5><p class="query-text-line">좋아 이제 백테스팅 진행</p><p class="query-text-line">반복</p><p class="query-text-line">반복</p></div></user-query>';
  const parser = new GeminiParser();
  const markdown = htmlToMarkdown(parser.parseNode(parser.getMessageNodes()[0]).contentHtml!);
  expect(markdown).toBe('좋아 이제 백테스팅 진행\n\n반복\n\n반복');
});

it('removes an unstyled Gemini summary label while keeping a heading inside the actual prompt', () => {
  document.body.innerHTML = '<user-query><div class="query-text"><h5>말씀하신 내용 Prompt</h5><div class="query-text-line"><h5>말씀하신 내용 Actual heading</h5><p>Prompt</p></div></div></user-query>';
  const parser = new GeminiParser();
  expect(htmlToMarkdown(parser.parseNode(parser.getMessageNodes()[0]).contentHtml!)).toBe('##### 말씀하신 내용 Actual heading\n\nPrompt');
});

it('reads Gemini answer Markdown instead of UI headings and thinking', () => {
  document.body.innerHTML = '<model-response><div class="response-container-content"><h6>Gemini의 응답</h6><model-thoughts>Internal steps</model-thoughts><message-content><div class="markdown"><h5>Actual heading</h5><p>Actual answer</p></div></message-content></div></model-response>';
  const parser = new GeminiParser();
  expect(htmlToMarkdown(parser.parseNode(parser.getMessageNodes()[0]).contentHtml!)).toBe('##### Actual heading\n\nActual answer');
});

it('drops Surf user avatars while preserving images in the actual prompt', () => {
  document.body.innerHTML = '<div id="surf-root"><div class="justify-start"><img alt="User" src="https://images.asksurf.ai/profile"><div data-markdown-renderer><p>Prompt</p><img alt="User" src="https://images.asksurf.ai/attached-photo"></div></div></div>';
  const parser = new SurfParser();
  const html = parser.parseNode(parser.getMessageNodes()[0]).contentHtml!;
  expect(html).not.toContain('/profile');
  expect(html).toContain('/attached-photo');
  expect(html).toContain('Prompt');
});

it('keeps a Surf image-only prompt after removing its avatar', () => {
  document.body.innerHTML = '<div id="surf-root"><div class="justify-start"><img alt="User" src="https://images.asksurf.ai/profile"><div data-markdown-renderer><img alt="Uploaded chart" src="data:image/png;base64,AQID"></div></div></div>';
  const parser = new SurfParser();
  expect(htmlToMarkdown(parser.parseNode(parser.getMessageNodes()[0]).contentHtml!)).toBe('![Uploaded chart](data:image/png;base64,AQID)');
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatGPTParser } from '../../../src/content/parsers/chatgpt';
import { libraryFiles, readLibraryFile } from '../../../src/content/parsers/chatgpt-library-file';
import * as generated from '../../../src/content/parsers/generated-files';

const citation = (index: number) => `<span data-chatgpt-copy-reference="${index}"><button
  data-testid="chatgpt-library-file-citation" aria-label="file.md 미리보기 열기">file.md</button></span>`;
let originalUrl: string;
beforeEach(() => {
  originalUrl = location.href;
  history.replaceState(null, '', '/g/project/c/chat');
  document.body.innerHTML = `<main><section data-turn="assistant" data-turn-id="turn">
    <div class="markdown" data-response-body="answer">Text ${citation(0)} ${citation(0)} ${citation(3)}</div>
    </section></main>`;
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});
afterEach(() => {
  history.replaceState(null, '', originalUrl);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function openPanel(id: string) {
  const panel = document.createElement('div');
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('data-app-shell-tab-panel-controller', 'right');
  panel.setAttribute('aria-label', 'file.md');
  panel.dataset.tabId = id;
  panel.innerHTML = '<header><button aria-label="다운로드"></button><button aria-label="뷰어 닫기"></button></header>';
  panel.querySelectorAll('button')[1].onclick = () => panel.remove();
  vi.spyOn(panel, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  document.body.append(panel);
  return panel;
}

it('downloads each reference once across repeated citations and remounts, including same-name files', async () => {
  const main = document.querySelector('main')!;
  expect(generated.generatedFiles(main)).toEqual([]);
  main.onclick = event => {
    const index = (event.target as Element).closest('[data-chatgpt-copy-reference]')!.getAttribute('data-chatgpt-copy-reference');
    openPanel(`chatgpt-file:chat:answer:${index}:file.md`);
    main.innerHTML = main.innerHTML;
  };
  const read = vi.spyOn(generated, 'readGeneratedFile').mockImplementation(async ({ title, control }) => ({
    title, version: 'file', content: control!.closest('[data-tab-id]')!.getAttribute('data-tab-id')!,
  }));
  const result = await new ChatGPTParser().readConversation();
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.artifacts?.map(file => file.content)).toEqual(['chatgpt-file:chat:answer:0:file.md', 'chatgpt-file:chat:answer:3:file.md']);
  expect(document.querySelector('[role="tabpanel"]')).toBeNull();
  expect(result.warnings).toEqual([]);
});

it('leaves an unrelated viewer open even when its file has the same name', async () => {
  const file = [...libraryFiles(document.body).values()][0];
  const panel = openPanel('chatgpt-file:other:answer:0:file.md');
  await expect(readLibraryFile(file)).rejects.toThrow('Close the open');
  expect(panel.isConnected).toBe(true);
});

it('closes only the newly opened target when the download fails', async () => {
  const file = [...libraryFiles(document.body).values()][0];
  file.button.onclick = () => { openPanel(file.tabId); };
  vi.spyOn(generated, 'readGeneratedFile').mockRejectedValue(new Error('no bytes'));
  await expect(readLibraryFile(file)).rejects.toThrow('no bytes');
  expect(document.querySelector('[role="tabpanel"]')).toBeNull();
});

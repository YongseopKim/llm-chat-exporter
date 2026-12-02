/**
 * Grok's redesigned conversation page - reduced from
 * grok.com/c/f1f6ca4c-e3d7-4343-98a1-aae0f86c2a7c as measured on 2026-11-30.
 *
 * That page, loaded fresh, had no `.message-bubble` class, `.thinking-container`
 * or `.response-content-markdown`, and no `aria-label="N sources"` button:
 * build 0.9.6 replayed on its captured DOM found no messages. (The export the
 * installed extension made earlier that day from the user's own tab had all
 * six messages, with the headings and thinking lines inside and no sources;
 * the DOM behind it was not captured.) What the newly loaded page had instead:
 * - `[data-testid="chat-transcript-scroller"]` holding one
 *   `[data-plane-row="gateway:<uuid>"]` > `#response-<uuid>` per message
 * - `[data-testid="user-message"]`: an h2 "당신", one text-only span with
 *   white-space: pre-wrap, and `[data-testid="user-message-actions"]`
 * - `[data-testid="assistant-message"]`: an h2 "Grok", the thinking fold in
 *   `[data-testid="conversation-trace-slot"]`, the answer, an empty section
 * - beside the answer, in `[data-testid="response-footer-actions"]`:
 *   `button[data-testid="conversation-response-sources"]` reading "52개의 소스".
 *   It opens the `role="dialog"` its `aria-controls` names after the click,
 *   holding 52 `ul[data-testid="tool-call-source-list"] > li`, each one link
 *   with a title span and a domain span. Clicking it again closes the dialog.
 *   Another, unrelated `role="dialog"` was on the page the whole time.
 *
 * Not observed there: a prompt with line breaks or Markdown characters (all
 * three prompts were one plain line), code blocks, Mermaid, file cards.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrokParser } from '../../../src/content/parsers/grok';
import { htmlToMarkdown } from '../../../src/content/converter';

const ICON_BUTTON = '<span><svg aria-hidden="true"><use href="#icon"></use></svg></span>';

function prompt(id: string, text: string): string {
  return `
    <div data-plane-row="gateway:${id}">
      <div id="response-${id}"><div><div>
        <div data-testid="user-message" role="article" dir="auto">
          <h2 id="turn-heading-${id}" dir="auto" tabindex="-1" style="white-space: nowrap">당신</h2>
          <span id="_r_${id}_" style="white-space: pre-wrap">${text}</span>
          <div data-testid="user-message-actions" dir="ltr"><div role="toolbar" aria-label="메시지 작업"><div role="group">
            <button aria-label="편집" type="button">${ICON_BUTTON}</button><button aria-label="복사" type="button">${ICON_BUTTON}</button>
          </div></div></div>
        </div>
      </div></div></div>
    </div>`;
}

function answer(id: string, sourceLabel: string | null): string {
  const sources = sourceLabel === null ? '' : `
        <button id="base-ui-${id}" data-testid="conversation-response-sources" aria-haspopup="dialog" aria-expanded="false" tabindex="0" type="button">
          <span aria-hidden="true"><span role="img" aria-label="a.example"><img src="https://www.google.com/s2/favicons?domain=a.example"></span></span>
          <span>${sourceLabel}</span>
        </button>`;
  return `
    <div data-plane-row="gateway:${id}">
      <div id="response-${id}">
        <div data-testid="assistant-message" role="article" dir="auto">
          <h2 id="turn-heading-${id}" dir="auto" tabindex="-1" style="white-space: nowrap">Grok</h2>
          <div data-testid="conversation-trace-slot"><div data-testid="conversation-trace">
            <div data-testid="conversation-trace-fold">
              <div data-testid="conversation-thought"><button data-testid="conversation-thought-toggle" type="button">51초동안 생각함</button></div>
              <div data-testid="conversation-trace-divider" role="separator"></div>
            </div>
            <div aria-hidden="true"></div>
          </div></div>
          <div><div>
            <p><strong>세 제품</strong>은 모두 채팅 안에서 일한다.</p>
            <h3>비교</h3>
            <div dir="ltr">
              <div><div tabindex="0"><table>
                <thead><tr><th>제품</th><th>출시</th></tr></thead>
                <tbody><tr><td>Dots</td><td>2026</td></tr></tbody>
              </table></div></div>
              <div><button aria-label="표 복사" tabindex="0" type="button">${ICON_BUTTON}</button><button aria-label="파일로 열기" tabindex="0" type="button">${ICON_BUTTON}</button></div>
            </div>
            <ul><li>공통점: <code>@mention</code></li></ul>
            <div><span hidden=""></span></div>
          </div></div>
          <section><div></div></section>
        </div>
        <div data-testid="response-footer-actions">${sources}
          <div role="toolbar" aria-label="응답 작업"><button aria-label="응답 복사" tabindex="0" type="button">${ICON_BUTTON}</button><button aria-label="추가 조치" aria-haspopup="menu" aria-expanded="false" type="button">${ICON_BUTTON}</button></div>
        </div>
      </div>
    </div>`;
}

function page(rows: string): string {
  return `
    <div id="unrelated" role="dialog"><a href="https://unrelated.example/settings">설정</a></div>
    <div data-testid="chat-transcript-scroller">
      <div data-plane-row="transcript:top-inset"></div>
      ${rows}
      <div data-plane-row="transcript:submit-spacer"></div>
    </div>`;
}

const RESULTS: Array<[string, string, string]> = [
  ['https://a.example/dots', 'ChatGPT Dots 소개', 'a.example'],
  ['https://b.example/muse', 'Meta Muse 발표', 'b.example'],
  ['https://c.example/bot', 'Grok Bot overview', 'c.example'],
];

/** The sources button toggles a dialog it names only while the dialog is open */
function installSourceDialog(id: string, results = RESULTS): void {
  const trigger = document.querySelector<HTMLElement>(`#base-ui-${id}`)!;
  trigger.addEventListener('click', () => {
    if (trigger.getAttribute('aria-expanded') === 'true') {
      document.getElementById(`dialog-${id}`)?.remove();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      return;
    }
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', `dialog-${id}`);
    setTimeout(() => {
      const dialog = document.createElement('div');
      dialog.id = `dialog-${id}`;
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-label', trigger.textContent!.trim());
      dialog.tabIndex = -1;
      dialog.innerHTML = `<div tabindex="0"><div role="presentation"><div role="presentation" tabindex="0"><div role="presentation">
        <ul data-testid="tool-call-source-list">${results.map(([url, title, domain]) =>
          `<li><a href="${url}" role="button" tabindex="0" target="_blank"><span><img src="https://www.google.com/s2/favicons?domain=${domain}"></span><span><span>${title}</span><span>${domain}</span></span></a></li>`).join('')}</ul>
      </div></div><div aria-hidden="true"><div></div></div></div></div>`;
      document.body.append(dialog);
    }, 5);
  });
}

describe('GrokParser - redesigned conversation page', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/c/f1f6ca4c');
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('exports native generated files in a regular conversation and warns for a missing download', async () => {
    const card = (name: string) => `<div data-attachment data-state="ready" data-variant="file"><div><span>${name}</span><span>7.0 KB</span><button aria-label="${name} 열기"></button></div><span data-pdf-exclude><button aria-label="${name} 다운로드"></button></span></div>`;
    document.body.innerHTML = page(prompt('u1', card('upload.md')) + answer('a1', null));
    document.querySelector('[data-testid="assistant-message"]')!.insertAdjacentHTML('beforeend', card('result.md') + card('missing.md'));
    const send = vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(async (request) => {
      const control = document.querySelector(`[data-llm-export-download="${request.token}"]`);
      const title = control?.getAttribute('aria-label')?.replace(/ 다운로드$/, '');
      if (title !== 'result.md') return { success: false, error: 'download not available' };
      return { success: true, download: { title, base64: 'IyBSZXN1bHQK', mime_type: 'text/markdown', size_bytes: 9 } };
    });

    const result = await new GrokParser().readConversation();

    expect(result.artifacts).toEqual([{ title: 'result.md', version: 'file', mime_type: 'text/markdown', size_bytes: 9, content: '# Result\n' }]);
    expect(result.warnings).toEqual([expect.stringContaining('missing.md')]);
    const answerMarkdown = htmlToMarkdown(result.messages[1].contentHtml!);
    expect(answerMarkdown).toContain('[Artifact: result.md]');
    expect(answerMarkdown).toContain('[Artifact: missing.md]');
    expect(answerMarkdown).not.toContain('7.0 KB');
    expect(send.mock.calls.map(([request]) => request.title)).toEqual(['result.md', 'missing.md']);
  });

  it('exports the prompt and the answer without the page\'s labels and controls', async () => {
    document.body.innerHTML = page(prompt('u1', '세 제품을 비교해줘.') + answer('a1', null));

    const conversation = await new GrokParser().readConversation();

    expect(conversation.messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(htmlToMarkdown(conversation.messages[0].contentHtml!)).toBe('세 제품을 비교해줘.');
    const body = htmlToMarkdown(conversation.messages[1].contentHtml!);
    expect(body).toContain('**세 제품**은 모두 채팅 안에서 일한다.');
    expect(body).toContain('### 비교');
    expect(body).toContain('| Dots | 2026 |');
    expect(body).toContain('공통점: `@mention`');
    expect(body).not.toContain('Grok');
    expect(body).not.toContain('생각함');
    expect(body).not.toContain('Search sources');
    expect(conversation.warnings).toEqual([]);
  });

  it('keeps a prompt shown as plain text exactly as typed', async () => {
    const typed = '## 조건\n- a_b * c 를 [그대로] 둘 것\n\n1) 표로 정리';
    document.body.innerHTML = page(prompt('u1', typed) + answer('a1', null));

    const conversation = await new GrokParser().readConversation();

    expect(htmlToMarkdown(conversation.messages[0].contentHtml!)).toBe(typed);
  });

  it('keeps repeated prompts as separate turns', async () => {
    document.body.innerHTML = page(prompt('u1', '다시') + answer('a1', null) + prompt('u2', '다시') + answer('a2', null));

    const conversation = await new GrokParser().readConversation();

    expect(conversation.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('appends the sources listed in the dialog beside the answer', async () => {
    document.body.innerHTML = page(prompt('u1', '세 제품을 비교해줘.') + answer('a1', '3개의 소스'));
    installSourceDialog('a1');

    const conversation = await new GrokParser().readConversation();
    const body = htmlToMarkdown(conversation.messages[1].contentHtml!);

    expect(body).toContain('### Search sources');
    expect(body).toContain('[ChatGPT Dots 소개](https://a.example/dots)');
    expect(body).toContain('[Meta Muse 발표](https://b.example/muse)');
    expect(body).toContain('[Grok Bot overview](https://c.example/bot)');
    expect(body).not.toContain('unrelated.example');
    expect(body).not.toContain('favicons');
    expect(body).not.toContain('3개의 소스');
    expect(conversation.warnings).toEqual([]);
    expect(document.querySelector('#dialog-a1')).toBeNull();
    expect(document.querySelector('#base-ui-a1')!.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('#unrelated')).not.toBeNull();
  });

  it('counts a repeated source card but exports its URL once', async () => {
    document.body.innerHTML = page(prompt('u1', '세 제품을 비교해줘.') + answer('a1', '4개의 소스'));
    installSourceDialog('a1', [...RESULTS, RESULTS[0]]);

    const conversation = await new GrokParser().readConversation();

    expect(conversation.warnings).toEqual([]);
    expect(htmlToMarkdown(conversation.messages[1].contentHtml!).match(/https:\/\/a\.example\/dots/g)).toHaveLength(1);
  });

  it('warns when the dialog lists fewer sources than its button counts', async () => {
    document.body.innerHTML = page(prompt('u1', '세 제품을 비교해줘.') + answer('a1', '4개의 소스'));
    installSourceDialog('a1');

    const conversation = await new GrokParser().readConversation();

    expect(conversation.warnings).toEqual(['Grok: Collected 3 of the 4 sources listed for response-a1.']);
    expect(htmlToMarkdown(conversation.messages[1].contentHtml!)).toContain('https://b.example/muse');
  });

  it('warns and keeps the answer when the dialog never opens', async () => {
    document.body.innerHTML = page(prompt('u1', '세 제품을 비교해줘.') + answer('a1', '3개의 소스'));

    const conversation = await new GrokParser().readConversation();

    expect(conversation.warnings).toEqual(['Grok: Could not collect the source list for response-a1: The source details did not finish loading.']);
    expect(htmlToMarkdown(conversation.messages[1].contentHtml!)).toContain('### 비교');
  });
});

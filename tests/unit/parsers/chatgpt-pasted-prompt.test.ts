import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pastedPromptCards, readPastedPrompt } from '../../../src/content/parsers/chatgpt-pasted-prompt';

describe('ChatGPT pasted prompt viewer identity', () => {
  const title = '붙여넣은 텍스트(1)(5).txt';
  const body = '  ## Literal prompt\r\n\r\n<script>text</script> & [a]\n';
  let originalUrl: string;

  beforeEach(() => {
    originalUrl = location.href;
    history.replaceState(null, '', '/c/conversation-1');
    document.body.innerHTML = `<div data-turn-key="turn-1"><button class="peer/resource-card" aria-label="${title}"></button></div>`;
  });

  afterEach(() => {
    history.replaceState(null, '', originalUrl);
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function cardWithViewer(namespace: string) {
    const card = pastedPromptCards(document.querySelector('[data-turn-key]')!)[0];
    card.button.onclick = () => {
      const panel = document.createElement('div');
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('data-app-shell-tab-panel-controller', 'right');
      panel.setAttribute('aria-label', title);
      panel.setAttribute('data-tab-id', `chatgpt-file:${namespace}:user:turn-1:0:${title}`);
      panel.innerHTML = '<header><button aria-label="Close viewer"></button></header><div class="whitespace-pre-wrap select-text"></div>';
      panel.querySelector('div')!.textContent = body;
      panel.querySelector('button')!.onclick = () => panel.remove();
      vi.spyOn(panel, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
      document.body.append(panel);
    };
    return card;
  }

  it.each(['local-chatgpt:session', 'conversation-1'])('reads the matching %s viewer verbatim', async namespace => {
    expect(await readPastedPrompt(cardWithViewer(namespace))).toBe(body);
    expect(document.querySelector('[role="tabpanel"]')).toBeNull();
  });

  it('rejects a viewer belonging to another conversation', async () => {
    await expect(readPastedPrompt(cardWithViewer('conversation-2'))).rejects.toThrow();
    expect(document.querySelector('[role="tabpanel"]')).toBeNull();
  });
});

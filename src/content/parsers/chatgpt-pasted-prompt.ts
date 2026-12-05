import { waitForDom } from './dom-wait';

const FILE_CARD_SELECTOR = 'button[class~="peer/resource-card"][aria-label]';
const PANEL_SELECTOR = '[role="tabpanel"][data-app-shell-tab-panel-controller="right"]';
const PASTED_FILENAME = /^(?:붙여넣은 (?:텍스트|마크다운)|Pasted (?:text|markdown))(?:\s*\(\d+\))*\.(?:txt|md)$/i;

export interface PastedPromptCard {
  button: HTMLButtonElement;
  title: string;
  index: number;
  turn: string;
}

export function pastedPromptCards(scope: HTMLElement): PastedPromptCard[] {
  const turn = scope.closest('[data-turn-key]')?.getAttribute('data-turn-key');
  if (!turn) return [];
  return Array.from(scope.querySelectorAll<HTMLButtonElement>(FILE_CARD_SELECTOR)).flatMap((button, index) => {
    const title = (button.getAttribute('aria-label') || '').trim();
    return PASTED_FILENAME.test(title) ? [{ button, title, index, turn }] : [];
  });
}

/** Read the viewer's plain-text body for this exact user card, including whitespace. */
export async function readPastedPrompt({ button, title, index, turn }: PastedPromptCard): Promise<string> {
  const doc = button.ownerDocument;
  const key = `:user:${turn}:${index}:${title}`;
  const visiblePanels = () => Array.from(doc.querySelectorAll<HTMLElement>(PANEL_SELECTOR)).filter(panel =>
    panel.getClientRects().length && !panel.closest('[hidden], [inert], [aria-hidden="true"]'));
  const targetPanel = () => visiblePanels().find(panel => panel.getAttribute('aria-label') === title
    && panel.getAttribute('data-tab-id')?.endsWith(key));
  const current = targetPanel();
  if (!current && visiblePanels().length) throw new Error('Close the open ChatGPT viewer and export again.');
  if (!current && !button.isConnected) throw new Error('The pasted prompt card is no longer mounted.');

  const focus = doc.activeElement;
  try {
    if (!current) button.click();
    const panel = current ?? await waitForDom(() => targetPanel() ?? null, 3500);
    const tabId = panel.getAttribute('data-tab-id') || '';
    const conversationId = doc.location.pathname.match(/\/c\/([^/]+)/)?.[1];
    // After persistence, ChatGPT replaces the local namespace with the
    // conversation ID. The exact user turn, file index and title still match.
    const persisted = conversationId && tabId === `chatgpt-file:${conversationId}${key}`;
    if (!tabId.startsWith('chatgpt-file:local-chatgpt:') && !persisted) {
      throw new Error('The viewer did not identify a pasted prompt in this conversation.');
    }
    return await waitForDom(() => {
      const active = targetPanel();
      const contents = active?.querySelectorAll('.whitespace-pre-wrap.select-text');
      const body = contents?.length === 1 ? contents[0] : undefined;
      return body?.childNodes.length === 1 && body.firstChild?.nodeType === Node.TEXT_NODE
        ? body.textContent : null;
    }, 3500);
  } finally {
    if (!current) {
      const panel = targetPanel();
      const close = Array.from(panel?.querySelectorAll<HTMLButtonElement>('header button[aria-label]') ?? [])
        .find(control => /^(?:뷰어 닫기|Close viewer)$/i.test(control.getAttribute('aria-label') || ''));
      if (close) {
        close.click();
        await waitForDom(() => !targetPanel() || null).catch(() => undefined);
      }
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    }
  }
}

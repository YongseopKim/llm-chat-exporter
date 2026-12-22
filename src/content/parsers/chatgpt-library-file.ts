import { waitForDom } from './dom-wait';
import { displayedFilename, readGeneratedFile } from './generated-files';
import type { ArtifactData } from './interface';

const PANEL = '[role="tabpanel"][data-app-shell-tab-panel-controller="right"]';

interface LibraryFile {
  title: string;
  tabId: string;
  button: HTMLButtonElement;
}

/** One cited document can appear several times in an answer. Its title alone is not an ID. */
export function libraryFiles(node: HTMLElement): Map<string, LibraryFile> {
  const files = new Map<string, LibraryFile>();
  const conversation = node.ownerDocument.location.pathname.match(/\/c\/([^/]+)/)?.[1];
  for (const button of node.querySelectorAll<HTMLButtonElement>('button[data-testid="chatgpt-library-file-citation"]')) {
    const title = displayedFilename(button);
    if (!title) continue;
    const answer = button.closest('[data-response-body]')?.getAttribute('data-response-body');
    const index = button.closest('[data-chatgpt-copy-reference]')?.getAttribute('data-chatgpt-copy-reference');
    const tabId = conversation && answer && index && /^\d+$/.test(index)
      ? `chatgpt-file:${conversation}:${answer}:${index}:${title}` : '';
    files.set(tabId || `unidentified:${title}`, { title, tabId, button });
  }
  return files;
}

export async function readLibraryFile({ title, tabId, button }: LibraryFile): Promise<ArtifactData> {
  if (!tabId) throw new Error('The file reference has no stable viewer identity.');
  const doc = button.ownerDocument;
  const visible = () => Array.from(doc.querySelectorAll<HTMLElement>(PANEL)).filter(panel =>
    panel.getClientRects().length && !panel.closest('[hidden], [inert], [aria-hidden="true"]'));
  const target = () => visible().find(panel => panel.dataset.tabId === tabId && panel.getAttribute('aria-label') === title);
  const current = target();
  if (!current && visible().length) throw new Error('Close the open ChatGPT viewer and export again.');
  if (!current && !button.isConnected) throw new Error('The file citation is no longer mounted.');
  const focus = doc.activeElement;
  try {
    if (!current) button.click();
    const control = await waitForDom(() => {
      const buttons = target()?.querySelectorAll<HTMLButtonElement>(
        'header button[aria-label="다운로드"], header button[aria-label="Download"]');
      return buttons?.length === 1 && !buttons[0].matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')
        ? buttons[0] : null;
    }, 3500);
    const artifact = await readGeneratedFile({ title, control }, 'ChatGPT');
    if (artifact.title !== title) throw new Error('The downloaded filename differs from the cited document.');
    return artifact;
  } finally {
    if (!current) {
      const close = target()?.querySelector<HTMLButtonElement>(
        'header button[aria-label="뷰어 닫기"], header button[aria-label="Close viewer"]');
      if (close) {
        close.click();
        await waitForDom(() => !target() || null).catch(() => undefined);
      }
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    }
  }
}

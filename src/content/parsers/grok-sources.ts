import { waitForDom } from './dom-wait';

// The 2026-11 page: a button beside the answer that opens a dialog. It has no
// aria-label; its text reads "52개의 소스".
const DIALOG_TRIGGER = 'button[data-testid="conversation-response-sources"]';
const DIALOG_CARD = 'ul[data-testid="tool-call-source-list"] > li';

// Earlier pages use native buttons; older ones explicitly set role="button".
// Share discovery and cleanup so the source badge never becomes answer text.
export const GROK_SOURCES_TRIGGER = `button[aria-label$=" sources"], button[aria-label$=" source"], [role="button"][aria-label$=" sources"], [role="button"][aria-label$=" source"], ${DIALOG_TRIGGER}`;

export interface GrokSources {
  /** "Search sources" section, or '' when the drawer lists no links */
  html: string;
  /** Results counted the way the drawer button counts them */
  collected: number;
  /** The count the drawer button shows ("45 sources"), when it shows one */
  listed: number | null;
}

/** The "Search sources" section for the collected links, or '' without any */
function sourceSection(doc: Document, sources: Map<string, string>): string {
  if (!sources.size) return '';
  const section = doc.createElement('section');
  const heading = doc.createElement('h3');
  heading.textContent = 'Search sources';
  section.append(heading);
  const list = doc.createElement('ul');
  for (const [url, title] of sources) {
    const item = doc.createElement('li');
    const link = doc.createElement('a');
    link.href = url;
    link.textContent = title || url;
    item.append(link);
    list.append(item);
  }
  section.append(list);
  return section.outerHTML;
}

/**
 * Read the source dialog of the 2026-11 page
 *
 * Measured on 2026-11-30: the button gains `aria-controls` only while its
 * dialog is open, and another, unrelated `role="dialog"` stays on the page,
 * so the dialog is the element the button names. It holds one list of result
 * cards, each a single link. In the three dialogs measured, the buttons counted
 * every card (52, 50 and 47); 145 cards held a title and then their domain,
 * and 4 held a single text. Clicking the button again closes the dialog.
 */
async function readSourceDialog(trigger: HTMLElement): Promise<GrokSources> {
  const doc = trigger.ownerDocument;
  const listed = Number(trigger.textContent?.match(/\d+/)?.[0] ?? NaN);
  const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
  try {
    if (!wasOpen) trigger.click();
    const dialog = await waitForDom(() => {
      const id = trigger.getAttribute('aria-controls');
      const panel = id ? doc.getElementById(id) : null;
      return panel?.querySelector(DIALOG_CARD) ? panel : null;
    });
    const sources = new Map<string, string>();
    let collected = 0;
    for (const card of Array.from(dialog.querySelectorAll(DIALOG_CARD))) {
      const link = card.querySelector<HTMLAnchorElement>('a[href]');
      if (!link || !/^https?:/.test(link.href)) continue;
      collected++;
      // The link's first text; a domain, where shown, comes after it.
      const title = Array.from(link.querySelectorAll('*'))
        .find(element => !element.children.length && element.textContent?.trim())?.textContent?.trim() ?? '';
      if (!sources.get(link.href)) sources.set(link.href, title);
    }
    return { html: sourceSection(doc, sources), collected, listed: Number.isFinite(listed) ? listed : null };
  } finally {
    if (!wasOpen && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
  }
}

/**
 * Read the search-result URLs of an answer, without exporting thinking
 *
 * The 2026-11 page lists them in a dialog (readSourceDialog). Earlier pages
 * open a drawer:
 *
 * The drawer has one section per agent step. Web searches list their results
 * as links; other steps ("명령 실행함", "파일 작성함") list commands or paths and
 * have no links at all. Measured on 2026-10-03, waiting for a link in every
 * section timed out on such a step and dropped all 45 sources. A section is
 * read once it has rendered, whatever it holds.
 *
 * The button counts result cards, including repeated URLs within a search.
 * Count each card once despite its title and domain anchors; export URLs once.
 */
export async function readGrokSources(node: HTMLElement): Promise<GrokSources> {
  // The 2026-11 page puts the button beside the answer, in the same response.
  const trigger = node.querySelector<HTMLElement>(GROK_SOURCES_TRIGGER)
    ?? node.closest('[id^="response-"]')?.querySelector<HTMLElement>(GROK_SOURCES_TRIGGER) ?? null;
  if (!trigger) return { html: '', collected: 0, listed: null };
  if (trigger.matches(DIALOG_TRIGGER)) return readSourceDialog(trigger);
  const listed = Number(trigger.getAttribute('aria-label')!.match(/^(\d+) sources?$/)?.[1] ?? NaN);
  const doc = node.ownerDocument;
  let drawer: HTMLElement | null = null;
  try {
    trigger.click();
    drawer = await waitForDom(() => Array.from(doc.querySelectorAll<HTMLElement>('aside'))
      .find(aside => aside.querySelector('button[aria-label="닫기"], button[aria-label="Close"]') && aside.querySelector('h3 button[aria-expanded]')) || null);
    const sources = new Map<string, string>();
    let collected = 0;
    for (const button of Array.from(drawer.querySelectorAll<HTMLButtonElement>('h3 button[aria-expanded]'))) {
      if (button.getAttribute('aria-expanded') !== 'true') button.click();
      const panel = await waitForDom(() => {
        // Current Grok mounts the panel and aria-controls only on expansion.
        const id = button.getAttribute('aria-controls');
        const region = id ? doc.getElementById(id) : null;
        return region?.textContent?.trim() ? region : null;
      });
      const found = new Set<Element | string>();
      for (const link of Array.from(panel.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
        if (!/^https?:/.test(link.href)) continue;
        found.add(link.closest('[class~="group/search-result"]') || link.href);
        const copy = link.cloneNode(true) as HTMLAnchorElement;
        copy.querySelectorAll('p, img, svg').forEach(child => child.remove());
        const title = copy.textContent?.trim();
        if (title && !sources.get(link.href)) sources.set(link.href, title);
        else if (!sources.has(link.href)) sources.set(link.href, '');
      }
      collected += found.size;
    }
    return { html: sourceSection(doc, sources), collected, listed: Number.isFinite(listed) ? listed : null };
  } finally {
    drawer?.querySelector<HTMLButtonElement>('button[aria-label="닫기"], button[aria-label="Close"]')?.click();
  }
}

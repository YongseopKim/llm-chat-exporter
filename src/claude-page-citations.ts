/**
 * Claude citations from the message objects the page renders
 *
 * claude.ai loads conversations over a Connect RPC. Measured 2026-11-30: its
 * message objects carried every citation, while the REST endpoint the parser
 * reads returned citations [] for the same, identical text blocks. The page
 * keeps those objects only in React props, so this reads them in MAIN.
 *
 * A row's own props exist only while the row is mounted, and the page mounts
 * rows as it goes: reloading a six-message conversation, rows 4 to 6 were
 * mounted 893 ms after navigation and all six at 2,127 ms. Read while only
 * those three were mounted, the first answer's 17 citations were missing, as
 * they were from an export the user made that day. The list component above
 * the rows (10 fibers above a row) holds every row from the start, as
 * `messageChainData[n]`: `{ chain: { messages: [message] }, lastMessage }`.
 */

export interface PageCitation {
  start_index: number;
  end_index: number;
  url?: string;
  title?: string;
  sources?: Array<{ url?: string; title?: string }>;
}

export interface PageMessageCitations {
  uuid: string;
  /** The message's text blocks, in order */
  blocks: Array<{ text: string; citations: PageCitation[] }>;
}

/**
 * Serialized into MAIN by chrome.scripting; keep runtime dependencies local.
 * Returns only text and citation spans, URLs and titles: no tokens, no other
 * message fields, nothing executed from the page.
 */
export function readClaudePageCitations(): PageMessageCitations[] {
  const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
  const isMessage = (value: any): boolean => Boolean(value) && typeof value === 'object'
    && typeof value.uuid === 'string' && typeof value.sender === 'string' && Array.isArray(value.content);
  const fiberOf = (element: Element): any => {
    const key = Object.keys(element).find(name => name.startsWith('__reactFiber'));
    return key ? (element as unknown as Record<string, any>)[key] : null;
  };
  const messages = new Map<string, PageMessageCitations>();
  const add = (message: any): void => {
    if (messages.has(message.uuid)) return;
    messages.set(message.uuid, {
      uuid: message.uuid,
      blocks: message.content
        .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
        .map((block: any) => ({
          text: block.text,
          citations: (Array.isArray(block.citations) ? block.citations : []).flatMap((citation: any) =>
            Number.isInteger(citation?.start_index) && Number.isInteger(citation?.end_index)
              ? [{
                start_index: citation.start_index,
                end_index: citation.end_index,
                url: text(citation.url),
                title: text(citation.title),
                sources: (Array.isArray(citation.sources) ? citation.sources : [])
                  .map((source: any) => ({ url: text(source?.url), title: text(source?.title) })),
              }]
              : []),
        })),
    });
  };

  // Mounted answers: each reaches its own message object
  for (const element of Array.from(document.querySelectorAll('[data-is-streaming]'))) {
    let fiber = fiberOf(element);
    // Measured at 20 levels; the bound only stops a walk to the root.
    for (let depth = 0; fiber && depth < 60; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const message = Object.values(props).find(isMessage);
      if (!message) continue;
      add(message);
      break;
    }
  }

  // Every row, mounted or not: the list above the rows holds an array with
  // one entry per row. A message is looked for where the measured page had
  // it, by shape and not by name: in the entry (`lastMessage`) or in an
  // array one object further in (`chain.messages`). Prompts are left out.
  const inside = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
  const row = document.querySelector('[role="article"][aria-setsize]') ?? document.querySelector('[data-is-streaming]');
  let fiber = row ? fiberOf(row) : null;
  // Measured at 10 levels, and again at 21, 22, 31 and 33 (the same array)
  for (let depth = 0; fiber && depth < 80; depth++, fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (!props || typeof props !== 'object') continue;
    for (const list of Object.values(props)) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        // A React element is a child to draw, not a row of data
        if (!entry || typeof entry !== 'object' || '$$typeof' in entry) continue;
        try {
          const held = inside(entry);
          const deeper = held.filter(value => !isMessage(value)).flatMap(inside).filter(Array.isArray).flat();
          for (const message of [entry, ...held, ...deeper]) {
            if (isMessage(message) && (message as { sender: string }).sender === 'assistant') add(message);
          }
        } catch { /* an entry that cannot be read is not a row of messages */ }
      }
    }
  }
  return Array.from(messages.values());
}

export async function collectClaudePageCitations(tabId: number): Promise<PageMessageCitations[]> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] }, world: 'MAIN', func: readClaudePageCitations,
  });
  return results[0]?.result ?? [];
}

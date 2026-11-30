/**
 * Claude citations from the message objects the page renders
 *
 * claude.ai loads conversations over a Connect RPC. Measured 2026-11-30: its
 * message objects carried every citation, while the REST endpoint the parser
 * reads returned citations [] for the same, identical text blocks. The page
 * keeps those objects only in React props, so this reads them in MAIN.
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
  const messages = new Map<string, PageMessageCitations>();
  for (const element of Array.from(document.querySelectorAll('[data-is-streaming]'))) {
    const key = Object.keys(element).find(name => name.startsWith('__reactFiber'));
    let fiber = key ? (element as unknown as Record<string, any>)[key] : null;
    // Measured at 20 levels; the bound only stops a walk to the root.
    for (let depth = 0; fiber && depth < 60; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const message = Object.values(props).find((value: any) => value && typeof value === 'object'
        && typeof value.uuid === 'string' && typeof value.sender === 'string' && Array.isArray(value.content)) as any;
      if (!message) continue;
      if (!messages.has(message.uuid)) {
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
      }
      break;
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

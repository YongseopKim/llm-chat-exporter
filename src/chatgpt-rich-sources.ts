import type { CitationSource } from './content/parsers/chatgpt-citations';

export interface RichSources {
  groups: CitationSource[][];
  warnings: string[];
}

/** Serialized into MAIN by chrome.scripting; keep runtime dependencies local.
 * Read only this conversation's source component results. Never execute the
 * generated component code or return session credentials / raw API responses.
 */
export async function readRichSourcesBatch(ids: string[]): Promise<Record<string, RichSources>> {
  const roots = Array.from(document.querySelectorAll<HTMLElement>('[data-dil-message-id]'));
  if (!ids.length || ids.some(id => !roots.some(node => node.getAttribute('data-dil-message-id') === id))) {
    throw new Error('ChatGPT: rich answer or conversation ID is unavailable.');
  }
  const conversationId = document.location.pathname.match(/\/c\/([a-zA-Z0-9-]+)/)?.[1];
  if (!conversationId) throw new Error('ChatGPT: rich answer or conversation ID is unavailable.');
  const getJson = async (path: string, token?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, { credentials: 'include', signal: controller.signal,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
      if (!response.ok) throw new Error(`ChatGPT: source request HTTP ${response.status}.`);
      return await response.json();
    } finally { clearTimeout(timer); }
  };
  const started = performance.now();
  const session = await getJson('/api/auth/session');
  if (typeof session.accessToken !== 'string') throw new Error('ChatGPT: source session unavailable.');
  const conversation = await getJson(`/backend-api/conversation/${conversationId}`, session.accessToken);
  const fetchedMs = Math.round(performance.now() - started);
  const previousFocus = document.activeElement as HTMLElement | null;
  const answers: Record<string, RichSources> = Object.create(null);
  for (const id of [...new Set(ids)]) {
    const root = roots.find(node => node.getAttribute('data-dil-message-id') === id)!;
    const components = conversation.mapping?.[id]?.message?.metadata?.model_dil_v2?.appData?.opGenui?.componentResults;
    if (!components || typeof components !== 'object') {
      answers[id] = { groups: [], warnings: ['ChatGPT: source component results unavailable.'] };
      continue;
    }
    const candidates: { title: string; url: string }[][] = [];
    for (const component of Object.values(components) as { state?: { items?: unknown[] } }[]) {
      const items = component?.state?.items;
      if (!Array.isArray(items) || !items.length) continue;
      const sources = items.flatMap(item => {
        const source = item as { title?: unknown; url?: unknown };
        return typeof source?.url === 'string' && /^https?:\/\//i.test(source.url) && (source.title == null || typeof source.title === 'string')
          ? [{ title: typeof source.title === 'string' ? source.title : '', url: source.url }] : [];
      });
      if (sources.length === items.length) candidates.push(sources);
    }
    const groups: RichSources['groups'] = [];
    const warnings: string[] = [];
    const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
    // Wiley exposes the same paper through /doi/ and /doi/full/. The supplied
    // page uses both with identical popup titles. Keep every original URL for
    // that DOI rather than guessing which indistinguishable popup owns it.
    const identity = (url: string) => {
      const parsed = new URL(url);
      const doi = parsed.hostname === 'onlinelibrary.wiley.com'
        ? parsed.pathname.match(/^\/doi\/(?:full\/|abs\/|pdf\/|epdf\/)?(10\.\d{4,9}\/[^\s]+)$/i)?.[1]
        : undefined;
      return doi ? `wiley-doi:${doi.toLowerCase()}` : url;
    };
    // Observed on native source cards: a nearby render boundary retains the
    // declarative node in resetKey; its children contain props.url. Read only
    // URLs already present in this answer's API candidates, never callbacks.
    const apiUrls = new Set(candidates.flatMap(group => group.map(source => source.url)));
    const readCardUrl = (card: HTMLElement): string => {
      type Fiber = { memoizedProps?: { resetKey?: unknown }; return?: Fiber };
      const key = Object.keys(card).find(key => key.startsWith('__reactFiber'));
      let fiber = key ? (card as unknown as Record<string, unknown>)[key] as Fiber : undefined;
      for (let depth = 0; fiber && depth < 24; depth++, fiber = fiber.return) {
        const declaration = fiber.memoizedProps?.resetKey;
        if (!declaration || typeof declaration !== 'object') continue;
        const stack: unknown[] = [declaration];
        const seen = new Set<unknown>();
        const urls = new Set<string>();
        for (let nodes = 0; stack.length && nodes < 512; nodes++) {
          const node = stack.pop();
          if (!node || typeof node !== 'object' || seen.has(node)) continue;
          seen.add(node);
          if (Array.isArray(node)) { stack.push(...node); continue; }
          const value = node as { props?: { url?: unknown }; children?: unknown };
          if (typeof value.props?.url === 'string' && apiUrls.has(value.props.url)) urls.add(value.props.url);
          if (value.children) stack.push(value.children);
        }
        if (urls.size === 1) return [...urls][0];
        if (urls.size > 1) break;
      }
      throw new Error('The rendered source card does not identify a unique API URL.');
    };
    for (const [index, trigger] of Array.from(root.querySelectorAll<HTMLElement>('[data-d-component="popover-trigger"]')).entries()) {
      groups.push([]);
      const link = trigger.matches('a[href]') ? trigger as HTMLAnchorElement : trigger.querySelector<HTMLAnchorElement>('a[href]');
      if (link && /^https?:/.test(link.href)) {
        groups[index] = [{ title: link.textContent?.trim() || link.href, url: link.href }];
        continue;
      }
      const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
      const originalDialogs = new Set(document.querySelectorAll('[role="dialog"]'));
      const knownTitles = new Set(candidates.flatMap(group => group.map(source => normalize(source.title))).filter(Boolean));
      try {
        if (!wasOpen) trigger.click();
        let titles: string[] = [];
        let cards: HTMLElement[] = [];
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const controls = (trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
          const linked = controls.map(id => document.getElementById(id)).filter((node): node is HTMLElement => !!node);
          const opened = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(node => {
            const style = window.getComputedStyle(node);
            return !node.hidden && style.display !== 'none' && style.visibility !== 'hidden'
              && (!originalDialogs.has(node) || (wasOpen && originalDialogs.size === 1));
          });
          const popups = linked.length ? linked : opened;
          const popup = popups.length === 1 ? popups[0] : null;
          cards = Array.from(popup?.querySelectorAll<HTMLElement>('[data-d-component="pressable"]') || []);
          titles = cards.map(card => {
            const text = [card, ...Array.from(card.querySelectorAll('*'))].map(node => node.textContent || '');
            // Native source cards can combine title/date into one text node.
            // Their Open label still identifies the exact source title.
            const openLabel = card.getAttribute('aria-label')?.match(/^Open (.+)$/)?.[1];
            if (openLabel) text.push(openLabel);
            const exact = new Set(text.map(normalize).filter(title => knownTitles.has(title)));
            return exact.size === 1 ? [...exact][0] : exact.size === 0 ? normalize(openLabel || '') : '';
          });
          // Popup shells can mount before their source titles. A card alone
          // does not establish readiness; keep reading the current popup.
          if (titles.length && titles.every(Boolean)) break;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (!titles.length || titles.some(title => !title)) throw new Error('Source popup titles unavailable.');
        // Uploaded-file citations show a filename and line/page range, not a web
        // source URL. Preserve that visible reference at the cited span.
        const fileSources = cards.flatMap(card => {
          const title = card.getAttribute('aria-label')?.match(/^Open (.+\.[a-z0-9]{1,10})$/i)?.[1];
          const ranges = new Set(Array.from(card.querySelectorAll('*'))
            .map(node => node.textContent?.trim() || '')
            .filter(text => /^(?:Lines?|Pages?) \d+(?:\s*[-\u2013]\s*\d+)?$/i.test(text)));
          return title && ranges.size === 1 && !card.querySelector('a[href]')
            ? [{ title, fileLocation: [...ranges][0] }] : [];
        });
        if (fileSources.length === cards.length) {
          groups[index] = fileSources;
          continue;
        }
        let matches = candidates.filter(group => group.length === titles.length
          && group.every((source, cardIndex) => !source.title || normalize(source.title) === titles[cardIndex]));
        const cardUrls = new Map<number, string>();
        for (let cardIndex = 0; cardIndex < cards.length; cardIndex++) {
          if (!matches.some(group => !group[cardIndex].title)) continue;
          cardUrls.set(cardIndex, readCardUrl(cards[cardIndex]));
        }
        matches = matches.filter(group => group.every((source, cardIndex) => {
          const url = cardUrls.get(cardIndex);
          return url ? identity(source.url) === identity(url) : !!source.title && normalize(source.title) === titles[cardIndex];
        }));
        const distinct = new Set(matches.map(group => JSON.stringify(group.map(source => identity(source.url)))));
        if (distinct.size !== 1) throw new Error('Popup titles do not identify a unique source URL group.');
        groups[index] = titles.flatMap((_, cardIndex) => {
          const variants = new Map(matches.map(group => [group[cardIndex].url, { ...group[cardIndex], title: group[cardIndex].title || titles[cardIndex] }]));
          return Array.from(variants.values()).sort((a, b) => a.url.localeCompare(b.url));
        });
      } catch (error) {
        warnings.push(`ChatGPT: Rich source group ${index + 1}: ${(error as Error).message}`);
      } finally {
        if (wasOpen !== (trigger.getAttribute('aria-expanded') === 'true')) trigger.click();
      }
    }
    answers[id] = { groups, warnings };
  }
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  console.log(`LLM Chat Exporter: Rich sources (answers=${ids.length}, groups=${Object.values(answers).reduce((total, answer) => total + answer.groups.length, 0)}, fetch=${fetchedMs}ms, popups=${Math.round(performance.now() - started - fetchedMs)}ms)`);
  return answers;
}

export async function readRichSources(id: string): Promise<RichSources> {
  return (await readRichSourcesBatch([id]))[id];
}

export async function collectRichSources(tabId: number, id: string, ids: string[] = [id]): Promise<RichSources & { answers?: Record<string, RichSources> }> {
  const results = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: readRichSourcesBatch, args: [ids],
  });
  const answers = results[0]?.result;
  if (!answers?.[id]) throw new Error('ChatGPT: rich source collection returned no result.');
  return { ...answers[id], ...(ids.length > 1 ? { answers } : {}) };
}

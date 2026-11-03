/** Serialized by chrome.scripting: this function must be self-contained. */
export function readGrokBotPageFrame(): { title: string; html: string } | null {
  // A bot page card is a sandboxed iframe on grok.com/bot-page. The shell is
  // empty until the conversation posts the report and the frame writes it in.
  if (window.parent === window || document.location.origin !== 'https://grok.com'
      || document.location.pathname !== '/bot-page') return null;
  if (!document.body?.textContent?.trim()) return null;
  const copy = document.documentElement.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('script').forEach(node => node.remove());
  for (const element of Array.from(copy.querySelectorAll('*'))) {
    for (const attr of Array.from(element.attributes)) {
      if (/^on/i.test(attr.name)) element.removeAttribute(attr.name);
    }
  }
  return { title: document.title, html: `<!doctype html>\n${copy.outerHTML}` };
}

export async function collectGrokBotPage(tabId: number, title: string, onlyCard: boolean): Promise<string> {
  if (!title.trim()) throw new Error('Grok: invalid bot page request.');
  const deadline = Date.now() + 10000;
  let seen: string[] = [];
  do {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, func: readGrokBotPageFrame,
    });
    const pages = results.flatMap(({ result }) => result ? [result] : []);
    seen = pages.map(page => page.title);
    const matches = pages.filter(page => page.title === title);
    if (matches.length === 1) return matches[0].html;
    // One card and one frame cannot be confused, whatever the page titles itself.
    if (!matches.length && onlyCard && pages.length === 1) return pages[0].html;
    if (matches.length > 1 && new Set(matches.map(page => page.html)).size === 1) return matches[0].html;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`could not read the bot page "${title}" (frames seen: ${JSON.stringify(seen)}).`);
}

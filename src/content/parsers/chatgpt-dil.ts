/** ChatGPT's component-rendered answers, observed on 2026-10-09. */
export const DIL_SELECTOR = '[data-dil-message-id]';
const STYLE_PROPERTIES = new Set([
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index',
  'opacity', 'visibility', 'overflow', 'overflow-x', 'overflow-y', 'transform',
  'aspect-ratio', 'object-fit', 'object-position', 'box-sizing', 'width', 'height', 'min-width', 'max-width',
  'min-height', 'max-height', 'flex', 'flex-direction', 'flex-wrap', 'flex-shrink',
  'align-items', 'align-self', 'justify-content', 'gap', 'row-gap', 'column-gap',
  'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'color', 'background-color', 'font-family', 'font-size', 'font-weight',
  'font-style', 'line-height', 'text-align', 'white-space', 'fill', 'stroke',
  'stroke-width', 'vertical-align', 'border-collapse', 'table-layout',
]);

/**
 * A writing block is a boxed draft inside the answer (measured 2026-11-30).
 * Its header is a toolbar: the placeholder title "제목 없음" sits in an
 * aria-hidden span of the "save as page" button, beside copy and open buttons
 * whose icons point at the site's sprite sheet. Its text is under
 * [data-markdown-copy-content], in an editor.
 */
const WRITING_BLOCK = '[data-oai-writing-block-surface]';

/**
 * Empties the toolbar of what the page hides from assistive technology and
 * returns the text left: none on the measured page, a real title if one shows.
 */
function writingBlockTitle(header: Element): string {
  header.querySelectorAll('[aria-hidden="true"], svg').forEach(el => el.remove());
  header.querySelectorAll('button').forEach(button => { if (!button.textContent?.trim()) button.remove(); });
  return header.textContent?.trim() ?? '';
}

/** Normalize only rich answers; other platforms and legacy Markdown stay intact. */
export function normalizeDil(root: HTMLElement): void {
  root.querySelectorAll('[data-markdown-copy="code-block"]').forEach(block => {
    const code = block.querySelector('code');
    const language = block.querySelector('[data-markdown-copy="exclude"] .truncate')?.textContent?.trim();
    if (code && language && !/language-/.test(code.className) && /^[a-z0-9_+-]+$/i.test(language)) {
      code.classList.add(`language-${language}`);
    }
  });
  root.querySelectorAll('[data-d-component="favicon"], [data-d-component="button"], [data-markdown-copy="exclude"]').forEach(el => el.remove());
  // A writing block is exported as a quote so its extent stays visible.
  root.querySelectorAll<HTMLElement>(WRITING_BLOCK).forEach(surface => {
    const content = surface.querySelector('[data-markdown-copy-content="true"]');
    if (!content) return;
    const quote = root.ownerDocument.createElement('blockquote');
    const header = surface.querySelector('header');
    const title = header && writingBlockTitle(header);
    if (title) {
      const line = root.ownerDocument.createElement('p');
      const strong = root.ownerDocument.createElement('strong');
      strong.textContent = title;
      line.append(strong);
      quote.append(line);
    }
    quote.append(...Array.from(content.childNodes));
    surface.replaceWith(quote);
  });
  root.querySelectorAll<HTMLElement>('[data-d-default-strong], [data-d-weight="bold"], [data-d-weight="semibold"]').forEach(el => {
    if (/^H[1-6]$/.test(el.tagName)) return;
    const strong = root.ownerDocument.createElement('strong');
    strong.append(...Array.from(el.childNodes));
    el.append(strong);
  });
  // The page can mark the same text twice: a default-strong component that
  // already holds a <strong>, and a title whose whole text is <strong> (80
  // and 46 on the page measured 2026-11-30, one title as two of them side by
  // side). One pair of markers, and none for a heading that is bold all over.
  root.querySelectorAll('strong strong, strong b, b strong, b b').forEach(inner => inner.replaceWith(...Array.from(inner.childNodes)));
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(heading => {
    const parts = Array.from(heading.childNodes).filter(child => child.nodeType !== Node.TEXT_NODE || child.textContent?.trim());
    const isBold = (child: ChildNode): child is Element => child instanceof Element && /^(?:STRONG|B)$/.test(child.tagName);
    if (parts.length && parts.every(isBold)) parts.forEach(part => part.replaceWith(...Array.from(part.childNodes)));
  });
  root.querySelectorAll<HTMLElement>('svg[data-d-component="icon"]').forEach(el => {
    const image = root.ownerDocument.createElement('img');
    image.alt = 'Diagram icon';
    image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(el)).replace(/[()']/g, char => `%${char.charCodeAt(0).toString(16)}`);
    el.replaceWith(image);
  });
  root.querySelectorAll<HTMLElement>('[data-d-component="checkbox"]').forEach(el => {
    const row = el.parentElement;
    if (row?.querySelector('label')) {
      row.setAttribute('data-export-dil-task', el.getAttribute('aria-checked') === 'true' ? 'x' : ' ');
      el.remove();
    } else {
      el.textContent = el.getAttribute('aria-checked') === 'true' ? '[x]' : '[ ]';
      el.setAttribute('data-export-dil-check', '');
    }
  });
}

/**
 * Keep the rendered layout as a portable HTML document alongside Markdown.
 * Read computed styles before virtualization detaches the node. This preserves
 * the actual SVG paths and row/grid relationships rather than guessing arrows
 * from icon shapes. No JavaScript or page CSS is needed to open the document.
 */
export function captureDilHtml(source: HTMLElement): string {
  const clone = source.cloneNode(true) as HTMLElement;
  const originals = [source, ...Array.from(source.querySelectorAll('*'))];
  const copies = [clone, ...Array.from(clone.querySelectorAll('*'))];
  originals.forEach((el, index) => {
    const copy = copies[index] as HTMLElement;
    const computed = source.ownerDocument.defaultView?.getComputedStyle(el);
    copy.removeAttribute('class');
    copy.removeAttribute('style');
    if (computed) {
      // Computed style enumeration exposes longhands, not border/radius
      // shorthands. Read the allowlist directly so diagram outlines survive.
      for (const name of STYLE_PROPERTIES) {
        const value = computed.getPropertyValue(name);
        if (value && !/url\s*\(/i.test(value)) copy.style.setProperty(name, value);
      }
    }
    // Explicit component layout also makes reduced DOM fixtures portable.
    if (el.hasAttribute('data-d-direction') && !el.hasAttribute('data-d-inline')) {
      copy.style.display = 'flex';
      copy.style.flexDirection = el.getAttribute('data-d-direction') === 'row' ? 'row' : 'column';
    }
    if (el.getAttribute('data-d-component') === 'grid') copy.style.display = 'grid';
    for (const attr of Array.from(copy.attributes)) {
      if (/^on/i.test(attr.name) || /^(?:javascript|vbscript):/i.test(attr.value.trim())) copy.removeAttribute(attr.name);
    }
  });
  clone.querySelectorAll('script, iframe, object, embed, link, style, [data-d-component="favicon"], [data-d-component="button"], [data-markdown-copy="exclude"]').forEach(el => el.remove());
  clone.querySelectorAll('[data-d-component="checkbox"]').forEach(el => {
    el.textContent = el.getAttribute('aria-checked') === 'true' ? '[x]' : '[ ]';
    el.removeAttribute('role');
  });
  // The capture is a record: no dead toolbar, and no text to edit in place.
  clone.querySelectorAll(`${WRITING_BLOCK} header`).forEach(header => { if (!writingBlockTitle(header)) header.remove(); });
  clone.querySelectorAll('[contenteditable]').forEach(el => el.removeAttribute('contenteditable'));
  // Keep exactly the captured declarations, sharing repeated combinations.
  // Do this after removing controls so they do not leave unused CSS behind.
  const styles = new Map<string, string>();
  for (const el of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>('[style]'))]) {
    const declarations = el.getAttribute('style');
    el.removeAttribute('style');
    if (!declarations) continue;
    let className = styles.get(declarations);
    if (!className) {
      className = `dil-${styles.size}`;
      styles.set(declarations, className);
    }
    el.setAttribute('class', className);
  }
  // A font-family may contain literal HTML delimiters. CSS escaping keeps
  // the value intact without letting it terminate the HTML style element.
  const css = Array.from(styles, ([declarations, name]) => `.${name}{${declarations}}`)
    .join('\n').replace(/</g, '\\3c ');
  return '<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT rendered answer</title><style>' + css + '</style></head><body>' + clone.outerHTML + '</body></html>';
}

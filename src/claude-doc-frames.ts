interface DocTabAction {
  expanded?: boolean;
  select?: number;
  tabTitle?: string;
  hostRail?: boolean;
}

interface DocRail { hostRail: true; expanded: boolean; label?: string }

interface DocTabs {
  expanded: boolean;
  selected: number;
  labels: string[];
}

interface DocEditor {
  html: string;
  text: string;
}

/** Serialized by chrome.scripting: this function must be self-contained. */
export function readClaudeDocFrame(artifactId: string, title: string): string | null;
export function readClaudeDocFrame(artifactId: string, title: string, action: DocTabAction): string | DocTabs | DocEditor | DocRail | null;
export function readClaudeDocFrame(artifactId: string, title: string, action?: DocTabAction): string | DocTabs | DocEditor | DocRail | null {
  // The visible tab control moved to the claude.ai host. The tree and editor
  // remain in the document frames; scope the host control by the iframe ID.
  if (action && document.location.origin === 'https://claude.ai') {
    const panels = Array.from(document.querySelectorAll('[role="region"][aria-label^="Artifact panel:"]'));
    const panel = panels.find(panel => Array.from(panel.querySelectorAll<HTMLIFrameElement>('iframe')).some(frame => {
      const url = new URL(frame.src, document.location.href);
      return url.origin === 'https://claude.ai' && url.pathname === `/code/artifact/${artifactId}`;
    }));
    const toggle = panel?.querySelector<HTMLButtonElement>('button[data-testid="frame-page-control-rail"][aria-expanded]');
    if (toggle) {
      const expanded = () => toggle.getAttribute('aria-expanded') === 'true';
      if (action.expanded !== undefined && expanded() !== action.expanded) toggle.click();
      const label = toggle.getAttribute('aria-label')?.replace(/,\s*Tabs$/i, '').trim();
      return { hostRail: true, expanded: expanded(), label: label && !/^Tabs$/i.test(label) ? label : undefined };
    }
  }
  // Measured 2026-12-05: Claude Docs moved its document frame from
  // <id>.frame to <id>.docs.frame; the editor is still in its child frame.
  const artifactOrigins = [
    `https://${artifactId}.frame.claudeusercontent.com`,
    `https://${artifactId}.docs.frame.claudeusercontent.com`,
  ];
  if (action && artifactOrigins.includes(document.location.origin)) {
    const toolbar = document.querySelector('[role="toolbar"][aria-label="Document actions"]');
    const rail = toolbar?.querySelector<HTMLButtonElement>('button[data-testid="tab-rail-trigger"][aria-expanded]');
    const toggle = rail ?? toolbar?.querySelector<HTMLButtonElement>('button[aria-label="Tabs"][aria-expanded]');
    if (toggle) {
      const expanded = () => toggle.getAttribute('aria-expanded') === 'true';
      if (!action.hostRail && action.expanded !== undefined && expanded() !== action.expanded) toggle.click();
      // In the narrow viewer the portal and the hidden sidebar can each have
      // a copy of the tree. This button exposes its controlled ID after opening.
      const controls = toggle.getAttribute('aria-controls');
      const panel = controls ? document.getElementById(controls) : rail && !action.hostRail ? null : document;
      const rows = Array.from(panel?.querySelectorAll<HTMLElement>('[role="tree"][aria-label="Tabs"] [role="treeitem"][aria-label]') ?? []);
      const choices = rows.filter(row => !row.closest('[hidden], [inert], [aria-hidden="true"]')).flatMap(row => {
        const label = row.getAttribute('aria-label')?.trim();
        const button = Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find(candidate =>
          candidate.closest('[role="treeitem"]') === row && candidate.textContent?.trim() === label);
        return button && label ? [{ row, button, label }] : [];
      });
      const selected = () => {
        const active = choices.findIndex(({ row }) => row.getAttribute('aria-selected') === 'true'
          || row.classList.contains('bg-fill-ghost-selected'));
        return active >= 0 ? active : choices.findIndex(({ row }) => row.tabIndex === 0);
      };
      if (action.select !== undefined && action.select !== selected()) choices[action.select]?.button.click();
      return { expanded: expanded(), selected: selected(), labels: choices.map(({ label }) => label) };
    }
  }
  const belongsToArtifact = artifactOrigins.includes(document.location.origin)
    || Array.from(document.location.ancestorOrigins || []).some(origin => artifactOrigins.includes(origin));
  // Runtime dashboards can render in a nested opaque-origin frame and can
  // change their document title. Artifact ancestry identifies the document.
  if (belongsToArtifact && !document.querySelector('.ProseMirror[role="textbox"]')) {
    const root = document.body;
    if (!root) return null;
    // Claude Docs keeps an additional picture/print frame with the same
    // document prose. Only the live ProseMirror frame can identify its tab.
    if (root.querySelector('article[data-lfile-doc][data-lfile-prose]')) return null;
    const frames = Array.from(root.querySelectorAll('iframe')).filter(frame => {
      const style = window.getComputedStyle(frame);
      return !frame.hidden && style.display !== 'none' && style.visibility !== 'hidden';
    });
    const probe = root.cloneNode(true) as HTMLElement;
    probe.querySelectorAll('script,style,iframe,[hidden],[aria-hidden="true"]').forEach(node => node.remove());
    if (frames.length || /Claude is working|Claude is generating/i.test(probe.textContent || '')
        || root.querySelector('[aria-busy="true"], [role="progressbar"]')
        || !(probe.textContent?.trim() || probe.querySelector('svg,canvas,img'))) return null;
    const copy = root.cloneNode(true) as HTMLElement;
    const originals = [root, ...Array.from(root.querySelectorAll('*'))];
    const copies = [copy, ...Array.from(copy.querySelectorAll('*'))];
    const properties = ['display', 'position', 'top', 'right', 'bottom', 'left',
      'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
      'margin', 'padding', 'box-sizing', 'background-color', 'color', 'font-family',
      'font-size', 'font-weight', 'font-style', 'line-height', 'text-align', 'white-space',
      'border', 'border-radius', 'flex', 'flex-direction', 'flex-wrap', 'align-items',
      'justify-content', 'gap', 'grid-template-columns', 'grid-template-rows',
      'grid-column', 'grid-row', 'fill', 'stroke', 'stroke-width', 'opacity',
      'text-anchor', 'dominant-baseline', 'visibility', 'overflow', 'transform'];
    originals.forEach((element, index) => {
      const target = copies[index] as HTMLElement;
      target.removeAttribute('class');
      target.removeAttribute('style');
      const style = window.getComputedStyle(element);
      for (const property of properties) {
        const value = style.getPropertyValue(property);
        if (value && !/url\s*\(/i.test(value)) target.style.setProperty(property, value);
      }
      for (const attr of Array.from(target.attributes)) {
        if (/^on/i.test(attr.name) || /^(?:javascript|vbscript):/i.test(attr.value.trim())) target.removeAttribute(attr.name);
      }
      if (element.tagName === 'CANVAS') {
        const image = document.createElement('img');
        image.src = (element as HTMLCanvasElement).toDataURL('image/png');
        image.alt = element.getAttribute('aria-label') || 'Dashboard chart';
        image.setAttribute('style', target.getAttribute('style') || '');
        target.replaceWith(image);
      } else if (element.tagName === 'IMG') {
        target.setAttribute('src', (element as HTMLImageElement).src);
      } else if (element.tagName === 'A') {
        const href = (element as HTMLAnchorElement).getAttribute('href');
        if (href && !href.startsWith('#') && !/^(?:javascript|vbscript):/i.test(href.trim())) {
          target.setAttribute('href', (element as HTMLAnchorElement).href);
        }
      } else if (element.tagName === 'INPUT') {
        const input = element as HTMLInputElement;
        target.setAttribute('value', input.value);
        target.toggleAttribute('checked', input.checked);
      } else if (element.tagName === 'TEXTAREA') {
        target.textContent = (element as HTMLTextAreaElement).value;
      } else if (element.tagName === 'OPTION') {
        target.toggleAttribute('selected', (element as HTMLOptionElement).selected);
      }
      if (/^(BUTTON|INPUT|TEXTAREA|SELECT)$/.test(element.tagName)) target.setAttribute('disabled', '');
    });
    copy.querySelectorAll('script,iframe,object,embed,link,style,base,meta').forEach(node => node.remove());
    const shell = document.implementation.createHTMLDocument(title);
    shell.head.innerHTML = '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; form-action \'none\'; base-uri \'none\'">';
    shell.title = title;
    shell.documentElement.replaceChild(copy, shell.body);
    return '<!doctype html>\n' + shell.documentElement.outerHTML;
  }
  // Claude Docs renders its editor inside an opaque-origin srcdoc frame.
  // ancestorOrigins identifies the containing artifact even when referrer is empty.
  if (!artifactOrigins.includes(document.location.ancestorOrigins?.[0] ?? '')) {
    return null;
  }
  const bodies = Array.from(document.querySelectorAll<HTMLElement>('.ProseMirror[role="textbox"]'))
    .filter(body => {
      // Claude Docs can truncate or retain an old accessible label while its
      // first heading still carries the complete current document title.
      const matchesTitle = action?.tabTitle ? body.getAttribute('aria-label')?.trim() === action.tabTitle
        : body.getAttribute('aria-label') === title || body.querySelector('h1')?.textContent?.trim() === title;
      return matchesTitle && body.textContent?.trim();
    });
  if (bodies.length !== 1) return null;
  // On a cold open, the editor contains the widget's embed and caption before
  // Claude creates data-lfile-widget. An empty widget query is not readiness.
  if (Array.from(bodies[0].querySelectorAll('[data-lfile-embed][role="figure"][aria-label="Widget"]'))
    .some(embed => !embed.querySelector('[data-lfile-widget]'))) return null;
  if (Array.from(bodies[0].querySelectorAll('[data-lfile-widget]'))
    .some(widget => widget.getAttribute('data-lfile-widget-state') !== 'live')) return null;
  const copy = bodies[0].cloneNode(true) as HTMLElement;
  // Docs widgets contain real SVG content, not just editor icons. Freeze their
  // live colors/fonts before leaving this frame, then protect them from the
  // report/converter SVG cleanup by embedding each as a standalone image.
  const originals = Array.from(bodies[0].querySelectorAll<SVGSVGElement>('svg'));
  const copies = Array.from(copy.querySelectorAll<SVGSVGElement>('svg'));
  originals.forEach((svg, index) => {
    if (svg.getAttribute('aria-hidden') === 'true'
        || !(svg.getAttribute('role') === 'img' || svg.closest('[data-lfile-widget]'))) return;
    const imageSvg = svg.cloneNode(true) as SVGSVGElement;
    const elements = [svg, ...Array.from(svg.querySelectorAll('*'))];
    const imageElements = [imageSvg, ...Array.from(imageSvg.querySelectorAll('*'))];
    const properties = ['color', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray',
      'fill-opacity', 'stroke-opacity', 'opacity', 'font-family', 'font-size',
      'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'visibility'];
    elements.forEach((element, elementIndex) => {
      const target = imageElements[elementIndex] as SVGElement;
      const computed = window.getComputedStyle(element);
      target.removeAttribute('class');
      target.removeAttribute('style');
      for (const property of properties) {
        const value = computed.getPropertyValue(property);
        if (value && !/url\s*\(/i.test(value)) target.style.setProperty(property, value);
      }
      for (const attr of Array.from(target.attributes)) {
        if (/^on/i.test(attr.name) || /^(?:javascript|vbscript):/i.test(attr.value.trim())) target.removeAttribute(attr.name);
      }
    });
    imageSvg.querySelectorAll('script, style, iframe, object, embed').forEach(node => node.remove());
    const image = document.createElement('img');
    image.alt = svg.getAttribute('aria-label') || svg.querySelector('title')?.textContent?.trim() || 'Document diagram';
    image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(imageSvg))
      .replace(/[()']/g, char => `%${char.charCodeAt(0).toString(16)}`);
    copies[index].replaceWith(image);
  });
  copy.querySelectorAll('button, svg, script, style, nav, .ProseMirror-separator, .ProseMirror-trailingBreak')
    .forEach(node => node.remove());
  const html = copy.innerHTML;
  return action ? { html, text: copy.textContent?.replace(/\s+/g, ' ').trim() ?? '' } : html;
}

export async function collectClaudeDoc(tabId: number, artifactId: string, title: string): Promise<string> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(artifactId) || !title.trim()) {
    throw new Error('Claude: invalid document frame request.');
  }
  let hostRail: DocRail | undefined;
  const read = async (action: DocTabAction = {}) => {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, func: readClaudeDocFrame,
      args: [artifactId, title, { ...action, hostRail: !!hostRail, tabTitle: action.tabTitle || hostRail?.label }],
    });
    const bodies = results.flatMap(({ result }) => {
      if (typeof result === 'string' && result.trim()) return [{ html: result, text: result }];
      return result && typeof result === 'object' && 'html' in result ? [result] : [];
    });
    let tabs = results.map(({ result }) => result).find((result): result is DocTabs =>
      !!result && typeof result === 'object' && 'labels' in result && Array.isArray(result.labels));
    const rail = results.map(({ result }) => result).find((result): result is DocRail =>
      !!result && typeof result === 'object' && 'hostRail' in result && result.hostRail === true);
    if (rail) {
      hostRail = rail;
      tabs = tabs ? { ...tabs, expanded: rail.expanded,
        selected: tabs.selected >= 0 ? tabs.selected : tabs.labels.findIndex(label => label === rail.label) }
        : { expanded: rail.expanded, selected: -1, labels: [] };
    }
    if (bodies.length > 1) throw new Error('Claude: multiple matching document editors are open.');
    return { body: bodies[0], tabs };
  };
  const waitForView = async <T>(inspect: () => Promise<T | undefined>, description: string, timeout = 10000): Promise<T> => {
    const deadline = Date.now() + timeout;
    do {
      const found = await inspect();
      if (found !== undefined) return found;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error(`Claude: could not read ${description}. Open its document panel and export again.`);
  };
  let previousDashboard: string | undefined;
  const initial = await waitForView(async () => {
    const view = await read();
    if (view.tabs) return view;
    const dashboard = view.body && /^<!doctype html>/i.test(view.body.html);
    if (view.body && (!dashboard || view.body.html === previousDashboard)) return view;
    previousDashboard = dashboard ? view.body.html : undefined;
  }, `the Claude Docs document "${title}"`);
  if (!initial.tabs) return initial.body.html;

  const wasExpanded = initial.tabs.expanded;
  let startingTab: { index: number; label: string; body: DocEditor } | undefined;
  let fallbackBody: DocEditor | undefined = initial.body;
  try {
    let tabs: DocTabs;
    try {
      tabs = await waitForView(async () => {
        const { tabs, body } = await read({ expanded: true });
        fallbackBody ??= body;
        return tabs && (tabs.labels.length === 1 || (tabs.labels.length > 1 && tabs.selected >= 0)) ? tabs : undefined;
      }, `the tabs of "${title}"`, 2000);
    } catch (error) {
      if (!fallbackBody || hostRail) throw error;
      return fallbackBody.html;
    }
    const selected = tabs.selected;
    if (tabs.labels.length === 1) {
      const body = fallbackBody ?? await waitForView(async () => (await read({ tabTitle: tabs.labels[0] })).body,
        `tab "${tabs.labels[0]}" of "${title}"`);
      return body.html;
    }

    const startingLabel = tabs.labels[selected];
    const startingBody = await waitForView(async () => (await read({ tabTitle: startingLabel })).body,
      `the starting tab of "${title}"`);
    startingTab = { index: selected, label: startingLabel, body: startingBody };
    let previous = startingBody;

    const parts: string[] = [];
    for (const [index, label] of tabs.labels.entries()) {
      const body = index === selected ? startingBody : await waitForView(async () => {
        // The narrow viewer can close the tab list during a tab change.
        const view = await read({ expanded: true, select: index, tabTitle: label });
        // The host renames the same editor before its new tab content arrives.
        return view.tabs?.selected === index && view.body?.text !== previous.text ? view.body : undefined;
      }, `tab "${label}" of "${title}"`);
      if (index !== selected) previous = body;
      const safeLabel = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      parts.push(`<section><h2>${safeLabel}</h2>${body.html}</section>`);
    }
    return parts.join('\n');
  } finally {
    if (startingTab) {
      const { index, label, body } = startingTab;
      await waitForView(async () => {
        const view = await read({ expanded: true, select: index, tabTitle: label });
        return view.tabs?.selected === index && view.body?.text === body.text ? true : undefined;
      }, `the starting tab of "${title}"`, 2000).catch(() => undefined);
    }
    await read({ expanded: wasExpanded });
  }
}

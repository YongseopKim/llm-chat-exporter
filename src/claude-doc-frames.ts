/** Serialized by chrome.scripting: this function must be self-contained. */
export function readClaudeDocFrame(artifactId: string, title: string): string | null {
  const artifactOrigin = `https://${artifactId}.frame.claudeusercontent.com`;
  const belongsToArtifact = document.location.origin === artifactOrigin
    || Array.from(document.location.ancestorOrigins || []).includes(artifactOrigin);
  // Runtime dashboards can render in a nested opaque-origin frame and can
  // change their document title. Artifact ancestry identifies the document.
  if (belongsToArtifact && !document.querySelector('.ProseMirror[role="textbox"]')) {
    const root = document.body;
    if (!root) return null;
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
  if (document.location.ancestorOrigins?.[0] !== `https://${artifactId}.frame.claudeusercontent.com`) {
    return null;
  }
  const bodies = Array.from(document.querySelectorAll<HTMLElement>('.ProseMirror[role="textbox"]'))
    .filter(body => {
      // Claude Docs can truncate or retain an old accessible label while its
      // first heading still carries the complete current document title.
      const matchesTitle = body.getAttribute('aria-label') === title
        || body.querySelector('h1')?.textContent?.trim() === title;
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
  return copy.innerHTML;
}

export async function collectClaudeDoc(tabId: number, artifactId: string, title: string): Promise<string> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(artifactId) || !title.trim()) {
    throw new Error('Claude: invalid document frame request.');
  }
  const deadline = Date.now() + 10000;
  let previousDashboard: string | undefined;
  do {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, func: readClaudeDocFrame, args: [artifactId, title],
    });
    const bodies = results.flatMap(({ result }) => typeof result === 'string' && result.trim() ? [result] : []);
    if (bodies.length === 1) {
      const body = bodies[0];
      if (!/^<!doctype html>/i.test(body) || body === previousDashboard) return body;
      previousDashboard = body;
    } else previousDashboard = undefined;
    if (bodies.length > 1) throw new Error('Claude: multiple matching document editors are open.');
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Claude: could not read the Claude Docs document "${title}". Open its document panel and export again.`);
}

import { fileArtifactFromResponse } from './file-artifact';
import type { ArtifactData } from './interface';

export interface GeneratedFile {
  title: string;
  link?: HTMLAnchorElement;
  control?: HTMLElement;
}

/** Accessible names may come from visible text instead of aria-label. */
export function displayedFilename(control: Element): string | undefined {
  const title = (control.getAttribute('aria-label') || control.textContent || '')
    .replace(/\s*(?:미리보기\s*열기|Open preview)$/i, '').trim();
  return /^[^\n]+\.[a-z0-9]{1,10}$/i.test(title) ? title : undefined;
}

/** A file viewer/card must expose one unambiguous download control. */
export function downloadControl(root: Element, title: string): HTMLElement | undefined {
  const controls = Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], a'));
  const exact = controls.filter(control => (control.getAttribute('aria-label') || control.textContent || '').trim() === `Download ${title}`);
  if (exact.length === 1) return exact[0];
  const generic = controls.filter(control => /^(?:파일\s*다운로드|Download(?: file)?)$/i.test((control.getAttribute('aria-label') || control.textContent || '').trim()));
  return generic.length === 1 ? generic[0] : undefined;
}

export function fileCardDownload(preview: HTMLElement, root: HTMLElement, title: string): HTMLElement | undefined {
  for (let scope = preview.parentElement; scope && root.contains(scope); scope = scope.parentElement) {
    const titles = new Set(Array.from(scope.querySelectorAll('button, [role="button"], [role="link"]'))
      .filter(control => (control.getAttribute('aria-label') || control.textContent || '').trim() !== `Download ${title}`)
      .map(displayedFilename).filter(Boolean));
    if (titles.size > 1) return undefined;
    const control = downloadControl(scope, title);
    if (control) return control;
    if (scope === root) break;
  }
  return undefined;
}

/** Read the displayed filename, without guessing a private download API. */
export function generatedFiles(root: HTMLElement): GeneratedFile[] {
  const files = new Map<string, GeneratedFile>();
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[download], a[href^="sandbox:"]')) {
    const title = link.getAttribute('download') || link.textContent?.trim() || '';
    if (title) files.set(title, { title, link });
  }
  // A ChatGPT source badge is a role="button" popover trigger named after the
  // site, which can read like a filename ("Channel.io", measured 2026-12-01).
  const controls = Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], [role="link"]'))
    .filter(control => !control.matches('button[data-testid="chatgpt-library-file-citation"], [data-d-component="popover-trigger"], [data-d-component="pressable"][role="link"][aria-label^="Open "]'));
  const names = new Set(controls.map(displayedFilename).filter(Boolean));
  for (const button of controls) {
    const label = (button.getAttribute('aria-label') || button.textContent || '').trim();
    if (label.startsWith('Download ') && names.has(label.slice('Download '.length))) continue;
    const title = displayedFilename(button);
    if (title && !files.has(title)) files.set(title, { title, control: fileCardDownload(button, root, title) });
  }
  return Array.from(files.values());
}

/** Fetch only a download link the page supplied, with bounded size and time. */
export async function readGeneratedFile(file: GeneratedFile, platform: string): Promise<ArtifactData> {
  if (file.control) {
    const token = `llm-export-download-${crypto.randomUUID()}`;
    const previous = file.control.getAttribute('data-llm-export-download');
    if (previous) throw new Error(`${platform}: this download is already being read.`);
    file.control.setAttribute('data-llm-export-download', token);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'READ_GENERATED_DOWNLOAD', token, title: file.title });
      const download = response?.download;
      if (!response?.success || typeof download?.base64 !== 'string' || typeof download.title !== 'string'
          || typeof download.mime_type !== 'string' || typeof download.size_bytes !== 'number') {
        throw new Error(response?.error || 'The file download returned no bytes.');
      }
      const binary = atob(download.base64);
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      return await fileArtifactFromResponse(new Response(bytes, { headers: { 'content-type': download.mime_type } }), download.title, { expectedSize: download.size_bytes });
    } finally {
      if (file.control.getAttribute('data-llm-export-download') === token) file.control.removeAttribute('data-llm-export-download');
    }
  }
  if (!file.link) throw new Error(`${platform}: no download URL or download control is exposed for "${file.title}".`);
  const origin = file.link.ownerDocument.location.origin;
  const url = new URL(file.link.href, origin);
  if (url.origin !== origin || !['https:', 'blob:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${platform}: the download link for "${file.title}" is not a readable same-origin URL.`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url.href, { credentials: 'include', redirect: 'error', signal: controller.signal });
    return await fileArtifactFromResponse(response, file.title);
  } finally { clearTimeout(timer); }
}

export function fileMarkersHtml(files: GeneratedFile[], document: Document): string {
  const section = document.createElement('section');
  section.setAttribute('data-export-generated-files', '');
  for (const file of files) {
    const marker = document.createElement('p');
    marker.setAttribute('data-export-placeholder', '');
    marker.textContent = `[Artifact: ${file.title}]`;
    section.append(marker);
  }
  return section.outerHTML;
}

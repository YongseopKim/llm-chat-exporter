import { fileArtifactFromResponse } from './file-artifact';
import type { ArtifactData } from './interface';

export interface GeneratedFile {
  title: string;
  link?: HTMLAnchorElement;
}

/** Accessible names may come from visible text instead of aria-label. */
export function displayedFilename(control: Element): string | undefined {
  const title = (control.getAttribute('aria-label') || control.textContent || '')
    .replace(/\s*(?:미리보기\s*열기|Open preview)$/i, '').trim();
  return /^[^\n]+\.[a-z0-9]{1,10}$/i.test(title) ? title : undefined;
}

/** Read the displayed filename, without guessing a private download API. */
export function generatedFiles(root: HTMLElement): GeneratedFile[] {
  const files = new Map<string, GeneratedFile>();
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[download], a[href^="sandbox:"]')) {
    const title = link.getAttribute('download') || link.textContent?.trim() || '';
    if (title) files.set(title, { title, link });
  }
  for (const button of root.querySelectorAll<HTMLElement>('button, [role="button"], [role="link"]')) {
    const title = displayedFilename(button);
    if (title && !files.has(title)) files.set(title, { title });
  }
  return Array.from(files.values());
}

/** Fetch only a download link the page supplied, with bounded size and time. */
export async function readGeneratedFile(file: GeneratedFile, platform: string): Promise<ArtifactData> {
  if (!file.link) throw new Error(`${platform}: no download URL is exposed for "${file.title}".`);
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

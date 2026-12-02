export interface CapturedDownload {
  title: string;
  base64: string;
  mime_type: string;
  size_bytes: number;
}

/** Serialized into MAIN. Use the page's own download handler, without guessing its API. */
export async function readGeneratedDownload(token: string, title: string): Promise<CapturedDownload | { error: string }> {
  try {
    const origin = document.location.origin;
    if (!/^llm-export-download-[a-z0-9-]+$/i.test(token) || !title.trim()
        || !['https://chatgpt.com', 'https://claude.ai', 'https://grok.com', 'https://gemini.google.com'].includes(origin)) {
      throw new Error('Invalid generated download request.');
    }
    const controls = document.querySelectorAll<HTMLElement>(`[data-llm-export-download="${token}"]`);
    if (controls.length !== 1 || !controls[0].isConnected || controls[0].closest('[hidden], [inert], [aria-hidden="true"]')) {
      throw new Error('The generated file download control is unavailable.');
    }
    const control = controls[0];
    const label = (control.getAttribute('aria-label') || control.textContent || '').trim();
    const isGeminiPdf = origin === 'https://gemini.google.com';
    const isFileDownload = () => {
      if (isGeminiPdf) {
        if (!control.matches('gem-menu-item[role="menuitem"][value="download_pdf"]:not([aria-disabled="true"])')) return false;
        const triggers = document.querySelectorAll('model-response generated-file generated-pdf-preview button[aria-expanded="true"][aria-controls]');
        return Array.from(triggers).some(trigger =>
          document.getElementById(trigger.getAttribute('aria-controls') || '')?.contains(control));
      }
      if (origin === 'https://grok.com') {
        return control.matches('button:not(:disabled)')
          && !!control.closest('[data-testid="assistant-message"] [data-attachment][data-variant="file"]')
          && [`${title} 다운로드`, `Download ${title}`, `${title} Download`].includes(label);
      }
      return /^(?:파일\s*다운로드|Download(?:\s+.*)?)$/i.test(label);
    };
    if (!isFileDownload()) throw new Error('The selected control is not a file download.');
    const root = document.documentElement;
    if (root.hasAttribute('data-llm-export-reading-download')) throw new Error('Another generated file is being read.');
    root.setAttribute('data-llm-export-reading-download', token);
    const originalClick = HTMLAnchorElement.prototype.click;
    const originalOpen = window.open;
    const originalCreate = URL.createObjectURL;
    const previousFocus = document.activeElement as HTMLElement | null;
    const blobs = new Map<string, Blob>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolve!: (value: { url: string; title: string; blob?: Blob }) => void;
    let reject!: (error: Error) => void;
    const selected = new Promise<{ url: string; title: string; blob?: Blob }>((yes, no) => { resolve = yes; reject = no; });
    const accept = (href: string, filename?: string): boolean => {
      let url: URL;
      try { url = new URL(href, document.baseURI); } catch { return false; }
      if (!['https:', 'blob:'].includes(url.protocol) || url.username || url.password
          || (url.protocol === 'blob:' && url.origin !== document.location.origin)) return false;
      if (!filename && url.origin === document.location.origin
          && url.pathname === document.location.pathname && url.search === document.location.search) return false;
      resolve({ url: url.href, title: filename?.trim() || title, blob: blobs.get(url.href) });
      return true;
    };
    const interceptClick = function(this: HTMLAnchorElement): void {
      if (!accept(this.href, this.download)) originalClick.call(this);
    };
    const interceptOpen: typeof window.open = (url) => {
      if (url && accept(String(url))) return null;
      reject(new Error('The file opened an unsupported download window.'));
      return null;
    };
    const interceptCreate = (blob: Blob | MediaSource): string => {
      const url = originalCreate.call(URL, blob);
      if (blob instanceof Blob) blobs.set(url, blob);
      return url;
    };
    const interceptEvent = (event: MouseEvent) => {
      if (event.isTrusted || !(event.target instanceof Element)) return;
      const link = event.target.closest('a');
      if (link && accept(link.href, link.download)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    let download: { url: string; title: string; blob?: Blob };
    try {
      HTMLAnchorElement.prototype.click = interceptClick;
      window.open = interceptOpen;
      URL.createObjectURL = interceptCreate;
      document.addEventListener('click', interceptEvent, true);
      timer = setTimeout(() => reject(new Error('The page did not expose a generated file download.')), 10000);
      control.click();
      download = await selected;
    } finally {
      if (timer) clearTimeout(timer);
      if (HTMLAnchorElement.prototype.click === interceptClick) HTMLAnchorElement.prototype.click = originalClick;
      if (window.open === interceptOpen) window.open = originalOpen;
      if (URL.createObjectURL === interceptCreate) URL.createObjectURL = originalCreate;
      document.removeEventListener('click', interceptEvent, true);
      if (root.getAttribute('data-llm-export-reading-download') === token) root.removeAttribute('data-llm-export-reading-download');
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    }
    const maxBytes = 25 * 1024 * 1024;
    let bytes: Uint8Array;
    let mime: string;
    if (download.blob) {
      if (download.blob.size > maxBytes) throw new Error('Generated file exceeds the download size limit.');
      bytes = new Uint8Array(await download.blob.arrayBuffer());
      mime = download.blob.type || 'application/octet-stream';
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const sameOrigin = new URL(download.url).origin === document.location.origin;
        const response = await fetch(download.url, { credentials: sameOrigin ? 'include' : 'omit', redirect: 'error', signal: controller.signal });
        if (!response.ok) throw new Error(`Generated file download failed (HTTP ${response.status}).`);
        mime = response.headers.get('content-type')?.split(';')[0].trim() || 'application/octet-stream';
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body?.getReader();
        if (reader) {
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > maxBytes) { await reader.cancel(); throw new Error('Generated file exceeds the download size limit.'); }
              chunks.push(value);
            }
          } finally { reader.releaseLock(); }
        }
        bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      } finally { clearTimeout(timeout); }
    }
    if (isGeminiPdf) {
      if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new Error('The download did not contain a PDF.');
      mime = 'application/pdf';
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { title: download.title, base64: btoa(binary), mime_type: mime, size_bytes: bytes.length };
  } catch (error) {
    // Chrome can omit rejected injected Promise values. Return a plain error
    // so the worker preserves HTTP failures instead of reporting missing bytes.
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export async function collectGeneratedDownload(tabId: number, token: string, title: string): Promise<CapturedDownload> {
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readGeneratedDownload, args: [token, title] });
  const result = results[0]?.result;
  if (result && 'error' in result) throw new Error(result.error);
  if (!result || typeof result.base64 !== 'string' || typeof result.title !== 'string'
      || typeof result.mime_type !== 'string' || typeof result.size_bytes !== 'number') {
    throw new Error('The page did not return generated file bytes.');
  }
  return result;
}

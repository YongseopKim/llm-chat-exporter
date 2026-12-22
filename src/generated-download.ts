import { readChatGPTArchive } from './chatgpt-archive';

export interface CapturedDownload {
  title: string;
  base64: string;
  mime_type: string;
  size_bytes: number;
}

/** Serialized into MAIN. Use the page's own download handler, without guessing its API. */
export async function readGeneratedDownload(token: string, title: string, frameReply?: MessagePort): Promise<CapturedDownload | { error: string }> {
  try {
    const origin = document.location.origin;
    const geminiFrameOrigin = /^https:\/\/[a-z0-9-]+\.scf\.usercontent\.goog$/;
    const allowedOrigin = frameReply ? geminiFrameOrigin.test(origin)
      : ['https://chatgpt.com', 'https://claude.ai', 'https://grok.com', 'https://gemini.google.com'].includes(origin);
    if (!/^llm-export-download-[a-z0-9-]+$/i.test(token) || !title.trim()
        || !allowedOrigin) {
      throw new Error('Invalid generated download request.');
    }
    const controls = document.querySelectorAll<HTMLElement>(`[data-llm-export-download="${token}"]`);
    const control = controls[0];
    if (!frameReply && (controls.length !== 1 || !control.isConnected || control.closest('[hidden], [inert], [aria-hidden="true"]'))) {
      throw new Error('The generated file download control is unavailable.');
    }
    const label = (control?.getAttribute('aria-label') || control?.textContent || '').trim();
    const zipLink = origin === 'https://chatgpt.com' && control?.matches('[data-d-component="pressable"][role="link"]');
    const isGeminiPdf = !!frameReply || origin === 'https://gemini.google.com';
    let preview: Element | null = null;
    const isFileDownload = () => {
      if (isGeminiPdf) {
        if (!control.matches('gem-menu-item[role="menuitem"][value="download_pdf"]:not([aria-disabled="true"])')) return false;
        const triggers = document.querySelectorAll('model-response generated-file generated-pdf-preview button[aria-expanded="true"][aria-controls]');
        const trigger = Array.from(triggers).find(trigger =>
          document.getElementById(trigger.getAttribute('aria-controls') || '')?.contains(control));
        preview = trigger?.closest('generated-pdf-preview') ?? null;
        return !!preview;
      }
      if (origin === 'https://grok.com') {
        return control.matches('button:not(:disabled)')
          && !!control.closest('[data-testid="assistant-message"] [data-attachment][data-variant="file"]')
          && [`${title} 다운로드`, `Download ${title}`, `${title} Download`].includes(label);
      }
      if (origin === 'https://chatgpt.com' && label === '다운로드') {
        const panel = control.closest('[role="tabpanel"][data-app-shell-tab-panel-controller="right"]');
        return control.matches('header button:not(:disabled)') && panel?.getAttribute('aria-label') === title
          && !!panel.getAttribute('data-tab-id')?.startsWith('chatgpt-file:');
      }
      if (zipLink) {
        return /^Open\s+.+\(\.zip\)$/i.test(label) && !!control.closest('[data-content-search-unit-key$=":assistant"]');
      }
      return /^(?:파일\s*다운로드|Download(?:\s+.*)?)$/i.test(label);
    };
    if (!frameReply && !isFileDownload()) throw new Error('The selected control is not a file download.');
    const root = document.documentElement;
    if (root.hasAttribute('data-llm-export-reading-download')) throw new Error('Another generated file is being read.');
    root.setAttribute('data-llm-export-reading-download', token);
    const anchorPrototype = HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    const originalDispatch = anchorPrototype.dispatchEvent;
    const dispatchDescriptor = Object.getOwnPropertyDescriptor(anchorPrototype, 'dispatchEvent');
    const originalOpen = window.open;
    const originalCreate = URL.createObjectURL;
    const previousFocus = document.activeElement as HTMLElement | null;
    const blobs = new Map<string, Blob>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let clickFallback: ReturnType<typeof setTimeout> | undefined;
    let linkSeen = false;
    type Selection = { url: string; title: string; blob?: Blob } | { captured: CapturedDownload };
    let resolve!: (value: Selection) => void;
    let reject!: (error: Error) => void;
    const selected = new Promise<Selection>((yes, no) => { resolve = yes; reject = no; });
    const maxBytes = 25 * 1024 * 1024;
    const isPdf = (file: CapturedDownload | null | undefined): file is CapturedDownload =>
      file?.mime_type === 'application/pdf' && typeof file.title === 'string' && /\.pdf$/i.test(file.title)
      && Number.isInteger(file.size_bytes) && file.size_bytes >= 5 && file.size_bytes <= maxBytes
      && typeof file.base64 === 'string' && file.base64.length === 4 * Math.ceil(file.size_bytes / 3)
      && file.base64.startsWith('JVBERi0');

    // The PDF viewer can handle the menu command and create the download in
    // its own realm. Arm only the frame belonging to this menu's preview.
    const armPreview = async (host: Element): Promise<{ port: MessagePort; embedded?: CapturedDownload } | undefined> => {
      const started = Date.now();
      let reloaded = false;
      while (Date.now() - started < 5000 && host.isConnected) {
        const frame = host.querySelector<HTMLIFrameElement>('web-preview iframe');
        if (!frame?.contentWindow) return undefined;
        const src = frame.getAttribute('src');
        const target = new URL(frame.src);
        if (!src || !geminiFrameOrigin.test(target.origin)) return undefined;
        const channel = new MessageChannel();
        const ready = await new Promise<{ embedded?: CapturedDownload } | null>(done => {
          const limit = setTimeout(() => done(null), 120);
          channel.port1.onmessage = event => {
            if (event.data?.ready !== true) return;
            clearTimeout(limit);
            done(isPdf(event.data.embedded) ? { embedded: event.data.embedded } : {});
          };
          frame.contentWindow!.postMessage({ type: 'LLM_EXPORT_GEMINI_PDF_V2', token, title }, target.origin, [channel.port2]);
        });
        if (ready) return { ...ready, port: channel.port1 };
        channel.port1.postMessage('cancel');
        channel.port1.close();
        if (!reloaded && Date.now() - started > 800) {
          reloaded = true;
          frame.setAttribute('src', src);
        }
      }
    };
    const accept = (href: string, filename?: string): boolean => {
      let url: URL;
      try { url = new URL(href, document.baseURI); } catch { return false; }
      const dataPdf = isGeminiPdf && /^data:application\/pdf[;,]/i.test(url.href);
      if ((!dataPdf && !['https:', 'blob:'].includes(url.protocol)) || url.username || url.password
          || (url.protocol === 'blob:' && url.origin !== document.location.origin)) return false;
      if (!filename && url.origin === document.location.origin
          && url.pathname === document.location.pathname && url.search === document.location.search) return false;
      linkSeen = true;
      resolve({ url: url.href, title: filename?.trim() || title, blob: blobs.get(url.href) });
      return true;
    };
    const interceptClick = function(this: HTMLAnchorElement): void {
      if (!accept(this.href, this.download)) originalClick.call(this);
    };
    const interceptDispatch = function(this: HTMLAnchorElement, event: Event): boolean {
      // A download helper can dispatch a synthetic click on a detached link.
      // Such an event never reaches the document's listener or .click().
      if (event.type === 'click' && !event.isTrusted && this.hasAttribute('download') && accept(this.href, this.download)) {
        event.preventDefault();
        return false;
      }
      return originalDispatch.call(this, event);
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
    let download: Selection;
    let armed: MessagePort | undefined;
    try {
      if (preview) {
        const viewer = await armPreview(preview);
        armed = viewer?.port;
        if (viewer?.embedded) return viewer.embedded;
      }
      anchorPrototype.click = interceptClick;
      anchorPrototype.dispatchEvent = interceptDispatch;
      window.open = interceptOpen;
      URL.createObjectURL = interceptCreate;
      document.addEventListener('click', interceptEvent, true);
      timer = setTimeout(() => reject(new Error('The page did not expose a generated file download.')), 10000);
      if (frameReply) {
        frameReply.onmessage = event => {
          if (event.data === 'cancel') reject(new Error('The PDF capture was closed.'));
        };
        frameReply.postMessage({ ready: true });
      } else {
        if (armed) armed.onmessage = event => {
          const file = event.data as CapturedDownload | null;
          if (isPdf(file)) resolve({ captured: file });
        };
        if (zipLink) {
          control.focus({ preventScroll: true });
          const keys = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true };
          const activate = new KeyboardEvent('keydown', keys);
          control.dispatchEvent(activate);
          control.dispatchEvent(new KeyboardEvent('keyup', keys));
          if (!activate.defaultPrevented && !linkSeen) {
            clickFallback = setTimeout(() => { if (!linkSeen) control.click(); }, 750);
          }
        } else control.click();
      }
      download = await selected;
    } finally {
      if (timer) clearTimeout(timer);
      if (clickFallback) clearTimeout(clickFallback);
      if (armed) {
        armed.postMessage('cancel');
        armed.close();
      }
      if (anchorPrototype.click === interceptClick) anchorPrototype.click = originalClick;
      if (anchorPrototype.dispatchEvent === interceptDispatch) {
        if (dispatchDescriptor) Object.defineProperty(anchorPrototype, 'dispatchEvent', dispatchDescriptor);
        else Reflect.deleteProperty(anchorPrototype, 'dispatchEvent');
      }
      if (window.open === interceptOpen) window.open = originalOpen;
      if (URL.createObjectURL === interceptCreate) URL.createObjectURL = originalCreate;
      document.removeEventListener('click', interceptEvent, true);
      if (root.getAttribute('data-llm-export-reading-download') === token) root.removeAttribute('data-llm-export-reading-download');
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    }
    if ('captured' in download) return download.captured;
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

export async function collectGeneratedDownload(tabId: number, token: string, title: string, origin?: string): Promise<CapturedDownload> {
  let archiveError: string | undefined;
  if (origin === 'https://chatgpt.com' && /\.zip$/i.test(title)) {
    try {
      const [archive] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readChatGPTArchive, args: [token] });
      const original = archive?.result;
      if (original) {
        if (!('error' in original)) return original;
        archiveError = original.error;
      }
    } catch { archiveError = 'ChatGPT ZIP file reference could not be read.'; }
  }
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readGeneratedDownload, args: [token, title] });
  const result = results[0]?.result;
  if (result && 'error' in result) throw new Error(archiveError || result.error);
  if (!result || typeof result.base64 !== 'string' || typeof result.title !== 'string'
      || typeof result.mime_type !== 'string' || typeof result.size_bytes !== 'number') {
    throw new Error('The page did not return generated file bytes.');
  }
  return result;
}

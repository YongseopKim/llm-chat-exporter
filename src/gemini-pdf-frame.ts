import { readGeneratedDownload, type CapturedDownload } from './generated-download';

/** Gemini's PDF.js viewer receives the actual PDF as a data URL in its HTML. */
function embeddedPdf(title: string): CapturedDownload | undefined {
  const candidates = new Set<string>();
  for (const script of document.querySelectorAll('script:not([src])')) {
    const pdf = /\bconst\s+PDF_URL\s*=\s*(['"])data:application\/pdf;base64,(JVBERi0[A-Za-z0-9+/]*={0,2})\1/.exec(script.textContent || '');
    if (pdf) candidates.add(pdf[2]);
  }
  if (candidates.size !== 1) return undefined;
  const [base64] = candidates;
  const maxBytes = 25 * 1024 * 1024;
  if (base64.length > Math.ceil(maxBytes / 3) * 4) return undefined;
  try {
    const bytes = atob(base64);
    if (bytes.length > maxBytes || !bytes.startsWith('%PDF-') || !/%%EOF\s*$/.test(bytes.slice(-512))) return undefined;
    return { title, base64, mime_type: 'application/pdf', size_bytes: bytes.length };
  } catch { return undefined; }
}

// The preview's document creates its own download after the conversation
// selects the PDF menu item. The shim itself will navigate to that document.
window.addEventListener('message', event => {
  if (event.origin !== 'https://gemini.google.com' || event.source !== window.parent || window.parent === window
      || location.protocol !== 'blob:' || document.readyState === 'loading' || event.data?.type !== 'LLM_EXPORT_GEMINI_PDF_V2') return;
  const port = event.ports[0];
  const { token, title } = event.data;
  if (!port || typeof token !== 'string' || !/^llm-export-download-[a-z0-9-]+$/i.test(token)
      || typeof title !== 'string' || !/\.pdf$/i.test(title)) return;
  const embedded = embeddedPdf(title);
  if (embedded) {
    port.postMessage({ ready: true, embedded });
    port.close();
    return;
  }
  void readGeneratedDownload(token, title, port).then(result => port.postMessage(result)).finally(() => port.close());
});

import { readGeneratedDownload } from './generated-download';

// The preview's document creates its own download after the conversation
// selects the PDF menu item. The shim itself will navigate to that document.
window.addEventListener('message', event => {
  if (event.origin !== 'https://gemini.google.com' || event.source !== window.parent || window.parent === window
      || location.protocol !== 'blob:' || event.data?.type !== 'LLM_EXPORT_GEMINI_PDF') return;
  const port = event.ports[0];
  const { token, title } = event.data;
  if (!port || typeof token !== 'string' || typeof title !== 'string') return;
  void readGeneratedDownload(token, title, port).then(result => port.postMessage(result)).finally(() => port.close());
});

/** Downloads are acknowledged only after Chrome reports a complete file. */
const pending = new Map<string, { data: string; id: number }>();
export async function saveExportPart(filename: string, data: string, encoding?: 'base64'): Promise<void> {
  if (!/^(chatgpt|claude|gemini|grok|perplexity|surf)_export_[a-f0-9-]{36}\/(manifest\.json|README\.txt|restore\.py|messages-\d{6,}-\d{4,}\.jsonl|attachment-\d{6,}-[^/\\:*?"<>|\x00-\x1f]+)$/.test(filename)) {
    throw new Error('Invalid export part filename.');
  }
  if (encoding !== undefined && encoding !== 'base64') throw new Error('Invalid file encoding.');
  const attachment = filename.split('/')[1].startsWith('attachment-');
  if (encoding && !attachment) throw new Error('Only attachments can use binary encoding.');
  const size = encoding === 'base64' ? atob(data).length : new TextEncoder().encode(data).length;
  if (!attachment && size > 1024 * 1024) throw new Error('Conversation file exceeds the 1 MiB limit.');
  const previous = pending.get(filename);
  const id = previous?.data === data ? previous.id : await chrome.downloads.download({
    url: encoding === 'base64' ? 'data:application/octet-stream;base64,' + data
      : 'data:application/octet-stream;charset=utf-8,' + encodeURIComponent(data),
    filename, conflictAction: 'overwrite', saveAs: false,
  });
  pending.set(filename, { data, id });
  const deadline = Date.now() + 120_000;
  for (;;) {
    const [item] = await chrome.downloads.search({ id });
    if (!item || item.state === 'interrupted' || item.exists === false) {
      pending.delete(filename);
      throw new Error(`Could not save ${filename}: ${item?.error || 'download missing or interrupted'}`);
    }
    if (item.state === 'complete') {
      if (item.fileSize !== size || !item.filename.replace(/\\/g, '/').endsWith('/' + filename)) {
        pending.delete(filename);
        throw new Error(`Downloaded file did not match ${filename}: expected ${size} bytes, received ${item.fileSize} bytes at ${item.filename}`);
      }
      // The content script retains only a failed file. Do not retain all
      // successfully downloaded payloads in the service worker as well.
      pending.delete(filename);
      return;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out saving ${filename}. Retry the export shortcut in the same tab.`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

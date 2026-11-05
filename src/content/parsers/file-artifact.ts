import type { ArtifactData } from './interface';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Preserve a downloaded file without interpreting or executing its contents. */
export async function fileArtifactFromResponse(
  response: Response,
  title: string,
  options: { expectedSize?: number; maxBytes?: number } = {},
): Promise<ArtifactData> {
  if (!response.ok) throw new Error(`downloading the file failed (HTTP ${response.status}).`);
  const maxBytes = options.maxBytes ?? MAX_FILE_BYTES;
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  const isHtml = /\.html?$/i.test(title);
  if (mime === 'text/html' && !isHtml) {
    await response.body?.cancel();
    throw new Error('received an HTML page instead of the requested file.');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error('file exceeds the download size limit.');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  // expectedSize counts original file bytes, never a compressed HTTP length.
  if (options.expectedSize !== undefined && size !== options.expectedSize) {
    throw new Error(`received ${size} of ${options.expectedSize} bytes.`);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const base = { title, version: 'file', mime_type: mime, size_bytes: size };
  const isText = /^text\//.test(mime) || /^application\/(?:json|xml|[a-z0-9.-]+\+(?:json|xml)|javascript|x-javascript|yaml|x-yaml)$/.test(mime)
    || /\.(?:txt|md|markdown|csv|tsv|py|js|jsx|ts|tsx|json|jsonl|ipynb|yaml|yml|toml|html?|css|sh|sql|xml|svg|r)$/i.test(title);
  if (isText) {
    try {
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return { ...base, content };
    } catch { /* Preserve undecodable text as original bytes below. */ }
  }
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return { ...base, encoding: 'base64', content: btoa(binary) };
}

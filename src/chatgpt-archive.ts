import type { CapturedDownload } from './generated-download';

/** Serialized into MAIN by chrome.scripting. Keep authentication in the conversation's page. */
export async function readChatGPTArchive(token: string): Promise<CapturedDownload | { error: string } | null> {
  const origin = 'https://chatgpt.com';
  if (document.location.origin !== origin || !/^llm-export-download-[a-z0-9-]+$/i.test(token)) return null;
  const zipLink = '[data-d-component="pressable"][role="link"][aria-label]';
  const controls = document.querySelectorAll<HTMLElement>(`[data-llm-export-download="${token}"]`);
  const control = controls[0];
  if (controls.length !== 1 || !control.matches(zipLink)
      || control.closest('[hidden], [inert], [aria-hidden="true"]')) return null;
  const label = /^Open\s+(.+?)\s*\(\.zip\)$/i.exec(control.getAttribute('aria-label') || '')?.[1];
  const reply = control.closest('[data-dil-message-id]');
  const messageId = reply?.getAttribute('data-dil-message-id');
  const conversationId = /\/c\/([a-zA-Z0-9-]+)(?:\/|$)/.exec(document.location.pathname)?.[1];
  if (!label || !reply || !messageId || !/^[a-zA-Z0-9-]+$/.test(messageId) || !conversationId
      || !reply.closest('[data-content-search-unit-key$=":assistant"]')) return null;

  const normalizeLabel = (value: string) => value.replace(/^Open\s+/i, '').replace(/\s*\(\.zip\)$/i, '').trim();
  const references = (root: unknown) => {
    const paths = new Set<string>();
    const named = new Set<string>();
    const remember = (raw: string, matchesLabel = false) => {
      try {
        const path = decodeURIComponent(raw.replace(/^sandbox:/i, ''));
        if (!/^\/mnt\/data\/[^\u0000-\u001f\\]+\.zip$/i.test(path)
            || path.split('/').slice(3).some(segment => !segment || segment === '.' || segment === '..')) return;
        paths.add(path);
        if (matchesLabel) named.add(path);
      } catch { /* Ignore malformed encoded paths. */ }
    };
    const stack = [root];
    const seen = new Set<unknown>();
    const linkPattern = /sandbox:(\/mnt\/data\/[^<>"'`\r\n]{1,512}?\.zip)(?=$|[\s?#<>"'`)\]])/gi;
    for (let count = 0; stack.length && count < 4096; count++) {
      const item = stack.pop();
      if (typeof item === 'string') {
        const value = item.replace(/\\\//g, '/');
        if (/^\/mnt\/data\/[^\r\n]{1,512}\.zip$/i.test(value)) remember(value);
        for (const match of value.matchAll(linkPattern)) remember(match[1]);
        for (const match of value.matchAll(/\[([^\]\r\n]+)\]\((sandbox:\/mnt\/data\/[^\r\n]{1,512}?\.zip)\)/gi)) {
          if (normalizeLabel(match[1]) === label) remember(match[2], true);
        }
      } else if (item && typeof item === 'object' && !seen.has(item)) {
        seen.add(item);
        const fields = item as Record<string, unknown>;
        if ([fields.label, fields.title, fields['aria-label']].some(text => typeof text === 'string' && normalizeLabel(text) === label)) {
          for (const path of [fields.href, fields.url, fields.sandbox_path, fields.path]) {
            if (typeof path === 'string') remember(path, true);
          }
        }
        for (const value of Object.values(fields)) stack.push(value);
      }
    }
    return { paths, named };
  };
  const uniqueLink = Array.from(reply.querySelectorAll(zipLink)).filter(node => /\(\.zip\)$/i.test(node.getAttribute('aria-label') || '')).length === 1;
  const uniquePath = ({ paths, named }: ReturnType<typeof references>) => {
    if (named.size === 1) return [...named][0];
    if (uniqueLink && paths.size === 1) return [...paths][0];
    return undefined;
  };

  // The DIL renderer can retain the link declaration on a nearby React boundary.
  // As with source cards, read only the declaration and never invoke a callback.
  type Fiber = { memoizedProps?: { resetKey?: unknown }; stateNode?: unknown; return?: Fiber };
  const fiberKey = Object.keys(control).find(key => key.startsWith('__reactFiber'));
  let fiber = fiberKey ? (control as unknown as Record<string, unknown>)[fiberKey] as Fiber : undefined;
  let path: string | undefined;
  for (let depth = 0; fiber && fiber.stateNode !== reply && depth < 24; depth++, fiber = fiber.return) {
    if (fiber.memoizedProps?.resetKey) path = uniquePath(references(fiber.memoizedProps.resetKey));
    if (path) break;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const get = async (url: URL, accessToken?: string) => {
    const sameOrigin = url.origin === origin;
    const response = await fetch(url.href, { credentials: sameOrigin ? 'include' : 'omit', redirect: 'error',
      signal: controller.signal, ...(sameOrigin && accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
    });
    if (!response.ok) throw new Error(`ChatGPT ZIP download request failed (HTTP ${response.status}).`);
    return response;
  };
  try {
    const session = await (await get(new URL('/api/auth/session', origin))).json();
    if (typeof session.accessToken !== 'string' || !session.accessToken) throw new Error('ChatGPT ZIP download session is unavailable.');
    const accessToken: string = session.accessToken;
    const route = `/backend-api/conversation/${conversationId}`;
    if (!path) {
      const conversation = await (await get(new URL(route, origin), accessToken)).json();
      const message = conversation.mapping?.[messageId]?.message;
      path = uniquePath(references(message));
    }
    if (!path) throw new Error('ChatGPT did not expose a unique sandbox ZIP reference for this answer.');
    const resolver = new URL(`${route}/interpreter/download`, origin);
    resolver.search = new URLSearchParams({ download_intent: 'true', message_id: messageId, sandbox_path: path }).toString();
    const metadata = await (await get(resolver, accessToken)).json();
    if (typeof metadata.download_url !== 'string') throw new Error('ChatGPT did not return a signed ZIP download address.');
    const url = new URL(metadata.download_url, origin);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('ChatGPT returned an unsupported ZIP download address.');
    const response = await get(url, accessToken);
    const maxBytes = 25 * 1024 * 1024;
    const reader = response.body?.getReader();
    if (!reader) throw new Error('ChatGPT returned no ZIP bytes.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new Error('ChatGPT ZIP exceeds the download size limit.'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || !((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))) {
      throw new Error('ChatGPT did not return an original ZIP archive.');
    }
    let complete = false;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 5 && bytes[i + 3] === 6
          && i + 22 + (bytes[i + 20] | bytes[i + 21] << 8) === bytes.length) { complete = true; break; }
    }
    if (!complete) throw new Error('ChatGPT returned an incomplete ZIP archive.');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const supplied = typeof metadata.file_name === 'string' ? metadata.file_name.trim() : '';
    const title = /^[^/\\\x00-\x1f]+\.zip$/i.test(supplied) ? supplied : path.slice(path.lastIndexOf('/') + 1);
    return { title, base64: btoa(binary), mime_type: 'application/zip', size_bytes: size };
  } catch (error) {
    const message = error instanceof Error && /^ChatGPT\b/.test(error.message) ? error.message : 'ChatGPT ZIP download request could not be completed.';
    return { error: message };
  } finally { clearTimeout(timer); }
}

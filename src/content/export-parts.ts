import { buildJsonl } from './serializer';
import { inlineImages } from './converter';
import type { Conversation, ExportMetadata, ParsedMessage, ArtifactData } from './parsers/interface';
import { RESTORE_SCRIPT } from './restore-script';

/** UTF-8 bytes per conversation JSONL, including metadata and fragment envelopes. */
export const MAX_PART_BYTES = 1024 * 1024;
export interface FileOptions { encoding?: 'base64' }
export type SavePart = (path: string, data: string, options?: FileOptions) => Promise<void>;
interface Part { path: string; bytes: number; sha256: string; saved: boolean }
interface Unit { id: number; kind: 'messages' | 'artifact'; fragmented?: boolean; message_start?: number; message_count?: number; title?: string; version?: string; parts: Part[] }
interface Pending { path: string; data: string; options?: FileOptions; part?: Part }
const encoder = new TextEncoder();
const bytes = (data: string, options?: FileOptions) => options?.encoding === 'base64'
  ? Uint8Array.from(atob(data), c => c.charCodeAt(0)) : encoder.encode(data);
async function hash(data: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource)), b => b.toString(16).padStart(2, '0')).join('');
}

function attachmentPath(artifact: ArtifactData, index: number): string {
  // Original extension retained, duplicate titles disambiguated by position.
  const safe = artifact.title.replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '') || 'attachment';
  const extension = /\.[a-z0-9]{1,12}$/i.exec(safe)?.[0] || '';
  const stem = safe.slice(0, safe.length - extension.length);
  let name = '';
  for (const character of stem) {
    if (encoder.encode((name + character).normalize('NFD')).length > 140) break;
    name += character;
  }
  return `attachment-${String(index + 1).padStart(6, '0')}-${name}${extension}`;
}

function* fragments(text: string, limit: number, unit: number): Generator<string> {
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + Math.floor(limit / 2));
    let data: string;
    for (;;) {
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      if (end <= offset) throw new Error('Export part limit is too small.');
      data = JSON.stringify({ _fragment: true, format: 'llm-chat-export-parts-v1', unit, text: text.slice(offset, end) });
      if (encoder.encode(data).length <= limit) break;
      end = offset + Math.floor((end - offset) / 2);
    }
    yield data;
    offset = end;
  }
}

function* messageUnits(messages: ParsedMessage[]): Generator<{ start: number; messages: ParsedMessage[] }> {
  for (let i = 0; i < messages.length;) {
    const start = i;
    i += messages[i].role === 'user' && messages[i + 1]?.role === 'assistant' ? 2 : 1;
    yield { start, messages: messages.slice(start, i) };
  }
}

/** Downloads are sequential. A failed file remains pending until acknowledged. */
export class ExportSession {
  readonly id = crypto.randomUUID();
  readonly folder: string;
  readonly units: Unit[] = [];
  private iterator: AsyncGenerator<Pending>;
  private pending?: Pending;
  private complete = false;
  private preparationFailed = false;
  private warnings: string[];
  private readonly attachments: { title: string; path: string; version: string }[];

  constructor(
    readonly conversation: Conversation,
    readonly metadata: ExportMetadata,
    private readonly save: SavePart,
    readonly limit = MAX_PART_BYTES,
  ) {
    this.folder = `${metadata.platform}_export_${this.id}`;
    this.warnings = [...conversation.warnings];
    this.attachments = (conversation.artifacts ?? []).map((artifact, index) => ({ title: artifact.title, path: attachmentPath(artifact, index), version: artifact.version }));
    this.iterator = this.files();
  }

  private async part(path: string, data: string, options?: FileOptions): Promise<Pending> {
    const raw = bytes(data, options);
    return { path, data, options, part: { path, bytes: raw.length, sha256: await hash(raw), saved: false } };
  }

  private async *files(): AsyncGenerator<Pending> {
    yield { path: 'restore.py', data: RESTORE_SCRIPT };
    yield { path: 'README.txt', data: 'Conversation export\n\nOpen messages-*.jsonl for individual conversation units. Attachments are original files beside them, with unique filename prefixes. manifest.json lists their original names and saved paths.\n\nOptional: python3 restore.py\nThis verifies files and joins the conversation into conversation.txt and conversation.jsonl in this folder. It never embeds attachment bytes in JSONL. Keep the folder together.\n\nIf export stops, retry the shortcut in the same tab. Reloading the tab loses the in-memory resume state; downloaded files remain on disk. A complete manifest means saving finished; inspect its warnings for unavailable content.\n' };
    for (const group of messageUnits(this.conversation.messages)) {
      const id = this.units.length + 1;
      const metadata = { ...this.metadata, attachments: this.attachments };
      const data = await buildJsonl(group.messages, metadata);
      const warnings: string[] = JSON.parse(data.split('\n')[0]).warnings ?? [];
      this.warnings = [...new Set([...this.warnings, ...warnings])];
      const fragmented = encoder.encode(data).length > this.limit;
      const unit: Unit = { id, kind: 'messages', message_start: group.start + 1, message_count: group.messages.length, fragmented, parts: [] };
      this.units.push(unit);
      for (const content of fragmented ? fragments(data, this.limit, id) : [data]) {
        const path = `messages-${String(id).padStart(6, '0')}-${String(unit.parts.length + 1).padStart(4, '0')}.jsonl`;
        const pending = await this.part(path, content);
        unit.parts.push(pending.part!);
        yield pending;
      }
    }
    for (const [index, artifact] of (this.conversation.artifacts ?? []).entries()) {
      const content = artifact.version !== 'file' && !artifact.encoding && /\.html$/i.test(artifact.title)
        ? await inlineImages(artifact.content, { cache: new Map(), warnings: this.warnings }) : artifact.content;
      const pending = await this.part(this.attachments[index].path, content, { encoding: artifact.encoding });
      if (artifact.size_bytes !== undefined && pending.part!.bytes !== artifact.size_bytes) throw new Error(`Attachment size mismatch: ${artifact.title}`);
      this.units.push({ id: this.units.length + 1, kind: 'artifact', title: artifact.title, version: artifact.version, parts: [pending.part!] });
      yield pending;
    }
  }

  private checkpoint(status: 'incomplete' | 'complete', error?: string): Promise<void> {
    return this.save('manifest.json', JSON.stringify({
      format: 'llm-chat-export-parts-v1', id: this.id, metadata: this.metadata,
      status, message_count: this.conversation.messages.length, artifact_count: this.conversation.artifacts?.length ?? 0,
      max_message_part_bytes: this.limit, attachments: this.attachments, units: this.units, warnings: this.warnings, ...(error ? { error } : {}),
    }, null, 2));
  }

  async run(): Promise<void> {
    if (this.complete) return;
    if (this.preparationFailed) throw new Error('Preparing an export file failed. Saved files remain available; reload this tab to start a new export.');
    try {
      await this.checkpoint('incomplete');
      for (;;) {
        if (!this.pending) {
          let next: IteratorResult<Pending>;
          try { next = await this.iterator.next(); }
          catch (error) { this.preparationFailed = true; throw error; }
          if (next.done) break;
          this.pending = next.value;
        }
        await this.save(this.pending.path, this.pending.data, this.pending.options);
        if (this.pending.part) this.pending.part.saved = true;
        this.pending = undefined;
        await this.checkpoint('incomplete');
      }
      await this.checkpoint('complete');
      this.complete = true;
    } catch (error) {
      await this.checkpoint('incomplete', error instanceof Error ? error.message : String(error)).catch(() => {});
      throw error;
    }
  }

  getWarnings(): string[] { return [...this.warnings]; }
}

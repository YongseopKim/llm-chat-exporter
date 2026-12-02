/**
 * Grok Parser
 *
 * Implements ChatParser interface for grok.com platform.
 * Extends BaseParser with configuration-driven selectors.
 *
 * Role Strategy: sibling-button
 * - USER: parent has button[aria-label="Edit"] or button[aria-label="편집"]
 * - ASSISTANT: parent has button[aria-label="Regenerate"] or button[aria-label="다시 생성"]
 *
 * Mermaid Handling:
 * - Grok renders Mermaid natively to SVG, losing original source
 * - "원본 보기" button reveals the original Mermaid code
 * - This parser auto-clicks that button to extract source code
 *
 * @see config/selectors.json for current selectors
 */

import { BaseParser } from './base-parser';
import type { ScrollOptions } from '../scroller';
import type { ArtifactData, Conversation } from './interface';
import { mergeTurnOrder } from './message-order';
import { GROK_SOURCES_TRIGGER, readGrokSources } from './grok-sources';
import { readGrokFile } from './grok-files';
import { readGeneratedFile } from './generated-files';
import { keepsLineBreaks, markLineBreaks } from './line-breaks';
import { inlineImages } from '../converter';

/**
 * Name of the file a card in an answer stands for, or null for other buttons
 *
 * Measured on 2026-10-03: `<div role="button" aria-label="<name> 열기">` holding
 * an icon, `<span><name></span><span>문서 · 19.89 KB</span>`, and a
 * `<button aria-label="<name> 다운로드">`. The name is matched in both labels
 * rather than the words around it, which follow the UI language.
 */
function fileCardName(card: Element): string | null {
  const name = card.querySelector('span')?.textContent?.trim();
  if (!name || !(card.getAttribute('aria-label') || '').includes(name)) {
    return null;
  }
  const download = Array.from(card.querySelectorAll('button[aria-label]')).some((button) =>
    button.getAttribute('aria-label')!.includes(name)
  );
  return download ? name : null;
}

/** The current card pairs two real buttons, inside a wrapper with no button role. */
const NATIVE_FILE_CARD = '[data-attachment][data-variant="file"]';

function nativeFileCard(card: Element): { title: string; control?: HTMLButtonElement } | null {
  const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>('button[aria-label]'));
  const labels = buttons.map(button => button.getAttribute('aria-label')!.trim());
  const opening = labels.map(label => /^(?:Open (.+)|(.+) (?:열기|Open))$/i.exec(label)).find(Boolean);
  const title = (opening?.[1] || opening?.[2] || card.querySelector('span')?.textContent)?.trim();
  if (!title) return null;
  const matches = buttons.filter((_button, index) => [
    `${title} 다운로드`, `Download ${title}`, `${title} Download`,
  ].includes(labels[index]));
  return { title, control: matches.length === 1 ? matches[0] : undefined };
}

interface GrokAnswerFile {
  title: string;
  artifact?: ArtifactData;
  error?: string;
}

/**
 * Turn a prompt line Grok shows as "## Title" text back into the heading typed
 *
 * Grok renders a prompt's lists, tables and links, but leaves "## Title" as
 * plain text, which converted to "\## Title". The typed text is the record.
 */
function restoreTypedHeadings(prompt: HTMLElement): void {
  prompt.querySelectorAll('p').forEach((paragraph) => {
    const first = paragraph.firstChild;
    const marker = first?.nodeType === 3 ? first.textContent?.match(/^(#{1,6}) +/) : null;
    if (!first || !marker) {
      return;
    }
    first.textContent = first.textContent!.slice(marker[0].length);
    const heading = paragraph.ownerDocument.createElement(`h${marker[1].length}`);
    if (paragraph.hasAttribute('data-export-line-breaks')) {
      heading.setAttribute('data-export-line-breaks', '');
    }
    heading.append(...Array.from(paragraph.childNodes));
    paragraph.replaceWith(heading);
  });
}

/**
 * Page UI inside a message of the 2026-11 page: the turn's "당신"/"Grok"
 * heading, the thinking fold, and the prompt's edit and copy toolbar
 */
const TURN_UI = 'h2[id^="turn-heading-"], [data-testid="conversation-trace-slot"], [data-testid="user-message-actions"]';

/**
 * Mark a prompt the 2026-11 page shows as typed
 *
 * Measured on 2026-11-30: a prompt is one text-only child whose style keeps
 * line breaks (white-space: pre-wrap); nothing in it is rendered. Its text is
 * what the page shows, so the converter keeps it as written
 * (data-export-verbatim) rather than escaping its Markdown characters. A
 * prompt rendered into elements is left to the usual conversion.
 */
function markTypedPrompt(live: HTMLElement, copy: HTMLElement): void {
  Array.from(live.children).forEach((child, index) => {
    if (!child.children.length && child.textContent?.trim() && keepsLineBreaks(child)) {
      copy.children[index]?.setAttribute('data-export-verbatim', '');
    }
  });
}

/**
 * Grok platform parser
 *
 * Configuration-driven parser using BaseParser infrastructure.
 * Overrides role extraction to use sibling-button strategy.
 */
export class GrokParser extends BaseParser {
  private readonly collected = new Map<string, HTMLElement>();
  private readonly sources = new Map<string, string>();
  /** Names of the files each message's cards stand for */
  private readonly files = new Map<string, GrokAnswerFile[]>();
  private readonly imageCache = new Map<string, Promise<string | null>>();
  /** Bot page cards of each message, in page order, and their captured HTML */
  private readonly pageCards = new Map<string, string[]>();
  private readonly pages = new Map<string, ArtifactData>();
  private readonly pageFailures = new Map<string, { attempts: number; error: string }>();
  private order: string[] = [];
  constructor() {
    super('grok');
  }

  /**
   * Grok role extraction: check parent for aria-label buttons
   * Supports both English and Korean (한국어) localized labels:
   * - USER: button[aria-label="Edit"] or button[aria-label="편집"]
   * - ASSISTANT: button[aria-label="Regenerate"] or button[aria-label="다시 생성"]
   */
  protected override extractRole(node: HTMLElement): 'user' | 'assistant' {
    const testId = node.getAttribute('data-testid');
    if (testId === 'user-message') return 'user';
    if (testId === 'assistant-message' || node.getAttribute('data-bot-message-text') === 'true') return 'assistant';
    const parent = node.parentElement;
    if (!parent) return 'user';

    // Check for Regenerate button (assistant indicator) — English or Korean
    if (
      parent.querySelector('button[aria-label="Regenerate"]') ||
      parent.querySelector('button[aria-label="다시 생성"]')
    ) {
      return 'assistant';
    }

    // Check for Edit button (user indicator) — English or Korean
    if (
      parent.querySelector('button[aria-label="Edit"]') ||
      parent.querySelector('button[aria-label="편집"]')
    ) {
      return 'user';
    }

    // Default to user if no markers found
    return 'user';
  }

  /**
   * Generation detection disabled (user request)
   * Always returns false as user will only export after generation completes.
   */
  override isGenerating(): boolean {
    return false;
  }

  /**
   * Load all messages and convert Mermaid SVGs to code blocks
   *
   * Overrides base to handle Mermaid conversion before parsing.
   * This ensures DOM changes from button clicks have time to complete.
   */
  override async loadAllMessages(options: ScrollOptions = {}): Promise<void> {
    this.collected.clear();
    this.sources.clear();
    this.files.clear();
    this.imageCache.clear();
    this.pageCards.clear();
    this.pages.clear();
    this.pageFailures.clear();
    this.order = [];
    const exportUrl = document.location.href;
    await super.loadAllMessages({
      ...options,
      startFromBottom: true,
      recoverContainer: true,
      onStep: async () => {
        if (document.location.href !== exportUrl) throw new Error('Grok: the conversation changed during export.');
        await this.convertAllMermaidToCodeBlocks();
        await this.snapshotMountedMessages();
        await options.onStep?.();
        if (document.location.href !== exportUrl) throw new Error('Grok: the conversation changed during export.');
      },
    });
  }

  /**
   * Read the conversation, then the files its answers wrote to the project
   *
   * A file that cannot be read keeps its `[Artifact: name]` marker and adds a
   * warning: the messages are complete without it.
   */
  override async readConversation(): Promise<Conversation> {
    const conversation = await super.readConversation();
    const artifacts: ArtifactData[] = [];
    const project = document.location.pathname.startsWith('/project/');
    const seenProjectFiles = new Set<string>();
    for (const file of this.order.flatMap(key => this.files.get(key) ?? [])) {
      if (file.artifact) {
        artifacts.push(file.artifact);
        continue;
      }
      if (project) {
        if (seenProjectFiles.has(file.title)) continue;
        seenProjectFiles.add(file.title);
        try {
          artifacts.push(await readGrokFile(file.title));
          continue;
        } catch (error) {
          file.error = (error as Error).message;
        }
      }
      conversation.warnings.push(`Grok: could not read the file "${file.title}": ${file.error ?? 'no download control is exposed.'}`);
    }
    for (const key of this.order) {
      for (const id of this.pageCards.get(key) ?? []) {
        const page = this.pages.get(id);
        if (page) artifacts.push(page);
        else conversation.warnings.push(`Grok: could not read the bot page of ${id}: ${this.pageFailures.get(id)?.error ?? 'its card was never mounted.'}`);
      }
    }
    return { ...conversation, artifacts };
  }

  override getMessageNodes(): HTMLElement[] {
    return this.collected.size ? this.order.map(key => this.collected.get(key)!) : super.getMessageNodes();
  }

  private async snapshotMountedMessages(): Promise<void> {
    const keys: string[] = [];
    for (const node of super.getMessageNodes()) {
      // Normal chats use response UUIDs; bots use entry IDs or plane rows.
      // The 2026-11 page nests a prompt two levels below its response.
      // Never deduplicate by text: repeated messages are real turns.
      const key = node.closest('[data-bot-entry-id]')?.getAttribute('data-bot-entry-id')
        || node.parentElement?.id || node.closest('[id^="response-"]')?.id
        || node.closest('[data-plane-row]')?.getAttribute('data-plane-row');
      if (!key) continue;
      keys.push(key);
      if (!this.sources.has(key)) {
        try {
          const sources = await readGrokSources(node);
          if (sources.listed !== null && sources.collected !== sources.listed) {
            this.loadingWarnings.push(`Grok: Collected ${sources.collected} of the ${sources.listed} sources listed for ${key}.`);
          }
          this.sources.set(key, sources.html);
        } catch (error) {
          this.loadingWarnings.push(`Grok: Could not collect the source list for ${key}: ${(error as Error).message}`);
          this.sources.set(key, '');
        }
      }
      // Keep the parent too: legacy Grok roles are marked by sibling buttons.
      const parent = node.parentElement!.cloneNode(true) as HTMLElement;
      // Preserve the exact body within its cloned parent, including bot bodies
      // whose configured selector is scoped to the live transcript scroller.
      const snapshot = parent.children[Array.from(node.parentElement!.children).indexOf(node)] as HTMLElement;
      markLineBreaks(node, snapshot);
      if (this.extractRole(node) === 'user') markTypedPrompt(node, snapshot);
      snapshot.querySelectorAll(`.thinking-container, ${GROK_SOURCES_TRIGGER}, ${TURN_UI}`).forEach(ui => ui.remove());
      if (this.extractRole(node) === 'assistant') {
        await this.replaceFileCards(key, node, snapshot);
      }
      await this.capturePageCards(key, node, snapshot);
      if (this.extractRole(node) === 'user') restoreTypedHeadings(snapshot);
      snapshot.insertAdjacentHTML('beforeend', this.sources.get(key)!);
      if (snapshot.querySelector('img[src^="https://assets.grok.com/"]')) {
        snapshot.innerHTML = await inlineImages(snapshot.innerHTML, { cache: this.imageCache, warnings: this.loadingWarnings });
      }
      this.collected.set(key, snapshot);
    }
    this.order = mergeTurnOrder(this.order, keys);
  }

  /**
   * Replace each file card with an `[Artifact: name]` marker
   *
   * The card's icon is a same-origin image that was inlined as 26 KB of
   * base64, and its size and download labels read as part of the answer. The
   * file itself is exported as an `_artifact` line (see readConversation).
   *
   * The native control is read while this turn is still mounted.
   */
  private async replaceFileCards(key: string, live: HTMLElement, snapshot: HTMLElement): Promise<void> {
    const old = this.files.get(key) ?? [];
    const native = Array.from(live.querySelectorAll(NATIVE_FILE_CARD));
    const cards = Array.from(snapshot.querySelectorAll(NATIVE_FILE_CARD));
    const files: GrokAnswerFile[] = [];
    const project = document.location.pathname.startsWith('/project/');
    const replace = (card: Element, title: string) => {
      const marker = snapshot.ownerDocument.createElement('span');
      marker.setAttribute('data-export-placeholder', '');
      marker.textContent = `[Artifact: ${title}]`;
      card.replaceWith(marker);
    };
    for (const [index, card] of cards.entries()) {
      const file = nativeFileCard(card);
      if (!file) continue;
      const previous = old[files.length];
      const captured = previous?.title === file.title ? previous : { title: file.title };
      // A virtualized row can lose its control before a later scroll stop.
      // Reuse an attempted download when a later scroll stop revisits this card.
      const control = native[index] && nativeFileCard(native[index])?.control;
      if (!project && !captured.artifact && !captured.error && control) {
        try {
          captured.artifact = await readGeneratedFile({ title: file.title, control }, 'Grok');
        } catch (error) {
          captured.error = (error as Error).message;
        }
      }
      replace(card, captured.artifact?.title ?? file.title);
      files.push(captured);
    }
    snapshot.querySelectorAll('[role="button"][aria-label]').forEach(card => {
      const title = fileCardName(card);
      if (!title) return;
      replace(card, title);
      files.push({ title, error: project ? undefined : 'this conversation is not in a project.' });
    });
    if (files.length || !old.length) this.files.set(key, files);
  }

  /**
   * Capture each bot page card's report and replace the card with a marker
   *
   * Measured on 2026-11-03: a bot's report is `[data-testid="bot-page-card"]`
   * holding a sandboxed `grok.com/bot-page` iframe. The shell is empty and the
   * conversation posts the report into it, so neither the card text (title
   * only) nor the chat page can read it; the background worker reads the
   * frame. The card must be mounted, so this runs at every scroll stop.
   */
  private async capturePageCards(key: string, node: HTMLElement, snapshot: HTMLElement): Promise<void> {
    // The card is a sibling of the message text inside the same bot entry,
    // so it is absent from the exported body and its marker is appended.
    const entry = node.closest('[data-bot-entry-id]') ?? node;
    const live = Array.from(entry.querySelectorAll<HTMLElement>('[data-testid="bot-page-card"]'));
    if (!live.length) return;
    const total = document.querySelectorAll('[data-testid="bot-page-card"]').length;
    const ids = live.map((_, index) => `${key}#${index}`);
    this.pageCards.set(key, ids);
    for (const [index, card] of live.entries()) {
      const id = ids[index];
      const title = card.querySelector('iframe')?.title?.trim()
        || card.querySelector('[id]')?.textContent?.trim() || 'Grok page';
      const stem = title.replace(/[\\/:*?"<>|]+/g, '-');
      let filename = `${stem}.html`;
      for (let number = 2; Array.from(this.pages.values()).some(p => p.title === filename && p !== this.pages.get(id)); number++) {
        filename = `${stem}-${number}.html`;
      }
      if (!this.pages.has(id) && (this.pageFailures.get(id)?.attempts ?? 0) < 2) {
        try {
          const response = await chrome.runtime.sendMessage({ type: 'READ_GROK_BOT_PAGE', title, onlyCard: total === 1 });
          if (!response?.success || typeof response.html !== 'string' || !response.html.trim()) {
            throw new Error(response?.error || 'empty page');
          }
          this.pages.set(id, { title: filename, version: 'rendered', content: response.html });
        } catch (error) {
          this.pageFailures.set(id, { attempts: (this.pageFailures.get(id)?.attempts ?? 0) + 1, error: (error as Error).message });
        }
      }
      const marker = snapshot.ownerDocument.createElement('span');
      marker.setAttribute('data-export-placeholder', '');
      marker.textContent = this.pages.has(id) ? `[Artifact: ${this.pages.get(id)!.title}]` : `[Page unavailable: ${title}]`;
      const paragraph = snapshot.ownerDocument.createElement('p');
      paragraph.append(marker);
      snapshot.append(paragraph);
    }
  }

  /**
   * Convert all rendered Mermaid SVG diagrams to code blocks
   *
   * Grok renders Mermaid natively, replacing source with SVG.
   * Clicking "원본 보기" button reveals the original code.
   *
   * Waits for DOM changes to complete after clicking.
   */
  private async convertAllMermaidToCodeBlocks(): Promise<void> {
    // Find all rendered Mermaid containers on the page
    // Selector: .group\/mermaid (escaped for CSS, actual class is "group/mermaid")
    const mermaidContainers = document.querySelectorAll('.group\\/mermaid');

    if (mermaidContainers.length === 0) {
      return;
    }

    // Click all "원본 보기" buttons
    mermaidContainers.forEach((container) => {
      const viewSourceBtn = container.querySelector(
        'button[aria-label="원본 보기"]'
      ) as HTMLElement | null;

      if (viewSourceBtn) {
        viewSourceBtn.click();
      }
    });

    // Wait for React to update the DOM
    // A small delay is needed for state changes to propagate
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  /**
   * Grok content extraction: use node's innerHTML directly
   * Unlike other platforms, Grok's .message-bubble is the content container itself,
   * not a wrapper around a content element.
   */
  protected override extractContent(
    node: HTMLElement,
    _role: 'user' | 'assistant'
  ): string {
    return node.innerHTML || '';
  }
}

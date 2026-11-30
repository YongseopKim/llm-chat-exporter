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
  private readonly files = new Map<string, string[]>();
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
    const names = new Set(this.order.flatMap((key) => this.files.get(key) ?? []));
    for (const name of names) {
      try {
        artifacts.push(await readGrokFile(name));
      } catch (error) {
        conversation.warnings.push(`Grok: could not read the file "${name}": ${(error as Error).message}`);
      }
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
      this.files.set(key, this.replaceFileCards(snapshot));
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
   * @returns The names of the files, in page order
   */
  private replaceFileCards(snapshot: HTMLElement): string[] {
    const names: string[] = [];
    snapshot.querySelectorAll('[role="button"][aria-label]').forEach((card) => {
      const name = fileCardName(card);
      if (!name) return;
      const marker = snapshot.ownerDocument.createElement('span');
      marker.setAttribute('data-export-placeholder', '');
      marker.textContent = `[Artifact: ${name}]`;
      card.replaceWith(marker);
      names.push(name);
    });
    return names;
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

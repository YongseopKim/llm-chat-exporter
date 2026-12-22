/**
 * ChatGPT Parser
 *
 * Implements ChatParser interface for chatgpt.com platform.
 * Extends BaseParser with configuration-driven selectors.
 *
 * DOM Structure (legacy samples and current page):
 * - Messages: [data-turn], [data-message-author-role], or
 *   [data-content-search-unit-key] inside [data-turn-key]
 * - User content: .whitespace-pre-wrap, or .markdown for rich pasted content
 * - Assistant content: .markdown or [data-markdown-text-style="assistant-message"]
 * - Generating: button[aria-label*="Stop"]
 *
 * Role Strategy: attributes or the data-content-search-unit-key suffix
 *
 * @see config/selectors.json for current selectors
 * @see samples/README.md for validated selectors and DOM analysis
 */

import { BaseParser } from './base-parser';
import { mergeTurnOrder } from './message-order';
import { readCitationSources, writeCitationSources, CitationStructureError, type CitationSource } from './chatgpt-citations';
import { waitForStable, type ScrollOptions } from '../scroller';
import type { ProjectInfo, Conversation, ArtifactData } from './interface';
import type { RichSources } from '../../chatgpt-rich-sources';
import { inlineImages } from '../converter';
import { waitForDom } from './dom-wait';
import { DIL_SELECTOR, normalizeDil, captureDilHtml } from './chatgpt-dil';
import { generatedFiles, readGeneratedFile, fileMarkersHtml, displayedFilename, type GeneratedFile } from './generated-files';
import { libraryFiles, readLibraryFile } from './chatgpt-library-file';
import { pastedPromptCards, readPastedPrompt } from './chatgpt-pasted-prompt';

/**
 * Matches ChatGPT project chat URLs. The trailing name slug is optional —
 * both /g/g-p-<hash>-<slug>/c/<uuid> and /g/g-p-<hash>/c/<uuid> occur in
 * practice (the latter is what the app serves when navigating in-app).
 */
const PROJECT_PATH_PATTERN = /^\/g\/(g-p-[0-9a-f]+)(?:-([^/]+))?\//;

/**
 * ChatGPT's one-based position marker for a visible conversation turn
 *
 * Only a position within what is currently loaded, NOT an identity: loading
 * older history renumbers every turn already on screen (see `getTurnKey`).
 */
const TURN_TEST_ID_PATTERN = /^conversation-turn-(\d+)$/;

/** The container of a prompt the page shows as typed (see extractBodyHtml) */
const TYPED_PROMPT_SELECTOR = '.whitespace-pre-wrap';
const VIRTUAL_TURN_SELECTOR = '[data-virtualized-turn]';

interface PastedPrompt {
  title: string;
  attempts: number;
  text?: string;
  warning?: string;
}

function isUndrawnRichAnswer(rich: Element): boolean {
  return !rich.firstElementChild && !rich.textContent?.trim();
}

/**
 * ChatGPT platform parser
 *
 * Configuration-driven parser using BaseParser infrastructure.
 * All parsing logic is inherited from BaseParser with chatgpt configuration.
 */
export class ChatGPTParser extends BaseParser {
  /**
   * Turns captured while walking a virtualized conversation, keyed by an
   * identity that survives older history loading (see `getTurnKey`).
   *
   * ChatGPT keeps the first and newest turns mounted but unmounts long middle
   * stretches. Detached clones are therefore required: a final DOM read after
   * scrolling cannot recover the turns that disappeared again.
   */
  private readonly collected = new Map<string, HTMLElement>();
  private readonly snapshotKeys = new WeakMap<HTMLElement, string>();
  private readonly pastedPrompts = new Map<string, Map<number, PastedPrompt>>();

  private conversationRoot?: HTMLElement;
  private exportUrl?: string;

  /** Offscreen messages are valid; hidden conversation roots are not. */
  private isRendered(node: HTMLElement): boolean {
    for (let el: HTMLElement | null = node; el; el = el.parentElement) {
      if (el.hidden || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true') return false;
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') return false;
    }
    return true;
  }

  private getConversationRoot(): HTMLElement {
    if (this.exportUrl && window.location.href !== this.exportUrl) {
      throw new Error('ChatGPT: the conversation changed during export. Please export the new conversation again.');
    }
    if (this.conversationRoot) {
      if (!this.conversationRoot.isConnected || !this.isRendered(this.conversationRoot)) {
        throw new Error('ChatGPT: the conversation changed during export. Please export again.');
      }
      return this.conversationRoot;
    }
    const threads = Array.from(document.querySelectorAll<HTMLElement>('.thread-scroll-container')).filter(el => this.isRendered(el));
    if (threads.length > 1) throw new Error('ChatGPT: multiple visible conversation regions. Close the other conversation and export again.');
    if (threads.length === 1) return threads[0];
    // Legacy pages and reduced fixtures do not always have a thread wrapper.
    const mains = Array.from(document.querySelectorAll<HTMLElement>('main')).filter(el => this.isRendered(el));
    if (mains.length > 1) throw new Error('ChatGPT: multiple visible conversation regions. Close the other conversation and export again.');
    return mains[0] || document.body;
  }

  protected override getNodesWithFallback(): HTMLElement[] {
    const root = this.getConversationRoot();
    const { primary, fallbacks = [] } = this.selectors.messages;
    const messages: HTMLElement[] = [];
    // A conversation may mix legacy turns and current search-unit wrappers.
    // Collect every configured shape, keeping an enclosing turn only once.
    for (const selector of [primary, ...fallbacks]) {
      if (!selector) continue;
      for (const node of root.querySelectorAll<HTMLElement>(selector)) {
        if (!this.isRendered(node) || messages.some(message => message.contains(node))) continue;
        if (messages.some(message => node.contains(message))) continue;
        messages.push(node);
      }
    }
    // Attachment-only prompts and empty/image answers can lack a search unit.
    // Use the heading's own container, never its enclosing user/answer pair.
    for (const heading of root.querySelectorAll('[data-conversation-role="user"], [data-conversation-role="assistant"]')) {
      const message = heading.parentElement;
      if (!message || !this.isRendered(message)) continue;
      const roles = new Set(Array.from(message.querySelectorAll('[data-conversation-role]'), el => el.getAttribute('data-conversation-role')));
      if (roles.size !== 1) continue;
      if (!messages.some(node => node.contains(message) || message.contains(node))) messages.push(message);
    }
    return messages.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  /** Conversation order of every collected key, oldest first */
  private order: string[] = [];

  private readonly citationSources = new Map<string, CitationSource[]>();
  private readonly citationFailures = new Map<string, { attempts: number; warning: string }>();
  private readonly researchReports = new Map<string, string>();
  private readonly researchByTurn = new Map<string, string[]>();

  private readonly richSources = new Map<string, RichSources>();

  private readonly renderedAnswers = new Map<string, ArtifactData>();
  private readonly renderedSignatures = new Map<string, string>();
  private readonly renderedLayouts = new Map<string, string>();
  /** Text length of the live turn each kept snapshot was taken from */
  private readonly snapshotLengths = new Map<string, number>();
  private readonly enrichedKeys = new Set<string>();
  /** Kept snapshots whose component-rendered answer was never drawn */
  private readonly undrawn = new Set<HTMLElement>();
  private readonly fileArtifacts = new Map<string, ArtifactData>();
  private readonly attemptedFiles = new Map<string, number>();
  private readonly fileFailures = new Map<string, string>();
  private readonly fileTitlesByTurn = new Map<string, Map<string, string>>();
  private readonly expandedFileLists = new Set<string>();
  private readonly imageCache = new Map<string, Promise<string | null>>();

  override async readConversation(): Promise<Conversation> {
    const conversation = await super.readConversation();
    this.getMessageNodes().forEach((node, index) => {
      if (this.undrawn.has(node)) {
        conversation.warnings.push(`Message ${index + 1} (assistant): ChatGPT did not draw this answer while it was read; its text is missing from this export.`);
      }
      const key = this.snapshotKeys.get(node) ?? this.getTurnKey(node);
      const prompts = key === null ? undefined : this.pastedPrompts.get(key);
      if (!prompts) return;
      const bodies: string[] = [];
      for (const [, prompt] of [...prompts].sort(([a], [b]) => a - b)) {
        if (prompt.text !== undefined) bodies.push(prompt.text);
        else if (prompt.warning) conversation.warnings.push(prompt.warning);
      }
      if (bodies.length) conversation.messages[index].verbatimSuffix = bodies.join('\n\n');
    });
    conversation.artifacts = [...this.renderedAnswers.values(), ...this.fileArtifacts.values()];
    return conversation;
  }

  constructor() {
    super('chatgpt');
  }

  /** Use the selector that the current page actually renders while scrolling. */
  protected override getMessageSelector(): string | undefined {
    const { primary, fallbacks = [] } = this.selectors.messages;
    return (
      [primary, ...fallbacks].find((selector) => selector && Array.from(this.getConversationRoot().querySelectorAll<HTMLElement>(selector)).some(node => this.isRendered(node))) ||
      primary
    );
  }

  override isGenerating(): boolean {
    return this.getConversationRoot().querySelector(this.selectors.generation) !== null;
  }

  /** The current DOM stores each message's role at the end of its unit key. */
  protected override extractRole(node: HTMLElement): 'user' | 'assistant' {
    const headingRole = node.querySelector('[data-conversation-role]')?.getAttribute('data-conversation-role');
    if (headingRole === 'user' || headingRole === 'assistant') return headingRole;
    const unitKey = node.getAttribute('data-content-search-unit-key');
    if (unitKey) {
      const role = unitKey.match(/:(user|assistant)$/)?.[1];
      if (role === 'user' || role === 'assistant') {
        return role;
      }
    }
    return super.extractRole(node);
  }

  /**
   * Load and snapshot every mounted window of a virtualized conversation.
   */
  override async loadAllMessages(options: ScrollOptions = {}): Promise<void> {
    this.conversationRoot = undefined;
    this.exportUrl = window.location.href;
    this.conversationRoot = this.getConversationRoot();
    this.collected.clear();
    this.pastedPrompts.clear();
    this.renderedAnswers.clear();
    this.renderedSignatures.clear();
    this.renderedLayouts.clear();
    this.snapshotLengths.clear();
    this.enrichedKeys.clear();
    this.undrawn.clear();
    this.imageCache.clear();
    this.fileArtifacts.clear();
    this.attemptedFiles.clear();
    this.fileFailures.clear();
    this.fileTitlesByTurn.clear();
    this.expandedFileLists.clear();
    this.richSources.clear();
    this.order = [];
    this.citationSources.clear();
    this.citationFailures.clear();
    this.researchReports.clear();
    this.researchByTurn.clear();

    const warnings: string[] = [];
    const walk = async (bodyOnly: boolean, retry = false) => {
      await super.loadAllMessages({
        startFromBottom: true,
        collectAfterRestore: false,
        anchorWithinViewport: true,
        isBottomReady: this.getConversationRoot().querySelector(VIRTUAL_TURN_SELECTOR)
          ? container => this.hasMountedBottomTurn(container) : undefined,
        ...options,
        // First inventory the body without opening source/file UI. A later UI
        // reflow must not erase messages that its scroll walk never revisits.
        anchorToContent: bodyOnly || retry ? false : options.anchorToContent,
        root: this.conversationRoot,
        onWarning: warning => {
          options.onWarning?.(warning);
          throw new Error(`ChatGPT: export stopped because history collection is incomplete. ${warning}`);
        },
        isLoading: options.isLoading || (() => Array.from(this.getConversationRoot().querySelectorAll('[role="status"]'))
          .some(node => /이전 메시지 불러오는 중|loading (?:earlier|older|previous) messages/i.test(node.textContent || ''))),
        onStep: async () => {
          await this.waitForVisibleAnswers();
          const root = this.getConversationRoot();
          const top = root.scrollTop;
          try {
            await this.snapshotMountedMessages(bodyOnly);
          } finally {
            // File viewers and source panels can move the conversation. The
            // history walker must continue from the window it actually read.
            if (root.isConnected && root.scrollTop !== top) {
              root.scrollTop = top;
              await waitForStable(root, 50, 400, this.getMessageSelector());
            }
          }
          await options.onStep?.();
          this.getConversationRoot();
        },
      });
      warnings.push(...this.loadingWarnings);
    };
    await walk(true);
    // A source/file panel can change the virtualized range. Retry a missed
    // body once for enrichment, then report its missing attachments/sources.
    for (let attempt = 0; attempt < 2; attempt++) {
      await walk(false, attempt > 0);
      if (this.order.every(key => this.enrichedKeys.has(key))) break;
    }
    this.loadingWarnings.length = 0;
    this.loadingWarnings.push(...new Set(warnings));
    const missed = this.order.flatMap((key, index) => this.enrichedKeys.has(key) ? [] : [index + 1]);
    if (missed.length) this.loadingWarnings.push(
      `ChatGPT: could not revisit messages ${missed.join(', ')} for attachments and sources. Their captured bodies were kept, but attachments and sources may be missing.`
    );
    this.getConversationRoot();
    // A later mounted window can recover a source popup that was unavailable
    // earlier. Report only failures still unresolved after the complete walk.
    this.loadingWarnings.push(...Array.from(this.citationFailures.values(), failure => failure.warning), ...this.fileFailures.values());
  }

  /**
   * Get project info for the current conversation
   *
   * ChatGPT project chats live under /g/g-p-<hash>/c/<uuid> (optionally with
   * a -<slug> after the hash), unlike regular chats (/c/<uuid>). The project
   * id comes from the URL. The exact display name isn't exposed anywhere in
   * the DOM (sidebar project entries are buttons with no href), so it's read
   * from document.title, which the app renders as "{ProjectName} -
   * {ChatTitle}" once hydrated. If the title hasn't updated yet, falls back
   * to the URL slug (lossy, ASCII-only) or finally the id itself.
   *
   * @returns ProjectInfo if this conversation belongs to a project, null otherwise
   */
  getProjectInfo(): ProjectInfo | null {
    const match = document.location.pathname.match(PROJECT_PATH_PATTERN);
    if (!match) {
      return null;
    }

    const [, id, slug] = match;
    const separatorIndex = document.title.indexOf(' - ');
    const name =
      separatorIndex > 0 ? document.title.slice(0, separatorIndex).trim() : slug || id;

    return { id, name };
  }

  /**
   * Get message nodes, dropping turns that carry no message at all
   *
   * Selecting by [data-turn] (needed to catch image-generation turns, which
   * have no [data-message-author-role] descendant) also picks up scaffold
   * sections whose only text is the sr-only "ChatGPT의 말:" heading. Those
   * aren't messages, so they're filtered out here.
   *
   * Note this only drops turns with no content element AND no image — a turn
   * that has an empty .markdown is still exported as an empty message, per
   * the project's "keep empty assistant messages" decision.
   */
  override getMessageNodes(): HTMLElement[] {
    // Once collection exists, never merge the restored viewport into it.
    // That window is not necessarily adjacent to the last history window.
    return this.collected.size
      ? this.order.map(key => this.collected.get(key)).filter((node): node is HTMLElement => !!node)
      : this.getLiveMessageNodes();
  }

  /** Return currently mounted, non-scaffold ChatGPT turns. */
  private getLiveMessageNodes(): HTMLElement[] {
    return super.getMessageNodes().filter((node) => this.hasExportableContent(node));
  }

  /** Old turns can stay mounted while the last virtualized turn is arriving. */
  private hasMountedBottomTurn(container: HTMLElement): boolean {
    const viewport = container.getBoundingClientRect();
    const turns = container.querySelectorAll(VIRTUAL_TURN_SELECTOR);
    const last = turns[turns.length - 1];
    const box = last?.getBoundingClientRect();
    return !!box && box.bottom > viewport.top && box.top < viewport.bottom
      && this.getLiveMessageNodes().some(node => last.contains(node));
  }

  /** The search unit can mount before the rich answer has drawn into it. */
  private async waitForVisibleAnswers(): Promise<void> {
    const root = this.getConversationRoot();
    if (!root.matches('.thread-scroll-container')) return;
    const viewport = root.getBoundingClientRect();
    if (!viewport.height) return;
    const pending = this.getLiveMessageNodes().flatMap(node => {
      const box = node.getBoundingClientRect();
      return box.bottom >= viewport.top && box.top < viewport.bottom
        ? Array.from(node.querySelectorAll(DIL_SELECTOR)).filter(isUndrawnRichAnswer)
        : [];
    });
    if (pending.length) {
      // A permanently undrawn answer is still captured and reported in readConversation.
      await waitForDom(() => pending.every(rich => !rich.isConnected || !isUndrawnRichAnswer(rich)) || null)
        .catch(() => undefined);
    }
  }

  /** The current DOM places prompt attachments beside the user search unit. */
  private attachmentScope(node: HTMLElement): HTMLElement {
    const parent = node.parentElement;
    return node.matches('[data-content-search-unit-key$=":user"]') && parent?.classList.contains('group/user-message')
      ? parent : node;
  }

  private async snapshotGeneratedFiles(node: HTMLElement, key: string): Promise<string> {
    const mountedNode = () => node.isConnected && this.getTurnKey(node) === key ? node
      : this.getLiveMessageNodes().find(candidate => this.getTurnKey(candidate) === key);
    const titles = this.fileTitlesByTurn.get(key) ?? new Map<string, string>();
    this.fileTitlesByTurn.set(key, titles);
    for (const [id, file] of libraryFiles(node)) titles.set(id, file.title);
    const files = new Map<string, GeneratedFile>();
    const add = (file: GeneratedFile) => files.set(file.title, file);
    generatedFiles(node).forEach(add);
    for (const control of node.querySelectorAll<HTMLElement>('[data-d-component="pressable"][role="link"][aria-label]')) {
      const zip = /^Open\s+(.+?)\s*\(\.zip\)$/i.exec(control.getAttribute('aria-label') || '');
      if (zip) add({ title: `${zip[1]}.zip`, control });
    }

    const opened: HTMLButtonElement[] = [];
    try {
      for (const button of node.querySelectorAll<HTMLButtonElement>('button[aria-controls][aria-expanded="false"]')) {
        const count = /^(?:Show\s+)?(\d+)\s*(?:개 더|more(?: files?)?)$/i.exec(button.textContent?.trim() || '');
        const list = node.ownerDocument.getElementById(button.getAttribute('aria-controls') || '');
        if (!count || !list || !node.contains(list)) continue;
        const before = generatedFiles(list);
        if (!before.length) continue;
        const listKey = JSON.stringify([key, count[1], before.map(file => file.title)]);
        if (this.expandedFileLists.has(listKey)) continue;
        button.click();
        opened.push(button);
        try {
          const expanded = await waitForDom(() => {
            const current = node.ownerDocument.getElementById(button.getAttribute('aria-controls') || '');
            if (!current || !mountedNode()?.contains(current)) return null;
            const candidates = generatedFiles(current);
            return candidates.length >= before.length + Number(count[1]) ? candidates : null;
          });
          expanded.forEach(add);
          this.expandedFileLists.add(listKey);
        } catch {
          this.loadingWarnings.push('ChatGPT: the collapsed generated file list did not finish opening.');
          this.expandedFileLists.add(listKey);
          generatedFiles(node).forEach(add);
        }
      }

      for (const file of files.values()) {
        const fileKey = `${key}:${file.title}:${file.link?.href || ''}`;
        const attempts = this.attemptedFiles.get(fileKey) ?? 0;
        if (this.fileArtifacts.has(fileKey) || attempts >= 2) continue;
        this.attemptedFiles.set(fileKey, attempts + 1);
        titles.set(file.title, file.title);
        try {
          // A previous download can rerender the remaining cards. Resolve
          // this filename again within its own turn before tagging a control.
          const current = mountedNode();
          const liveFile = current && generatedFiles(current).find(candidate => candidate.title === file.title);
          const artifact = await readGeneratedFile(liveFile ?? file, 'ChatGPT');
          this.fileArtifacts.set(fileKey, artifact);
          this.fileFailures.delete(fileKey);
          titles.set(file.title, artifact.title);
        } catch (error) {
          this.fileFailures.set(fileKey, `ChatGPT: could not export generated file "${file.title}": ${(error as Error).message}`);
        }
      }
    } finally {
      for (const button of opened) {
        if (button.isConnected && button.getAttribute('aria-expanded') === 'true') button.click();
      }
    }
    return titles.size ? fileMarkersHtml(Array.from(new Set(titles.values()), title => ({ title })), node.ownerDocument) : '';
  }

  /** Clone newly mounted turns before ChatGPT unmounts them again. */
  private async snapshotMountedMessages(bodyOnly = false): Promise<void> {
    const keys: string[] = [];
    const live = this.getLiveMessageNodes();
    // Freeze the WHOLE mounted window synchronously. Reading a file/source
    // below can unmount, clear, or reuse any later node in this same window.
    const frozen = live.map(node => {
      const key = this.getTurnKey(node);
      const scope = this.attachmentScope(node);
      const snapshot = scope === node ? node.cloneNode(true) as HTMLElement
        : (scope.cloneNode(true) as HTMLElement).children[Array.from(scope.children).indexOf(node)] as HTMLElement;
      const rich = Array.from(node.querySelectorAll<HTMLElement>(DIL_SELECTOR)).map((element, index) => {
        const id = element.getAttribute('data-dil-message-id') || `${key}-${index}`;
        const ancestors: string[] = [];
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          ancestors.push(`${parent.className}:${parent.getAttribute('style')}:${parent.getAttribute('data-theme')}`);
        }
        const signature = JSON.stringify([element.outerHTML, element.getBoundingClientRect().width, ancestors]);
        if (this.renderedSignatures.get(id) !== signature) {
          this.renderedLayouts.set(id, captureDilHtml(element));
          this.renderedSignatures.set(id, signature);
        }
        return { element, id, undrawn: isUndrawnRichAnswer(element), html: this.renderedLayouts.get(id)! };
      });
      return { node, key, snapshot, rich, length: this.visibleTextLength(node),
        citations: Array.from(node.querySelectorAll<HTMLAnchorElement>('[data-testid="chatgpt-citation"]')) };
    });
    // The inventory establishes order. A new identity here means it missed
    // history or the page changed; merging a disjoint window would guess order.
    if (!bodyOnly && this.collected.size && frozen.some(({ key }) => key !== null && !this.collected.has(key))) {
      throw new Error('ChatGPT: the body inventory changed while collecting attachments and sources. Please export again.');
    }
    const pasted = live.flatMap(node => this.extractRole(node) === 'user'
      ? pastedPromptCards(this.attachmentScope(node)).map(card => ({ key: this.getTurnKey(node), card })) : []);
    const researchByNode = new Map<HTMLElement, string[]>();
    const frames = Array.from(this.getConversationRoot().querySelectorAll<HTMLIFrameElement>('iframe[title="심층 리서치"], iframe[title="Deep research"], iframe[title="Deep Research"]'));
    const pending = frames.filter(frame => !this.researchReports.has(frame.src));
    if (pending.length) {
      let response;
      try {
        response = await chrome.runtime.sendMessage({ type: 'READ_RESEARCH_FRAMES', urls: pending.map(frame => frame.src) });
      } catch (error) {
        throw new Error(`ChatGPT: could not read the research report: ${(error as Error).message}`);
      }
      if (!response?.success) throw new Error(`ChatGPT: could not read the research report: ${response?.error || 'No frame response.'}`);
      for (const frame of pending) {
        const report = response.reports?.find((value: { frameUrl: string; html: string }) => value.frameUrl === frame.src);
        if (!report?.html?.trim()) throw new Error('ChatGPT: the research report is empty.');
        this.researchReports.set(frame.src, report.html);
      }
    }
    for (const frame of frames) {
      const scope = frame.closest('[data-turn-key], [data-turn-id], [data-turn]');
      const candidates = live.filter(node => scope?.contains(node) && this.extractRole(node) === 'assistant');
      const target = candidates[candidates.length - 1];
      if (!target) throw new Error('ChatGPT: could not associate the research report with its assistant turn.');
      const reports = researchByNode.get(target) || [];
      reports.push(this.researchReports.get(frame.src)!);
      researchByNode.set(target, reports);
    }
    for (const [node, reports] of researchByNode) {
      const key = this.getTurnKey(node);
      if (key === null) throw new Error('ChatGPT: the research report turn has no stable identity.');
      this.researchByTurn.set(key, reports);
    }

    if (bodyOnly) {
      for (const { key, snapshot, rich, length } of frozen) {
        if (key === null) continue;
        keys.push(key);
        if (this.collected.has(key) && length < this.snapshotLengths.get(key)!) continue;
        if (snapshot.querySelector('img[src^="blob:"]')) {
          snapshot.innerHTML = await inlineImages(snapshot.innerHTML, { cache: this.imageCache, warnings: this.loadingWarnings });
        }
        for (const [index, { id, html }] of rich.entries()) {
          const title = `chatgpt-answer-${id}.html`;
          this.renderedAnswers.set(id, { title, version: 'rendered', content: html });
          const marker = snapshot.ownerDocument.createElement('p');
          marker.setAttribute('data-export-placeholder', '');
          marker.textContent = `[Artifact: ${title}]`;
          snapshot.querySelectorAll(DIL_SELECTOR)[index]?.append(marker);
        }
        this.appendResearchReports(snapshot, key);
        const previous = this.collected.get(key);
        if (previous) this.undrawn.delete(previous);
        if (rich.some(answer => answer.undrawn)) this.undrawn.add(snapshot);
        this.collected.set(key, snapshot);
        this.snapshotKeys.set(snapshot, key);
        this.snapshotLengths.set(key, length);
      }
      this.order = mergeTurnOrder(this.order, keys);
      return;
    }

    const pendingRich = live.flatMap(node => {
      const key = this.getTurnKey(node);
      return Array.from(node.querySelectorAll<HTMLElement>(DIL_SELECTOR)).flatMap((rich, index) => {
        const id = rich.getAttribute('data-dil-message-id') || `${key}-${index}`;
        const cacheKey = `${key}:rich:${id}`;
        const cached = this.richSources.get(id);
        return rich.querySelector('[data-d-component="popover-trigger"]')
          && (!cached || cached.warnings.length > 0) && (this.citationFailures.get(cacheKey)?.attempts || 0) < 2
          ? [{ id, cacheKey }] : [];
      });
    });
    if (pendingRich.length) {
      const ids = [...new Set(pendingRich.map(answer => answer.id))];
      let response;
      let error: unknown;
      try {
        response = await chrome.runtime.sendMessage({ type: 'READ_RICH_SOURCES', id: ids[0], ...(ids.length > 1 ? { ids } : {}) });
        if (!response?.success) throw new Error(response?.error || 'Source reader unavailable.');
      } catch (failure) { error = failure; }
      for (const { id, cacheKey } of pendingRich) {
        try {
          if (error) throw error;
          const result = response.answers?.[id] || (id === ids[0] ? response : undefined);
          if (!result) throw new Error('Source reader returned no answer.');
          const previous = this.richSources.get(id);
          const groups = result.groups.map((group: CitationSource[], index: number) => group.length ? group : previous?.groups[index] || []);
          this.richSources.set(id, { groups, warnings: result.warnings });
          if (result.warnings.length) throw new Error(result.warnings.join(' '));
          this.citationFailures.delete(cacheKey);
        } catch (failure) {
          this.citationFailures.set(cacheKey, {
            attempts: (this.citationFailures.get(cacheKey)?.attempts || 0) + 1,
            warning: `ChatGPT: Could not collect rich response sources: ${(failure as Error).message}`,
          });
        }
      }
    }

    for (const { node, key, snapshot, rich: frozenRich, length, citations } of frozen) {
      if (key === null) {
        // Nothing identifies this window, so it cannot be merged into the
        // order; the live DOM is what getMessageNodes falls back to.
        return;
      }
      keys.push(key);
      // Export is refused while an answer is generating, so a turn cannot
      // change during the walk: less text than its kept snapshot is a render
      // ChatGPT has not finished drawing, never the newer content. Measured
      // 2026-12-01: an answer element was empty (no children, height 0) at
      // one stop, and that snapshot replaced the full one taken earlier.
      if (this.collected.has(key) && length < this.snapshotLengths.get(key)!) continue;
      // A generated blob URL can be revoked when its answer unmounts. Read its
      // bytes while mounted, before the scroll walk detaches this window.
      if (snapshot.querySelector('img[src^="blob:"]')) {
        snapshot.innerHTML = await inlineImages(snapshot.innerHTML, { cache: this.imageCache, warnings: this.loadingWarnings });
      }
      const fileMarkers = this.extractRole(node) === 'assistant' ? await this.snapshotGeneratedFiles(node, key) : '';
      if (fileMarkers) snapshot.insertAdjacentHTML('beforeend', fileMarkers);
      for (const [index, { id, html }] of frozenRich.entries()) {
        const title = `chatgpt-answer-${id}.html`;
        const applySources = (target: HTMLElement) => {
          const badges = target.querySelectorAll<HTMLElement>('[data-d-component="popover-trigger"]');
          this.richSources.get(id)?.groups.forEach((sources, badgeIndex) => {
            if (sources.length && badges[badgeIndex]) writeCitationSources(badges[badgeIndex], sources);
          });
        };
        const clonedRich = snapshot.querySelectorAll<HTMLElement>(DIL_SELECTOR)[index];
        if (clonedRich) applySources(clonedRich);
        const artifactDoc = new DOMParser().parseFromString(html, 'text/html');
        applySources(artifactDoc.body);
        if (fileMarkers) artifactDoc.body.insertAdjacentHTML('beforeend', fileMarkers);
        this.renderedAnswers.set(id, { title, version: 'rendered', content: '<!DOCTYPE html>\n' + artifactDoc.documentElement.outerHTML });
        const marker = node.ownerDocument.createElement('p');
        marker.setAttribute('data-export-placeholder', '');
        marker.textContent = `[Artifact: ${title}]`;
        snapshot.querySelectorAll(DIL_SELECTOR)[index]?.append(marker);
      }
      this.appendResearchReports(snapshot, key);
      const clonedCitations = Array.from(snapshot.querySelectorAll<HTMLAnchorElement>('[data-testid="chatgpt-citation"]'));
      for (const [index, citation] of citations.entries()) {
        const cacheKey = `${key}:citation:${index}:${citation.href}:${citation.getAttribute('aria-label')}`;
        const failure = this.citationFailures.get(cacheKey);
        // One retry owner: at most four openings across the entire walk,
        // with two per mounted window so a later window can still recover.
        let attempts = failure?.attempts || 0;
        for (let opening = 0; opening < 2 && attempts < 4 && !this.citationSources.has(cacheKey); opening++) {
          attempts++;
          try {
            this.citationSources.set(cacheKey, await readCitationSources(citation));
            this.citationFailures.delete(cacheKey);
          } catch (error) {
            if (error instanceof CitationStructureError) attempts = 4;
            this.citationFailures.set(cacheKey, {
              attempts,
              warning: `ChatGPT: Could not collect every source for ${citation.href}: ${(error as Error).message}`,
            });
            if (!citation.isConnected) break;
            if (opening === 0 && attempts < 4) await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
        const sources = this.citationSources.get(cacheKey) || [];
        if (sources.length) writeCitationSources(clonedCitations[index], sources);
      }
      const previous = this.collected.get(key);
      if (previous) this.undrawn.delete(previous);
      if (frozenRich.some(rich => rich.undrawn)) this.undrawn.add(snapshot);
      this.collected.set(key, snapshot);
      this.snapshotKeys.set(snapshot, key);
      this.snapshotLengths.set(key, length);
      this.enrichedKeys.add(key);
    }

    this.order = mergeTurnOrder(this.order, keys);
    // The viewer can resize the conversation and unmount messages. Clone the
    // whole window before opening it, then put the scroll walk back in place.
    const root = this.getConversationRoot();
    // Library citations open a side panel. Read normal file cards first, then
    // resolve each citation again in case a previous viewer remounted its turn.
    for (const { key, snapshot } of frozen) {
      if (key === null || this.extractRole(snapshot) !== 'assistant') continue;
      for (const [id, file] of libraryFiles(snapshot)) {
        const fileKey = JSON.stringify([key, id]);
        const attempts = this.attemptedFiles.get(fileKey) ?? 0;
        if (this.fileArtifacts.has(fileKey) || attempts >= 2) continue;
        const mounted = this.getLiveMessageNodes().find(candidate => this.getTurnKey(candidate) === key);
        const current = mounted && libraryFiles(mounted).get(id);
        try {
          if (!current) throw new Error('The file citation is no longer mounted.');
          this.attemptedFiles.set(fileKey, attempts + 1);
          this.fileArtifacts.set(fileKey, await readLibraryFile(current));
          this.fileFailures.delete(fileKey);
        } catch (error) {
          this.fileFailures.set(fileKey, `ChatGPT: could not export cited file "${file.title}": ${(error as Error).message}`);
        }
      }
    }
    for (const { key, card } of pasted) {
      if (key === null) continue;
      const prompts = this.pastedPrompts.get(key) ?? new Map<number, PastedPrompt>();
      this.pastedPrompts.set(key, prompts);
      const previous = prompts.get(card.index);
      const prompt = previous?.title === card.title ? previous : { title: card.title, attempts: 0 };
      prompts.set(card.index, prompt);
      if (prompt.text !== undefined || prompt.attempts >= 2) continue;
      const top = root.scrollTop;
      if (card.button.isConnected) prompt.attempts += 1;
      try {
        prompt.text = await readPastedPrompt(card);
      } catch (error) {
        prompt.warning = `ChatGPT: could not read pasted prompt "${card.title}": ${(error as Error).message}`;
      } finally {
        if (root.isConnected && root.scrollTop !== top) {
          root.scrollTop = top;
          await waitForStable(root, 50, 250, this.getMessageSelector());
        }
      }
    }
  }

  private appendResearchReports(snapshot: HTMLElement, key: string): void {
    const reports = this.researchByTurn.get(key);
    if (!reports?.length) return;
    const body = snapshot.querySelector(this.selectors.content.assistant);
    if (!body) throw new Error('ChatGPT: the research turn has no assistant content container.');
    body.insertAdjacentHTML('beforeend', reports.map(html => `<section data-export-research-report>${html}</section>`).join('\n'));
  }

  /** Characters a reader sees in a turn, leaving out screen reader labels. */
  private visibleTextLength(node: HTMLElement): number {
    const count = (text: string | null) => (text || '').replace(/\s+/g, '').length;
    return count(node.textContent) - Array.from(node.querySelectorAll('.sr-only'))
      .reduce((sum, label) => sum + count(label.textContent), 0);
  }

  /**
   * Identify a turn in a way that survives older history loading
   *
   * `conversation-turn-N` counts from the oldest turn currently loaded, so
   * paging in older history renumbers every turn already on screen. Measured
   * on 2026-09-06, one message moved from conversation-turn-1 to
   * conversation-turn-7 mid-export while a different message took over
   * conversation-turn-1 - keying snapshots on the number stored that message
   * twice and dropped whatever the old key had held.
   *
   * Older DOMs carry a stable `data-turn-id`. The current DOM wraps a user
   * and assistant message in one stable `data-turn-key`, so the unit's index
   * and role must be included to keep both messages. The old numeric turn
   * position remains a fallback when neither stable marker exists.
   *
   * @private
   * @returns A key, or null when the node cannot be identified
   */
  private getTurnKey(node: HTMLElement): string | null {
    if (node.querySelector('[data-testid="generated-image-preview"]') && !node.hasAttribute('data-content-search-unit-key')) {
      const id = node.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')?.trim();
      const pair = node.closest('[data-turn-key]')?.getAttribute('data-turn-key');
      if (id) return `image:${id}`;
      if (pair) return `turn:${pair}:image`;
    }
    const unitKey = node.getAttribute('data-content-search-unit-key');
    if (unitKey) {
      // One data-turn-key now wraps both messages. The unit's position and
      // role distinguish them without relying on its renumberable turn index.
      const turnKey = node.closest('[data-turn-key]')?.getAttribute('data-turn-key')?.trim();
      const unit = unitKey.match(/:(\d+):(user|assistant)$/)?.[0];
      return turnKey && unit ? `turn:${turnKey}:unit:${unit}` : null;
    }

    const heading = node.querySelector('[data-conversation-role]');
    const pair = node.closest('[data-turn-key]')?.getAttribute('data-turn-key');
    if (heading && pair) {
      const role = this.extractRole(node);
      const id = node.querySelector('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')?.trim();
      return id ? `message:${id}` : `turn:${pair}:heading:${role}`;
    }

    const id = node.closest('[data-turn-id]')?.getAttribute('data-turn-id')?.trim();
    if (id) {
      return `id:${id}`;
    }

    const index = this.getTurnIndex(node);
    return index === null ? null : `position:${index}`;
  }

  /** Read the numeric suffix from `data-testid="conversation-turn-N"`. */
  private getTurnIndex(node: HTMLElement): number | null {
    const turn = node.matches('[data-testid^="conversation-turn-"]')
      ? node
      : node.closest('[data-testid^="conversation-turn-"]');
    const match = turn?.getAttribute('data-testid')?.match(TURN_TEST_ID_PATTERN);
    if (!match) {
      return null;
    }

    const index = Number(match[1]);
    return Number.isSafeInteger(index) ? index : null;
  }

  /**
   * Extract content, adding attached files and falling back to images
   *
   * File tiles are listed ahead of the body, where the page shows them.
   * A prompt moved into a pasted file is read from its separate viewer.
   *
   * Image-generation turns contain no .markdown element either. In that case
   * the generated <img> elements are the message content.
   *
   * @override
   * @protected
   */
  protected override extractContent(node: HTMLElement, role: 'user' | 'assistant'): string {
    const parts = [role === 'user' ? this.extractAttachmentsHtml(this.attachmentScope(node)) : '', this.extractBodyHtml(node, role),
      ...Array.from(node.querySelectorAll('[data-export-generated-files]'), section => section.outerHTML)].filter(
      (part) => part !== ''
    );

    return parts.length > 0 ? parts.join('\n') : this.extractImagesHtml(node);
  }

  /**
   * Mark a typed prompt so its text is exported as written
   *
   * ChatGPT shows a typed prompt unrendered in `.whitespace-pre-wrap`: its
   * line breaks and Markdown characters are the prompt. Measured on
   * 2026-10-03, a prompt's text held 670 line breaks and the export kept 87,
   * because Markdown conversion collapsed them and escaped "##" and "[".
   * A rich pasted prompt renders as `.markdown` and converts as usual.
   *
   * @private
   */
  private extractBodyHtml(node: HTMLElement, role: 'user' | 'assistant'): string {
    let contentNode = node;
    if (role === 'assistant' && node.querySelector(DIL_SELECTOR)) {
      contentNode = node.cloneNode(true) as HTMLElement;
      contentNode.querySelectorAll<HTMLElement>(DIL_SELECTOR).forEach(normalizeDil);
    }
    const body = super.extractContent(contentNode, role);
    const element = node.querySelector(this.selectors.content[role]);
    return role === 'user' && body && element?.matches(TYPED_PROMPT_SELECTOR)
      ? `<div data-export-verbatim="">${body}</div>`
      : body;
  }

  /**
   * Build one placeholder per file tile in the turn
   *
   * The tile carries the file name in `aria-label`, and the configured
   * selector points at the icon inside it, so the name is read from the
   * nearest labelled ancestor. Tiles are matched by element rather than by
   * name so two files that happen to share a name both survive.
   *
   * @private
   */
  private extractAttachmentsHtml(node: HTMLElement): string {
    const selector = this.selectors.content.attachment;
    if (!selector) {
      return '';
    }

    const tiles = new Map<Element, string>();
    node.querySelectorAll(selector).forEach((marker) => {
      const tile = marker.closest('[aria-label]');
      const name = tile?.getAttribute('aria-label')?.trim();
      if (tile && name) tiles.set(tile, name);
    });

    // Some preview controls expose the filename without a library icon.
    node.querySelectorAll('button, [role="button"], [role="link"]').forEach(button => {
      const name = displayedFilename(button);
      if (name && !Array.from(tiles.keys()).some(tile => tile.contains(button))) tiles.set(button, name);
    });

    return Array.from(tiles.values()).map(name => this.buildAttachmentPlaceholder(name)).join('\n');
  }

  /**
   * Check whether a turn holds anything worth exporting
   *
   * Deliberately does NOT test for the configured content selectors: if
   * ChatGPT renamed those classes this would filter out every message and
   * silently produce an empty export. Instead it asks the weaker, more
   * durable question — is there any image, any attached file, or any text
   * that isn't screen-reader-only scaffolding?
   *
   * @private
   */
  private hasExportableContent(node: HTMLElement): boolean {
    if (node.querySelector('img[src]') || node.querySelector(this.selectors.content.assistant)
        || node.matches('[data-content-search-unit-key], [data-message-author-role]')
        || node.querySelector('[data-chatgpt-search-message-ids]')) {
      return true;
    }

    const attachment = this.selectors.content.attachment;
    if (attachment && node.querySelector(attachment)) {
      return true;
    }

    // Every ChatGPT turn carries an sr-only "ChatGPT의 말:" style heading;
    // a turn with nothing but that heading is scaffolding, not a message.
    const withoutScreenReaderText = node.cloneNode(true) as HTMLElement;
    withoutScreenReaderText.querySelectorAll('.sr-only').forEach((el) => el.remove());

    return (withoutScreenReaderText.textContent || '').trim() !== '';
  }

  /**
   * Build HTML holding one <img> per unique src found in the node
   *
   * ChatGPT layers several <img> elements with the same src over each other
   * (a scaled blur backdrop, the image itself, an overlay), so emitting them
   * as-is would embed the same picture multiple times. Only one is kept per
   * src, preferring the copy carrying the descriptive alt text.
   *
   * @private
   */
  private extractImagesHtml(node: HTMLElement): string {
    const altBySrc = new Map<string, string>();

    node.querySelectorAll('img[src]').forEach((img) => {
      const src = img.getAttribute('src');
      if (!src) {
        return;
      }
      const alt = img.getAttribute('alt') || '';
      const existingAlt = altBySrc.get(src);
      if (existingAlt === undefined || alt.length > existingAlt.length) {
        altBySrc.set(src, alt);
      }
    });

    if (altBySrc.size === 0) {
      return '';
    }

    // Build via DOM so src/alt values are escaped correctly
    const container = document.createElement('div');
    for (const [src, alt] of altBySrc) {
      const img = document.createElement('img');
      img.setAttribute('src', src);
      if (alt) {
        img.setAttribute('alt', alt);
      }
      container.appendChild(img);
    }
    return container.innerHTML;
  }
}

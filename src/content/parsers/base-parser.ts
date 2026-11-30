/**
 * BaseParser - Abstract Base Class for Platform Parsers
 *
 * Provides common implementation for the DOM-parsing platform parsers using
 * configuration-driven selectors. Each concrete parser (ChatGPT, Gemini, Grok,
 * Perplexity) extends this class and benefits from shared logic.
 *
 * Design Pattern: Template Method Pattern
 * - Common methods implemented here (getMessageNodes, parseNode, etc.)
 * - Platform-specific behavior via configuration (selectors.json)
 * - Override points available for custom behavior if needed
 */

import type { ChatParser, Conversation, ParsedMessage, ProjectInfo } from './interface';
import type { PlatformSelectors, PlatformKey, TitleConfig } from './config-types';
import { ConfigLoader } from './config-loader';
import { scrollToLoadAll, type ScrollOptions } from '../scroller';

/** Messages shorter than this are too small to judge by length */
const MIN_CHECKED_LENGTH = 200;

/** Below this share of the element's text, an export counts as short */
const MIN_EXPORTED_SHARE = 0.5;

function visibleLength(text: string | null | undefined): number {
  return (text || '').replace(/\s+/g, '').length;
}

/**
 * Warn about messages whose exported HTML holds much less text than the
 * message element itself
 */
function findShortExports(
  nodes: HTMLElement[],
  messages: ParsedMessage[],
  pageText: (node: HTMLElement) => string | null
): string[] {
  const warnings: string[] = [];

  nodes.forEach((node, index) => {
    const shown = visibleLength(pageText(node));
    if (shown < MIN_CHECKED_LENGTH) {
      return;
    }

    const html = messages[index].contentHtml ?? '';
    const exported = visibleLength(new DOMParser().parseFromString(html, 'text/html').body.textContent);
    if (exported < shown * MIN_EXPORTED_SHARE) {
      warnings.push(
        `Message ${index + 1} (${messages[index].role}) exported ${exported} of the ` +
          `${shown} characters on the page.`
      );
    }
  });

  return warnings;
}

/**
 * Abstract base class for all platform parsers
 *
 * Implements ChatParser interface with configuration-driven selectors.
 * Concrete parsers need only extend and call super('platformKey').
 */
export abstract class BaseParser implements ChatParser {
  /** Platform identifier (chatgpt, gemini, grok, perplexity) */
  protected readonly platformKey: PlatformKey;

  /** Platform display name for error messages */
  protected readonly platformName: string;

  /** Hostname pattern for canHandle() */
  protected readonly hostname: string;

  /** Selector configuration for this platform */
  protected readonly selectors: PlatformSelectors;

  protected readonly loadingWarnings: string[] = [];

  /**
   * Create a new parser instance
   *
   * @param platformKey - Platform identifier (chatgpt, gemini, grok, perplexity)
   */
  constructor(platformKey: PlatformKey) {
    this.platformKey = platformKey;

    const loader = ConfigLoader.getInstance();
    const config = loader.getPlatformConfig(platformKey);

    this.hostname = config.hostname;
    this.selectors = config.selectors;

    // Generate display name (capitalize first letter)
    this.platformName =
      platformKey === 'chatgpt'
        ? 'ChatGPT'
        : platformKey.charAt(0).toUpperCase() + platformKey.slice(1);
  }

  /**
   * Check if this parser can handle the given hostname
   *
   * Uses configured hostname pattern for matching.
   *
   * @param hostname - The hostname to check
   * @returns true if hostname matches this platform
   */
  canHandle(hostname: string): boolean {
    if (!hostname) {
      return false;
    }
    const normalizedHostname = hostname.toLowerCase();
    return normalizedHostname.includes(this.hostname);
  }

  /**
   * The text of a message element that its export is expected to hold, for
   * the characters-on-the-page check. A parser that leaves page UI out of a
   * message on purpose (thinking, screen reader labels) leaves it out here.
   */
  protected pageText(node: HTMLElement): string | null {
    return node.textContent;
  }

  /**
   * Read the conversation from the page
   *
   * Scrolls every message into the DOM, parses each one, and flags messages
   * whose export came out much shorter than their element's text - the
   * signature of a selector that stopped matching the message body, which
   * otherwise exports silently as an empty or truncated message.
   */
  async readConversation(): Promise<Conversation> {
    await this.loadAllMessages();

    const nodes = this.getMessageNodes();
    const messages = nodes.map((node) => this.parseNode(node));

    return {
      messages,
      title: this.getTitle(),
      project: this.getProjectInfo(),
      warnings: [...this.loadingWarnings, ...findShortExports(nodes, messages, (node) => this.pageText(node))],
    };
  }

  /**
   * Get project info for the current conversation
   *
   * @returns ProjectInfo if this conversation belongs to a project, null otherwise
   */
  getProjectInfo(): ProjectInfo | null {
    return null;
  }

  /**
   * Load all messages into DOM
   *
   * Scrolls to ensure all messages are loaded (handles virtualization).
   * Throws error if response is currently being generated.
   *
   * @param options - Scroll tuning, forwarded to the scroller
   */
  async loadAllMessages(options: ScrollOptions = {}): Promise<void> {
    this.loadingWarnings.length = 0;
    if (this.isGenerating()) {
      throw new Error(
        `${this.platformName}: Cannot export while response is generating. ` +
          'Please wait until generation completes or click "Stop generating".'
      );
    }

    await scrollToLoadAll({
      // Lets the scroller tell the conversation apart from other scrollers
      // on the page (sidebars, dropdowns) by what it contains
      contentSelector: this.getMessageSelector(),
      ...options,
      onWarning: (warning) => {
        this.loadingWarnings.push(warning);
        options.onWarning?.(warning);
      },
    });
  }

  /**
   * Get a selector matching this platform's message nodes
   *
   * @protected
   * @returns Combined or primary message selector, or undefined if neither is configured
   */
  protected getMessageSelector(): string | undefined {
    const { messages } = this.selectors;
    return messages.combined || messages.primary;
  }

  /**
   * Get all message DOM nodes from the page
   *
   * Uses configuration-driven selectors with fallback support.
   *
   * @returns Array of message HTMLElements
   */
  getMessageNodes(): HTMLElement[] {
    return this.getNodesWithFallback();
  }

  /**
   * Parse a single message node into structured data
   *
   * Extracts role and content using configuration-driven strategies.
   *
   * @param node - HTMLElement representing a single message
   * @returns ParsedMessage with role and contentHtml
   */
  parseNode(node: HTMLElement): ParsedMessage {
    const role = this.extractRole(node);
    const contentHtml = this.extractContent(node, role);

    return {
      role,
      contentHtml,
      // Timestamps not available in DOM for any platform
      timestamp: undefined,
    };
  }

  /**
   * Check if response is currently being generated
   *
   * Uses configured generation selector.
   *
   * @returns true if generation in progress
   */
  isGenerating(): boolean {
    const element = document.querySelector(this.selectors.generation);
    return element !== null;
  }

  /**
   * Get message nodes using fallback selector chain
   *
   * Tries combined selector first, then primary with fallbacks.
   *
   * @protected
   * @returns Array of message HTMLElements
   */
  protected getNodesWithFallback(): HTMLElement[] {
    const { messages } = this.selectors;

    // Use combined selector if available (Gemini, Perplexity)
    if (messages.combined) {
      const nodes = document.querySelectorAll(messages.combined);
      return Array.from(nodes) as HTMLElement[];
    }

    // Use primary + fallback chain (ChatGPT)
    if (messages.primary) {
      const nodes = document.querySelectorAll(messages.primary);
      if (nodes.length > 0) {
        return Array.from(nodes) as HTMLElement[];
      }

      // Try fallbacks
      for (const fallback of messages.fallbacks || []) {
        const fallbackNodes = document.querySelectorAll(fallback);
        if (fallbackNodes.length > 0) {
          return Array.from(fallbackNodes) as HTMLElement[];
        }
      }
    }

    return [];
  }

  /**
   * Extract role from message node
   *
   * Dispatches to appropriate strategy based on configuration.
   *
   * @protected
   * @param node - Message HTMLElement
   * @returns 'user' or 'assistant'
   * @throws Error if role cannot be determined
   */
  protected extractRole(node: HTMLElement): 'user' | 'assistant' {
    const { role } = this.selectors;

    switch (role.strategy) {
      case 'attribute':
        return this.extractRoleByAttribute(node);
      case 'tagname':
        return this.extractRoleByTagName(node);
      case 'combined-selector':
        return this.extractRoleByCombinedSelector(node);
      default:
        throw new Error(
          `${this.platformName}: Unknown role strategy '${role.strategy}'`
        );
    }
  }

  /**
   * Extract role using attribute strategy (ChatGPT)
   *
   * Checks configured attributes for 'user' or 'assistant' value.
   *
   * @private
   * @param node - Message HTMLElement
   * @returns 'user' or 'assistant'
   * @throws Error if no valid role attribute found
   */
  private extractRoleByAttribute(node: HTMLElement): 'user' | 'assistant' {
    const attributes = this.selectors.role.attributes || [];

    for (const attr of attributes) {
      const value = node.getAttribute(attr);
      if (value === 'user' || value === 'assistant') {
        return value;
      }
    }

    // Provide helpful error message
    const availableAttrs = Array.from(node.attributes)
      .map((attr) => `${attr.name}="${attr.value}"`)
      .join(', ');

    throw new Error(
      `${this.platformName}: Cannot determine message role. ` +
        `Expected attribute ${attributes.join(' or ')} with value 'user' or 'assistant'. ` +
        `Found attributes: ${availableAttrs || 'none'}`
    );
  }

  /**
   * Extract role using tagname strategy (Gemini)
   *
   * Determines role from element tag name.
   *
   * @private
   * @param node - Message HTMLElement
   * @returns 'user' or 'assistant'
   * @throws Error if tag name is not recognized
   */
  private extractRoleByTagName(node: HTMLElement): 'user' | 'assistant' {
    const { userTag, assistantTag } = this.selectors.role;
    const tagName = node.tagName.toLowerCase();

    if (tagName === userTag?.toLowerCase()) {
      return 'user';
    }

    if (tagName === assistantTag?.toLowerCase()) {
      return 'assistant';
    }

    // Provide detailed error for debugging
    const nodeInfo = {
      tagName,
      id: node.id || 'none',
      classes: node.className || 'none',
      innerHTML: node.innerHTML.substring(0, 100) + '...',
    };

    throw new Error(
      `${this.platformName}: Cannot determine message role. ` +
        `Expected tag name '${userTag}' or '${assistantTag}'. ` +
        `Found: tagName='${tagName}', id='${nodeInfo.id}', classes='${nodeInfo.classes}'. ` +
        `Content preview: ${nodeInfo.innerHTML}`
    );
  }

  /**
   * Extract role using combined-selector strategy (Perplexity)
   *
   * Matches node against user/assistant CSS selectors using node.matches().
   *
   * @private
   * @param node - Message HTMLElement
   * @returns 'user' or 'assistant'
   * @throws Error if node doesn't match either selector
   */
  private extractRoleByCombinedSelector(node: HTMLElement): 'user' | 'assistant' {
    const { userSelector, assistantSelector } = this.selectors.role;

    if (userSelector && node.matches(userSelector)) {
      return 'user';
    }

    if (assistantSelector && node.matches(assistantSelector)) {
      return 'assistant';
    }

    throw new Error(
      `${this.platformName}: Cannot determine message role. ` +
        `Expected node matching '${userSelector}' or '${assistantSelector}'. ` +
        `Found: tagName='${node.tagName.toLowerCase()}', id='${node.id || 'none'}', ` +
        `classes='${node.className || 'none'}'`
    );
  }

  /**
   * Extract content HTML from message node
   *
   * Uses role-specific selector from configuration.
   *
   * @protected
   * @param node - Message HTMLElement
   * @param role - Message role (determines which selector to use)
   * @returns HTML content string, or empty string if not found
   */
  protected extractContent(node: HTMLElement, role: 'user' | 'assistant'): string {
    const selector = this.selectors.content[role];
    const contentElement = node.querySelector(selector);
    return contentElement?.innerHTML || '';
  }

  /**
   * Build the marker that stands in for a file attached to a message
   *
   * A prompt pasted at length is turned into an attachment, and the file's
   * text is not in the DOM - ChatGPT shows only a name and a download button.
   * The export therefore records that a file was sent and what it was
   * called, rather than dropping the turn.
   *
   * @protected
   * @param label - The attachment's name as the page presents it
   * @returns HTML the converter emits verbatim, brackets and all
   */
  protected buildAttachmentPlaceholder(label: string): string {
    const paragraph = document.createElement('p');
    // Marks this as a literal placeholder so the converter does not escape
    // the brackets into \[File: ...\]
    paragraph.setAttribute('data-export-placeholder', '');
    paragraph.textContent = label ? `[File: ${label}]` : '[File]';
    return paragraph.outerHTML;
  }

  /**
   * Get conversation title using configured strategy
   *
   * Dispatches to appropriate extraction method based on configuration.
   * Returns undefined if title cannot be extracted or config not provided.
   *
   * @returns Title string or undefined
   */
  getTitle(): string | undefined {
    const titleConfig = this.selectors.title;

    // No title configuration - return undefined
    if (!titleConfig) {
      return undefined;
    }

    try {
      switch (titleConfig.strategy) {
        case 'document-title':
          return this.extractTitleFromDocument(titleConfig);
        case 'selector':
          return this.extractTitleFromSelector(titleConfig);
        default:
          console.warn(
            `${this.platformName}: Unknown title strategy '${(titleConfig as TitleConfig).strategy}'`
          );
          return undefined;
      }
    } catch (error) {
      // Log error but don't throw - title is optional
      console.warn(`${this.platformName}: Failed to extract title`, error);
      return undefined;
    }
  }

  /**
   * Extract title from document.title with pattern cleaning
   *
   * Process:
   * 1. Get document.title
   * 2. Remove prefix (e.g., "ChatGPT - ")
   * 3. Remove leading emoji
   * 4. Trim whitespace
   *
   * @private
   * @param config - Title configuration
   * @returns Cleaned title or undefined
   */
  private extractTitleFromDocument(config: TitleConfig): string | undefined {
    let title = document.title;

    if (!title || title.trim() === '') {
      return undefined;
    }

    // Remove prefix (e.g., "ChatGPT - ")
    if (config.prefixPattern) {
      const prefixRegex = new RegExp(config.prefixPattern, 'u');
      title = title.replace(prefixRegex, '');
    }

    // Remove suffix (e.g., " - Grok")
    if (config.suffixPattern) {
      const suffixRegex = new RegExp(config.suffixPattern, 'u');
      title = title.replace(suffixRegex, '');
    }

    // Remove leading emoji
    if (config.emojiPattern) {
      const emojiRegex = new RegExp(config.emojiPattern, 'u');
      title = title.replace(emojiRegex, '');
    }

    title = title.trim();

    return title || undefined;
  }

  /**
   * Extract title from DOM element using selector
   *
   * @private
   * @param config - Title configuration
   * @returns Title text or undefined
   */
  private extractTitleFromSelector(config: TitleConfig): string | undefined {
    if (!config.selector) {
      return undefined;
    }

    const element = document.querySelector(config.selector);

    if (!element) {
      return undefined;
    }

    let title = element.textContent?.trim();

    if (!title) {
      return undefined;
    }

    // Remove leading emoji if pattern provided
    if (config.emojiPattern) {
      const emojiRegex = new RegExp(config.emojiPattern, 'u');
      title = title.replace(emojiRegex, '').trim();
    }

    return title || undefined;
  }
}

/**
 * Gemini Parser
 *
 * Implements ChatParser interface for gemini.google.com platform.
 * Extends BaseParser with configuration-driven selectors.
 *
 * DOM Structure (from samples/README.md):
 * - Messages: <user-query> and <model-response> custom elements
 * - User content: .query-text
 * - Assistant content: .response-container-content
 * - Generating: button[aria-label*="Stop"]
 *
 * Key Characteristics:
 * - Angular framework with custom elements
 * - No Shadow DOM (validated in Phase 3)
 * - Role determined by tag name (simplest strategy)
 *
 * Role Strategy: tagname (user-query, model-response)
 *
 * @see config/selectors.json for current selectors
 * @see samples/README.md for validated selectors and DOM analysis
 */

import { BaseParser } from './base-parser';
import type { Conversation } from './interface';
import { waitForDom } from './dom-wait';
import { reportHtml, sourceLinksHtml } from './report-html';

/** Marks the placeholder left where an interactive visual stood */
const VISUAL_ATTRIBUTE = 'data-export-gemini-visual';

/**
 * Replace the page widgets inside an answer, in place.
 *
 * - `mini-app` is an interactive visual drawn in a cross-origin
 *   `*.scf.usercontent.goog` frame the page cannot read, so the export keeps a
 *   marker where it stood. It has no title in the page (measured 2026-11-30).
 * - `elicitations` (a question with several options) and `follow-up` (one
 *   question with a "yes" button) are follow-up suggestions Gemini shows
 *   under an answer, not part of it. Like `mini-app` and the citation chips,
 *   they carry the class `hide-from-message-actions`.
 */
function replaceAnswerWidgets(root: HTMLElement): void {
  root.querySelectorAll('elicitations, follow-up').forEach(ui => ui.remove());
  root.querySelectorAll('mini-app').forEach(app => {
    const marker = root.ownerDocument.createElement('p');
    marker.setAttribute('data-export-placeholder', '');
    marker.setAttribute(VISUAL_ATTRIBUTE, '');
    marker.textContent = '[Visualization unavailable: Untitled]';
    app.replaceWith(marker);
  });
}

function prepareAnswer(body: HTMLElement): HTMLElement {
  const copy = body.cloneNode(true) as HTMLElement;
  replaceAnswerWidgets(copy);
  return copy;
}

/**
 * Gemini platform parser
 *
 * Configuration-driven parser using BaseParser infrastructure.
 * All parsing logic is inherited from BaseParser with gemini configuration.
 */
export class GeminiParser extends BaseParser {
  constructor() {
    super('gemini');
  }

  protected override extractContent(node: HTMLElement, role: 'user' | 'assistant'): string {
    // The response wrapper also contains its accessible label and thoughts.
    const body = role === 'assistant' ? node.querySelector<HTMLElement>('message-content .markdown') : null;
    if (body) return reportHtml(prepareAnswer(body));
    const copy = node.cloneNode(true) as HTMLElement;
    if (role === 'assistant') replaceAnswerWidgets(copy);
    copy.querySelectorAll('.cdk-visually-hidden, .sr-only, .visually-hidden, model-thoughts').forEach(ui => ui.remove());
    if (role === 'user' && copy.querySelector('.query-text-line')) {
      copy.querySelectorAll('h5').forEach(heading => {
        if (!heading.closest('.query-text-line, .markdown') && /^(?:말씀하신 내용|You said)(?:\s|$)/i.test(heading.textContent?.trim() || '')) heading.remove();
      });
    }
    return super.extractContent(copy, role);
  }

  override async readConversation(): Promise<Conversation> {
    const conversation = await super.readConversation();
    conversation.messages.forEach((message, index) => {
      const count = new DOMParser().parseFromString(message.contentHtml ?? '', 'text/html')
        .querySelectorAll(`[${VISUAL_ATTRIBUTE}]`).length;
      if (count === 0) return;
      const what = count === 1 ? 'a visualization' : `${count} visualizations`;
      const it = count === 1 ? 'it' : 'them';
      conversation.warnings.push(
        `Gemini: message ${index + 1} has ${what} that could not be exported (Gemini renders ${it} in a cross-origin frame).`
      );
    });
    if (!document.querySelector('deep-research-confirmation-widget, deep-research-immersive-panel')) return conversation;
    const initialTitle = document.querySelector('deep-research-immersive-panel toolbar .title-text')?.textContent?.trim();
    const nodes = this.getMessageNodes();
    try {
      for (const [index, node] of nodes.entries()) {
        const card = node.querySelector<HTMLElement>('immersive-entry-chip gem-processing-card.completed');
        if (!card) continue;
        const title = card.querySelector('.card-title')?.textContent?.trim();
        if (!title) throw new Error('Gemini: the research report card has no title.');
        const matchingPanel = () => {
          const panel = document.querySelector('deep-research-immersive-panel');
          return panel?.querySelector('toolbar .title-text')?.textContent?.trim() === title ? panel : null;
        };
        const button = card.querySelector<HTMLButtonElement>('button[aria-label]');
        const previousBody = document.querySelector('deep-research-immersive-panel message-content .markdown');
        const previousText = previousBody?.textContent;
        if (button) {
          button.click();
        } else if (!matchingPanel()) {
          throw new Error(`Gemini: could not open the research report "${title}".`);
        }
        const body = await waitForDom(() => {
          const content = matchingPanel()?.querySelector<HTMLElement>('message-content .markdown');
          // Two completed reports can share a title. An inactive card still
          // has an Open button; wait until its content replaces the old panel.
          if (button && previousBody && content === previousBody && content.textContent === previousText) return null;
          return content?.textContent?.trim() && content.getAttribute('aria-busy') !== 'true' ? content : null;
        }, 10000).catch(() => { throw new Error(`Gemini: the research report "${title}" did not finish loading.`); });
        const panel = matchingPanel()!;
        const sources = panel.querySelector('deep-research-source-lists');
        if (!sources) conversation.warnings.push(`Gemini: the source list for "${title}" is not available.`);
        const html = `${reportHtml(body)}\n${sources ? sourceLinksHtml(sources) : ''}`;
        conversation.messages[index].contentHtml += `\n<section data-export-research-report>${html}</section>`;
      }
      return conversation;
    } finally {
      const currentTitle = document.querySelector('deep-research-immersive-panel toolbar .title-text')?.textContent?.trim();
      if (!initialTitle && currentTitle) {
        document.querySelector<HTMLButtonElement>('button[aria-label="패널 닫기"], button[aria-label="Close panel"]')?.click();
      } else if (initialTitle && currentTitle !== initialTitle) {
        const originalCard = Array.from(document.querySelectorAll('gem-processing-card.completed'))
          .find(card => card.querySelector('.card-title')?.textContent?.trim() === initialTitle);
        originalCard?.querySelector<HTMLButtonElement>('button[aria-label]')?.click();
      }
    }
  }
}

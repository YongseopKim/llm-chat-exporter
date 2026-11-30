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
import type { ArtifactData, Conversation } from './interface';
import { waitForDom } from './dom-wait';
import { reportHtml, sourceLinksHtml } from './report-html';
import { GEMINI_VISUAL_REQUEST } from '../../gemini-visual';

/** Marks the placeholder left where an interactive visual stood; its value names the visual */
const VISUAL_ATTRIBUTE = 'data-export-gemini-visual';

/** The marker a visual keeps until, and unless, its frame hands over its document */
const VISUAL_UNAVAILABLE = '[Visualization unavailable: Untitled]';

const NOT_ANSWERED = 'its frame did not answer '
  + '(reload the Gemini page if the extension was installed or updated after the page was opened)';

/**
 * Ask a visual's frame for its displayed document.
 *
 * The request carries a MessagePort and is addressed to the frame's content
 * origin; the extension's script inside the frame (gemini-visual.ts) answers
 * on the port. A frame that is still loading, or still drawing, is asked
 * again until `timeoutMs` has passed. A port travels once, so every attempt
 * has its own.
 */
function readVisualFrame(frame: HTMLIFrameElement | null, timeoutMs: number): Promise<{ title: string; html: string }> {
  if (!frame) return Promise.reject(new Error('its frame is not on the page'));
  let origin = '';
  try {
    const url = new URL(frame.getAttribute('src') ?? '');
    if (url.protocol === 'https:' && /^[a-z0-9-]+\.scf\.usercontent\.goog$/.test(url.hostname)) origin = url.origin;
  } catch { /* no usable address */ }
  if (!origin) return Promise.reject(new Error('its frame is not a Gemini content frame'));

  return new Promise((resolve, reject) => {
    const ports: MessagePort[] = [];
    let reason = NOT_ANSWERED;
    const settle = (finish: () => void) => {
      clearInterval(retry);
      clearTimeout(limit);
      ports.forEach(port => port.close());
      finish();
    };
    const ask = () => {
      const channel = new MessageChannel();
      ports.push(channel.port1);
      channel.port1.onmessage = (event: MessageEvent) => {
        const reply = event.data as { title?: unknown; html?: unknown; error?: unknown } | null;
        if (typeof reply?.html === 'string' && reply.html.trim()) {
          const html = reply.html;
          settle(() => resolve({ title: typeof reply.title === 'string' ? reply.title : '', html }));
        } else if (typeof reply?.error === 'string') {
          reason = reply.error;
        }
      };
      frame.contentWindow?.postMessage({ type: GEMINI_VISUAL_REQUEST }, origin, [channel.port2]);
    };
    const retry = setInterval(ask, 300);
    const limit = setTimeout(() => settle(() => reject(new Error(reason))), timeoutMs);
    ask();
  });
}

/**
 * Gemini platform parser
 *
 * Configuration-driven parser using BaseParser infrastructure.
 * All parsing logic is inherited from BaseParser with gemini configuration.
 */
export class GeminiParser extends BaseParser {
  /** How long a visual's frame is asked for its document */
  visualTimeoutMs = 5000;

  /** The frame of each visual a marker stands for, by the marker's value */
  private readonly visualFrames = new Map<string, HTMLIFrameElement | null>();

  constructor() {
    super('gemini');
  }

  /**
   * Replace the page widgets inside a copy of an answer, in place.
   *
   * - `mini-app` is an interactive visual drawn in a cross-origin
   *   `*.scf.usercontent.goog` frame the page cannot read. The copy gets a
   *   marker where it stood, and `readConversation` asks the frame of the
   *   same visual in `live` for its document. The page gives the visual no
   *   title; its document has one (measured 2026-11-30).
   * - `elicitations` (a question with several options) and `follow-up` (one
   *   question with a "yes" button) are follow-up suggestions Gemini shows
   *   under an answer, not part of it. Like `mini-app` and the citation chips,
   *   they carry the class `hide-from-message-actions`.
   */
  private replaceAnswerWidgets(copy: HTMLElement, live: HTMLElement): void {
    copy.querySelectorAll('elicitations, follow-up').forEach(ui => ui.remove());
    const apps = Array.from(live.querySelectorAll('mini-app'));
    copy.querySelectorAll('mini-app').forEach((app, index) => {
      const id = `visual-${this.visualFrames.size + 1}`;
      this.visualFrames.set(id, apps[index]?.querySelector('iframe') ?? null);
      const marker = copy.ownerDocument.createElement('p');
      marker.setAttribute('data-export-placeholder', '');
      marker.setAttribute(VISUAL_ATTRIBUTE, id);
      marker.textContent = VISUAL_UNAVAILABLE;
      app.replaceWith(marker);
    });
  }

  protected override extractContent(node: HTMLElement, role: 'user' | 'assistant'): string {
    // The response wrapper also contains its accessible label and thoughts.
    const body = role === 'assistant' ? node.querySelector<HTMLElement>('message-content .markdown') : null;
    if (body) {
      const answer = body.cloneNode(true) as HTMLElement;
      this.replaceAnswerWidgets(answer, body);
      return reportHtml(answer);
    }
    const copy = node.cloneNode(true) as HTMLElement;
    if (role === 'assistant') this.replaceAnswerWidgets(copy, node);
    copy.querySelectorAll('.cdk-visually-hidden, .sr-only, .visually-hidden, model-thoughts').forEach(ui => ui.remove());
    if (role === 'user' && copy.querySelector('.query-text-line')) {
      copy.querySelectorAll('h5').forEach(heading => {
        if (!heading.closest('.query-text-line, .markdown') && /^(?:말씀하신 내용|You said)(?:\s|$)/i.test(heading.textContent?.trim() || '')) heading.remove();
      });
    }
    return super.extractContent(copy, role);
  }

  /**
   * Export each visual as an artifact and point its marker at the file.
   *
   * A visual whose frame does not hand over its document keeps the
   * "unavailable" marker and adds a warning that says why.
   */
  private async exportVisuals(conversation: Conversation): Promise<void> {
    const artifacts: ArtifactData[] = [];
    const names = new Set<string>();
    for (const [index, message] of conversation.messages.entries()) {
      const ids = Array.from(
        new DOMParser().parseFromString(message.contentHtml ?? '', 'text/html').querySelectorAll(`[${VISUAL_ATTRIBUTE}]`),
        marker => marker.getAttribute(VISUAL_ATTRIBUTE) ?? ''
      );
      for (const id of ids) {
        try {
          const visual = await readVisualFrame(this.visualFrames.get(id) ?? null, this.visualTimeoutMs);
          const stem = visual.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'visualization';
          let filename = `${stem}.html`;
          for (let number = 2; names.has(filename); number++) filename = `${stem}-${number}.html`;
          names.add(filename);
          artifacts.push({ title: filename, version: 'rendered', content: visual.html });
          // Only this marker's text changes; the rest of the message stays byte for byte.
          const text = document.createElement('p');
          text.textContent = `[Artifact: ${filename}]`;
          message.contentHtml = (message.contentHtml ?? '').replace(
            new RegExp(`(<p\\b[^>]*\\s${VISUAL_ATTRIBUTE}="${id}"[^>]*>)[^<]*(?=</p>)`),
            (_match, open: string) => open + text.innerHTML
          );
        } catch (error) {
          conversation.warnings.push(
            `Gemini: a visualization in message ${index + 1} could not be exported: ${(error as Error).message}.`
          );
        }
      }
    }
    if (artifacts.length) conversation.artifacts = [...(conversation.artifacts ?? []), ...artifacts];
  }

  override async readConversation(): Promise<Conversation> {
    this.visualFrames.clear();
    const conversation = await super.readConversation();
    await this.exportVisuals(conversation);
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

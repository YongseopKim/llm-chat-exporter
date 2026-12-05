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
import { GEMINI_VISUAL_REQUEST, inertDocument } from '../../gemini-visual';
import { readGeneratedFile } from './generated-files';

/** Marks the placeholder left where an interactive visual stood; its value names the visual */
const VISUAL_ATTRIBUTE = 'data-export-gemini-visual';
const PDF_ATTRIBUTE = 'data-export-gemini-pdf';
const PDF_CARD_CONTENT = 'generated-pdf-preview, .file-name-lr[title$=".pdf" i]';
const PREVIEW_CLOSE = 'button[aria-label="닫기"], button[aria-label="Close"]';
/** Screen reader labels and thinking, which a message's export leaves out */
const PAGE_UI = '.cdk-visually-hidden, .sr-only, .visually-hidden, model-thoughts';

/** The marker a visual keeps until, and unless, its frame hands over its document */
const visualUnavailable = (title: string) => `[Visualization unavailable: ${title || 'Untitled'}]`;

/**
 * The elements that hold a visual's content frame, in page order: an
 * interactive visual (`mini-app`), and an HTML report shown in the answer
 * (`immersive-entry-chip` whose inline preview holds the frame, measured
 * 2026-12-01). A research report's chip holds a card and no frame; it is
 * left to `readConversation`.
 */
function visualHosts(root: Element): Element[] {
  return Array.from(root.querySelectorAll('mini-app, immersive-entry-chip'))
    .filter(host => host.localName === 'mini-app' || host.querySelector('web-preview iframe') || canvasOpenButton(host));
}

function canvasOpenButton(host: Element): HTMLButtonElement | null {
  const card = host.querySelector('gem-processing-card.completed');
  return card?.querySelector('[data-mat-icon-name="code_blocks"]')
    ? card.querySelector('.open-button button:not(:disabled)') : null;
}

function pdfCards(root: Element): Element[] {
  return Array.from(root.querySelectorAll('generated-file')).filter(card => card.querySelector(PDF_CARD_CONTENT));
}

/** How a visual's frame is asked: for how long, how often, and when a silent one is loaded again */
interface VisualTiming { timeoutMs: number; reloadAfterMs: number; retryMs: number }

/**
 * A visual's frame as it is on the page now, and the content origin its
 * address names ('' when it is not a Gemini content frame). Looked up at
 * every use: Gemini replaces the iframe when it loads again.
 */
function contentFrame(host: Element | null): { frame: HTMLIFrameElement | null; origin: string } {
  const frame = host?.querySelector('iframe') ?? null;
  let origin = '';
  try {
    const url = new URL(frame?.getAttribute('src') ?? '');
    if (url.protocol === 'https:' && /^[a-z0-9-]+\.scf\.usercontent\.goog$/.test(url.hostname)) origin = url.origin;
  } catch { /* no usable address */ }
  return { frame, origin };
}

/**
 * Ask a visual (`host` is the element `visualHosts` found) for its displayed document.
 *
 * The request carries a MessagePort and is addressed to the frame's content
 * origin; the extension's script inside the frame (gemini-visual.ts) answers
 * on the port. A frame that is still loading, or still drawing, is asked
 * again until `timeoutMs` has passed. A port travels once, so every attempt
 * has its own.
 *
 * A frame in which nothing answers for `reloadAfterMs` is taken not to hold
 * that script: it loaded before the extension could put one in (the page was
 * open when the extension was installed or updated), and nothing can be
 * injected into its blob: document afterwards. Such a frame is loaded again,
 * once; for one that was only slow to load, that costs a redraw. Measured
 * 2026-11-30, three times in a row: Gemini then removes the element holding
 * the frame and adds a new iframe (154 to 279 ms later), which shows the same
 * view and answered 360 to 487 ms after the reload. The new frame has the
 * full `timeoutMs` to answer.
 */
function readVisualFrame(host: Element | null, timing: VisualTiming): Promise<{ title: string; html: string }> {
  const first = contentFrame(host);
  if (!first.frame) return Promise.reject(new Error('its frame is not on the page'));
  if (!first.origin) return Promise.reject(new Error('its frame is not a Gemini content frame'));

  return new Promise((resolve, reject) => {
    const ports: MessagePort[] = [];
    let reason = 'its frame did not answer';
    // Whether the script in the frame has answered at all, drawn or not
    let heard = false;
    const settle = (finish: () => void) => {
      clearInterval(retry);
      clearTimeout(reload);
      clearTimeout(limit);
      ports.forEach(port => port.close());
      finish();
    };
    const giveUp = () => settle(() => reject(new Error(reason)));
    const ask = () => {
      const { frame, origin } = contentFrame(host);
      // Nothing to ask between the frame Gemini removed and the one it adds
      if (!frame?.contentWindow || !origin) return;
      const channel = new MessageChannel();
      ports.push(channel.port1);
      channel.port1.onmessage = (event: MessageEvent) => {
        const reply = event.data as { title?: unknown; html?: unknown; error?: unknown } | null;
        if (typeof reply?.html === 'string' && reply.html.trim()) {
          // The visual's own scripts hold this port too and may be the ones answering
          try {
            const html = inertDocument(reply.html);
            settle(() => resolve({ title: typeof reply.title === 'string' ? reply.title : '', html }));
          } catch (error) {
            settle(() => reject(error as Error));
          }
        } else if (typeof reply?.error === 'string') {
          heard = true;
          reason = reply.error;
        }
      };
      frame.contentWindow.postMessage({ type: GEMINI_VISUAL_REQUEST }, origin, [channel.port2]);
    };
    const retry = setInterval(ask, timing.retryMs);
    let limit = setTimeout(giveUp, timing.timeoutMs);
    const reload = setTimeout(() => {
      if (heard) return;
      const { frame, origin } = contentFrame(host);
      const src = frame?.getAttribute('src');
      if (!frame || !origin || !src) return;
      frame.setAttribute('src', src);
      reason = 'its frame did not answer, also after it was loaded again (reloading the Gemini page may help)';
      clearTimeout(limit);
      limit = setTimeout(giveUp, timing.timeoutMs);
    }, timing.reloadAfterMs);
    ask();
  });
}

/** Open only this preview's export menu and read its local PDF option. */
async function readPdf(card: Element, title: string): Promise<ArtifactData> {
  // The preview mounts before its toolbar, and aria-controls can appear only
  // after opening. Reacquire the toolbar if Gemini replaces the preview.
  const trigger = () => card.querySelector<HTMLButtonElement>('generated-pdf-preview button[aria-haspopup]');
  const ready = await waitForDom(() => {
    const button = trigger();
    return button?.isConnected && !button.disabled && button.getAttribute('aria-disabled') !== 'true' ? button : null;
  }, 10000).catch(() => { throw new Error('its export menu is unavailable'); });
  const doc = card.ownerDocument;
  const focus = doc.activeElement as HTMLElement | null;
  const isOpen = () => trigger()?.getAttribute('aria-expanded') === 'true';
  const menu = () => doc.getElementById(trigger()?.getAttribute('aria-controls') || '');
  const wasOpen = isOpen();
  try {
    if (!wasOpen) ready.click();
    const control = await waitForDom(() => isOpen()
      ? menu()?.querySelector<HTMLElement>('gem-menu-item[role="menuitem"][value="download_pdf"]:not([aria-disabled="true"])') ?? null
      : null, 10000
    ).catch(() => { throw new Error('its export menu did not show a PDF download'); });
    return await readGeneratedFile({ title, control }, 'Gemini');
  } finally {
    if (!wasOpen && isOpen()) {
      menu()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } else if (wasOpen && !isOpen() && trigger()?.isConnected) {
      trigger()!.click();
    }
    if (focus?.isConnected) focus.focus({ preventScroll: true });
  }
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

  /** After how long a frame in which nothing has answered is loaded again */
  visualReloadAfterMs = 1500;

  /** How often a visual's frame is asked again */
  visualRetryMs = 300;

  /** The element holding each visual a marker stands for, by the marker's value */
  private readonly visualHosts = new Map<string, Element | null>();
  private readonly pdfPreviews = new Map<string, { title: string; card: Element }>();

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
   * - An HTML report Gemini made is an `immersive-entry-chip` in the answer:
   *   a title bar (title, saved state, version and export buttons) over an
   *   inline preview in the same kind of frame, whose document answered the
   *   same request (measured 2026-12-01). It is exported like a visual; its
   *   marker names the title the page shows.
   * - `elicitations` (a question with several options) and `follow-up` (one
   *   question with a "yes" button) are follow-up suggestions Gemini shows
   *   under an answer, not part of it. Like `mini-app` and the citation chips,
   *   they carry the class `hide-from-message-actions`.
   */
  private replaceAnswerWidgets(copy: HTMLElement, live: HTMLElement): void {
    copy.querySelectorAll('elicitations, follow-up').forEach(ui => ui.remove());
    const hosts = visualHosts(live);
    visualHosts(copy).forEach((host, index) => {
      const id = `visual-${this.visualHosts.size + 1}`;
      this.visualHosts.set(id, hosts[index] ?? null);
      const marker = copy.ownerDocument.createElement('p');
      marker.setAttribute('data-export-placeholder', '');
      marker.setAttribute(VISUAL_ATTRIBUTE, id);
      marker.textContent = visualUnavailable(host.querySelector('inline-preview .title, .card-title')?.textContent?.trim() ?? '');
      host.replaceWith(marker);
    });
  }

  private replacePdfPreviews(copy: HTMLElement, live: HTMLElement): void {
    const cards = pdfCards(live);
    pdfCards(copy).forEach((card, index) => {
      const original = cards[index];
      if (!original) return;
      const name = original.querySelector('.title[title], .file-name-lr[title]')?.getAttribute('title')?.trim()
        || original.querySelector('iframe[title]')?.getAttribute('title')?.trim()
        || 'Gemini document';
      const title = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
      const id = `pdf-${this.pdfPreviews.size + 1}`;
      this.pdfPreviews.set(id, { title, card: original });
      const marker = copy.ownerDocument.createElement('p');
      marker.setAttribute('data-export-placeholder', '');
      marker.setAttribute(PDF_ATTRIBUTE, id);
      marker.textContent = `[Artifact: ${title}]`;
      card.replaceWith(marker);
    });
  }

  private async exportPdfFiles(conversation: Conversation): Promise<void> {
    if (!this.pdfPreviews.size) return;
    for (const message of conversation.messages) {
      const html = new DOMParser().parseFromString(message.contentHtml ?? '', 'text/html');
      const markers = html.querySelectorAll(`[${PDF_ATTRIBUTE}]`);
      if (!markers.length) continue;
      for (const marker of markers) {
        const file = this.pdfPreviews.get(marker.getAttribute(PDF_ATTRIBUTE) || '');
        if (!file) continue;
        const open = file.card.querySelector<HTMLButtonElement>('.open-button button:not(:disabled)');
        const focus = file.card.ownerDocument.activeElement as HTMLElement | null;
        try {
          open?.click();
          const artifact = await readPdf(file.card, file.title);
          (conversation.artifacts ??= []).push(artifact);
          marker.textContent = `[Artifact: ${artifact.title}]`;
        } catch (error) {
          conversation.warnings.push(`Gemini: could not export PDF "${file.title}": ${(error as Error).message}`);
        } finally {
          if (open) file.card.querySelector('generated-pdf-preview')?.querySelector<HTMLButtonElement>(PREVIEW_CLOSE)?.click();
          if (focus?.isConnected) focus.focus({ preventScroll: true });
        }
      }
      message.contentHtml = html.body.innerHTML;
    }
  }

  /**
   * Thinking is not exported, so it is not answer text the export missed
   * (2026-12-01: 982 of an answer's 1,314 characters were thinking steps).
   */
  protected override pageText(node: HTMLElement): string | null {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(`${PAGE_UI}, spark-thinking-steps`).forEach(ui => ui.remove());
    return copy.textContent;
  }

  protected override extractContent(node: HTMLElement, role: 'user' | 'assistant'): string {
    // The response wrapper also contains its accessible label and thoughts.
    const body = role === 'assistant' ? node.querySelector<HTMLElement>('message-content .markdown') : null;
    if (body) {
      const answer = body.cloneNode(true) as HTMLElement;
      this.replacePdfPreviews(answer, body);
      this.replaceAnswerWidgets(answer, body);
      return reportHtml(answer);
    }
    const copy = node.cloneNode(true) as HTMLElement;
    if (role === 'assistant') {
      this.replacePdfPreviews(copy, node);
      this.replaceAnswerWidgets(copy, node);
    }
    copy.querySelectorAll(PAGE_UI).forEach(ui => ui.remove());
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
        const host = this.visualHosts.get(id) ?? null;
        const open = host && canvasOpenButton(host);
        const focus = host?.ownerDocument.activeElement as HTMLElement | null;
        try {
          if (open) {
            open.click();
            await waitForDom(() => contentFrame(host).origin || null);
          }
          const visual = await readVisualFrame(host, {
            timeoutMs: this.visualTimeoutMs, reloadAfterMs: this.visualReloadAfterMs, retryMs: this.visualRetryMs,
          });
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
        } finally {
          if (open) {
            host?.querySelector('inline-preview')?.querySelector<HTMLButtonElement>(PREVIEW_CLOSE)?.click();
            if (focus?.isConnected) focus.focus({ preventScroll: true });
          }
        }
      }
    }
    if (artifacts.length) conversation.artifacts = [...(conversation.artifacts ?? []), ...artifacts];
  }

  override async readConversation(): Promise<Conversation> {
    this.visualHosts.clear();
    this.pdfPreviews.clear();
    const conversation = await super.readConversation();
    await this.exportPdfFiles(conversation);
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

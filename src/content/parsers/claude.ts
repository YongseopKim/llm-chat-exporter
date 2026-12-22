/**
 * Claude Parser
 *
 * Reads the conversation from the API claude.ai's own web app loads it from,
 * not from the rendered page:
 *   GET /api/organizations/<org>/chat_conversations/<id>
 *       ?tree=True&rendering_mode=messages&render_all_tools=true
 *
 * WHY NOT THE DOM:
 * Claude renders a virtualized list behind a paginated "Load earlier
 * messages" button and hides thinking and tool steps in collapsed blocks that
 * only inline styles tell apart. Each of those had to be reverse-engineered
 * from the page and each broke silently: on 2026-09-24 a new app-shell style
 * (`--desktop-top-bar-row-height: 0px`) made every assistant turn of seven
 * live conversations export as an empty string. The API returns the same
 * conversation the page shows, as Markdown, with nothing to scroll or guess.
 *
 * The request goes to claude.ai itself with the user's own session - the
 * same request the page makes - so no data leaves the browser.
 *
 * Response shape measured on 2026-09-24:
 * - `chat_messages` holds every branch; the page shows the one ending at
 *   `current_leaf_message_uuid`, walked back through `parent_message_uuid`
 * - assistant `content` interleaves thinking, tool_use, tool_result and text
 *   blocks; only text is what the page shows as the answer
 * - text blocks carry `citations` whose offsets index into that block's text
 *
 * Two tool calls are part of what the page shows (measured 2026-10-03):
 * - AskUserQuestion: the question card and the option the user picked,
 *   which is a turn of the conversation inside the assistant message
 * - Projects `project_write` with `present_to_user`: a file card after the
 *   answer; the file's text is in the project, not in the conversation
 */

import type {
  ArtifactData,
  ChatParser,
  Conversation,
  ParsedMessage,
  ProjectInfo,
} from './interface';
import { htmlToMarkdown } from '../converter';
import { waitForDom } from './dom-wait';
import { reportHtml, sourceLinksHtml } from './report-html';
import { isVisualizationCall, readClaudeVisualizations } from './claude-visualizations';
import type { PageMessageCitations } from '../../claude-page-citations';
import { generatedFiles, readGeneratedFile, downloadControl, fileCardDownload } from './generated-files';
import { findScrollContainer, scrollToLoadAll, waitForStable } from '../scroller';

const HOSTNAME = 'claude.ai';

/** Present on the message being streamed; the API has no in-progress flag */
const GENERATING_SELECTOR = '[data-is-streaming="true"]';

const CONVERSATION_PATH = /^\/chat\/([^/?#]+)/;

/** Cookie in which claude.ai records the organization the page is using */
const ACTIVE_ORG_COOKIE = 'lastActiveOrg';

const DOC_CARD = '[data-testid="frame-card-open"]';
const DOC_PANEL = '[role="region"][aria-label^="Artifact panel:"]';
const ACTIVITY_PANEL = '[data-testid="activity-panel"]';
const ACTIVITY_TOGGLE = 'button[data-chorus-callout="activity-panel"]';
const ACTIVITY_DOC_CARD = `${ACTIVITY_PANEL} [data-tab-section] button[data-opens-artifact]:has([data-artifact-mark="document"])`;

function docFrameId(address: string | null | undefined): string | undefined {
  if (!address) return undefined;
  try {
    const url = new URL(address, document.location.origin);
    return url.origin === document.location.origin
      ? url.pathname.match(/^\/code\/artifact\/([0-9a-f-]+)$/i)?.[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Claude Docs documents the conversation created, by ID, with their names
 *
 * Measured 2026-12-05: each `<connector>__Claude_Docs__batch` call that made a
 * document returns text starting with JSON that holds
 * `"created":{"verdict":"allow","minted":"<uuid>","bound":true}`, and the call's
 * input names it in `container.create.name`. The page's card list is not
 * enough on its own: an export once left 4 of 13 documents out with no trace.
 */
function createdClaudeDocs(branch: ApiMessage[]): Map<string, string> {
  const docs = new Map<string, string>();
  for (const message of branch) {
    const calls = new Map((message.content ?? [])
      .filter(block => block.type === 'tool_use' && block.id)
      .map(block => [block.id as string, block]));
    for (const block of message.content ?? []) {
      if (block.type !== 'tool_result' || block.is_error || !/Claude_Docs__batch$/.test(block.name ?? '')) continue;
      const output = resultText(block);
      const id = output.match(/"created":\{[^{}]*"minted":"([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"/i)?.[1];
      if (!id || docs.has(id)) continue;
      const container = calls.get(block.tool_use_id ?? '')?.input?.container as { create?: { name?: unknown } } | undefined;
      const name = container?.create?.name;
      docs.set(id, typeof name === 'string' && name.trim() ? name.trim() : id);
    }
  }
  return docs;
}

function artifactCardTitle(card: Element): string | undefined {
  return card.getAttribute('aria-label')?.replace(/^View /, '').trim()
    || card.querySelector(':scope > span.truncate')?.textContent?.trim();
}

/** The activity list keeps documents whose chat cards have scrolled out of the DOM. */
async function openArtifactCard(card: HTMLElement): Promise<void> {
  const activity = card.closest(ACTIVITY_PANEL);
  if (!activity?.hasAttribute('inert')) {
    card.click();
    return;
  }
  const doc = card.ownerDocument;
  const toggle = doc.querySelector<HTMLButtonElement>(ACTIVITY_TOGGLE);
  if (!toggle || toggle.getAttribute('aria-pressed') !== 'false') {
    throw new Error('the activity panel is unavailable');
  }
  const id = docFrameId(card.getAttribute('data-opens-artifact'));
  toggle.click();
  try {
    const mounted = await waitForDom(() => Array.from(doc.querySelectorAll<HTMLElement>(ACTIVITY_DOC_CARD))
      .find(candidate => !candidate.closest('[inert]') && docFrameId(candidate.getAttribute('data-opens-artifact')) === id) ?? null
    ).catch(() => { throw new Error('the document did not appear in the activity panel'); });
    mounted.click();
  } finally {
    if (toggle.getAttribute('aria-pressed') === 'true') toggle.click();
  }
}

/** The query the web app uses: every branch, with content split into blocks */
const CONVERSATION_QUERY = 'tree=True&rendering_mode=messages&render_all_tools=true';

const ARTIFACT_TOOL = 'artifacts';

const QUESTION_TOOL = 'AskUserQuestion';

const PROJECT_TOOL = 'Projects';

interface ApiSource {
  url?: string;
  title?: string;
}

interface ApiCitation extends ApiSource {
  end_index?: number;
  sources?: ApiSource[];
}

interface ApiBlock {
  type: string;
  text?: string;
  citations?: ApiCitation[];
  name?: string;
  input?: Record<string, unknown>;
  /** tool_use: its id; tool_result: the id of the call it answers */
  id?: string;
  tool_use_id?: string;
  /** tool_result output */
  content?: Array<{ type: string; text?: string }>;
  is_error?: boolean;
}

interface ApiQuestion {
  question?: string;
  options?: Array<{ label?: string; description?: string }>;
}

/** A file written to the project and shown as a card */
interface ProjectFile {
  path: string;
  docId: string;
}

interface ApiFile {
  file_name?: string;
  file_type?: string;
  extracted_content?: string;
}

interface ApiMessage {
  uuid: string;
  parent_message_uuid?: string;
  sender: 'human' | 'assistant';
  created_at?: string;
  content?: ApiBlock[];
  attachments?: ApiFile[];
  files?: ApiFile[];
}

interface ApiConversation {
  name?: string;
  project_uuid?: string | null;
  current_leaf_message_uuid?: string;
  chat_messages: ApiMessage[];
}

function apiGet(path: string): Promise<Response> {
  return fetch(new URL(path, document.location.origin).href, { credentials: 'include' });
}

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match && match[1] ? decodeURIComponent(match[1]) : null;
}

function stringField(input: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = input?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The messages of the branch the page shows, oldest first */
function currentBranch(conversation: ApiConversation): ApiMessage[] {
  const byId = new Map(conversation.chat_messages.map((message) => [message.uuid, message]));
  const branch: ApiMessage[] = [];

  let message = byId.get(conversation.current_leaf_message_uuid ?? '');
  while (message && branch.length < byId.size) {
    branch.push(message);
    message = byId.get(message.parent_message_uuid ?? '');
  }

  return branch.reverse();
}

/**
 * Numbers a turn's cited sources by URL, in order of first citation
 *
 * Rendered as Markdown reference definitions, so plain text reads "[1]" with
 * the URL listed under the turn and a Markdown viewer turns markers into links.
 */
class SourceList {
  private readonly numbers = new Map<string, number>();
  private readonly definitions: string[] = [];

  number(source: ApiSource): number | null {
    if (!source.url) {
      return null;
    }
    const known = this.numbers.get(source.url);
    if (known !== undefined) {
      return known;
    }

    const next = this.numbers.size + 1;
    this.numbers.set(source.url, next);
    const title = (source.title || source.url).replace(/"/g, '\\"');
    this.definitions.push(`[${next}]: ${source.url} "${title}"`);
    return next;
  }

  render(): string {
    return this.definitions.join('\n');
  }
}

/** A text block with a marker after each cited span */
function citedText(block: ApiBlock, sources: SourceList): string {
  const text = block.text ?? '';
  const markers = new Map<number, Set<number>>();

  const citations = (block.citations ?? [])
    .filter((c) => typeof c.end_index === 'number' && c.end_index >= 0 && c.end_index <= text.length)
    .sort((a, b) => (a.end_index as number) - (b.end_index as number));

  for (const citation of citations) {
    const cited = citation.sources?.length ? citation.sources : [citation];
    for (const source of cited) {
      const number = sources.number(source);
      if (number !== null) {
        const at = citation.end_index as number;
        markers.set(at, (markers.get(at) ?? new Set()).add(number));
      }
    }
  }

  let result = '';
  let cursor = 0;
  for (const [at, numbers] of markers) {
    result += `${text.slice(cursor, at)} ${[...numbers].map((n) => `[${n}]`).join('')}`;
    cursor = at;
  }
  return result + text.slice(cursor);
}

/**
 * Replays artifact commands so the latest version can be exported whole
 *
 * `create` and `rewrite` carry the full content; `update` replaces one
 * string in the previous version.
 */
class ArtifactHistory {
  private readonly artifacts = new Map<string, { title: string; content: string; versions: number }>();
  private latestId: string | null = null;

  /** Apply one command and return the artifact's title */
  apply(input: Record<string, unknown> | undefined): string {
    const id = stringField(input, 'id') ?? 'artifact';
    const previous = this.artifacts.get(id);
    const title = stringField(input, 'title') ?? previous?.title ?? 'Artifact';

    let content = previous?.content ?? '';
    if (input?.command === 'update') {
      const oldText = stringField(input, 'old_str');
      const newText = typeof input.new_str === 'string' ? input.new_str : '';
      if (oldText) {
        content = content.replace(oldText, () => newText);
      }
    } else if (typeof input?.content === 'string') {
      content = input.content;
    }

    this.artifacts.set(id, { title, content, versions: (previous?.versions ?? 0) + 1 });
    this.latestId = id;
    return title;
  }

  latest(): ArtifactData | null {
    const artifact = this.latestId === null ? undefined : this.artifacts.get(this.latestId);
    return artifact
      ? { title: artifact.title, version: `v${artifact.versions}`, content: artifact.content }
      : null;
  }
}

function resultText(result: ApiBlock | undefined): string {
  return (result?.content ?? []).map((part) => part.text ?? '').join('\n').trim();
}

/**
 * The option picked for each question, read from AskUserQuestion's result
 *
 * The result reads: Your questions have been answered: "<question>"="<answer>",
 * "<question>"="<answer>". You can now continue ... An answer can hold quotes
 * and commas, so each one runs up to where the next question starts.
 */
function pickedAnswers(text: string, questions: string[]): Array<string | undefined> {
  const starts = questions.map((question) => text.indexOf(`"${question}"="`));
  return questions.map((question, index) => {
    if (starts[index] < 0) {
      return undefined;
    }
    const from = starts[index] + question.length + 4;
    const next = starts.slice(index + 1).find((start) => start > from);
    const answer =
      next === undefined
        ? text.slice(from, text.lastIndexOf('"'))
        : text.slice(from, next).replace(/",\s*$/, '');
    return answer || undefined;
  });
}

/**
 * A question Claude asked and the answer the user picked
 *
 * When the answer cannot be picked out, the tool's result is kept as written
 * rather than guessed at.
 */
function questionMarkdown(input: Record<string, unknown> | undefined, result: ApiBlock | undefined): string {
  const questions = (Array.isArray(input?.questions) ? input.questions : []) as ApiQuestion[];
  const text = resultText(result);
  const answers = pickedAnswers(text, questions.map((question) => question.question ?? ''));

  return questions
    .map((question, index) =>
      [
        `[Question: ${question.question ?? ''}]`,
        ...(question.options ?? []).map(
          (option) => `- ${option.label ?? ''}${option.description ? `: ${option.description}` : ''}`
        ),
        `[User answer: ${answers[index] ?? (text || 'no answer')}]`,
      ].join('\n')
    )
    .join('\n\n');
}

/** The project file a successful, presented `project_write` call wrote */
function presentedProjectFile(call: ApiBlock, result: ApiBlock | undefined): ProjectFile | null {
  if (call.input?.method !== 'project_write' || call.input?.present_to_user !== true || !result || result.is_error) {
    return null;
  }
  try {
    const written = JSON.parse(resultText(result)) as { path?: string; doc_uuid?: string };
    const path = written.path || stringField(call.input, 'path');
    return path && written.doc_uuid ? { path, docId: written.doc_uuid } : null;
  } catch {
    return null;
  }
}

function userMarkdown(message: ApiMessage, warnings: string[]): string {
  const parts = (message.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => (block.text ?? '').trim());

  for (const file of message.attachments ?? []) {
    parts.push(`[File: ${file.file_name || 'Pasted text'}]`);
    // Claude represents a pasted prompt as an unnamed text attachment.
    if (file.file_name === '' && file.file_type === 'txt') {
      if (typeof file.extracted_content === 'string' && file.extracted_content.length) parts.push(file.extracted_content);
      else warnings.push('Claude: the conversation did not return the body of a pasted prompt.');
    }
  }
  for (const file of message.files ?? []) {
    parts.push(`[File: ${file.file_name || 'Pasted text'}]`);
  }

  return parts.filter((part) => part !== '').join('\n\n');
}

function assistantMarkdown(
  message: ApiMessage,
  artifacts: ArtifactHistory,
  projectFiles: ProjectFile[],
  visualizations: Map<{ name?: string; input?: Record<string, unknown> }, string>
): string {
  const sources = new SourceList();
  const parts: string[] = [];
  const results = new Map(
    (message.content ?? [])
      .filter((block) => block.type === 'tool_result' && block.tool_use_id)
      .map((block) => [block.tool_use_id as string, block])
  );
  const presented: ProjectFile[] = [];

  for (const block of message.content ?? []) {
    if (block.type === 'text') {
      parts.push(citedText(block, sources).trim());
    } else if (block.type === 'tool_use' && block.name === ARTIFACT_TOOL) {
      parts.push(`[Artifact: ${artifacts.apply(block.input)}]`);
    } else if (block.type === 'tool_use' && isVisualizationCall(block.name)) {
      const marker = visualizations.get(block);
      if (marker) parts.push(marker);
    } else if (block.type === 'tool_use' && block.name === QUESTION_TOOL) {
      parts.push(questionMarkdown(block.input, results.get(block.id ?? '')));
    } else if (block.type === 'tool_use' && block.name === PROJECT_TOOL) {
      const file = presentedProjectFile(block, results.get(block.id ?? ''));
      if (file) presented.push(file);
    }
  }
  // The page shows presented files as cards after the answer's text
  parts.push(...presented.map((file) => `[Artifact: ${file.path}]`));
  projectFiles.push(...presented);
  parts.push(sources.render());

  return parts.filter((part) => part !== '').join('\n\n');
}

/** An answer that searched the web but whose text carries no citations */
function lacksCitations(message: ApiMessage): boolean {
  const blocks = message.content ?? [];
  return message.sender === 'assistant'
    && blocks.some(block => block.type === 'tool_use' && /^web_?(?:search|fetch)$/i.test(block.name ?? ''))
    && !blocks.some(block => block.type === 'text' && block.citations?.length);
}

/**
 * Fill the citations the conversation API omitted from the message objects
 * the page renders (see claude-page-citations.ts). A block takes the page's
 * citations only when its text is identical, so their spans index this text.
 * The page's list holds every row's messages, so an answer whose row is not
 * mounted is filled too; one the page does not hold keeps its missing sources.
 */
async function fillPageCitations(branch: ApiMessage[]): Promise<Set<string>> {
  // Answers the page holds with the same text and no sources at all: they
  // searched and cited nothing, so no source is missing from the export.
  const citedNothing = new Set<string>();
  if (!branch.some(lacksCitations)) return citedNothing;
  let response: { success?: boolean; messages?: PageMessageCitations[] } | undefined;
  try {
    response = await chrome.runtime.sendMessage({ type: 'READ_CLAUDE_CITATIONS' });
  } catch {
    return citedNothing;
  }
  if (!response?.success || !Array.isArray(response.messages)) return citedNothing;
  const pages = new Map(response.messages.map(page => [page.uuid, page]));
  for (const message of branch.filter(lacksCitations)) {
    const page = pages.get(message.uuid);
    if (!page) continue;
    const texts = (message.content ?? []).filter(block => block.type === 'text');
    texts.forEach((block, index) => {
      const source = page.blocks[index];
      if (source && source.text === block.text && !block.citations?.length) block.citations = source.citations;
    });
    if (page.blocks.length === texts.length && page.blocks.every((source, index) => source.text === texts[index].text && !source.citations?.length)) {
      citedNothing.add(message.uuid);
    }
  }
  return citedNothing;
}

// Rendered chips have no Markdown offsets. Match their preceding text to one
// position within the same answer, retaining offsets into the unmodified text.
function citationContext(text: string) {
  let normalized = '';
  const offsets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (/[\s*_`~\u200b]/.test(char)) continue;
    normalized += char.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    offsets.push(i + 1);
  }
  return { normalized, offsets };
}

function fillVisibleCitations(branch: ApiMessage[]): string[] {
  const messages = new Map(branch.filter(message => message.sender === 'assistant').map(message => [message.uuid, message]));
  const warnings = new Set<string>();
  for (const row of document.querySelectorAll('article[data-perf-row="assistant"][data-of]')) {
    const chips = row.querySelectorAll('[data-testid="assistant-message"] [data-citations]');
    if (!chips.length) continue;
    const message = messages.get(row.getAttribute('data-of')!);
    const blocks = (message?.content ?? []).filter(block => block.type === 'text' && block.text);
    const indexed = blocks.map(block => ({ block, ...citationContext(block.text!) }));
    for (const chip of chips) {
      if (chip.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
      const paragraph = chip.closest('p, li, td, blockquote, .standard-markdown');
      if (!paragraph) continue;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.setEndBefore(chip);
      const before = range.cloneContents();
      before.querySelectorAll('[data-citations]').forEach(node => node.remove());
      const context = citationContext(before.textContent || '').normalized.slice(-48);
      for (const link of chip.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        if (!/^https?:\/\//i.test(link.getAttribute('href') || '') || !link.hostname || link.username || link.password) continue;
        const url = link.href;
        const matches: { block: ApiBlock; end: number }[] = [];
        for (const { block, normalized, offsets } of indexed) {
          const start = context && normalized.indexOf(context);
          if (start === '' || start < 0) continue;
          if (normalized.lastIndexOf(context) !== start) {
            matches.length = 0;
            break;
          }
          let end = offsets[start + context.length - 1];
          end += block.text!.slice(end).match(/^[*_`~]+/)?.[0].length ?? 0;
          matches.push({ block, end });
        }
        if (matches.length !== 1) {
          const alreadyCited = blocks.some(block => block.citations?.some(citation =>
            (citation.sources?.length ? citation.sources : [citation]).some(source => source.url === url)));
          if (!alreadyCited) warnings.add('Claude: a visible source link could not be matched to a unique position in its answer.');
          continue;
        }
        const { block, end } = matches[0];
        const citations = block.citations ??= [];
        if (!citations.some(citation => citation.end_index === end &&
            (citation.sources?.length ? citation.sources : [citation]).some(source => source.url === url))) {
          citations.push({ end_index: end, url, title: link.hostname });
        }
      }
    }
  }
  return [...warnings];
}

/**
 * Claude platform parser
 */
export class ClaudeParser implements ChatParser {
  private renderedDashboard?: ArtifactData;

  canHandle(hostname: string): boolean {
    return hostname !== '' && hostname.toLowerCase().includes(HOSTNAME);
  }

  isGenerating(): boolean {
    return document.querySelector(GENERATING_SELECTOR) !== null;
  }

  async readConversation(): Promise<Conversation> {
    const conversationId = document.location.pathname.match(CONVERSATION_PATH)?.[1];
    if (!conversationId) {
      throw new Error('Claude: open a conversation (claude.ai/chat/...) before exporting.');
    }

    this.renderedDashboard = undefined;
    const { org, conversation } = await this.fetchConversation(conversationId);
    const artifacts = new ArtifactHistory();
    const projectFiles: ProjectFile[] = [];
    const branch = currentBranch(conversation);
    const citedNothing = await fillPageCitations(branch);
    const citationWarnings = fillVisibleCitations(branch);
    const visualizations = await readClaudeVisualizations(branch.flatMap(message => message.sender === 'assistant'
      ? (message.content ?? []).filter(block => block.type === 'tool_use') : []));
    const pasteWarnings: string[] = [];
    const messages: ParsedMessage[] = branch.map((message) => ({
      role: message.sender === 'human' ? 'user' : 'assistant',
      contentMarkdown:
        message.sender === 'human'
          ? userMarkdown(message, pasteWarnings)
          : assistantMarkdown(message, artifacts, projectFiles, visualizations.markers),
      timestamp: message.created_at,
    }));
    const warnings = [...this.compareWithPage(messages.length), ...visualizations.warnings, ...pasteWarnings, ...citationWarnings];
    // Measured 2026-11-30: answers that used WebSearch/WebFetch came back with
    // citations [] in every text block while the page showed their source
    // chips (the page now loads conversations over an RPC). What the page
    // could not supply is reported; an answer can also search and cite nothing.
    const uncited = branch.flatMap((message, index) => lacksCitations(message) && !citedNothing.has(message.uuid) ? [index + 1] : []);
    if (uncited.length) {
      const numbers = uncited.length === 1 ? `message ${uncited[0]}`
        : `messages ${uncited.slice(0, -1).join(', ')} and ${uncited[uncited.length - 1]}`;
      const them = uncited.length === 1 ? 'it' : 'them';
      warnings.push(`Claude: ${numbers} used web search, but the conversation API returned no source links for ${them}. If the page shows source chips for ${them}, those sources are missing from this export.`);
    }
    let artifact = artifacts.latest();
    if (!artifact?.content.trim()) {
      const rendered = await this.readRenderedDocument();
      if (rendered) {
        artifact = rendered;
        if (!this.renderedDashboard) warnings.push('Claude: the document source was not available in the conversation API; exported the rendered Markdown document.');
      } else if (artifact) {
        throw new Error('Claude: the artifact source is empty and its document could not be read.');
      }
    } else {
      try {
        artifact = await this.readRenderedDocument(artifact) || artifact;
      } catch (error) {
        warnings.push(`Claude: could not verify the artifact's rendered source links: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // TypeScript does not track the state assigned by readRenderedDocument.
    const dashboard = this.renderedDashboard as ArtifactData | undefined;
    if (dashboard) {
      const title = dashboard.title.replace(/\.html$/i, '');
      const marker = `[Artifact: ${dashboard.title}]`;
      const target = messages.find(message => message.role === 'assistant' && message.contentMarkdown?.includes(`[Artifact: ${title}]`));
      if (target) target.contentMarkdown += `\n\n${marker}`;
      warnings.push('Claude: the dashboard was exported as a static HTML snapshot of its current view.');
    }

    // Claude Docs can show the same document card again in a comment reply.
    // The card URL identifies it even if two different documents share a title.
    const docs = new Map<string, ArtifactData>();
    const docCards = () => [
      ...document.querySelectorAll<HTMLElement>(`${DOC_CARD}[data-opens-artifact]`),
      ...document.querySelectorAll<HTMLElement>(ACTIVITY_DOC_CARD),
    ];
    // The list is taken once, as IDs: switching panels can remount the cards
    // or reuse a card's element for another document, so an element read
    // later need not still name the document it named here.
    const listedDocs = new Map<string, string>();
    for (const card of docCards()) {
      const id = docFrameId(card.getAttribute('data-opens-artifact'));
      if (id && !listedDocs.has(id)) listedDocs.set(id, artifactCardTitle(card) || id);
    }
    for (const [id, name] of createdClaudeDocs(branch)) {
      if (!listedDocs.has(id)) listedDocs.set(id, name);
    }
    const failures = new Map<string, string>();
    const attempts = new Map<string, number>();
    const readMountedDocs = async () => {
      assertConversation();
      for (const card of docCards()) {
        const id = docFrameId(card.getAttribute('data-opens-artifact'));
        if (id && !listedDocs.has(id)) listedDocs.set(id, artifactCardTitle(card) || id);
      }
      for (const [id] of listedDocs) {
        assertConversation();
        if (docs.has(id) || (attempts.get(id) ?? 0) >= 2) continue;
        const card = docCards().find(candidate => docFrameId(candidate.getAttribute('data-opens-artifact')) === id);
        if (!card) continue;
        attempts.set(id, (attempts.get(id) ?? 0) + 1);
        try {
          const artifact = await this.readRenderedDocument(undefined, card);
          if (!artifact) throw new Error('the document was empty');
          docs.set(id, artifact);
          failures.delete(id);
        } catch (error) { failures.set(id, (error as Error).message); }
        assertConversation();
      }
    };
    // Message bodies come from the API, but document cards exist only in the
    // mounted history. Read each range before pagination unmounts it again.
    const location = document.location.origin + document.location.pathname;
    const assertConversation = () => {
      if (document.location.origin + document.location.pathname !== location) throw new Error('Claude: the conversation changed during document export.');
    };
    const focus = document.activeElement as HTMLElement | null;
    const scrolls = Array.from(document.querySelectorAll<HTMLElement>('div'))
      .filter(el => el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
      .map(el => ({ el, top: el.scrollTop }));
    const signature = () => JSON.stringify([
      Array.from(document.querySelectorAll('[role="article"][aria-posinset]'), el => el.getAttribute('aria-posinset')),
      docCards().map(card => card.getAttribute('data-opens-artifact')),
    ]);
    try {
      await readMountedDocs();
      for (const direction of ['earlier', 'later']) {
        for (let step = 0; docs.size < listedDocs.size && step < 100; step++) {
          assertConversation();
          const control = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button =>
            button.textContent?.trim() === `Load ${direction} messages` && !button.disabled);
          if (!control) break;
          const before = signature();
          control.focus({ preventScroll: true });
          if (!document.hasFocus() && control.isConnected) control.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
          // Focus itself can mount a range. Read it before a second action
          // advances the still-connected control to another range.
          await waitForStable(control.closest('[role="feed"]') || control.parentElement || document.body, 50, 400);
          assertConversation();
          if (signature() !== before) {
            await readMountedDocs();
            continue;
          }
          if (control.isConnected) control.click();
          try {
            await waitForDom(() => signature() !== before ? true : null, 10000);
          } catch { break; }
          assertConversation();
          await readMountedDocs();
        }
      }
      if (docs.size < listedDocs.size) {
        // Pagination exposes history endpoints, not every virtualized row
        // between them. Walk the chat scroller as well, reading cards at each
        // stop. Scope discovery to the transcript so a sidebar or document
        // editor cannot become the scroll target.
        const rows = '[role="feed"] [role="article"][aria-posinset]';
        const root = document.querySelector<HTMLElement>('[data-testid="chat-column-body"]');
        const scroller = root && findScrollContainer(rows, root);
        if (scroller?.querySelector(rows)) {
          await scrollToLoadAll({
            root: root!, contentSelector: rows, startFromBottom: true,
            anchorToContent: false, recoverContainer: true,
            onStep: readMountedDocs,
            onWarning: warning => warnings.push(`Claude: document history traversal was incomplete: ${warning}`),
          });
        }
      }
      await readMountedDocs();
    } finally {
      if (document.location.origin + document.location.pathname === location) {
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        for (const { el, top } of scrolls) if (el.isConnected) el.scrollTop = top;
      }
    }
    for (const [id, title] of listedDocs) {
      const artifact = docs.get(id);
      if (artifact) warnings.push(artifact.title.endsWith('.html')
        ? `Claude: "${artifact.title}" was exported as a static HTML snapshot of its current view.`
        : `Claude: "${artifact.title}" was exported as rendered Markdown.`);
      else warnings.push(`Claude: could not export document "${title}": ${failures.get(id) || 'the document card is unavailable'}`);
    }

    const uploaded = new Set(branch.filter(message => message.sender === 'human')
      .flatMap(message => [...(message.files || []), ...(message.attachments || [])])
      .map(file => file.file_name));
    const generated: ArtifactData[] = [];
    for (const card of document.querySelectorAll<HTMLButtonElement>('[data-testid="file-card-open"]')) {
      const title = card.getAttribute('aria-label')?.replace(/^View /, '').trim();
      if (!title || uploaded.has(title) || card.closest('[data-testid="user-message"], [data-sheet-kind="markdown"]')) continue;
      try {
        const control = fileCardDownload(card, document.body, title);
        let file: ArtifactData | null = null;
        if (control) {
          try { file = await readGeneratedFile({ title, control }, 'Claude'); }
          catch { /* A text file may still have a readable Code viewer. */ }
        }
        file ||= await this.readRenderedDocument(undefined, card, !!control);
        if (file) {
          generated.push(file);
          if (file.version === 'rendered') warnings.push(`Claude: exported "${title}" from its Code view; original download bytes were unavailable.`);
        }
      } catch (error) {
        warnings.push(`Claude: could not export generated file "${title}": ${(error as Error).message}`);
      }
    }

    return {
      messages,
      title: conversation.name || undefined,
      project: await this.readProject(org, conversation.project_uuid),
      artifacts: [
        ...visualizations.artifacts,
        ...generated,
        ...Array.from(listedDocs.keys()).flatMap(id => docs.has(id) ? [docs.get(id)!] : []),
        ...(artifact ? [artifact] : []),
        ...(dashboard && dashboard !== artifact ? [dashboard] : []),
        ...(await this.readProjectFiles(org, conversation.project_uuid, projectFiles, warnings)),
      ],
      warnings,
    };
  }

  /**
   * Read each presented project file as it is stored now
   *
   * A later write to the same path replaces the earlier one. A file that
   * cannot be read keeps its `[Artifact: path]` marker and adds a warning.
   */
  private async readProjectFiles(
    org: string,
    projectId: string | null | undefined,
    files: ProjectFile[],
    warnings: string[]
  ): Promise<ArtifactData[]> {
    const latest = new Map(files.map((file) => [file.path, file.docId]));
    const read: ArtifactData[] = [];

    for (const [path, docId] of latest) {
      let status = 'no project';
      try {
        if (projectId) {
          const response = await apiGet(`/api/organizations/${org}/projects/${projectId}/docs/${docId}`);
          status = `HTTP ${response.status}`;
          const doc = response.ok ? ((await response.json()) as { content?: unknown }) : null;
          if (typeof doc?.content === 'string') {
            read.push({ title: path, version: 'file', content: doc.content });
            continue;
          }
        }
      } catch (error) {
        status = error instanceof Error ? error.message : String(error);
      }
      warnings.push(`Claude: could not read the project file "${path}" (${status}).`);
    }

    return read;
  }

  /** Read missing document content or sources; keep API message and code text. */
  private async readRenderedDocument(existing?: ArtifactData, requestedCard?: HTMLElement, skipDownload = false): Promise<ArtifactData | null> {
    const cards = Array.from(document.querySelectorAll<HTMLButtonElement>(`[data-testid="artifact-card-open"], ${DOC_CARD}, [data-sheet-kind="markdown"] [data-testid="file-card-open"]`));
    const fallbackCards = cards.filter(card => !card.matches(DOC_CARD) || !docFrameId(card.getAttribute('data-opens-artifact')));
    const card = requestedCard || (existing
      ? fallbackCards.find(candidate => artifactCardTitle(candidate) === existing.title)
      : fallbackCards[fallbackCards.length - 1]);
    if (!card) return null;
    const title = artifactCardTitle(card);
    if (!title) throw new Error('Claude: the document card has no title.');
    const isFile = card.getAttribute('data-testid') === 'file-card-open';
    const isDoc = card.matches(`${DOC_CARD}, ${ACTIVITY_DOC_CARD}`);
    // Generated Markdown files use a file viewer, separate from artifact panels.
    const filePanel = (): Element | null => {
      // The header and view controls can mount before the preview body. Find
      // the viewer from its controls so Preview can create the content below.
      const controls = document.querySelector('[role="radiogroup"][aria-label="File view mode"]');
      const header = controls?.closest('[data-pane-header]');
      if (header?.querySelector('h2[title]')) return header.parentElement;
      for (let panel = controls?.parentElement; panel; panel = panel.parentElement) {
        if (panel.querySelector('h2[title]')) return panel;
      }
      return null;
    };
    const panelLabel = (panel: Element | null) => panel?.getAttribute('aria-label')
      || (panel?.querySelector('h2[title]') ? `Artifact panel: ${panel.querySelector('h2[title]')!.getAttribute('title')}` : null);
    const panelDocId = (panel: Element | null) => docFrameId(panel?.querySelector('iframe')?.getAttribute('src'));
    const cardDocId = (candidate: Element) => docFrameId(candidate.getAttribute('data-opens-artifact'));
    const requestedDocId = isDoc ? cardDocId(card) : undefined;
    const activityToggle = isDoc ? document.querySelector<HTMLButtonElement>(ACTIVITY_TOGGLE) : null;
    const initialActivity = activityToggle?.getAttribute('aria-pressed');
    const initialPanel = document.querySelector(DOC_PANEL) || filePanel();
    const initialLabel = panelLabel(initialPanel);
    const initialDocId = panelDocId(initialPanel);
    const initialMode = initialPanel?.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('aria-label');
    const matchingPanel = () => isFile
      ? (panelLabel(filePanel()) === `Artifact panel: ${title}` ? filePanel() : null)
      : Array.from(document.querySelectorAll(DOC_PANEL)).find(panel =>
        requestedDocId ? panelDocId(panel) === requestedDocId : panelLabel(panel) === `Artifact panel: ${title}`
      ) || null;
    try {
      if (!matchingPanel()) await openArtifactCard(card);
      let body: Element;
      if (isFile) {
        const panel = await waitForDom(matchingPanel, 10000).catch(() => {
          throw new Error(`Claude: could not open the ${requestedCard ? 'generated' : 'Markdown'} file panel "${title}". Open its file card and export again.`);
        });
        if (requestedCard) {
          const control = skipDownload ? undefined : downloadControl(panel, title);
          const links = generatedFiles(panel as HTMLElement).filter(file => file.link || (!skipDownload && file.control));
          if (control) links.unshift({ title, control });
          for (const file of links) {
            try { return await readGeneratedFile(file, 'Claude'); } catch { /* Try the displayed source below. */ }
          }
          const code = panel.querySelector<HTMLElement>('[role="radio"][aria-label="Code"]');
          if (!code) throw new Error('no readable download URL or Code view is exposed.');
          code.click();
          const content = await waitForDom(() => {
            const viewer = matchingPanel()?.querySelector('#wiggle-file-content');
            return viewer?.querySelector('pre code') || viewer?.querySelector('textarea') || viewer?.querySelector('pre') || null;
          }, 10000);
          return { title, version: 'rendered', content: content.tagName === 'TEXTAREA'
            ? (content as HTMLTextAreaElement).value : content.textContent || '' };
        }
        panel.querySelector<HTMLElement>('[role="radio"][aria-label="Preview"]')?.click();
        body = await waitForDom(() => {
          const content = matchingPanel()?.querySelector('#wiggle-file-content .standard-markdown');
          return content?.textContent?.trim() ? content : null;
        }, 10000).catch(() => { throw new Error(`Claude: could not read the Markdown file "${title}".`); });
      } else if (isDoc) {
        const frame = await waitForDom(() => matchingPanel()?.querySelector<HTMLIFrameElement>('iframe') || null, 10000);
        const artifactId = docFrameId(frame.src);
        if (!artifactId) throw new Error('Claude: unexpected document panel frame.');
        const response = await chrome.runtime.sendMessage({ type: 'READ_CLAUDE_DOC', artifactId, title });
        if (!response?.success || typeof response.html !== 'string' || !response.html.trim()) {
          throw new Error(response?.error || `Claude: the document "${title}" is empty or inaccessible.`);
        }
        if (/^<!doctype html>/i.test(response.html)) {
          const dashboard = { title: `${title}.html`, version: 'rendered', content: response.html };
          if (!requestedDocId) this.renderedDashboard = dashboard;
          return existing || dashboard;
        }
        body = new DOMParser().parseFromString(response.html, 'text/html').body;
      } else {
        body = await waitForDom(() => {
          const content = matchingPanel()?.querySelector('#markdown-artifact .standard-markdown');
          return content?.textContent?.trim() ? content : null;
        }, 10000).catch(() => { throw new Error(`Claude: could not read the document "${title}". Open its Markdown document panel and export again.`); });
      }
      if (existing) {
        const sources = body.cloneNode(true) as Element;
        const original = existing.content.replace(/\\([()])/g, '$1');
        sources.querySelectorAll<HTMLAnchorElement>('a[href]').forEach(link => {
          if (original.includes(link.href)) link.remove();
        });
        const added = htmlToMarkdown(sourceLinksHtml(sources));
        return added ? { ...existing, content: `${existing.content}\n\n${added}` } : existing;
      }
      return { title, version: 'rendered', content: htmlToMarkdown(reportHtml(body)) };
    } finally {
      if (!initialLabel) {
        const close = matchingPanel()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
          || document.querySelector<HTMLButtonElement>('button[aria-label="Close artifact"]');
        close?.click();
      } else if (initialDocId ? panelDocId(document.querySelector(DOC_PANEL)) !== initialDocId : panelLabel(matchingPanel()) !== initialLabel) {
        const restoreCards = [
          ...document.querySelectorAll<HTMLElement>(`[data-testid="artifact-card-open"], ${DOC_CARD}, [data-testid="file-card-open"]`),
          ...document.querySelectorAll<HTMLElement>(ACTIVITY_DOC_CARD),
        ];
        const original = restoreCards.find(candidate => initialDocId && cardDocId(candidate) === initialDocId)
          || restoreCards.find(candidate => (!initialDocId || !requestedDocId) && `Artifact panel: ${artifactCardTitle(candidate)}` === initialLabel);
        if (original) await openArtifactCard(original);
      }
      if (isFile && initialMode && panelLabel(filePanel()) === initialLabel) {
        const mode = Array.from(filePanel()?.querySelectorAll<HTMLElement>('[role="radio"]') || [])
          .find(control => control.getAttribute('aria-label') === initialMode);
        mode?.click();
      }
      if (activityToggle?.isConnected && initialActivity && activityToggle.getAttribute('aria-pressed') !== initialActivity) {
        activityToggle.click();
      }
    }
  }

  /**
   * Load the conversation from the organization the page is using, or from
   * whichever of the user's organizations holds it when none is recorded
   */
  private async fetchConversation(
    conversationId: string
  ): Promise<{ org: string; conversation: ApiConversation }> {
    const active = readCookie(ACTIVE_ORG_COOKIE);
    const orgs = active ? [active] : await this.listOrganizations();

    let status = 0;
    for (const org of orgs) {
      const response = await apiGet(
        `/api/organizations/${org}/chat_conversations/${conversationId}?${CONVERSATION_QUERY}`
      );
      if (response.ok) {
        return { org, conversation: (await response.json()) as ApiConversation };
      }
      status = response.status;
    }

    throw new Error(
      `Claude: could not load this conversation (HTTP ${status}). ` +
        'Reload the page, check that you are signed in, and export again.'
    );
  }

  private async listOrganizations(): Promise<string[]> {
    const response = await apiGet('/api/organizations');
    if (!response.ok) {
      return [];
    }
    const organizations = (await response.json()) as Array<{ uuid?: string }>;
    return organizations.map((org) => org.uuid).filter((uuid): uuid is string => !!uuid);
  }

  /** The project's name is optional metadata, so a failed lookup keeps the id */
  private async readProject(org: string, projectId?: string | null): Promise<ProjectInfo | null> {
    if (!projectId) {
      return null;
    }

    let name: string | undefined;
    try {
      const response = await apiGet(`/api/organizations/${org}/projects/${projectId}`);
      name = response.ok ? ((await response.json()) as { name?: string }).name : undefined;
    } catch {
      name = undefined;
    }
    return { id: projectId, name: name || projectId };
  }

  /**
   * The page's list advertises its length on every row (`aria-setsize`), so a
   * branch shorter than what the page shows is caught
   *
   * That length counts only the history the page has loaded so far: on
   * 2026-12-05 a 135-message conversation listed 32 before earlier messages
   * were loaded, and 66 in the export made from the user's tab. A page that
   * lists fewer messages than the API returned is therefore not a loss.
   */
  private compareWithPage(exported: number): string[] {
    const listed = Math.max(
      0,
      ...Array.from(
        document.querySelectorAll('[aria-setsize]'),
        (el) => Number(el.getAttribute('aria-setsize')) || 0
      )
    );

    return listed > exported
      ? [`The page lists ${listed} messages but the export holds ${exported}.`]
      : [];
  }
}

/**
 * Claude page citations, read from the message objects the page renders
 *
 * Measured on conversation 889f3439-0e26-421e-851b-70dd42616870 (2026-11-30):
 * each answer's `[data-is-streaming]` element reaches its message object as
 * the `first` prop 20 fibers up. Those objects held 17, 0+6+22 and 0+6
 * citations whose text blocks were identical to the REST API's, which
 * returned citations [] for all of them.
 *
 * The same day an export made from the user's tab lost the first answer's 17
 * and kept the other two answers'. Reloading that conversation, rows 4 to 6
 * of 6 were mounted 893 ms after navigation (reading then gave those two
 * answers only) and all six at 2,127 ms, while the list component 10 fibers
 * above a row already held every row in its
 * `messageChainData` prop: `{ chain: { messages: [message] }, lastMessage }`
 * per row, with 17, 28 and 6 citations in the three answers.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { collectClaudePageCitations, readClaudePageCitations } from '../../src/claude-page-citations';

const citation = {
  uuid: '9d14ac12-f8a4-5254-9cb0-9d1c57a47409',
  title: '#### Grok Bot',
  url: 'https://docs.x.ai/grok-bot/overview.md',
  start_index: 0,
  end_index: 5,
  metadata: { type: 'generic_metadata', source: 'x', icon_url: null },
  origin_tool_name: null,
  sources: [{ url: 'https://docs.x.ai/grok-bot/overview.md', title: '#### Grok Bot', uuid: 'x', source: 'x' }],
};

function message(uuid: string, content: unknown[]) {
  return { uuid, sender: 'assistant', index: 1, content, created_at: '2026-11-30T04:30:29Z' };
}

/** A rendered answer whose fiber chain reaches its message object `depth` levels up */
function mount(first: unknown, depth = 20): HTMLElement {
  const element = document.createElement('div');
  element.setAttribute('data-is-streaming', 'false');
  let fiber: Record<string, unknown> = { memoizedProps: { first }, return: null };
  for (let level = 0; level < depth; level++) fiber = { memoizedProps: { className: `level-${level}` }, return: fiber };
  (element as unknown as Record<string, unknown>)['__reactFiber$test'] = fiber;
  document.body.append(element);
  return element;
}

/** A mounted row whose fiber chain reaches the list's props `depth` levels up */
function mountRow(position: number, listProps: Record<string, unknown>, depth = 10): HTMLElement {
  const row = document.createElement('div');
  row.setAttribute('role', 'article');
  row.setAttribute('aria-setsize', '6');
  row.setAttribute('aria-posinset', String(position));
  let fiber: Record<string, unknown> = { memoizedProps: listProps, return: null };
  for (let level = 0; level < depth; level++) fiber = { memoizedProps: { className: `row-level-${level}` }, return: fiber };
  (row as unknown as Record<string, unknown>)['__reactFiber$test'] = fiber;
  document.body.append(row);
  return row;
}

/** One row of the list's data, as measured: its messages and the last of them */
function listRow(...messages: Array<ReturnType<typeof message> | { uuid: string; sender: string; content: unknown[] }>) {
  return {
    chain: { displayUuid: messages[0].uuid, messageUuids: messages.map(entry => entry.uuid), mergedContent: messages.flatMap(entry => entry.content), isChain: messages.length > 1, messages },
    lastMessage: messages[messages.length - 1],
    isLastMsg: false,
  };
}

const prompt = (uuid: string) => ({ uuid, sender: 'human', content: [{ type: 'text', text: `Prompt ${uuid}`, citations: [] }] });

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

it('returns each answer\'s text blocks with their citations as plain data', () => {
  mount(message('a1', [
    { type: 'thinking', thinking: 'private' },
    { type: 'text', text: 'Intro', citations: [] },
    { type: 'tool_use', name: 'WebSearch', input: { query: 'grok' } },
    { type: 'text', text: 'Cited paragraph', citations: [citation] },
  ]));

  expect(readClaudePageCitations()).toEqual([{
    uuid: 'a1',
    blocks: [
      { text: 'Intro', citations: [] },
      { text: 'Cited paragraph', citations: [{
        start_index: 0, end_index: 5, url: citation.url, title: '#### Grok Bot',
        sources: [{ url: citation.url, title: '#### Grok Bot' }],
      }] },
    ],
  }]);
});

it('reads every mounted answer once and skips elements without a message object', () => {
  const first = message('a1', [{ type: 'text', text: 'One', citations: [] }]);
  mount(first);
  mount(first, 3);
  mount(message('a3', [{ type: 'text', text: 'Two', citations: [] }]));
  const bare = document.createElement('div');
  bare.setAttribute('data-is-streaming', 'false');
  document.body.append(bare);

  expect(readClaudePageCitations().map(entry => entry.uuid)).toEqual(['a1', 'a3']);
});

it('drops citations without usable span indices', () => {
  mount(message('a1', [{ type: 'text', text: 'Text', citations: [{ ...citation, start_index: undefined }, { ...citation, end_index: '5' }] }]));

  expect(readClaudePageCitations()[0].blocks[0].citations).toEqual([]);
});

it('reads the answers of rows the page has not mounted from the list above the rows', () => {
  const answers = ['a2', 'a4', 'a6'].map(uuid => message(uuid, [{ type: 'text', text: `Answer ${uuid}`, citations: [citation] }]));
  const listProps = {
    conversationUuid: 'c1',
    renderMessage: () => null,
    messageChainData: [listRow(prompt('h1')), listRow(answers[0]), listRow(prompt('h3')), listRow(answers[1]), listRow(prompt('h5')), listRow(answers[2])],
  };
  // Rows 4 to 6 are mounted; the first answer's row is not
  mountRow(4, listProps).append(mount(answers[1]));
  mountRow(5, listProps);
  mountRow(6, listProps).append(mount(answers[2]));

  const read = readClaudePageCitations();

  expect(read.map(entry => entry.uuid).sort()).toEqual(['a2', 'a4', 'a6']);
  expect(read.find(entry => entry.uuid === 'a2')?.blocks).toEqual([{ text: 'Answer a2', citations: [{
    start_index: 0, end_index: 5, url: citation.url, title: '#### Grok Bot',
    sources: [{ url: citation.url, title: '#### Grok Bot' }],
  }] }]);
});

it('reads every message of a row that holds several', () => {
  const parts = ['a2', 'a3'].map(uuid => message(uuid, [{ type: 'text', text: `Part ${uuid}`, citations: [citation] }]));
  mountRow(1, { messageChainData: [listRow(prompt('h1')), listRow(parts[0], parts[1])] });

  expect(readClaudePageCitations().map(entry => entry.uuid).sort()).toEqual(['a2', 'a3']);
});

it('keeps what it has read when part of the list cannot be read', () => {
  const answer = message('a2', [{ type: 'text', text: 'Answer', citations: [citation] }]);
  const broken = Object.defineProperty({}, 'chain', { enumerable: true, get() { throw new Error('revoked'); } });
  mountRow(1, { messageChainData: [broken, listRow(answer)], children: [{ $$typeof: Symbol.for('react.element'), props: { message: answer } }] });

  expect(readClaudePageCitations().map(entry => entry.uuid)).toEqual(['a2']);
});

it('runs the reader in the page\'s main world of the top frame', async () => {
  vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 0, result: [{ uuid: 'a1', blocks: [] }] }] as any);

  await expect(collectClaudePageCitations(7)).resolves.toEqual([{ uuid: 'a1', blocks: [] }]);
  expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 7, frameIds: [0] }, world: 'MAIN', func: readClaudePageCitations,
  });
});

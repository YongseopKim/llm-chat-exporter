/**
 * Claude page citations, read from the message objects the page renders
 *
 * Measured on conversation 889f3439-0e26-421e-851b-70dd42616870 (2026-11-30):
 * each answer's `[data-is-streaming]` element reaches its message object as
 * the `first` prop 20 fibers up. Those objects held 17, 0+6+22 and 0+6
 * citations whose text blocks were identical to the REST API's, which
 * returned citations [] for all of them.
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

it('runs the reader in the page\'s main world of the top frame', async () => {
  vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 0, result: [{ uuid: 'a1', blocks: [] }] }] as any);

  await expect(collectClaudePageCitations(7)).resolves.toEqual([{ uuid: 'a1', blocks: [] }]);
  expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 7, frameIds: [0] }, world: 'MAIN', func: readClaudePageCitations,
  });
});

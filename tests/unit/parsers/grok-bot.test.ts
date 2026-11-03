import { afterEach, expect, it, vi } from 'vitest';
import { GrokParser } from '../../../src/content/parsers/grok';
import { htmlToMarkdown } from '../../../src/content/converter';

// Reduced from the live /bot/c26645f8-30e1-4380-823b-d4a343047ad3
// transcript: bot entries have no message-bubble or Regenerate buttons.
function entry(id: string, body: string, user = false): string {
  return `<div data-plane-row="${id}"><div data-bot-entry-id="${id}"><div><div>
    <div ${user ? 'data-testid="user-message"' : 'data-bot-message-text="true"'}>${body}</div>
    <button aria-label="메시지에 답장하기">Reply</button>
  </div></div></div></div>`;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

it('exports bot prompts and separate assistant updates in order, preserving links and repeats', async () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  document.body.innerHTML = `<div data-testid="bot-transcript-scroller">
    ${entry('t0u', '<p style="white-space: pre-wrap">## Compare tokens</p>', true)}
    ${entry('t0s0', '<p>Research started.</p>')}
    ${entry('t0s1', '<p>Research started.</p>')}
    ${entry('t0s2', '<p>Done: <a href="https://cursor.com/canvas/report">Report</a></p><ul><li>Result</li></ul>')}
  </div>`;
  const parser = new GrokParser();
  const conversation = await parser.readConversation();
  expect(conversation.messages.map(m => m.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);
  expect(conversation.messages.map(m => htmlToMarkdown(m.contentHtml!))).toEqual([
    '## Compare tokens', 'Research started.', 'Research started.',
    'Done: [Report](https://cursor.com/canvas/report)\n\n-   Result',
  ]);
  expect(conversation.warnings).toEqual([]);
  expect(document.querySelector('h2')).toBeNull();
  expect(document.querySelectorAll('[data-bot-entry-id]')).toHaveLength(4);
});

it('ignores matching body attributes outside the bot transcript', () => {
  document.body.innerHTML = `<aside data-bot-message-text="true">Sidebar</aside>
    <div data-testid="user-message">Preview</div>
    <div data-testid="bot-transcript-scroller">${entry('t0s0', '<p>Answer</p>')}</div>`;
  const parser = new GrokParser();
  const nodes = parser.getMessageNodes();
  expect(nodes).toHaveLength(1);
  expect(parser.parseNode(nodes[0])).toMatchObject({ role: 'assistant', contentHtml: '<p>Answer</p>' });
});

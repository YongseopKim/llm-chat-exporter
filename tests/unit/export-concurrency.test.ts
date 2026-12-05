import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ParserFactory } from '../../src/content/parsers/factory';
import type { Conversation } from '../../src/content/parsers/interface';

let listeners: Array<(message: { type: string }, sender: object, reply: (value: any) => void) => boolean>;
beforeEach(() => {
  vi.resetModules();
  listeners = [];
  delete window.__llmChatExporterBuilds__;
  delete window.__llmChatExporterExportInProgress__;
  vi.stubGlobal('__LLM_CHAT_EXPORTER_BUILD_ID__', 'concurrency-test');
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(listener => { listeners.push(listener as any); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function request(type = 'EXPORT_CONVERSATION:concurrency-test') {
  return new Promise<any>(resolve => {
    for (const listener of listeners) listener({ type }, {}, resolve);
  });
}

it.each(['success', 'failure'])('prevents overlapping exports and releases the tab after %s', async outcome => {
  let resolve!: (value: Conversation) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<Conversation>((yes, no) => { resolve = yes; reject = no; });
  const read = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({
    messages: [{ role: 'user', contentHtml: '<p>Complete conversation</p>' }], warnings: [],
  });
  const { ParserFactory: factory } = await import('../../src/content/parsers/factory');
  vi.spyOn(factory, 'getParser').mockReturnValue({ isGenerating: () => false, readConversation: read } as ReturnType<typeof ParserFactory.getParser>);
  await import('../../src/content/index');
  const first = request();
  const second = await request();
  expect(second).toMatchObject({ success: false, inProgress: true });
  expect(read).toHaveBeenCalledTimes(1);
  if (outcome === 'success') resolve({ messages: [{ role: 'user', contentHtml: '<p>First</p>' }], warnings: [] });
  else reject(new Error('History failed'));
  expect((await first).success).toBe(outcome === 'success');
  expect((await request()).success).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it('does not download an error file for a duplicate keyboard shortcut', async () => {
  let command!: (name: string) => Promise<void>;
  const notify = vi.fn();
  vi.stubGlobal('chrome', { ...chrome, notifications: { create: notify } });
  vi.mocked(chrome.commands.onCommand.addListener).mockImplementation(listener => { command = listener as typeof command; });
  vi.mocked(chrome.tabs.query).mockResolvedValue([{ id: 1, url: 'https://chatgpt.com/c/test' }] as chrome.tabs.Tab[]);
  vi.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce({ success: true })
    .mockResolvedValueOnce({ success: false, inProgress: true, error: 'Already running' });
  await import('../../src/background');
  await command('export-conversation');
  expect(chrome.downloads.download).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Export in progress' }));
});

it('shares the running-export guard with a newly injected build', async () => {
  let finish!: (value: Conversation) => void;
  const pending = new Promise<Conversation>(resolve => { finish = resolve; });
  const { ParserFactory: firstFactory } = await import('../../src/content/parsers/factory');
  vi.spyOn(firstFactory, 'getParser').mockReturnValue({ isGenerating: () => false,
    readConversation: () => pending } as ReturnType<typeof ParserFactory.getParser>);
  await import('../../src/content/index');
  const first = request();
  vi.resetModules();
  vi.stubGlobal('__LLM_CHAT_EXPORTER_BUILD_ID__', 'new-build');
  const { ParserFactory: nextFactory } = await import('../../src/content/parsers/factory');
  const create = vi.spyOn(nextFactory, 'getParser');
  await import('../../src/content/index');
  expect(await request('EXPORT_CONVERSATION:new-build')).toMatchObject({ success: false, inProgress: true });
  expect(create).not.toHaveBeenCalled();
  finish({ messages: [{ role: 'user', contentHtml: '<p>Complete</p>' }], warnings: [] });
  expect((await first).success).toBe(true);
});

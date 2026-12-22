import { Blob as NativeBlob } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { readGeneratedDownload, collectGeneratedDownload } from '../../src/generated-download';
import { createDOMFromHTML } from './parsers/shared/fixtures';

const token = 'llm-export-download-fixture';
function fixture() {
  const doc = createDOMFromHTML(`<html><body><input id="focus"><button aria-label="Download file" data-llm-export-download="${token}"></button></body></html>`, 'https://chatgpt.com/c/test');
  const view = doc.defaultView!;
  vi.stubGlobal('document', doc); vi.stubGlobal('window', view);
  vi.stubGlobal('HTMLAnchorElement', view.HTMLAnchorElement); vi.stubGlobal('Element', view.Element);
  vi.stubGlobal('URL', view.URL); vi.stubGlobal('Blob', NativeBlob);
  // jsdom has no object-URL registry. Bytes still use real Blob and Response.
  view.URL.createObjectURL = vi.fn(() => 'blob:https://chatgpt.com/generated');
  const originals = [view.HTMLAnchorElement.prototype.click, view.open, view.URL.createObjectURL];
  const focus = doc.querySelector<HTMLInputElement>('#focus')!; focus.focus();
  const restored = () => {
    expect([view.HTMLAnchorElement.prototype.click, view.open, view.URL.createObjectURL]).toEqual(originals);
    expect(doc.documentElement.hasAttribute('data-llm-export-reading-download')).toBe(false);
    expect(doc.activeElement).toBe(focus);
  };
  return { doc, view, control: doc.querySelector('button')!, restored };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('captures exact Blob bytes and restores page APIs after a synchronous download', async () => {
  const { doc, control, restored } = fixture();
  const original = new Uint8Array([0x50, 0x4b, 3, 4, 255, 0, 128]);
  control.onclick = () => {
    const url = URL.createObjectURL(new Blob([original], { type: 'application/octet-stream' }));
    const link = doc.createElement('a'); link.href = url; link.download = 'results.xlsx'; link.click();
  };
  const capture = new Function(`return (${readGeneratedDownload.toString()})`)() as typeof readGeneratedDownload;
  const result = await capture(token, 'Results');
  if ('error' in result) throw new Error(result.error);
  expect(Array.from(Buffer.from(result.base64, 'base64'))).toEqual(Array.from(original));
  expect(result.title).toBe('results.xlsx');
  restored();
});

it('reads the actual URL supplied by an asynchronous handler without external cookies', async () => {
  const { doc, control, restored } = fixture();
  control.onclick = () => { void Promise.resolve().then(() => {
    const link = doc.createElement('a'); link.href = 'https://storage.example/signed'; link.download = 'results.csv'; link.click();
  }); };
  const fetch = vi.fn().mockResolvedValue(new Response('a,b\n1,2\n', { headers: { 'content-type': 'text/csv' } }));
  vi.stubGlobal('fetch', fetch);
  const result = await readGeneratedDownload(token, 'Results');
  if ('error' in result) throw new Error(result.error);
  expect(Buffer.from(result.base64, 'base64').toString()).toBe('a,b\n1,2\n');
  expect(fetch).toHaveBeenCalledWith('https://storage.example/signed', expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
  restored();
});

it('restores page APIs and focus when the handler never supplies a file', async () => {
  vi.useFakeTimers();
  const { restored } = fixture();
  const result = expect(readGeneratedDownload(token, 'Results')).resolves.toEqual({ error: expect.stringMatching(/did not expose/) });
  await vi.advanceTimersByTimeAsync(10001);
  await result;
  restored();
});

it('reports an unsupported window without leaving hooks installed', async () => {
  const { control, restored } = fixture();
  control.onclick = () => { window.open('about:blank'); };
  await expect(readGeneratedDownload(token, 'Results')).resolves.toEqual({ error: expect.stringMatching(/unsupported/) });
  restored();
});

it('preserves a page download error across the scripting result boundary', async () => {
  vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 0, result: { error: 'Generated file download failed (HTTP 404).' } }]);
  await expect(collectGeneratedDownload(7, token, 'missing.py')).rejects.toThrow('HTTP 404');
});

it('accepts 다운로드 only in the named ChatGPT viewer header', async () => {
  const { doc, control, restored } = fixture();
  control.setAttribute('aria-label', '다운로드');
  control.onclick = () => {
    const link = doc.createElement('a');
    link.href = URL.createObjectURL(new Blob(['# original'], { type: 'text/markdown' }));
    link.download = 'report.md';
    link.click();
  };
  expect(await readGeneratedDownload(token, 'report.md')).toHaveProperty('error');
  doc.body.insertAdjacentHTML('beforeend', '<div role="tabpanel" data-app-shell-tab-panel-controller="right" aria-label="report.md" data-tab-id="chatgpt-file:test:answer:0:report.md"><header></header></div>');
  doc.querySelector('header')!.append(control);
  expect(await readGeneratedDownload(token, 'wrong.md')).toHaveProperty('error');
  expect(await readGeneratedDownload(token, 'report.md')).toMatchObject({ title: 'report.md', base64: btoa('# original') });
  restored();
});

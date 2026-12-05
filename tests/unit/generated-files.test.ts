import { afterEach, describe, expect, it, vi } from 'vitest';
import { generatedFiles, readGeneratedFile } from '../../src/content/parsers/generated-files';
import { createDOMFromHTML } from './parsers/shared/fixtures';

const root = (html: string) => createDOMFromHTML(`<html><body>${html}</body></html>`, 'https://chatgpt.com/c/test').body;
afterEach(() => vi.restoreAllMocks());

describe('generated file links', () => {
  it('keeps exposed filenames and opaque preview filenames without confusing action buttons', () => {
    const node = root('<a download="summary.csv" href="/files/summary">Result</a><button aria-label="summary.csv 미리보기 열기"></button><button aria-label="backtest.xlsx 미리보기 열기"></button><button aria-label="파일 다운로드"></button>');
    expect(generatedFiles(node).map(file => [file.title, Boolean(file.link)])).toEqual([['summary.csv', true], ['backtest.xlsx', false]]);
  });

  it('does not mistake a filename-labelled Download action for another file', () => {
    const node = root('<div><button aria-label="results.xlsx 미리보기 열기"></button><button aria-label="Download results.xlsx"></button></div>');
    const files = generatedFiles(node);
    expect(files).toHaveLength(1);
    expect(files[0].title).toBe('results.xlsx');
    expect(files[0].control).toBe(node.querySelector('[aria-label="Download results.xlsx"]'));
  });

  it('does not count rich file-opening links as separate downloadable files', () => {
    const node = root('<span role="link" data-d-component="pressable" aria-label="Open 00_README.md">00_README.md</span><div><button aria-label="00_README.md 미리보기 열기"></button><button aria-label="파일 다운로드"></button></div>');
    expect(generatedFiles(node).map(file => file.title)).toEqual(['00_README.md']);
  });

  // Conversation 6b0d8982 (2026-12-01): a source badge of a component-rendered
  // answer is a role="button" popover trigger labelled with the site's name,
  // which can read like a filename. The live export added "[Artifact: Channel.io]",
  // "[Artifact: 60hz.io]" and "[Artifact: stayge.io]" and a warning for each.
  it('does not take a source badge labelled with a domain for a file', () => {
    const badge = (name: string) => `<span data-d-component="popover-trigger" data-d-inline="" data-d-inline-text="" role="button" tabindex="0" type="button" aria-haspopup="dialog" aria-expanded="false" data-state="closed"><span data-d-component="box"><div data-d-component="badge" data-pill=""><span><div data-d-component="favicon" role="presentation"><img src="https://www.google.com/s2/favicons?domain=https://${name.toLowerCase()}&amp;sz=32"></div></span><span><span data-d-component="text" data-d-truncate="true">${name}</span></span></div></span></span>`;
    const node = root(`<p>원문 ${badge('Channel.io')} ${badge('60hz.io')}</p><button aria-label="results.xlsx 미리보기 열기"></button>`);
    expect(generatedFiles(node).map(file => file.title)).toEqual(['results.xlsx']);
  });

  it('reads visible filename text when a preview control has no aria-label', () => {
    expect(generatedFiles(root('<button><span>results.xlsx</span><span>미리보기 열기</span></button><div role="link">backtest.py 미리보기 열기</div>')).map(file => file.title))
      .toEqual(['results.xlsx', 'backtest.py']);
  });

  it('reads original bytes from an exposed file link', async () => {
    const fetch = vi.spyOn(global, 'fetch').mockResolvedValue(new Response('a,b\n1,2\n', { headers: { 'content-type': 'text/csv' } }));
    const [file] = generatedFiles(root('<a href="/files/summary" download="summary.csv">Result</a>'));
    expect(await readGeneratedFile(file, 'ChatGPT')).toMatchObject({ title: 'summary.csv', content: 'a,b\n1,2\n', version: 'file', size_bytes: 8 });
    expect(fetch).toHaveBeenCalledWith('https://chatgpt.com/files/summary', expect.objectContaining({ credentials: 'include' }));
  });

  it('reports opaque and sandbox links rather than inventing a download endpoint', async () => {
    const fetch = vi.spyOn(global, 'fetch');
    const [opaque] = generatedFiles(root('<button aria-label="backtest.xlsx 미리보기 열기"></button>'));
    await expect(readGeneratedFile(opaque, 'ChatGPT')).rejects.toThrow(/no download URL/);
    const [sandbox] = generatedFiles(root('<a href="sandbox:/mnt/data/result.csv">result.csv</a>'));
    await expect(readGeneratedFile(sandbox, 'ChatGPT')).rejects.toThrow(/not a readable/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads an opaque generated file through its own download button', async () => {
    const node = root('<div><button aria-label="results.xlsx 미리보기 열기"></button><button aria-label="파일 다운로드"></button></div>');
    const [file] = generatedFiles(node);
    const control = node.querySelector('[aria-label="파일 다운로드"]')!;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async request => {
      expect(request.type).toBe('READ_GENERATED_DOWNLOAD');
      expect(control.getAttribute('data-llm-export-download')).toBe(request.token);
      return { success: true, download: { title: 'results.xlsx', base64: 'UEsDBP8=', mime_type: 'application/octet-stream', size_bytes: 5 } };
    });
    expect(await readGeneratedFile(file, 'ChatGPT')).toMatchObject({ title: 'results.xlsx', encoding: 'base64', content: 'UEsDBP8=', size_bytes: 5 });
    expect(control.hasAttribute('data-llm-export-download')).toBe(false);
  });

  it('does not send session credentials to another origin', async () => {
    const fetch = vi.spyOn(global, 'fetch');
    const [file] = generatedFiles(root('<a href="https://other.example/file" download="result.csv">Result</a>'));
    await expect(readGeneratedFile(file, 'Claude')).rejects.toThrow(/not a readable/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

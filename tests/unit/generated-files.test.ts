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

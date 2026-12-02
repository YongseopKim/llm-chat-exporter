import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Browser, Page } from 'puppeteer';
import { setupBrowser, closeBrowser } from './setup';
import { readGeneratedDownload } from '../../src/generated-download';

let browser: Browser;
let page: Page;
const token = 'llm-export-download-fixture';
const bytes = [0x50, 0x4b, 3, 4, 255, 0, 128];
beforeAll(async () => {
  browser = await setupBrowser();
  page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url().endsWith('/api/file')) request.respond({ contentType: 'application/json', body: JSON.stringify({ url: 'https://storage.example/result.csv' }) });
    else if (request.url().startsWith('https://storage.example/')) request.respond({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/csv', body: 'a,b\n1,2\n' });
    else request.respond({ contentType: 'text/html', body: '<html><body><input id="focus"><button aria-label="Download file" data-llm-export-download="'+token+'">Download</button></body></html>' });
  });
}, 30000);
afterAll(async () => { if (browser) await closeBrowser(browser); });

async function fixture(handler: string) {
  await page.goto('https://chatgpt.com/c/download-fixture');
  await page.evaluate(handler => {
    const state = window as any;
    state.originals = [HTMLAnchorElement.prototype.click, window.open, URL.createObjectURL];
    document.querySelector('button')!.setAttribute('onclick', handler);
    (document.querySelector('#focus') as HTMLElement).focus();
  }, handler);
}
async function restored() {
  expect(await page.evaluate(() => {
    const state = window as any;
    return state.originals[0] === HTMLAnchorElement.prototype.click && state.originals[1] === window.open
      && state.originals[2] === URL.createObjectURL && !document.documentElement.hasAttribute('data-llm-export-reading-download')
      && document.activeElement?.id === 'focus';
  })).toBe(true);
}

// Inline onclick resolves URL to document.URL; qualify the browser API here.
it('captures real Blob bytes even when the page immediately revokes its download URL', async () => {
  await fixture(`const blob = new Blob([new Uint8Array(${JSON.stringify(bytes)})], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}); const url=window.URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='results.xlsx'; a.click(); window.URL.revokeObjectURL(url);`);
  const result = await page.evaluate(readGeneratedDownload, token, 'Workbook');
  if ('error' in result) throw new Error(result.error);
  expect(result.title).toBe('results.xlsx');
  expect(Array.from(Buffer.from(result.base64, 'base64'))).toEqual(bytes);
  expect(result.size_bytes).toBe(bytes.length);
  expect(page.url()).toBe('https://chatgpt.com/c/download-fixture');
  await restored();
});

it('uses an asynchronous page handler and its supplied signed URL without guessing an endpoint', async () => {
  await fixture(`fetch('/api/file').then(r=>r.json()).then(data=>{ const a=document.createElement('a'); a.href=data.url; a.download='result.csv'; a.click(); });`);
  const result = await page.evaluate(readGeneratedDownload, token, 'Result');
  if ('error' in result) throw new Error(result.error);
  expect(result.title).toBe('result.csv');
  expect(Buffer.from(result.base64, 'base64').toString('utf8')).toBe('a,b\n1,2\n');
  await restored();
});

it('restores page APIs when an unsupported download window fails', async () => {
  await fixture(`window.open('about:blank')`);
  await expect(page.evaluate(readGeneratedDownload, token, 'Result')).resolves.toEqual({ error: expect.stringMatching(/unsupported download window/) });
  await restored();
});

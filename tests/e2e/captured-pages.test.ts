/**
 * Captured real pages, exported by the built extension
 *
 * Runs only with REPLAY_CAPTURED=1 (`npm run test:captured`) and only for the
 * samples present in samples/captured/, which is not committed: a sample is a
 * real conversation. See scripts/capture-page.ts for making one and
 * captured-replay.ts for what a replay stands in for.
 *
 * Each export is compared with <platform>.expected.json beside its sample. A
 * missing expectation is written from the first run (or any run with
 * UPDATE_CAPTURED=1): read it against the page before trusting it.
 *
 * DUMP_CAPTURED=<directory> also writes every exported artifact there, to
 * open and compare with the page.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { launchOfflineBrowser, replayThroughExtension, type CapturedSample, type ReplayOptions } from './captured-replay';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// CAPTURED_DIR=<directory> replays another set of samples, e.g. a second
// conversation of a platform that samples/captured/ already has one of.
const SAMPLES = process.env.CAPTURED_DIR
  ? path.resolve(process.env.CAPTURED_DIR)
  : path.resolve(__dirname, '../../samples/captured');
const names = process.env.REPLAY_CAPTURED && fs.existsSync(SAMPLES)
  ? fs.readdirSync(SAMPLES).filter(name => /^llm-export-sample-[a-z]+\.json$/.test(name)).sort()
  : [];

interface Exported {
  messages: Array<{ role: string; content: string }>;
  artifacts: Array<{ title?: string; version?: string }>;
  warnings: string[];
}

function readExport(data: string, warnings: string[]): Exported {
  const rows = data.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  return {
    // Timestamps are the export time on DOM platforms, so they are left out.
    messages: rows.filter(row => row.role).map(row => ({ role: row.role, content: row.content })),
    artifacts: rows.filter(row => row._artifact).map(row => ({ title: row.title, version: row.version })),
    warnings,
  };
}

describe.skipIf(names.length === 0)('captured pages replayed through the built extension', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await launchOfflineBrowser();
  }, 30000);

  afterAll(async () => {
    await browser?.close();
  });

  it.each(names)('%s exports what was verified for it', async (name) => {
    const sample = JSON.parse(fs.readFileSync(path.join(SAMPLES, name), 'utf8')) as CapturedSample;
    const options: ReplayOptions = {};
    const visualPath = path.join(SAMPLES, 'llm-export-sample-gemini-visual.json');
    if (sample.platform === 'gemini' && fs.existsSync(visualPath)) {
      options.geminiVisual = JSON.parse(fs.readFileSync(visualPath, 'utf8'));
      const shimPath = path.join(SAMPLES, 'gemini-shim.html');
      if (fs.existsSync(shimPath)) options.geminiShim = fs.readFileSync(shimPath, 'utf8');
    }

    const result = await replayThroughExtension(browser, sample, options);

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const exported = readExport(result.data!, result.warnings);
    expect(exported.messages.length).toBeGreaterThan(0);
    const artifactRows = result.data!.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)).filter(row => row._artifact);
    if (process.env.DUMP_CAPTURED) {
      fs.mkdirSync(process.env.DUMP_CAPTURED, { recursive: true });
      artifactRows.forEach((row, index) =>
        fs.writeFileSync(path.join(process.env.DUMP_CAPTURED!, `${sample.platform}-${index + 1}.html`), row.content));
    }
    if (options.geminiVisual) {
      // The visual's own document was drawn by its scripts in the replayed
      // frame and handed over by the extension's script inside that frame.
      const title = /<title>([^<]*)<\/title>/.exec(String(options.geminiVisual.toFrame[0].data.body))?.[1] ?? '';
      const visual = artifactRows.find(row => row.title === `${title}.html`);
      expect(visual, `an artifact named after the visual's title "${title}"`).toBeDefined();
      expect(visual.content.length).toBeGreaterThan(1000);
      expect(visual.content).not.toMatch(/<script|@import/i);
    }
    // Every source dialog that was opened is closed again.
    expect(result.dialogClicks % 2).toBe(0);
    expect(result.openDialogs).toBe(0);

    const expectedPath = path.join(SAMPLES, `${sample.platform}.expected.json`);
    if (!fs.existsSync(expectedPath) || process.env.UPDATE_CAPTURED) {
      fs.writeFileSync(expectedPath, JSON.stringify(exported, null, 1) + '\n');
      console.warn(`captured-pages: wrote ${expectedPath}; read it against the page before trusting it`);
      return;
    }
    expect(exported).toEqual(JSON.parse(fs.readFileSync(expectedPath, 'utf8')));
  }, 300000);
});

import { expect, it } from 'vitest';
import { fileArtifactFromResponse } from '../../src/content/parsers/file-artifact';
import { buildJsonl } from '../../src/content/serializer';

it('keeps UTF-8 code, whitespace, and CSV text exactly through JSONL', async () => {
  const content = '# 한글\n\ndef run():\n    return "ok"\n';
  const artifact = await fileArtifactFromResponse(new Response(content), 'backtest.py');
  expect(artifact.content).toBe(content);
  const rows = (await buildJsonl([], {
    platform: 'chatgpt', url: 'https://chatgpt.com/c/test', exported_at: '2026-11-05',
  }, [artifact])).split('\n').map(JSON.parse);
  expect(rows[1].content).toBe(content);
  expect(rows[1].encoding).toBeUndefined();
});

it('preserves every binary byte with an explicit encoding and media type', async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255, 128, 13, 10]);
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const artifact = await fileArtifactFromResponse(new Response(bytes, { headers: { 'content-type': mime } }), 'results.xlsx');
  expect(artifact).toMatchObject({ title: 'results.xlsx', version: 'file', encoding: 'base64', mime_type: mime, size_bytes: bytes.length });
  expect(Buffer.from(artifact.content, 'base64')).toEqual(Buffer.from(bytes));
});

it('keeps undecodable text as bytes instead of silently replacing characters', async () => {
  const bytes = new Uint8Array([0xff, 0xfe, 0x41, 0]);
  const artifact = await fileArtifactFromResponse(new Response(bytes), 'report.csv');
  expect(artifact.encoding).toBe('base64');
  expect(Buffer.from(artifact.content, 'base64')).toEqual(Buffer.from(bytes));
});

it('keeps UTF-8 byte order marks without changing the file', async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0a]);
  const artifact = await fileArtifactFromResponse(new Response(bytes), 'report.csv');
  expect(Array.from(new TextEncoder().encode(artifact.content))).toEqual(Array.from(bytes));
});

it('rejects failed and truncated downloads', async () => {
  await expect(fileArtifactFromResponse(new Response('denied', { status: 403 }), 'results.py')).rejects.toThrow('HTTP 403');
  await expect(fileArtifactFromResponse(new Response('short'), 'results.py', { expectedSize: 20 })).rejects.toThrow(/5 of 20 bytes/);
});

it('rejects HTML login/error pages substituted for generated files', async () => {
  await expect(fileArtifactFromResponse(new Response('<html>Sign in</html>', {
    headers: { 'content-type': 'text/html' },
  }), 'results.xlsx')).rejects.toThrow(/HTML/);
});

it('limits streamed downloads even when no content length is advertised', async () => {
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array([1, 2, 3, 4])); controller.close();
  } });
  await expect(fileArtifactFromResponse(new Response(stream), 'file.zip', { maxBytes: 3 })).rejects.toThrow(/limit/);
});

it('accepts a real zero-byte file when its expected size is zero', async () => {
  const artifact = await fileArtifactFromResponse(new Response(''), 'empty.py', { expectedSize: 0 });
  expect(artifact.content).toBe('');
  expect(artifact.size_bytes).toBe(0);
});

it('does not mistake Office Open XML binary MIME types for XML text', async () => {
  // A valid empty ZIP directory is entirely UTF-8-decodable, just like some
  // binary chunks. The Office media type must not classify it as XML text.
  const bytes = new Uint8Array([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]);
  const artifact = await fileArtifactFromResponse(new Response(bytes, { headers: {
    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  } }), 'results.xlsx');
  expect(artifact.encoding).toBe('base64');
  expect(Buffer.from(artifact.content, 'base64')).toEqual(Buffer.from(bytes));
});

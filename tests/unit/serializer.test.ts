import { describe, it, expect, vi, beforeEach } from 'vitest';
import { inlineImages } from '../../src/content/converter';
import { buildJsonl } from '../../src/content/serializer';
import type { ParsedMessage, ExportMetadata, ArtifactData } from '../../src/content/parsers/interface';

// Mock the converter module
vi.mock('../../src/content/converter', () => ({
  htmlToMarkdown: vi.fn((html: string) => `[MD]${html}[/MD]`),
  inlineImages: vi.fn((html: string) => Promise.resolve(html))
}));

describe('buildJsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps downloaded HTML bytes verbatim instead of rewriting its images', async () => {
    const source = '<!doctype html>\n<html><body><img src="/chart.png"></body></html>';
    const jsonl = await buildJsonl([], { platform: 'chatgpt', url: 'https://chatgpt.com/c/test', exported_at: '2026-11-05' }, [
      { title: 'original.html', version: 'file', mime_type: 'text/html', size_bytes: new TextEncoder().encode(source).length, content: source },
    ]);
    expect(JSON.parse(jsonl.split('\n')[1]).content).toBe(source);
    expect(inlineImages).not.toHaveBeenCalled();
  });

  it('should serialize single message to JSONL', async () => {
    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<p>Hello</p>', timestamp: '2025-11-29T10:00:00Z' }
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');

    expect(lines.length).toBe(2); // metadata + 1 message

    const metaLine = JSON.parse(lines[0]);
    expect(metaLine).toHaveProperty('_meta', true);
    expect(metaLine.platform).toBe('chatgpt');
    expect(metaLine.url).toBe('https://chatgpt.com/c/123');

    const messageLine = JSON.parse(lines[1]);
    expect(messageLine.role).toBe('user');
    expect(messageLine.content).toBe('[MD]<p>Hello</p>[/MD]');
    expect(messageLine.timestamp).toBe('2025-11-29T10:00:00Z');
  });

  it('should handle multiple messages', async () => {
    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<p>Q1</p>', timestamp: '2025-11-29T10:00:00Z' },
      { role: 'assistant', contentHtml: '<p>A1</p>', timestamp: '2025-11-29T10:00:05Z' },
      { role: 'user', contentHtml: '<p>Q2</p>', timestamp: '2025-11-29T10:00:10Z' }
    ];
    const metadata: ExportMetadata = {
      platform: 'claude',
      url: 'https://claude.ai/chat/abc',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');

    expect(lines.length).toBe(4); // metadata + 3 messages

    const msg1 = JSON.parse(lines[1]);
    const msg2 = JSON.parse(lines[2]);
    const msg3 = JSON.parse(lines[3]);

    expect(msg1.role).toBe('user');
    expect(msg2.role).toBe('assistant');
    expect(msg3.role).toBe('user');
  });

  it('should handle content with newlines', async () => {
    const messages: ParsedMessage[] = [
      {
        role: 'user',
        contentHtml: '<p>Line 1\nLine 2\nLine 3</p>',
        timestamp: '2025-11-29T10:00:00Z'
      }
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');

    // Each line should be valid JSON
    lines.forEach(line => {
      if (line.trim()) {
        expect(() => JSON.parse(line)).not.toThrow();
      }
    });

    const messageLine = JSON.parse(lines[1]);
    expect(messageLine.content).toContain('[MD]');
  });

  it('should add timestamp if missing', async () => {
    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<p>Hello</p>' } // No timestamp
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');
    const messageLine = JSON.parse(lines[1]);

    expect(messageLine.timestamp).toBeDefined();
    expect(messageLine.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/); // ISO 8601 format
  });

  it('should call inlineImages then htmlToMarkdown for each message', async () => {
    const converterModule = await import('../../src/content/converter');
    const htmlToMarkdown = converterModule.htmlToMarkdown as ReturnType<typeof vi.fn>;
    const inlineImages = converterModule.inlineImages as ReturnType<typeof vi.fn>;

    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<p>Message 1</p>', timestamp: '2025-11-29T10:00:00Z' },
      { role: 'assistant', contentHtml: '<p>Message 2</p>', timestamp: '2025-11-29T10:00:05Z' }
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    await buildJsonl(messages, metadata);

    expect(inlineImages).toHaveBeenCalledTimes(2);
    expect(inlineImages).toHaveBeenCalledWith('<p>Message 1</p>', expect.objectContaining({ cache: expect.any(Map), warnings: [] }));
    expect(inlineImages).toHaveBeenCalledWith('<p>Message 2</p>', expect.objectContaining({ cache: expect.any(Map), warnings: [] }));
    expect(htmlToMarkdown).toHaveBeenCalledTimes(2);
    expect(htmlToMarkdown).toHaveBeenCalledWith('<p>Message 1</p>');
    expect(htmlToMarkdown).toHaveBeenCalledWith('<p>Message 2</p>');
  });

  it('should pass the inlined HTML from inlineImages into htmlToMarkdown', async () => {
    const converterModule = await import('../../src/content/converter');
    const htmlToMarkdown = converterModule.htmlToMarkdown as ReturnType<typeof vi.fn>;
    const inlineImages = converterModule.inlineImages as ReturnType<typeof vi.fn>;
    inlineImages.mockResolvedValueOnce('<p>inlined</p>');

    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<img src="https://example.com/x.png">', timestamp: '2025-11-29T10:00:00Z' }
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    await buildJsonl(messages, metadata);

    expect(htmlToMarkdown).toHaveBeenCalledWith('<p>inlined</p>');
  });

  it('should handle empty message array', async () => {
    const messages: ParsedMessage[] = [];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');

    expect(lines.length).toBe(1); // Only metadata
    const metaLine = JSON.parse(lines[0]);
    expect(metaLine._meta).toBe(true);
  });

  it('should produce valid JSON for each line', async () => {
    const messages: ParsedMessage[] = [
      { role: 'user', contentHtml: '<p>Q1</p>', timestamp: '2025-11-29T10:00:00Z' },
      { role: 'assistant', contentHtml: '<p>A1</p>', timestamp: '2025-11-29T10:00:05Z' }
    ];
    const metadata: ExportMetadata = {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2025-11-29T10:01:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');

    // Every line must be valid JSON
    lines.forEach((line, index) => {
      if (line.trim()) {
        expect(() => JSON.parse(line), `Line ${index} should be valid JSON`).not.toThrow();
      }
    });
  });

  it('should include all metadata fields in meta line', async () => {
    const messages: ParsedMessage[] = [];
    const metadata: ExportMetadata = {
      platform: 'gemini',
      url: 'https://gemini.google.com/app/xyz',
      exported_at: '2025-11-29T12:00:00Z'
    };

    const jsonl = await buildJsonl(messages, metadata);
    const lines = jsonl.split('\n');
    const metaLine = JSON.parse(lines[0]);

    expect(metaLine._meta).toBe(true);
    expect(metaLine.platform).toBe('gemini');
    expect(metaLine.url).toBe('https://gemini.google.com/app/xyz');
    expect(metaLine.exported_at).toBe('2025-11-29T12:00:00Z');
  });

  it('should include project field in meta line when provided', async () => {
    const messages: ParsedMessage[] = [];
    const metadata: ExportMetadata = {
      platform: 'claude',
      url: 'https://claude.ai/chat/abc',
      exported_at: '2025-11-29T12:00:00Z',
      project: { id: '019f782f-e345-76c2-b0ee-a9b085792526', name: '투자: AI' }
    };

    const jsonl = await buildJsonl(messages, metadata);
    const metaLine = JSON.parse(jsonl.split('\n')[0]);

    expect(metaLine.project).toEqual({
      id: '019f782f-e345-76c2-b0ee-a9b085792526',
      name: '투자: AI'
    });
  });

  it('should write Markdown content verbatim without HTML conversion', async () => {
    const converterModule = await import('../../src/content/converter');
    const htmlToMarkdown = converterModule.htmlToMarkdown as ReturnType<typeof vi.fn>;
    const messages: ParsedMessage[] = [
      { role: 'assistant', contentMarkdown: '**Arc** <not html>', timestamp: '2026-09-24T01:00:00Z' }
    ];

    const jsonl = await buildJsonl(messages, {
      platform: 'claude',
      url: 'https://claude.ai/chat/abc',
      exported_at: '2026-09-24T01:01:00Z'
    });

    expect(htmlToMarkdown).not.toHaveBeenCalled();
    expect(JSON.parse(jsonl.split('\n')[1]).content).toBe('**Arc** <not html>');
  });

  it('should record warnings in the meta line', async () => {
    const jsonl = await buildJsonl([], {
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/123',
      exported_at: '2026-09-24T01:01:00Z',
      warnings: ['Message 2 (assistant) exported 0 of the 480 characters on the page.']
    });

    expect(JSON.parse(jsonl.split('\n')[0]).warnings).toEqual([
      'Message 2 (assistant) exported 0 of the 480 characters on the page.'
    ]);
  });

  // ============================================================
  // Artifact support
  // ============================================================

  describe('artifact support', () => {
    const defaultMetadata: ExportMetadata = {
      platform: 'claude',
      url: 'https://claude.ai/chat/abc',
      exported_at: '2025-11-29T10:01:00Z'
    };

    it('should append _artifact line when artifact is provided', async () => {
      const messages: ParsedMessage[] = [
        { role: 'user', contentHtml: '<p>Create a doc</p>', timestamp: '2025-11-29T10:00:00Z' },
        { role: 'assistant', contentHtml: '<p>Here it is</p>', timestamp: '2025-11-29T10:00:05Z' }
      ];
      const artifact: ArtifactData = {
        title: 'My Document',
        version: 'v3',
        content: '# My Document\n\nContent here'
      };

      const jsonl = await buildJsonl(messages, defaultMetadata, [artifact]);
      const lines = jsonl.split('\n');

      expect(lines.length).toBe(4); // meta + 2 messages + 1 artifact

      const artifactLine = JSON.parse(lines[3]);
      expect(artifactLine._artifact).toBe(true);
      expect(artifactLine.title).toBe('My Document');
      expect(artifactLine.version).toBe('v3');
      expect(artifactLine.content).toBe('# My Document\n\nContent here');
    });

    it('should not add artifact line when artifact is undefined', async () => {
      const messages: ParsedMessage[] = [
        { role: 'user', contentHtml: '<p>Hello</p>', timestamp: '2025-11-29T10:00:00Z' }
      ];

      const jsonl = await buildJsonl(messages, defaultMetadata);
      const lines = jsonl.split('\n');

      expect(lines.length).toBe(2); // meta + 1 message
      // No _artifact line
      lines.forEach(line => {
        const parsed = JSON.parse(line);
        expect(parsed._artifact).toBeUndefined();
      });
    });

    it('should not add artifact lines for an empty artifact list', async () => {
      const messages: ParsedMessage[] = [
        { role: 'user', contentHtml: '<p>Hello</p>', timestamp: '2025-11-29T10:00:00Z' }
      ];

      const jsonl = await buildJsonl(messages, defaultMetadata, []);
      const lines = jsonl.split('\n');

      expect(lines.length).toBe(2); // meta + 1 message
    });

    it('should write one _artifact line per artifact, in order', async () => {
      const artifacts: ArtifactData[] = [
        { title: 'Plan', version: 'v2', content: '# Plan' },
        { title: 'claude/report.md', version: 'file', content: '# Report' },
      ];

      const jsonl = await buildJsonl([], defaultMetadata, artifacts);
      const lines = jsonl.split('\n').map((line) => JSON.parse(line));

      expect(lines.slice(1)).toEqual([
        { _artifact: true, title: 'Plan', version: 'v2', content: '# Plan' },
        { _artifact: true, title: 'claude/report.md', version: 'file', content: '# Report' },
      ]);
    });

    it('should write artifact content verbatim, since it is already source text', async () => {
      const converterModule = await import('../../src/content/converter');
      const htmlToMarkdown = converterModule.htmlToMarkdown as ReturnType<typeof vi.fn>;
      vi.clearAllMocks();

      const artifact: ArtifactData = { title: 'Doc', version: 'v1', content: '<h1>Raw</h1>' };

      const jsonl = await buildJsonl([], defaultMetadata, [artifact]);

      expect(htmlToMarkdown).not.toHaveBeenCalled();
      expect(JSON.parse(jsonl.split('\n')[1]).content).toBe('<h1>Raw</h1>');
    });
  });
});

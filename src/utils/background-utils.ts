/// <reference lib="es2022.intl" />

/**
 * Background Script Utility Functions
 * URL 검증, 플랫폼 추출, 파일명 생성 등의 유틸리티 함수
 */

export const SUPPORTED_HOSTS = ['chatgpt.com', 'claude.ai', 'gemini.google.com', 'grok.com', 'perplexity.ai', 'asksurf.ai'];

/**
 * URL이 지원되는 사이트인지 확인
 */
export function isSupportedUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const hostname = new URL(url).hostname;
    return SUPPORTED_HOSTS.some((host) => host === 'asksurf.ai' ? hostname === host : hostname.includes(host));
  } catch {
    return false;
  }
}

/**
 * URL에서 플랫폼 이름 추출
 */
export function getPlatformName(url: string): string {
  const hostname = new URL(url).hostname;
  if (hostname.includes('chatgpt.com')) return 'chatgpt';
  if (hostname.includes('claude.ai')) return 'claude';
  if (hostname.includes('gemini.google.com')) return 'gemini';
  if (hostname.includes('grok.com')) return 'grok';
  if (hostname.includes('perplexity.ai')) return 'perplexity';
  if (hostname === 'asksurf.ai') return 'surf';
  return 'unknown';
}

/**
 * 파일명에 사용할 수 없는 문자를 _로 대체
 */
export function sanitizeFilename(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '_');
}

// Leave room for Chrome's duplicate suffix. Count decomposed Unicode for macOS.
const MAX_FILENAME_BYTES = 200;
const JSONL_EXTENSION = '.jsonl';
const filenameEncoder = new TextEncoder();

function filenameBytes(value: string): number {
  return filenameEncoder.encode(value.normalize('NFD')).length;
}

function compactFilenameTitle(title: string, budget: number): string {
  const sanitized = sanitizeFilename(title);
  if (filenameBytes(sanitized) <= budget) return sanitized;

  const sentence = new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(title.trim()).containing(0);
  const opening = sanitizeFilename((sentence?.segment ?? title).trim().replace(/[.!?。！？]+$/u, ''));
  let compact = '';
  let used = 0;
  for (const { segment } of new Intl.Segmenter().segment(opening)) {
    used += filenameBytes(segment);
    if (used > budget) break;
    compact += segment;
  }
  return compact.trimEnd();
}

/**
 * 파일명 생성 (platform_{title}.jsonl 또는 platform_timestamp.jsonl)
 */
export function generateFilename(url: string, title?: string): string {
  const prefix = `${getPlatformName(url)}_`;

  if (title) {
    const budget = MAX_FILENAME_BYTES - filenameBytes(prefix + JSONL_EXTENSION);
    const stem = compactFilenameTitle(title, budget);
    if (stem) return prefix + stem + JSONL_EXTENSION;
  }

  // Fallback to timestamp if no title
  const now = new Date();
  const timestamp = now.toISOString().replace(/[-:]/g, '').split('.')[0];
  return prefix + timestamp + JSONL_EXTENSION;
}

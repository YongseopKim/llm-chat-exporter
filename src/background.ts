/**
 * Background Script (Service Worker)
 * 단축키 이벤트를 리스닝하고 Content Script와 통신
 */

import { saveExportPart } from './export-download';
import { isSupportedUrl, generateFilename } from './utils/background-utils';
import { collectGeneratedDownload } from './generated-download';
import { collectRichSources } from './chatgpt-rich-sources';
import { collectResearchFrames } from './research-frames';
import { collectClaudeDoc } from './claude-doc-frames';
import { collectGrokBotPage } from './grok-bot-page-frames';
import { handleImageRequest } from './image-assets';
import { collectClaudeVisualization } from './claude-visualization-frames';
import { collectClaudePageCitations } from './claude-page-citations';
import {
  executeVersionedContentScript,
  type ExportResponse,
} from './content-script-loader';

declare const __LLM_CHAT_EXPORTER_BUILD_ID__: string;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'SAVE_EXPORT_PART') return false;
  if (sender.frameId !== 0 || !sender.tab?.id || !sender.url || !sender.tab.url
      || !isSupportedUrl(sender.url) || new URL(sender.url).origin !== new URL(sender.tab.url).origin
      || new URL(sender.url).pathname !== new URL(sender.tab.url).pathname
      || typeof message.filename !== 'string' || typeof message.data !== 'string') {
    sendResponse({ success: false, error: 'Export parts must come from their conversation.' });
    return false;
  }
  saveExportPart(message.filename, message.data, message.encoding).then(
    () => sendResponse({ success: true }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_GENERATED_DOWNLOAD') return false;
  if (!sender.tab?.id || !sender.tab.url || !sender.url || sender.frameId !== 0
      || !['https://chatgpt.com', 'https://claude.ai', 'https://grok.com', 'https://gemini.google.com'].includes(new URL(sender.url).origin)
      || new URL(sender.url).origin !== new URL(sender.tab.url).origin
      || new URL(sender.url).pathname !== new URL(sender.tab.url).pathname
      || typeof message.token !== 'string' || typeof message.title !== 'string') {
    sendResponse({ success: false, error: 'Generated downloads must be requested by their conversation.' });
    return false;
  }
  collectGeneratedDownload(sender.tab.id, message.token, message.title, new URL(sender.url).origin).then(
    download => sendResponse({ success: true, download }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_CLAUDE_VISUALIZATION') return false;
  if (!sender.tab?.id || !sender.tab.url || !sender.url || sender.frameId !== 0
      || new URL(sender.url).origin !== 'https://claude.ai' || new URL(sender.tab.url).origin !== 'https://claude.ai'
      || typeof message.frameName !== 'string' || typeof message.frameUrl !== 'string') {
    sendResponse({ success: false, error: 'Visualizations must be requested by the Claude conversation.' });
    return false;
  }
  collectClaudeVisualization(sender.tab.id, message.frameName, message.frameUrl).then(
    html => sendResponse({ success: true, html }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_CLAUDE_CITATIONS') return false;
  if (!sender.tab?.id || !sender.tab.url || !sender.url || sender.frameId !== 0
      || new URL(sender.url).origin !== 'https://claude.ai' || new URL(sender.tab.url).origin !== 'https://claude.ai') {
    sendResponse({ success: false, error: 'Citations must be requested by the Claude conversation.' });
    return false;
  }
  collectClaudePageCitations(sender.tab.id).then(
    messages => sendResponse({ success: true, messages }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_GROK_BOT_PAGE') return false;
  if (!sender.tab?.id || !sender.tab.url || new URL(sender.tab.url).hostname !== 'grok.com' || sender.frameId !== 0
      || typeof message.title !== 'string' || typeof message.onlyCard !== 'boolean') {
    sendResponse({ success: false, error: 'Bot pages must be requested by the Grok conversation.' });
    return false;
  }
  collectGrokBotPage(sender.tab.id, message.title, message.onlyCard).then(
    html => sendResponse({ success: true, html }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_EXPORT_IMAGE') return false;
  handleImageRequest(message.url, sender).then(
    dataUri => sendResponse({ success: true, dataUri }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_RICH_SOURCES') return false;
  if (!sender.tab?.id || !sender.tab.url || new URL(sender.tab.url).hostname !== 'chatgpt.com' || sender.frameId !== 0
      || typeof message.id !== 'string' || !message.id
      || (message.ids !== undefined && (!Array.isArray(message.ids) || !message.ids.includes(message.id) || message.ids.some((id: unknown) => typeof id !== 'string' || !id)))) {
    sendResponse({ success: false, error: 'Rich sources must be requested by the ChatGPT conversation.' });
    return false;
  }
  collectRichSources(sender.tab.id, message.id, message.ids).then(
    result => sendResponse({ success: true, ...result }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_CLAUDE_DOC') return false;
  if (!sender.tab?.id || !sender.tab.url || new URL(sender.tab.url).hostname !== 'claude.ai' || sender.frameId !== 0) {
    sendResponse({ success: false, error: 'Documents must be requested by the Claude conversation.' });
    return false;
  }
  if (typeof message.artifactId !== 'string' || typeof message.title !== 'string') {
    sendResponse({ success: false, error: 'Invalid Claude document request.' });
    return false;
  }
  collectClaudeDoc(sender.tab.id, message.artifactId, message.title).then(
    html => sendResponse({ success: true, html }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'READ_RESEARCH_FRAMES') return false;
  if (!sender.tab?.id || !sender.tab.url || new URL(sender.tab.url).hostname !== 'chatgpt.com' || sender.frameId !== 0) {
    sendResponse({ success: false, error: 'Research frames must be requested by the ChatGPT conversation.' });
    return false;
  }
  if (!Array.isArray(message.urls) || !message.urls.length || message.urls.some((url: unknown) => typeof url !== 'string')) {
    sendResponse({ success: false, error: 'Invalid research frame request.' });
    return false;
  }
  collectResearchFrames(sender.tab.id, message.urls).then(
    reports => sendResponse({ success: true, reports }),
    error => sendResponse({ success: false, error: error.message }),
  );
  return true;
});

/**
 * JSONL 데이터의 첫 줄(메타데이터)에서 title 추출
 */
function extractTitleFromJsonl(data: string): string | undefined {
  try {
    const firstLine = data.split('\n')[0];
    const meta = JSON.parse(firstLine);
    return meta.title;
  } catch {
    return undefined;
  }
}

/**
 * JSONL 데이터를 파일로 다운로드
 * Service Worker에서는 URL.createObjectURL을 사용할 수 없으므로 Data URL 사용
 */
async function downloadJsonl(data: string, url: string): Promise<void> {
  const title = extractTitleFromJsonl(data);
  const filename = generateFilename(url, title);
  const dataUrl = 'data:application/jsonl;charset=utf-8,' + encodeURIComponent(data);

  await chrome.downloads.download({
    url: dataUrl,
    filename: filename,
    saveAs: false,
  });
}

/**
 * Content Script를 동적으로 주입하고 실행
 */
async function executeContentScript(tabId: number): Promise<ExportResponse> {
  return executeVersionedContentScript(tabId, __LLM_CHAT_EXPORTER_BUILD_ID__, {
    sendMessage: (targetTabId, message) => chrome.tabs.sendMessage(targetTabId, { ...message, ...(message.type.startsWith('EXPORT_CONVERSATION:') ? { format: 'parts' } : {}) }),
    inject: async (targetTabId) => {
      await chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        files: ['dist/content.js'],
      });
    },
  });
}

/**
 * 단축키 명령 리스너
 */
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'export-conversation') return;

  // 현재 활성 탭 가져오기
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab.id || !tab.url) {
    console.log('No active tab found');
    return;
  }

  if (!isSupportedUrl(tab.url)) {
    console.log('Unsupported site:', tab.url);
    // Show user-friendly notification
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'LLM Chat Exporter',
      message: 'This site is not supported. Please use on ChatGPT, Claude, Gemini, Grok, Perplexity, or Surf.',
      priority: 1
    });
    return;
  }

  console.log('Exporting conversation from:', tab.url);
  chrome.notifications.create({
    type: 'basic', iconUrl: 'icons/icon48.png', title: 'Export in progress',
    message: 'Reading the conversation and its files. You will be notified when the export finishes.', priority: 1,
  });

  try {
    const response = await executeContentScript(tab.id);

    if (response.inProgress) {
      chrome.notifications.create({
        type: 'basic', iconUrl: 'icons/icon48.png', title: 'Export in progress',
        message: response.error || 'Wait for the current export to finish.', priority: 1,
      });
      return;
    }

    if (response.success && response.folder) {
      const warnings = response.warnings ?? [];
      chrome.notifications.create({
        type: 'basic', iconUrl: 'icons/icon48.png',
        title: warnings.length ? 'Exported with warnings' : 'Export Successful',
        message: `Saved ${response.messageCount ?? 0} messages in ${response.folder}. Attachments are saved beside the JSONL files.`
          + (warnings.length ? `\n${warnings.join('\n')}` : ''),
        priority: warnings.length ? 2 : 1,
      });
    } else if (response.success && response.data) {
      // Success: download JSONL data
      await downloadJsonl(response.data, tab.url);
      console.log('Export completed successfully');

      // Show success notification, flagging an export that may not match the page
      const title = extractTitleFromJsonl(response.data);
      const warnings = response.warnings ?? [];
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: warnings.length > 0 ? 'Exported with warnings' : 'Export Successful',
        message:
          `Exported ${response.messageCount ?? 0} messages to ${generateFilename(tab.url, title)}` +
          (warnings.length > 0 ? `\n${warnings.join('\n')}` : ''),
        priority: warnings.length > 0 ? 2 : 1
      });
    } else {
      // Error: show user-friendly notification and download error details
      console.error('Export failed:', response.error);

      // User-friendly error notification
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'Export Failed',
        message: response.error || 'An unknown error occurred. Check downloaded error file for details.',
        priority: 2
      });

      // Still download error details for debugging
      const errorData = JSON.stringify({
        success: false,
        error: response.error,
        timestamp: new Date().toISOString(),
        url: tab.url
      }, null, 2);
      await downloadJsonl(errorData, tab.url);
      console.log('Error details downloaded for debugging');
    }
  } catch (error) {
    console.error('Failed to execute content script:', error);

    // Show error notification to user
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Export Failed',
      message: 'Failed to initialize export. This may happen if the page is not fully loaded.',
      priority: 2
    });

    // Download error info for debugging
    const errorData = JSON.stringify({
      success: false,
      error: error instanceof Error ? error.message : String(error),
      timestamp: new Date().toISOString(),
      url: tab.url
    }, null, 2);
    await downloadJsonl(errorData, tab.url);
  }
});

console.log('LLM Chat Exporter background script loaded');

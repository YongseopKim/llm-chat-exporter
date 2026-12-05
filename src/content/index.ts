/**
 * Content Script
 * Background Script의 메시지를 받아 대화 내용을 추출
 */

import { ParserFactory } from './parsers/factory';
import { ExportSession } from './export-parts';
import { buildJsonl } from './serializer';
import { getPlatformName } from '../utils/background-utils';
import { exportMessageType, pingMessageType, type ExportResponse } from '../content-script-loader';
import type { ExportMetadata } from './parsers/interface';

declare const __LLM_CHAT_EXPORTER_BUILD_ID__: string;

interface ExportMessage {
  type: 'EXPORT_CONVERSATION';
  format?: 'parts';
}

interface PingMessage {
  type: 'PING_EXPORTER';
}

type ContentMessage = ExportMessage | PingMessage;

declare global {
  interface Window {
    __llmChatExporterListenerInstalled__?: boolean;
    __llmChatExporterBuilds__?: Set<string>;
    /** Shared by injected builds so only one parser can manipulate this tab. */
    __llmChatExporterExportInProgress__?: boolean;
    __llmChatExporterPendingSession__?: ExportSession;
  }
}

/**
 * Main export function
 * Reads the conversation through the platform's parser and serializes it
 */
async function exportConversation(parts = false): Promise<ExportResponse> {
  const pending = window.__llmChatExporterPendingSession__;
  if (parts && pending) {
    if (pending.metadata.url !== window.location.href) {
      throw new Error('An interrupted export belongs to another conversation. Return to that conversation to resume, or reload this tab to start a new export.');
    }
    await pending.run();
    delete window.__llmChatExporterPendingSession__;
    return { success: true, folder: pending.folder, messageCount: pending.conversation.messages.length, warnings: pending.getWarnings() };
  }
  const started = performance.now();
  console.log('LLM Chat Exporter: Starting export...');

  const parser = ParserFactory.getParser(window.location.href);
  if (!parser) {
    throw new Error(
      `No parser for this platform: ${getPlatformName(window.location.href)}`
    );
  }

  if (parser.isGenerating()) {
    throw new Error('Response is still generating. Please wait until it completes.');
  }

  const conversation = await parser.readConversation();
  const readMs = Math.round(performance.now() - started);

  if (conversation.messages.length === 0) {
    throw new Error(
      'No messages found in this conversation. ' +
      'Please ensure the conversation has at least one message before exporting.'
    );
  }

  console.log(`LLM Chat Exporter: Found ${conversation.messages.length} messages`);

  const metadata: ExportMetadata = {
    platform: getPlatformName(window.location.href) as ExportMetadata['platform'],
    url: window.location.href,
    exported_at: new Date().toISOString(),
    ...(conversation.title && { title: conversation.title }),
    ...(conversation.project && { project: conversation.project }),
    ...(conversation.warnings.length > 0 && { warnings: conversation.warnings }),
  };
  if (parts) {
    const session = new ExportSession(conversation, metadata, async (path, data, options) => {
      const response = await chrome.runtime.sendMessage({ type: 'SAVE_EXPORT_PART', filename: `${session.folder}/${path}`, data, encoding: options?.encoding });
      if (!response?.success) throw new Error(response?.error || 'The export file was not acknowledged. Retry the shortcut in this tab.');
    });
    window.__llmChatExporterPendingSession__ = session;
    await session.run();
    delete window.__llmChatExporterPendingSession__;
    return { success: true, folder: session.folder, messageCount: conversation.messages.length, warnings: session.getWarnings() };
  }
  const jsonl = await buildJsonl(conversation.messages, metadata, conversation.artifacts);

  const warnings: string[] = JSON.parse(jsonl.split('\n')[0]).warnings ?? [];
  for (const warning of warnings) console.warn(`LLM Chat Exporter: ${warning}`);
  console.log(`LLM Chat Exporter: Export complete (read=${readMs}ms, serialize=${Math.round(performance.now() - started - readMs)}ms, total=${Math.round(performance.now() - started)}ms)`);
  return {
    success: true,
    data: jsonl,
    messageCount: conversation.messages.length,
    warnings,
  };
}

/**
 * Message listener - handles export requests from background script
 */
window.__llmChatExporterBuilds__ ??= new Set<string>();

if (!window.__llmChatExporterBuilds__.has(__LLM_CHAT_EXPORTER_BUILD_ID__)) {
  window.__llmChatExporterBuilds__.add(__LLM_CHAT_EXPORTER_BUILD_ID__);
  window.__llmChatExporterListenerInstalled__ = true;
  const currentPingType = pingMessageType(__LLM_CHAT_EXPORTER_BUILD_ID__);
  const currentExportType = exportMessageType(__LLM_CHAT_EXPORTER_BUILD_ID__);
  chrome.runtime.onMessage.addListener(
    (
      message: ContentMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: ExportResponse) => void
    ) => {
      if (message.type === currentPingType || message.type === 'PING_EXPORTER') {
        sendResponse({ success: true });
        return false;
      }

      if (message.type === currentExportType || message.type === 'EXPORT_CONVERSATION') {
        if (window.__llmChatExporterExportInProgress__) {
          sendResponse({ success: false, inProgress: true,
            error: 'An export is already running in this tab. Wait for it to finish.' });
          return false;
        }
        window.__llmChatExporterExportInProgress__ = true;
        console.log('LLM Chat Exporter: Export request received');

        exportConversation(message.format === 'parts')
          .finally(() => { delete window.__llmChatExporterExportInProgress__; })
          .then(sendResponse)
          .catch((error) => {
            console.error('LLM Chat Exporter: Export failed', error);
            sendResponse({
              success: false,
              error: error.message || 'Unknown error occurred'
            });
          });

        return true;
      }
    }
  );
}

console.log('LLM Chat Exporter content script loaded on:', window.location.hostname);

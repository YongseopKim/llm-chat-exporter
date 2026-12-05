export interface ExportResponse {
  success: boolean;
  data?: string;
  /** Folder containing bounded data files and their manifest. */
  folder?: string;
  error?: string;
  /** A duplicate request was refused; the original export is still running. */
  inProgress?: boolean;
  /** Messages in the export, excluding metadata and artifact lines */
  messageCount?: number;
  /** Signs that the export may not match the page */
  warnings?: string[];
}

interface ContentScriptLoaderDependencies {
  sendMessage(tabId: number, message: { type: string }): Promise<unknown>;
  inject(tabId: number): Promise<void>;
}

export function pingMessageType(buildId: string): string {
  return `PING_EXPORTER:${buildId}`;
}

export function exportMessageType(buildId: string): string {
  return `EXPORT_CONVERSATION:${buildId}`;
}

/**
 * Inject the bundle unless this exact build is already running in the tab.
 *
 * A tab without any content script rejects the ping. A tab that holds only
 * another build's script resolves it with undefined, and the export request
 * too (measured in Chrome; tests/e2e/export-flow.test.ts). That happens when
 * the bundle is rebuilt while the extension stays loaded: the worker and the
 * page end up on different builds. So only a ping this build answers counts.
 */
export async function executeVersionedContentScript(
  tabId: number,
  buildId: string,
  dependencies: ContentScriptLoaderDependencies
): Promise<ExportResponse> {
  let running = false;
  try {
    const ping = (await dependencies.sendMessage(tabId, { type: pingMessageType(buildId) })) as
      | { success?: boolean }
      | undefined;
    running = ping?.success === true;
  } catch {
    // no content script in the tab
  }
  if (!running) await dependencies.inject(tabId);

  const response = (await dependencies.sendMessage(tabId, {
    type: exportMessageType(buildId),
  })) as ExportResponse | undefined;
  if (!response) {
    // The bundle that was just injected is not this build either: the worker
    // still runs the build it started from, and the files are newer.
    return {
      success: false,
      error: "The exporter in this page is a different build from the one the extension is running: the extension's files "
        + 'changed after it was loaded. Reload the extension at chrome://extensions/ and try again.',
    };
  }
  return response;
}

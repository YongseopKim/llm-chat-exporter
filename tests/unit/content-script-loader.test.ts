/**
 * What Chrome answers in each case is measured in a real Chrome by
 * tests/e2e/export-flow.test.ts ("gets no answer and no error from a tab that
 * holds only another build"): a tab without any content script rejects the
 * message, a tab whose content script is another build resolves it with
 * undefined.
 */

import { describe, expect, it, vi } from 'vitest';
import { executeVersionedContentScript } from '../../src/content-script-loader';

describe('executeVersionedContentScript', () => {
  it('injects the current bundle when the tab holds no content script', async () => {
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Could not establish connection. Receiving end does not exist.'))
      .mockResolvedValueOnce({ success: true, data: 'current export' });
    const inject = vi.fn().mockResolvedValue(undefined);

    await expect(
      executeVersionedContentScript(17, 'build-current', { sendMessage, inject })
    ).resolves.toEqual({ success: true, data: 'current export' });

    expect(sendMessage).toHaveBeenNthCalledWith(1, 17, {
      type: 'PING_EXPORTER:build-current',
    });
    expect(inject).toHaveBeenCalledWith(17);
    expect(sendMessage).toHaveBeenNthCalledWith(2, 17, {
      type: 'EXPORT_CONVERSATION:build-current',
    });
  });

  // 2026-11-30: three exports failed with "Cannot read properties of
  // undefined (reading 'success')" after the bundle was rebuilt while the
  // extension stayed loaded and the tab kept the previous build's script.
  it('injects the current bundle when only another build is in the tab and leaves the ping unanswered', async () => {
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ success: true, data: 'current export' });
    const inject = vi.fn().mockResolvedValue(undefined);

    await expect(
      executeVersionedContentScript(17, 'build-current', { sendMessage, inject })
    ).resolves.toEqual({ success: true, data: 'current export' });

    expect(inject).toHaveBeenCalledWith(17);
    expect(sendMessage).toHaveBeenLastCalledWith(17, {
      type: 'EXPORT_CONVERSATION:build-current',
    });
  });

  it('reuses a content script only when the current build answers', async () => {
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true, data: 'current export' });
    const inject = vi.fn().mockResolvedValue(undefined);

    await executeVersionedContentScript(17, 'build-current', { sendMessage, inject });

    expect(inject).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenLastCalledWith(17, {
      type: 'EXPORT_CONVERSATION:build-current',
    });
  });

  // The worker still runs the build it was started from while the bundle on
  // disk, which is what gets injected, is a newer one.
  it('says to reload the extension when the injected bundle does not answer the export either', async () => {
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Could not establish connection. Receiving end does not exist.'))
      .mockResolvedValueOnce(undefined);
    const inject = vi.fn().mockResolvedValue(undefined);

    await expect(
      executeVersionedContentScript(17, 'build-current', { sendMessage, inject })
    ).resolves.toEqual({
      success: false,
      error: "The exporter in this page is a different build from the one the extension is running: the extension's files "
        + 'changed after it was loaded. Reload the extension at chrome://extensions/ and try again.',
    });
  });
});

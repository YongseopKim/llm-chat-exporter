import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveExportPart } from '../../src/export-download';
const folder='chatgpt_export_12345678-1234-1234-1234-123456789abc';
beforeEach(() => {
  vi.mocked(chrome.downloads.download).mockResolvedValue(7);
  chrome.downloads.search=vi.fn();
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it('waits for completion, not just download acceptance', async () => {
  const filename=`${folder}/messages-000001-0001.jsonl`;
  vi.mocked(chrome.downloads.search).mockResolvedValueOnce([{id:7,state:'in_progress',exists:true} as any])
    .mockResolvedValue([{id:7,state:'complete',exists:true,fileSize:3,filename:`/Downloads/${filename}`} as any]);
  vi.useFakeTimers();
  let done=false;
  const result=saveExportPart(filename,'abc').then(()=>{done=true;});
  await Promise.resolve();await Promise.resolve();
  expect(done).toBe(false);
  await vi.runAllTimersAsync();await result;
  expect(done).toBe(true);
});
it('saves original binary bytes and reports interruption', async () => {
  const filename=`${folder}/attachment-000001-original.pdf`;
  vi.mocked(chrome.downloads.search).mockResolvedValue([{id:7,state:'interrupted',error:'FILE_NO_SPACE'} as any]);
  await expect(saveExportPart(filename,'AP+A','base64')).rejects.toThrow('FILE_NO_SPACE');
  expect(chrome.downloads.download).toHaveBeenCalledWith(expect.objectContaining({url:'data:application/octet-stream;base64,AP+A',filename}));
});
it('rejects a renamed download rather than writing a manifest that points at a missing file', async () => {
  vi.mocked(chrome.downloads.search).mockResolvedValue([{id:7,state:'complete',exists:true,fileSize:3,filename:'/Downloads/other.jsonl'} as any]);
  await expect(saveExportPart(`${folder}/messages-000002-0001.jsonl`,'abc')).rejects.toThrow('did not match');
});
it('refuses output outside the export folder', async () => {
  await expect(saveExportPart(`${folder}/../overwrite.txt`,'abc')).rejects.toThrow('Invalid export part filename');
  expect(chrome.downloads.download).not.toHaveBeenCalled();
});

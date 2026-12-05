import { beforeEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ExportSession } from '../../src/content/export-parts';
import type { Conversation, ExportMetadata } from '../../src/content/parsers/interface';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
const meta = (platform: ExportMetadata['platform']): ExportMetadata => ({ platform, url:`https://${platform}.example/c/1`, exported_at:'2026-12-05T00:00:00Z' });
it.each(['chatgpt','claude','gemini','grok','perplexity','surf'] as const)('%s saves bounded, losslessly reassemblable units with separate artifacts', async platform => {
  const conversation: Conversation = {warnings:[], messages:[
    {role:'user',contentMarkdown:'Repeated prompt'},
    {role:'assistant',contentMarkdown:'한글 🐱 \\ "\n'.repeat(400)},
    {role:'user',contentMarkdown:'Repeated prompt'},
    {role:'assistant',contentMarkdown:''},
  ],artifacts:[{title:'same.pdf',version:'file',encoding:'base64',size_bytes:3,content:'AP+A'}, {title:'same.pdf',version:'file',encoding:'base64',size_bytes:1,content:'AQ=='}]};
  const saved = new Map<string,Buffer>();
  const session = new ExportSession(conversation,meta(platform),async (path,data,options) => { saved.set(path,Buffer.from(data,options?.encoding === 'base64' ? 'base64' : 'utf8')); },2048);
  await session.run();
  const manifest = JSON.parse(saved.get('manifest.json')!.toString());
  expect(manifest.status).toBe('complete');
  expect(manifest.message_count).toBe(4);
  const rows:any[]=[];
  for(const unit of manifest.units.filter((u:any)=>u.kind==='messages')){
    const fragments = unit.parts.map((p:any)=>{
      const data = saved.get(p.path)!;
      expect(data.length).toBeLessThanOrEqual(2048);
      return unit.fragmented ? JSON.parse(data.toString()).text : data.toString();
    });
    rows.push(...fragments.join('').split('\n').map((l:string)=>JSON.parse(l)).filter((r:any)=>!r._meta));
  }
  expect(rows.filter(r=>r.role).map(r=>r.content)).toEqual(conversation.messages.map(m=>m.contentMarkdown));
  expect(rows.filter(r=>r._artifact)).toEqual([]);
  const attachments=manifest.units.filter((u:any)=>u.kind==='artifact');
  expect(saved.get(attachments[0].parts[0].path)).toEqual(Buffer.from([0,255,128]));
  expect(saved.get(attachments[1].parts[0].path)).toEqual(Buffer.from([1]));
  expect(attachments[0].parts[0].path).not.toBe(attachments[1].parts[0].path);
  expect(manifest.units[1].fragmented).toBe(false);
  expect(manifest.units.filter((u:any)=>u.kind==='messages')).toHaveLength(2);
  expect(manifest.units.filter((u:any)=>u.kind==='artifact')).toHaveLength(2);
});

it('retries the failed file without rereading or downloading completed units again', async () => {
  let fail=true; const calls:string[]=[]; const files=new Map<string,string>();
  const session=new ExportSession({messages:[{role:'user',contentMarkdown:'one'},{role:'assistant',contentMarkdown:'two'}],warnings:[]},meta('chatgpt'),async(path,data)=>{
    calls.push(path);
    if(path.startsWith('messages-')&&fail){fail=false;throw new Error('Disk full');}
    files.set(path,data);
  });
  await expect(session.run()).rejects.toThrow('Disk full');
  expect(JSON.parse(files.get('manifest.json')!).status).toBe('incomplete');
  await session.run();
  expect(JSON.parse(files.get('manifest.json')!).status).toBe('complete');
  expect(calls.filter(p=>p.startsWith('messages-'))).toHaveLength(2);
  expect(calls.filter(p=>p==='restore.py')).toHaveLength(1);
});


it('the delivered Python script reconstructs Unicode text, verifies native bytes, and refuses corruption', async () => {
  const directory=mkdtempSync(join(tmpdir(),'export-parts-'));
  try {
    const original='첫 줄\n"quoted" \\ 🐱'.repeat(500);
    const session=new ExportSession({warnings:[],messages:[{role:'user',contentMarkdown:original}],artifacts:[{title:'binary.zip',version:'file',encoding:'base64',content:'AP+A',size_bytes:3}]},meta('claude'),async(path,data,options)=>{
      writeFileSync(join(directory,path),Buffer.from(data,options?.encoding === 'base64' ? 'base64' : 'utf8'));
    },2048);
    await session.run();
    execFileSync('python3',[join(directory,'restore.py')]);
    const result=readFileSync(join(directory,'conversation.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
    expect(result[1].content).toBe(original);
    expect(result[0].attachments[0].path).toMatch(/binary.zip$/);
    expect(result).toHaveLength(2);
    const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'));
    writeFileSync(join(directory,manifest.units[0].parts[0].path),'damaged');
    expect(()=>execFileSync('python3',[join(directory,'restore.py')],{stdio:'pipe'})).toThrow();
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

it('cannot silently finish after preparing an invalid attachment fails', async () => {
  const files=new Map<string,string>();
  const session=new ExportSession({warnings:[],messages:[{role:'user',contentMarkdown:'kept'}],artifacts:[{title:'bad.bin',version:'file',encoding:'base64',content:'AQ==',size_bytes:2}]},meta('grok'),async(path,data)=>{files.set(path,data);});
  await expect(session.run()).rejects.toThrow('size mismatch');
  await expect(session.run()).rejects.toThrow('Preparing an export file failed');
  expect(JSON.parse(files.get('manifest.json')!).status).toBe('incomplete');
});

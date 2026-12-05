import { afterEach, expect, it, vi } from 'vitest';
import * as generated from '../../../src/content/parsers/generated-files';
import { ChatGPTParser } from '../../../src/content/parsers/chatgpt';

const turn = (id: string, content: string) => `<section data-turn="assistant" data-turn-id="${id}"><div class="markdown">${content}</div></section>`;
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

it('freezes every mounted body before a source popup clears a later answer', async () => {
  document.body.innerHTML = '<main>' + turn('first', '<a data-testid="chatgpt-citation" href="https://example.com/a" aria-label="Example: A, https://example.com/a, 추가 출처 1개">A+1</a>') + turn('second', 'The full second answer must survive.') + '</main>';
  const citation = document.querySelector('a')!;
  citation.addEventListener('mouseover', () => {
    document.querySelector('[data-turn-id="second"] .markdown')!.textContent = '';
    const tip = document.createElement('div'); tip.setAttribute('role', 'tooltip');
    tip.innerHTML = '<span>1/2</span><button aria-label="Next source"></button><a href="https://example.com/a">A</a>';
    tip.querySelector('button')!.onclick = () => { tip.querySelector('span')!.textContent = '2/2'; tip.querySelector('a')!.href = 'https://example.com/b'; };
    document.body.append(tip);
  });
  citation.addEventListener('mouseout', () => document.querySelector('[role="tooltip"]')?.remove());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const parser = new ChatGPTParser();
  await parser.loadAllMessages({ timeout: 0 });
  expect(parser.getMessageNodes().map(n => parser.parseNode(n).contentHtml)).toContain('The full second answer must survive.');
});

it('does not append an out-of-order live window after collection has finished', async () => {
  document.body.innerHTML = '<main>' + turn('first', 'First') + turn('second', 'Second') + '</main>';
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const parser = new ChatGPTParser();
  await parser.loadAllMessages({ timeout: 0 });
  document.querySelector('main')!.innerHTML = turn('first', 'First') + turn('unexpected', 'New window');
  expect(parser.getMessageNodes().map(n => parser.parseNode(n).contentHtml)).toEqual(['First', 'Second']);
});

it('refuses an unknown message appearing during enrichment instead of guessing its position', async () => {
  document.body.innerHTML = '<main>' + turn('known', '<a download="report.txt" href="https://chatgpt.com/report.txt">report.txt</a>') + '</main>';
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(generated, 'readGeneratedFile').mockImplementation(async () => {
    document.querySelector('main')!.insertAdjacentHTML('beforeend', turn('unseen', 'Previously unseen answer'));
    return { title: 'report.txt', version: 'file', content: 'original' };
  });
  await expect(new ChatGPTParser().loadAllMessages({ timeout: 0 })).rejects.toThrow('body inventory changed');
});


it('retries a temporarily unavailable generated file when its turn is seen again', async () => {
  document.body.innerHTML = '<main>' + turn('file-answer', '<a download="report.txt" href="https://chatgpt.com/report.txt">report.txt</a>') + '</main>';
  const read = vi.spyOn(generated, 'readGeneratedFile').mockRejectedValueOnce(new Error('control remounted'))
    .mockResolvedValue({title:'report.txt',version:'file',content:'original',size_bytes:8});
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const conversation = await new ChatGPTParser().readConversation();
  expect(read).toHaveBeenCalledTimes(2);
  expect(conversation.artifacts).toContainEqual({title:'report.txt',version:'file',content:'original',size_bytes:8});
  expect(conversation.warnings).toEqual([]);
});


it('restores the viewport without treating it as another history window', async () => {
  document.body.innerHTML='<main><div id="chat" style="overflow-y:auto">'+turn('first','First')+'</div></main>';
  const chat=document.getElementById('chat')!;
  Object.defineProperty(chat,'scrollHeight',{value:1000});
  Object.defineProperty(chat,'clientHeight',{value:500});
  chat.scrollTop=200;
  const positions:number[]=[];
  await new ChatGPTParser().loadAllMessages({stepDelay:0,onStep:()=>{positions.push(chat.scrollTop);}});
  expect(chat.scrollTop).toBe(200);
  expect(positions[positions.length-1]).toBe(0);
});

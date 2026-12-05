import { afterEach, expect, it, vi } from 'vitest';
import { readRichSources, readRichSourcesBatch, collectRichSources } from '../../src/chatgpt-rich-sources';
import { writeCitationSources } from '../../src/content/parsers/chatgpt-citations';

// Schema observed in the user's conversation API on 2026-10-09. The source
// component's state.items carries titles and URLs absent from popup buttons.
const release = { title: 'SEC release', url: 'https://www.sec.gov/release?tracking=original' };
const statement = { title: 'SEC statement', url: 'https://www.sec.gov/statement' };
function fixture(groups = [[release, statement]], displayed = [release, statement]) {
  window.history.replaceState(null, '', '/c/conversation');
  document.body.innerHTML = '<div data-dil-message-id="answer"><span data-d-component="popover-trigger" aria-expanded="false">SEC +1</span></div>';
  const trigger = document.querySelector<HTMLElement>('span')!;
  const cardClick = vi.fn();
  trigger.onclick = () => {
    const old = document.getElementById('sources');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true'); trigger.setAttribute('aria-controls', 'sources');
    const popup = document.createElement('div'); popup.id = 'sources'; popup.setAttribute('role', 'dialog');
    for (const source of displayed) {
      const button = document.createElement('button'); button.dataset.dComponent = 'pressable';
      button.innerHTML = `<span data-d-weight="medium">${source.title}</span>`;
      button.onclick = cardClick; popup.append(button);
    }
    document.body.append(popup);
  };
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ accessToken: 'fixture-token' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ mapping: { answer: { message: { metadata: {
      model_dil_v2: { appData: { opGenui: { componentResults: Object.fromEntries(groups.map((items, i) => [i, { state: { items } }])) } } },
    } } } } }) });
  vi.stubGlobal('fetch', fetch);
  return { fetch, cardClick, trigger };
}
afterEach(() => { document.body.innerHTML = ''; window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('matches popup titles to this answer sources without clicking cards or returning credentials', async () => {
  const { fetch, cardClick, trigger } = fixture();
  const result = await readRichSources('answer');
  expect(result).toEqual({ groups: [[release, statement]], warnings: [] });
  expect(fetch).toHaveBeenNthCalledWith(2, '/backend-api/conversation/conversation', expect.objectContaining({
    credentials: 'include', headers: { Authorization: 'Bearer fixture-token' },
  }));
  expect(cardClick).not.toHaveBeenCalled();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(JSON.stringify(result)).not.toContain('fixture-token');
});

it('reports ambiguous titles rather than assigning an unrelated URL', async () => {
  fixture([[release, statement], [{ ...release, url: 'https://other.example/release' }, statement]]);
  const result = await readRichSources('answer');
  expect(result.groups).toEqual([[]]);
  expect(result.warnings.join(' ')).toMatch(/unique/);
});

it.each(['Lines 27\u201335', 'Page 1', 'Pages 2\u20134'])('preserves uploaded-file citations with %s without inventing a web URL', async location => {
  const title = 'Career notes.md';
  const { trigger, cardClick } = fixture([], [{ title, url: '' }]);
  const open = trigger.onclick!;
  trigger.onclick = event => {
    open.call(trigger, event);
    const card = document.querySelector('[data-d-component="pressable"]');
    if (card) {
      card.setAttribute('aria-label', `Open ${title}`);
      card.insertAdjacentHTML('beforeend', `<span>${location}</span>`);
    }
  };
  const result = await readRichSources('answer');
  expect(result).toEqual({ groups: [[{ title, fileLocation: location }]], warnings: [] });
  writeCitationSources(trigger, result.groups[0]);
  expect(document.body.textContent).toContain(`[File: Career notes.md, ${location}]`);
  expect(document.querySelector('a')).toBeNull();
  expect(cardClick).not.toHaveBeenCalled();
});

it('preserves both original Wiley URLs when identical titles identify the same DOI', async () => {
  // Observed in the supplied ledger-history answer on 2026-10-22: the two
  // Cite components have this same title but landing/full-text URL variants.
  const article = {
    title: 'The emergence of double entry bookkeeping - Sangster - 2025 - The Economic History Review',
    url: 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13358?utm_source=chatgpt.com',
  };
  const full = { ...article, url: 'https://onlinelibrary.wiley.com/doi/full/10.1111/ehr.13358?utm_source=chatgpt.com' };
  const { cardClick } = fixture([[full], [article]], [article]);
  expect(await readRichSources('answer')).toEqual({ groups: [[article, full]], warnings: [] });
  expect(cardClick).not.toHaveBeenCalled();
});

it.each([
  'https://onlinelibrary.wiley.com/doi/full/10.1111/other-paper',
  'https://other.example/doi/full/10.1111/ehr.13358',
])('does not merge same-title papers with a different DOI or publisher: %s', async url => {
  const article = { title: 'A shared title', url: 'https://onlinelibrary.wiley.com/doi/10.1111/ehr.13358' };
  fixture([[article], [{ ...article, url }]], [article]);
  const result = await readRichSources('answer');
  expect(result.groups).toEqual([[]]);
  expect(result.warnings.join(' ')).toMatch(/unique/);
});

it('rejects a missing answer and HTTP errors without leaking response bodies', async () => {
  const { fetch } = fixture();
  await expect(readRichSources('other-answer')).rejects.toThrow(/unavailable/);
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockReset().mockResolvedValue({ ok: false, status: 401, json: async () => ({ secret: 'never read' }) });
  await expect(readRichSources('answer')).rejects.toThrow('HTTP 401');
});

it('uses MAIN only for the requested tab and answer', async () => {
  vi.mocked(chrome.scripting.executeScript).mockResolvedValue([{ frameId: 0, result: { answer: { groups: [[release]], warnings: [] } } }]);
  expect(await collectRichSources(7, 'answer')).toEqual({ groups: [[release]], warnings: [] });
  expect(chrome.scripting.executeScript).toHaveBeenCalledWith({ target: { tabId: 7 }, world: 'MAIN', func: readRichSourcesBatch, args: [['answer']] });
});

it('fetches the conversation once for mounted answers and keeps identical titles scoped to their answer', async () => {
  const { fetch } = fixture();
  const secondSources = [release, statement].map(source => ({ ...source, url: source.url + '/second' }));
  const second = document.createElement('div'); second.setAttribute('data-dil-message-id', 'second');
  second.innerHTML = '<button data-d-component="popover-trigger" aria-expanded="false">Sources</button>';
  const trigger = second.querySelector('button')!;
  trigger.onclick = () => {
    const old = document.getElementById('second-popup');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true'); trigger.setAttribute('aria-controls', 'second-popup');
    const popup = document.createElement('div'); popup.id = 'second-popup';
    popup.innerHTML = secondSources.map(source => `<button data-d-component="pressable"><span data-d-weight="medium">${source.title}</span></button>`).join('');
    document.body.append(popup);
  };
  document.body.append(second);
  const entry = (items: typeof secondSources) => ({ message: { metadata: { model_dil_v2: { appData: { opGenui: { componentResults: { result: { state: { items } } } } } } } } });
  fetch.mockReset().mockResolvedValueOnce({ ok: true, json: async () => ({ accessToken: 'fixture-token' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ mapping: { answer: entry([release, statement]), second: entry(secondSources) } }) });
  const result = await readRichSourcesBatch(['answer', 'second']);
  expect(fetch).toHaveBeenCalledTimes(2); // Session and conversation, independent of answer count.
  expect(result.answer).toEqual({ groups: [[release, statement]], warnings: [] });
  expect(result.second).toEqual({ groups: [secondSources], warnings: [] });
  expect(JSON.stringify(result)).not.toContain('fixture-token');
});

it('waits for source titles when popup cards mount before their content', async () => {
  const { trigger } = fixture();
  trigger.onclick = () => {
    const old = document.getElementById('sources');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', 'sources');
    const popup = document.createElement('div'); popup.id = 'sources';
    popup.innerHTML = '<button data-d-component="pressable"></button><button data-d-component="pressable"></button>';
    document.body.append(popup);
    setTimeout(() => {
      popup.querySelectorAll('button').forEach((card, index) => {
        card.innerHTML = `<span data-d-weight="medium">${[release, statement][index].title}</span>`;
      });
    }, 50);
  };
  expect(await readRichSources('answer')).toEqual({ groups: [[release, statement]], warnings: [] });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it('reads a newly opened dialog without aria-controls and matches exact unstyled card titles', async () => {
  const { trigger, cardClick } = fixture();
  document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><p>Unrelated open panel</p></div>');
  trigger.onclick = () => {
    const old = document.getElementById('actual-popup');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true');
    const popup = document.createElement('div'); popup.id = 'actual-popup'; popup.setAttribute('role', 'dialog');
    for (const source of [release, statement]) {
      const card = document.createElement('button'); card.dataset.dComponent = 'pressable';
      card.innerHTML = `<span><strong>${source.title}</strong></span><small>Publisher</small>`;
      card.onclick = cardClick; popup.append(card);
    }
    document.body.append(popup);
  };
  expect(await readRichSources('answer')).toEqual({ groups: [[release, statement]], warnings: [] });
  expect(cardClick).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')?.textContent).toBe('Unrelated open panel');
});

it('reads exact source titles from native Open labels when the card text includes a date', async () => {
  const sec = { title: 'SEC', url: 'https://www.sec.gov/Archives/edgar/data/report.htm' };
  const methodology = { title: 'downloads.coindesk.com', url: 'https://downloads.coindesk.com/methodology.pdf' };
  const { trigger } = fixture([[sec, methodology]]);
  trigger.onclick = () => {
    const old = document.getElementById('sources');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true'); trigger.setAttribute('aria-controls', 'sources');
    const popup = document.createElement('div'); popup.id = 'sources';
    popup.innerHTML = '<button data-d-component="pressable" aria-label="Open SEC">SEC May 31, 2025</button><button data-d-component="pressable" aria-label="Open downloads.coindesk.com">downloads.coindesk.com CoinDesk 20 Index Methodology</button>';
    document.body.append(popup);
  };
  expect(await readRichSources('answer')).toEqual({ groups: [[sec, methodology]], warnings: [] });
});

it('reads the rendered card URL when the API source title is null, without executing callbacks', async () => {
  const sec = { title: 'SEC', url: 'https://www.sec.gov/Archives/edgar/data/report.htm' };
  const methodology = { title: 'CoinDesk 20 Index Methodology', url: 'https://downloads.coindesk.com/methodology.pdf' };
  const { trigger } = fixture([[{ ...sec, title: null } as unknown as typeof sec, methodology]], [sec, methodology]);
  const cardClick = vi.fn();
  trigger.onclick = () => {
    const old = document.getElementById('sources');
    if (old) { old.remove(); trigger.setAttribute('aria-expanded', 'false'); return; }
    trigger.setAttribute('aria-expanded', 'true'); trigger.setAttribute('aria-controls', 'sources');
    const popup = document.createElement('div'); popup.id = 'sources';
    for (const source of [sec, methodology]) {
      const card = document.createElement('button'); card.dataset.dComponent = 'pressable';
      card.setAttribute('aria-label', `Open ${source.title}`); card.textContent = source.title + ' details';
      card.onclick = cardClick;
      Object.defineProperty(card, '__reactFiber$fixture', { enumerable: true, value: { memoizedProps: {}, return: { memoizedProps: { resetKey: { type: 'box', children: [{ type: 'icon', props: { url: source.url } }] } } } } });
      popup.append(card);
    }
    document.body.append(popup);
  };
  const result = await readRichSources('answer');
  expect(result).toEqual({ groups: [[sec, methodology]], warnings: [] });
  expect(cardClick).not.toHaveBeenCalled();
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { scrollToLoadAll, findScrollContainer, waitForStable } from '../../src/content/scroller';

/**
 * Make an element behave like a real scroll container inside jsdom.
 *
 * jsdom has no layout, so scrollHeight/clientHeight are always 0 and scrollTop
 * is not tracked. These are defined explicitly so the scroller's logic can be
 * exercised.
 */
function makeScrollable(
  el: HTMLElement,
  opts: { scrollHeight: number; clientHeight: number; scrollTop?: number; overflowY?: string }
): void {
  el.style.overflowY = opts.overflowY ?? 'auto';
  Object.defineProperty(el, 'scrollHeight', { value: opts.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: opts.clientHeight, configurable: true });

  let top = opts.scrollTop ?? opts.scrollHeight - opts.clientHeight;
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, opts.scrollHeight - opts.clientHeight));
    },
    configurable: true,
  });
}

describe('findScrollContainer', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('returns null when no element scrolls', () => {
    document.body.innerHTML = '<div id="a"><p>plain</p></div>';
    expect(findScrollContainer()).toBeNull();
  });

  it('finds a nested overflow-y container (Claude puts the chat in one)', () => {
    document.body.innerHTML = '<div id="outer"><div id="chat"></div></div>';
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(chat, { scrollHeight: 8000, clientHeight: 800 });

    expect(findScrollContainer()).toBe(chat);
  });

  it('ignores containers that do not overflow', () => {
    document.body.innerHTML = '<div id="chat"></div>';
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(chat, { scrollHeight: 800, clientHeight: 800 });

    expect(findScrollContainer()).toBeNull();
  });

  it('ignores overflow-hidden containers', () => {
    document.body.innerHTML = '<div id="chat"></div>';
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(chat, { scrollHeight: 8000, clientHeight: 800, overflowY: 'hidden' });

    expect(findScrollContainer()).toBeNull();
  });

  it('picks the tallest scrollable element when several exist', () => {
    document.body.innerHTML = '<div id="side"></div><div id="chat"></div>';
    const side = document.getElementById('side') as HTMLElement;
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(side, { scrollHeight: 2000, clientHeight: 400 });
    makeScrollable(chat, { scrollHeight: 20000, clientHeight: 800 });

    expect(findScrollContainer()).toBe(chat);
  });

  it('prefers the container holding the messages over a taller unrelated one', () => {
    // A long chat-history sidebar can out-scroll the conversation itself
    document.body.innerHTML = `
      <div id="side"></div>
      <div id="chat"><div data-testid="user-message">Hi</div></div>`;
    const side = document.getElementById('side') as HTMLElement;
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(side, { scrollHeight: 90000, clientHeight: 800 });
    makeScrollable(chat, { scrollHeight: 9000, clientHeight: 800 });

    expect(findScrollContainer('[data-testid="user-message"]')).toBe(chat);
  });

  it('falls back to the tallest container when nothing matches the hint', () => {
    document.body.innerHTML = '<div id="chat"></div>';
    const chat = document.getElementById('chat') as HTMLElement;
    makeScrollable(chat, { scrollHeight: 9000, clientHeight: 800 });

    expect(findScrollContainer('[data-testid="user-message"]')).toBe(chat);
  });
});

describe('waitForStable', () => {
  it('resolves after roughly quietPeriod when nothing mutates', async () => {
    const el = document.createElement('div');
    const start = Date.now();

    await waitForStable(el, 40, 1000);

    // Should settle on the quiet period, nowhere near the 1000ms cap
    expect(Date.now() - start).toBeLessThan(300);
  });

  it('keeps waiting while mutations keep happening, then resolves quietPeriod after the last one', async () => {
    const el = document.createElement('div');
    setTimeout(() => el.appendChild(document.createElement('span')), 20);
    setTimeout(() => el.appendChild(document.createElement('span')), 60);

    const start = Date.now();
    await waitForStable(el, 40, 1000);
    const elapsed = Date.now() - start;

    // Last mutation at ~60ms + 40ms quiet period = ~100ms
    expect(elapsed).toBeGreaterThanOrEqual(90);
    // Far under the 1000ms cap - proves it didn't just wait for maxWait
    expect(elapsed).toBeLessThan(500);
  });

  it('never waits past maxWait even if mutations never stop', async () => {
    const el = document.createElement('div');
    const interval = setInterval(() => el.appendChild(document.createElement('span')), 15);

    const start = Date.now();
    await waitForStable(el, 40, 150);
    const elapsed = Date.now() - start;
    clearInterval(interval);

    expect(elapsed).toBeGreaterThanOrEqual(145);
    expect(elapsed).toBeLessThan(400);
  });

  describe('with a selector (scoped to message boundaries)', () => {
    it('ignores mutations inside an already-mounted message (e.g. syntax highlighting, image decode)', async () => {
      const container = document.createElement('div');
      const message = document.createElement('div');
      message.className = 'message';
      container.appendChild(message);

      // Content churning *inside* the one message that's already mounted -
      // no message joins or leaves the matched set.
      setTimeout(() => message.appendChild(document.createElement('span')), 20);
      setTimeout(() => message.appendChild(document.createElement('span')), 60);
      setTimeout(() => message.appendChild(document.createElement('span')), 100);

      const start = Date.now();
      await waitForStable(container, 40, 150, '.message');
      const elapsed = Date.now() - start;

      // The inner noise neither settles the wait early nor extends it: with
      // no message joining the set, the cap is what ends the step.
      expect(elapsed).toBeGreaterThanOrEqual(145);
      expect(elapsed).toBeLessThan(400);
    });

    it('waits for the cap when no message has joined the set yet, instead of settling on the initial silence', async () => {
      // The regression this guards: a step used to arm the quiet timer before
      // anything had mutated, so `quietPeriod` ms of silence resolved it and
      // the scroller moved on. Silence right after a scroll only means the
      // list has not mounted the new window YET - the message below mounts at
      // 120ms, long after a 40ms quiet period would have given up on it.
      const container = document.createElement('div');
      setTimeout(() => {
        const message = document.createElement('div');
        message.className = 'message';
        container.appendChild(message);
      }, 120);

      const start = Date.now();
      await waitForStable(container, 40, 1000, '.message');
      const elapsed = Date.now() - start;

      expect(elapsed).toBeGreaterThanOrEqual(120);
      expect(elapsed).toBeLessThan(500);
    });

    it('resets the wait when a new message actually joins the matched set', async () => {
      const container = document.createElement('div');
      const message1 = document.createElement('div');
      message1.className = 'message';
      container.appendChild(message1);

      // Mounts before the initial 40ms quiet window elapses, so it must be
      // caught while still waiting - not after the fact.
      setTimeout(() => {
        const message2 = document.createElement('div');
        message2.className = 'message';
        container.appendChild(message2);
      }, 20);

      const start = Date.now();
      await waitForStable(container, 40, 1000, '.message');
      const elapsed = Date.now() - start;

      // Extends past the initial quiet window (40ms) because a real message
      // joined the set at ~20ms, pushing settlement to ~20+40=60ms
      expect(elapsed).toBeGreaterThanOrEqual(55);
      expect(elapsed).toBeLessThan(200);
    });
  });
});

describe('scrollToLoadAll', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.stubGlobal('scrollTo', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('when no scroll container exists (fallback)', () => {
    it('falls back to window.scrollTo', async () => {
      await scrollToLoadAll({ stepDelay: 0 });
      expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    });

    it('still invokes onStep so callers can snapshot the DOM', async () => {
      const onStep = vi.fn();
      await scrollToLoadAll({ stepDelay: 0, onStep });
      expect(onStep).toHaveBeenCalled();
    });

    it('waits for an asynchronous onStep before continuing', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let finished = false;

      const scrolling = scrollToLoadAll({
        timeout: 0,
        onStep: () => gate,
      }).then(() => {
        finished = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(finished).toBe(false);

      release();
      await scrolling;
      expect(finished).toBe(true);
    });

    it('resolves without throwing', async () => {
      await expect(scrollToLoadAll({ stepDelay: 0 })).resolves.toBeUndefined();
    });
  });

  describe('when a scroll container exists', () => {
    let chat: HTMLElement;

    beforeEach(() => {
      document.body.innerHTML = '<div id="chat"></div>';
      chat = document.getElementById('chat') as HTMLElement;
      makeScrollable(chat, { scrollHeight: 8000, clientHeight: 800 });
    });

    it('scrolls the container, not the window', async () => {
      await scrollToLoadAll({ stepDelay: 0 });
      expect(window.scrollTo).not.toHaveBeenCalled();
    });

    it('continues in a replaced conversation scroller instead of treating the detached one as complete', async () => {
      chat.innerHTML = '<p class="msg">Original messages</p>';
      let replaced = false;
      const seen: number[] = [];
      await scrollToLoadAll({ stepDelay: 0, contentSelector: '.msg', recoverContainer: true,
        onStep: () => {
          if (!replaced) {
            const next = chat.cloneNode(true) as HTMLElement;
            makeScrollable(next, { scrollHeight: 8000, clientHeight: 800, scrollTop: 6000 });
            chat.replaceWith(next); chat = next; replaced = true;
          }
          seen.push(chat.scrollTop);
        },
      });
      expect(seen).toContain(0);
    });

    it('reaches the top of the container', async () => {
      const reached: number[] = [];
      await scrollToLoadAll({ stepDelay: 0, onStep: () => reached.push(chat.scrollTop) });
      expect(Math.min(...reached)).toBe(0);
    });

    it('reaches the beginning of a conversation taller than 150 viewports', async () => {
      makeScrollable(chat, { scrollHeight: 250000, clientHeight: 800 });
      const reached: number[] = [];
      const onWarning = vi.fn();
      await scrollToLoadAll({ stepDelay: 0, onWarning, onStep: () => { reached.push(chat.scrollTop); } });
      expect(reached).toContain(0);
      expect(onWarning).not.toHaveBeenCalled();
    });

    it('scrolls upward incrementally instead of jumping straight to 0', async () => {
      const seen: number[] = [];
      await scrollToLoadAll({ stepDelay: 0, onStep: () => seen.push(chat.scrollTop) });

      // 7200px of scroll range at ~720px per step needs multiple stops;
      // a single jump to 0 would never mount the messages in between.
      expect(new Set(seen).size).toBeGreaterThan(3);
    });

    it('snapshots the starting position before scrolling away from it', async () => {
      const seen: number[] = [];
      await scrollToLoadAll({ stepDelay: 0, onStep: () => seen.push(chat.scrollTop) });

      // The newest messages are mounted at the bottom; losing them while
      // scrolling up is exactly the failure this guards against.
      expect(seen[0]).toBe(7200);
    });

    it('restores the original scroll position when finished', async () => {
      await scrollToLoadAll({ stepDelay: 0 });
      expect(chat.scrollTop).toBe(7200);
    });

    it('stops once the top is reached and nothing new appears', async () => {
      const onStep = vi.fn();
      await scrollToLoadAll({ stepDelay: 0, maxSteps: 100, onStep });

      // ~10 steps to climb 7200px + stable rounds + restore; nowhere near maxSteps
      expect(onStep.mock.calls.length).toBeLessThan(20);
    });

    it('never exceeds maxSteps even if the container keeps growing', async () => {
      // Simulate infinite lazy loading: content grows every time it is measured
      let height = 8000;
      Object.defineProperty(chat, 'scrollHeight', {
        get: () => (height += 800),
        configurable: true,
      });

      const onStep = vi.fn();
      await scrollToLoadAll({ stepDelay: 0, maxSteps: 5, onStep });

      expect(onStep.mock.calls.length).toBeLessThanOrEqual(5 + 2);
    });

    it('reports a time limit and restores the scroll position if history never settles', async () => {
      const originalTop = chat.scrollTop;
      const onWarning = vi.fn();
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      await scrollToLoadAll({ stepDelay: 0, maxDuration: 10, onWarning,
        onStep: () => { now += 5; },
      });
      expect(onWarning).toHaveBeenCalledWith(expect.stringContaining('time limit'));
      expect(chat.scrollTop).toBe(originalTop);
    });

    it('warns when the step cap is hit before the top ever settles', async () => {
      // Same infinite-growth simulation as above: the container never
      // reports two stable steps at the top, so maxSteps is what stops it.
      let height = 8000;
      Object.defineProperty(chat, 'scrollHeight', {
        get: () => (height += 800),
        configurable: true,
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await scrollToLoadAll({ stepDelay: 0, maxSteps: 5 });

      expect(warn).toHaveBeenCalled();
    });

    it('does not warn when the top settles normally', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await scrollToLoadAll({ stepDelay: 0, maxSteps: 100 });

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('stepping relative to the topmost mounted message', () => {
    /**
     * Give an element a fake vertical position, since jsdom has no layout and
     * reports every rect as zero.
     */
    function placeAt(el: Element, top: number): void {
      el.getBoundingClientRect = () => ({ top, bottom: top, height: 0 }) as DOMRect;
    }

    beforeEach(() => {
      document.body.innerHTML = '<div id="chat"><div class="msg"></div></div>';
    });

    it('jumps to just above the topmost mounted message instead of creeping through it', async () => {
      // One 30000px-tall message with the viewport near its bottom: stepping
      // by viewports would spend ~37 steps inside a message already captured.
      const chat = document.getElementById('chat') as HTMLElement;
      makeScrollable(chat, { scrollHeight: 100000, clientHeight: 1000, scrollTop: 99000 });
      placeAt(chat, 0);
      placeAt(chat.querySelector('.msg') as Element, -30000);

      const seen: number[] = [];
      await scrollToLoadAll({
        stepDelay: 0,
        maxSteps: 3,
        contentSelector: '.msg',
        onStep: () => seen.push(chat.scrollTop),
      });

      // Message top sits at container scroll offset 99000 - 30000 = 69000,
      // and the step leaves 0.9 of a viewport of overlap above it.
      expect(seen[1]).toBe(69000 - 900);
    });

    it('still steps by a viewport when the topmost message is below the viewport', async () => {
      // Nothing above the viewport has mounted yet, so there is no anchor to
      // jump to and the walk has to keep moving up on its own.
      const chat = document.getElementById('chat') as HTMLElement;
      makeScrollable(chat, { scrollHeight: 100000, clientHeight: 1000, scrollTop: 50000 });
      placeAt(chat, 0);
      placeAt(chat.querySelector('.msg') as Element, 20000);

      const seen: number[] = [];
      await scrollToLoadAll({
        stepDelay: 0,
        maxSteps: 3,
        contentSelector: '.msg',
        onStep: () => seen.push(chat.scrollTop),
      });

      expect(seen[1]).toBe(50000 - 900);
    });

    it('can inventory every viewport without jumping to a tall message top', async () => {
      const chat = document.getElementById('chat') as HTMLElement;
      makeScrollable(chat, { scrollHeight: 100000, clientHeight: 1000, scrollTop: 99000 });
      placeAt(chat, 0);
      placeAt(chat.querySelector('.msg') as Element, -30000);
      const seen: number[] = [];
      await scrollToLoadAll({
        stepDelay: 0, maxSteps: 1, contentSelector: '.msg', anchorToContent: false,
        onStep: () => { seen.push(chat.scrollTop); },
      });
      expect(seen[1]).toBe(99000 - 900);
    });
  });
});

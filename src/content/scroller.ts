/**
 * Scroller - DOM Virtualization Handler
 *
 * Loads messages that are not currently mounted by scrolling the conversation
 * back through its history.
 *
 * WHY THIS IS NOT window.scrollTo:
 * The original implementation (2025-11-29) called `window.scrollTo(0, 0)` once
 * and waited a second. On claude.ai and the other supported sites the
 * conversation does not live in the document scroller - it lives in a nested
 * element with `overflow-y: auto`, so scrolling the window moves nothing.
 *
 * The validation that justified the simple version measured the same wrong
 * element: it recorded `Viewport = ScrollHeight: 782px` for a 32-message
 * conversation and read that as "everything fits on one screen" instead of
 * "the window never scrolls" (see validation-results.md). The conclusion
 * "DOM virtualization not working as expected, CONFIDENCE: HIGH" rests on a
 * scroll that never happened.
 *
 * This version finds the element that actually scrolls, walks it upward one
 * viewport at a time, and lets the caller snapshot the DOM at every stop via
 * `onStep` - which is what makes virtualized lists recoverable, since a
 * message unmounts again as soon as it leaves the viewport.
 *
 * WHY EACH STEP WAITS ON MUTATIONOBSERVER, NOT A FIXED DELAY:
 * A fixed per-step delay has to assume the worst case content could ever take
 * to mount, and every step pays that cost even when the DOM settles almost
 * immediately - the wait time scales with the number of steps a long
 * conversation needs, which made exporting a long conversation slow. Each
 * step now waits only until the container goes quiet (see `waitForStable`),
 * so `stepDelay` is a safety cap rather than a delay every step pays in full.
 */

/** Minimum overflow (px) before an element counts as a real scroll container */
const MIN_OVERFLOW_PX = 50;

/** Fraction of a viewport to move per step; the overlap keeps items from being skipped */
const STEP_RATIO = 0.9;

/** Step size used when the container reports no height (jsdom, hidden panes) */
const FALLBACK_STEP_PX = 800;

export interface ScrollOptions {
  /** Restrict discovery to the conversation being exported. */
  root?: HTMLElement;

  /** Include newer virtualized turns even when export begins at the top or middle. */
  startFromBottom?: boolean;

  /** After jumping to the bottom, wait for the platform to mount its newest window. */
  isBottomReady?: (container: HTMLElement) => boolean;

  /** Reacquire a scroller replaced while a platform source drawer is opened. */
  recoverContainer?: boolean;

  /** Anchor to a message intersecting the viewport when older turns stay mounted offscreen. */
  anchorWithinViewport?: boolean;

  /** Disable message-top jumps for a body inventory that must visit every viewport. */
  anchorToContent?: boolean;

  /**
   * Upper bound on how long a single scroll step may wait, in ms. Default: 400
   *
   * This is a cap, not a fixed delay: each step actually waits only until the
   * DOM stops mutating (see `quietPeriod`), so most steps finish well under
   * this. It only gets fully spent when content keeps mutating the whole time
   * (or in an environment with no MutationObserver signal at all).
   */
  stepDelay?: number;

  /**
   * How long the container must go without a mutation before a step is
   * considered settled, in ms. Default: 50
   *
   * Safe to keep low now that only message-boundary changes count as
   * meaningful (see `waitForStable`): this only needs to bridge the handful
   * of mutations a single genuine message mount produces, not survive
   * unrelated content still rendering elsewhere.
   */
  quietPeriod?: number;

  /**
   * Optional hard cap on scroll steps. By default the walk continues until
   * the top settles, subject to maxDuration, regardless of conversation length.
   */
  maxSteps?: number;

  /** Maximum duration of the scroll walk in ms. Default: 15 minutes. */
  maxDuration?: number;

  /** Steps at the top with nothing new before stopping. Default: 2 */
  stableSteps?: number;

  /**
   * Called at the start of the upward walk and after every step.
   *
   * Virtualized lists unmount messages as they leave the viewport, so a caller
   * that only reads the DOM at the end sees a single window of the
   * conversation. Collect here instead. A returned promise is awaited before
   * scrolling can unmount the current window.
   */
  onStep?: () => void | Promise<void>;

  /** A restored viewport is not necessarily adjacent to the collected history. */
  collectAfterRestore?: boolean;

  /** Wait when no scroll container is found, in ms. Default: 1000 */
  timeout?: number;

  /**
   * Selector identifying content that lives inside the conversation's
   * scroll container - used to tell it apart from other scrollers on the page.
   */
  contentSelector?: string;

  /** Whether the platform is still fetching older history at the top. */
  isLoading?: () => boolean;

  /** Maximum wait for an in-flight history request, in ms. Default: 15000. */
  loadTimeout?: number;

  /** Report an incomplete walk to the export's metadata as well as the console. */
  onWarning?: (warning: string) => void;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for a scroll step to settle: resolves once `target` has gone
 * `quietPeriod` ms without a *meaningful* mutation, or once `maxWait` ms
 * have passed in total, whichever comes first.
 *
 * A fixed delay has to assume the worst case (the slowest a long
 * conversation's history could ever take to mount) and pay that cost on
 * every single step. Watching the DOM instead means a step that settles
 * quickly returns quickly, and `maxWait` only gets fully spent by content
 * that is genuinely still mutating.
 *
 * WHY MEANINGFUL, NOT JUST ANY MUTATION:
 * Once a message is mounted, plenty of content inside it keeps mutating for
 * reasons that have nothing to do with more history loading - a syntax
 * highlighter wrapping code text in `<span>`s, an image's attributes
 * changing as it decodes, a diagram swapping a placeholder for its render.
 * Resetting the quiet timer for every one of those cosmetic changes means a
 * conversation with a few content-heavy messages pays close to `maxWait` on
 * nearly every step even though no new message ever needed to be captured.
 * When `selector` is given, only a change to the actual set of matching
 * elements (one joining or leaving) counts; content churn inside an
 * already-matched element is ignored, since the export only needs the
 * element to exist to capture it, not to have finished its own rendering.
 *
 * WHY SILENCE DOES NOT END A STEP THAT IS WAITING FOR A SELECTOR:
 * The quiet timer used to be armed before anything had mutated, so a step
 * ended `quietPeriod` ms after the scroll whether or not the list had
 * rendered the window it was scrolled to. Silence right after a scroll is not
 * evidence that nothing will mount - it is the normal state of a virtualized
 * list that has not rendered yet, and a message that mounts a moment later is
 * unmounted again by the next step, never seen. Measured on 2026-09-06
 * against a live 16-message claude.ai conversation, this collected 2 of 16.
 * With a selector the quiet timer is therefore armed only once a matching
 * element has actually joined or left the set, and `maxWait` is what ends a
 * step where nothing mounts. Without a selector every mutation is meaningful
 * and there is nothing specific to wait for, so the old behaviour stands.
 *
 * @param target - Node to observe for mutations (the scroll container)
 * @param quietPeriod - Ms of silence required after a change before settling
 * @param maxWait - Hard cap on total wait time; also the whole wait when
 *   `selector` is given and nothing matching ever mounts
 * @param selector - When given, scopes "meaningful" to changes in the set of
 *   elements matching this selector rather than any mutation at all
 */
export function waitForStable(
  target: Element,
  quietPeriod: number,
  maxWait: number,
  selector?: string
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let quietTimer: ReturnType<typeof setTimeout>;
    let lastMatched: Element[] = selector ? Array.from(target.querySelectorAll(selector)) : [];

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      observer.disconnect();
      resolve();
    };

    const isMeaningful = (): boolean => {
      if (!selector) {
        return true;
      }
      const current = Array.from(target.querySelectorAll(selector));
      const changed =
        current.length !== lastMatched.length || current.some((el, i) => el !== lastMatched[i]);
      lastMatched = current;
      return changed;
    };

    const maxTimer = setTimeout(finish, maxWait);
    const observer = new MutationObserver(() => {
      if (!isMeaningful()) {
        return;
      }
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietPeriod);
    });

    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });

    if (!selector) {
      quietTimer = setTimeout(finish, quietPeriod);
    }
  });
}

/**
 * Read an element's computed overflow-y, tolerating foreign documents
 *
 * Tests (and content scripts running before layout) may hold elements whose
 * owning window differs from the global one, so the element's own view is
 * asked first and the inline style is used as a last resort.
 */
function readOverflowY(el: HTMLElement): string {
  const view = el.ownerDocument?.defaultView;
  if (view?.getComputedStyle) {
    try {
      return view.getComputedStyle(el).overflowY || '';
    } catch {
      // fall through to the inline style
    }
  }
  return el.style?.overflowY || '';
}

/**
 * Find the element the conversation actually scrolls in
 *
 * A container holding a message wins over every container that does not:
 * a long chat-history sidebar can easily out-scroll the conversation, and
 * scrolling it would load nothing. Size only breaks ties.
 *
 * @param contentSelector - Selector for content that must live in the container
 * @returns The scroll container, or null when the page scrolls in the window
 */
export function findScrollContainer(contentSelector?: string, root: ParentNode = document): HTMLElement | null {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('div, main, section, article'));
  if (root.nodeType === 1) candidates.unshift(root as HTMLElement);

  let best: HTMLElement | null = null;
  let bestHoldsContent = false;

  for (const el of candidates) {
    if (!/^(auto|scroll|overlay)$/.test(readOverflowY(el))) {
      continue;
    }
    if (el.scrollHeight <= el.clientHeight + MIN_OVERFLOW_PX) {
      continue;
    }

    const holdsContent = contentSelector ? el.querySelector(contentSelector) !== null : false;

    if (!best || (holdsContent && !bestHoldsContent)) {
      best = el;
      bestHoldsContent = holdsContent;
      continue;
    }
    if (holdsContent === bestHoldsContent && el.scrollHeight > best.scrollHeight) {
      best = el;
    }
  }

  return best;
}

/**
 * Where the topmost mounted message sits in the container's scroll coordinates
 *
 * WHY THE WALK IS ANCHORED TO A MESSAGE RATHER THAN COUNTED IN PIXELS:
 * Stepping a fixed fraction of a viewport assumes the pixels below the step
 * stay where they were, and in a virtualized list they do not - a row that
 * mounts replaces an estimated height with its real one, and everything below
 * shifts. Measured on 2026-09-06 on a live claude.ai conversation, the
 * container grew from 29592px to 33672px during a single upward walk, which
 * is enough to carry whole messages past the viewport unseen. Anchoring each
 * step to the topmost element still mounted re-reads the layout every time,
 * so a shift is absorbed instead of accumulated. It also stops the walk from
 * spending dozens of steps inside one very tall message that is already
 * captured (the largest single turn in that conversation was 30800px, or 37
 * viewports).
 *
 * @param container - The conversation's scroll container
 * @param contentSelector - Selector for message elements, when known
 * @returns Offset of the first matching element, or null when there is
 *   nothing to anchor to (no selector, or nothing mounted)
 */
function topmostContentOffset(container: HTMLElement, contentSelector?: string, withinViewport = false): number | null {
  if (!contentSelector) {
    return null;
  }

  const viewport = container.getBoundingClientRect();
  if (withinViewport) {
    for (const message of container.querySelectorAll(contentSelector)) {
      const box = message.getBoundingClientRect();
      if (box.bottom > viewport.top && box.top < viewport.bottom) {
        return container.scrollTop + box.top - viewport.top;
      }
    }
    return null;
  }

  const first = container.querySelector(contentSelector);
  return first ? container.scrollTop + first.getBoundingClientRect().top - viewport.top : null;
}

/**
 * Scroll the conversation back to its beginning so every message is loaded
 *
 * Walks the scroll container upward one viewport at a time, calling `onStep`
 * at each stop, and stops once the top is reached with nothing new appearing.
 * The original scroll position is restored afterwards.
 *
 * Falls back to the previous window-scroll behaviour when no scroll container
 * exists, so platforms that scroll the document keep working.
 *
 * @example
 * await scrollToLoadAll();                              // fire and forget
 * await scrollToLoadAll({ onStep: () => snapshot() });  // virtualized list
 */
export async function scrollToLoadAll(options: ScrollOptions = {}): Promise<void> {
  const {
    stepDelay = 400,
    quietPeriod = 50,
    maxSteps = Infinity,
    maxDuration = 15 * 60 * 1000,
    stableSteps = 2,
    onStep,
    timeout = 1000,
    contentSelector,
    isLoading,
    loadTimeout = 15000,
    onWarning,
  } = options;

  const foundContainer = findScrollContainer(contentSelector, options.root);

  if (!foundContainer) {
    window.scrollTo(0, 0);
    await onStep?.();
    await wait(timeout);
    await onStep?.();
    return;
  }

  let container: HTMLElement = foundContainer;
  const refreshContainer = () => {
    if (container.isConnected) return;
    const replacement = options.recoverContainer ? findScrollContainer(contentSelector, options.root) : null;
    if (!replacement?.isConnected || (contentSelector && !replacement.querySelector(contentSelector))) {
      throw new Error('The conversation scroll container changed during export. Please export again.');
    }
    container = replacement;
  };
  const originalTop = container.scrollTop;
  const reversed =
    container.ownerDocument.defaultView?.getComputedStyle(container).flexDirection === 'column-reverse';
  const topBoundary = () => (reversed ? container.clientHeight - container.scrollHeight : 0);
  const atBeginning = () => container.scrollTop <= topBoundary() + 1;

  let stable = 0;
  let reachedTop = false;
  const deadline = Date.now() + maxDuration;
  try {
    if (options.startFromBottom) {
      container.scrollTop = reversed ? 0 : container.scrollHeight;
      await waitForStable(container, quietPeriod, stepDelay, contentSelector);
      if (options.isBottomReady) {
        const deadline = Date.now() + loadTimeout;
        refreshContainer();
        const bottom = () => reversed ? 0 : container.scrollHeight - container.clientHeight;
        while (Math.abs(container.scrollTop - bottom()) > 1 || !options.isBottomReady(container)) {
          if (Date.now() >= deadline) {
            throw new Error('The newest conversation messages are still loading. Please wait and export again.');
          }
          if (Math.abs(container.scrollTop - bottom()) > 1) container.scrollTop = bottom();
          await wait(Math.min(100, loadTimeout));
          refreshContainer();
        }
      }
    }
    // Start collection at the newest window when requested. Mixing an earlier
    // initial window into a later bottom window would reverse their order.
    await onStep?.();
    refreshContainer();
    for (let step = 0; step < maxSteps && Date.now() < deadline; step++) {
      const previousTop = container.scrollTop;
      const previousHeight = container.scrollHeight;
      const pageSize = container.clientHeight || FALLBACK_STEP_PX;
      const anchorTop = options.anchorToContent === false ? null
        : topmostContentOffset(container, contentSelector, options.anchorWithinViewport);
      const from = anchorTop === null ? previousTop : Math.min(previousTop, anchorTop);

      container.scrollTop = Math.max(topBoundary(), from - pageSize * STEP_RATIO);
      await waitForStable(container, quietPeriod, stepDelay, contentSelector);
      await onStep?.();
      refreshContainer();

      // A quiet DOM is not a completed server request. ChatGPT keeps a loading
      // status at the top while older turns are still being fetched.
      if (atBeginning() && isLoading?.()) {
        const deadline = Date.now() + loadTimeout;
        while (isLoading()) {
          if (Date.now() >= deadline) {
            throw new Error('Older conversation history is still loading. Please wait and export again.');
          }
          await wait(Math.min(100, loadTimeout));
          await onStep?.();
          refreshContainer();
        }
      }

      const atTop = atBeginning();
      const grew = container.scrollHeight > previousHeight;

      // More history can still load while the top keeps receding
      if (atTop && !grew) {
        stable += 1;
        if (stable >= stableSteps) {
          reachedTop = true;
          break;
        }
      } else {
        stable = 0;
      }
    }

    // Both bounds guard runaway pages. Reaching either means that history
    // collection is incomplete, even if every collected message looks valid.
    if (!reachedTop) {
      const limit = Date.now() >= deadline ? 'time' : 'step';
      const warning =
        `scrollToLoadAll: hit the ${limit} limit before the conversation settled at the top. ` +
        'Some earlier messages may not have loaded - scroll to the top manually and export again.';
      console.warn(warning);
      onWarning?.(warning);
    }
  } finally {
    refreshContainer();
    container.scrollTop = originalTop;
    await waitForStable(container, quietPeriod, stepDelay, contentSelector);
    if (options.collectAfterRestore !== false) await onStep?.();
  }
}

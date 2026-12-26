// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT_PATH = path.resolve(process.cwd(), 'deploy/nginx/shortcut.js');
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');
const STORAGE_KEY = 't3-tools-shortcut-pos-v1';

function dispatchPointer(
  target: EventTarget,
  type: string,
  init: {
    clientX?: number;
    clientY?: number;
    button?: number;
    pointerId?: number;
    pointerType?: string;
    isPrimary?: boolean;
  } = {},
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
    button: { value: init.button ?? 0 },
    pointerId: { value: init.pointerId ?? 1 },
    pointerType: { value: init.pointerType ?? 'mouse' },
    isPrimary: { value: init.isPrimary ?? true },
  });
  target.dispatchEvent(event);
  return event;
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

function mountShortcut(initialLeft = 880, initialTop = 300, width = 100, height = 32) {
  document.body.innerHTML =
    '<a class="t3-tools-shortcut" href="/tools/" aria-label="VPS Tools">⚙ <span>Tools</span></a>';
  const el = document.querySelector('.t3-tools-shortcut') as HTMLAnchorElement;
  let left = initialLeft;
  let top = initialTop;

  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => {
      const parsedLeft = el.style.left && el.style.left !== 'auto' ? parseFloat(el.style.left) : left;
      const parsedTop = el.style.top && el.style.top !== 'auto' ? parseFloat(el.style.top) : top;
      left = parsedLeft;
      top = parsedTop;
      return {
        left: parsedLeft,
        top: parsedTop,
        right: parsedLeft + width,
        bottom: parsedTop + height,
        width,
        height,
        x: parsedLeft,
        y: parsedTop,
        toJSON: () => ({}),
      };
    },
  });

  // Execute IIFE cleanly in the current jsdom window.
  new Function(SCRIPT_SOURCE)();
  return el;
}

describe('shortcut.js draggable Tools pill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    setViewport(1000, 800);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    window.localStorage.clear();
  });

  it('allows normal quick clicks without preventing navigation or saving position', () => {
    const el = mountShortcut();

    dispatchPointer(el, 'pointerdown', { clientX: 900, clientY: 310, pointerId: 1 });
    vi.advanceTimersByTime(50);
    dispatchPointer(window, 'pointermove', { clientX: 902, clientY: 311, pointerId: 1 });
    dispatchPointer(window, 'pointerup', { clientX: 902, clientY: 311, pointerId: 1 });

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(false);
    expect(el.dataset.dragging).toBeUndefined();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('drags beyond threshold, clamps to viewport bounds, suppresses trailing click, and saves nearest-edge anchors', () => {
    const el = mountShortcut(880, 300, 100, 32);

    dispatchPointer(el, 'pointerdown', { clientX: 900, clientY: 310, pointerId: 1 });
    dispatchPointer(window, 'pointermove', { clientX: 40, clientY: 20, pointerId: 1 });
    expect(el.dataset.dragging).toBe('true');
    expect(el.style.left).toBe('20px');
    expect(el.style.top).toBe('10px');

    // Drag past top-left viewport edge to test clamping (EDGE_MARGIN = 8).
    dispatchPointer(window, 'pointermove', { clientX: -200, clientY: -200, pointerId: 1 });
    expect(el.style.left).toBe('8px');
    expect(el.style.top).toBe('8px');

    // Drag to bottom-right near edge.
    dispatchPointer(window, 'pointermove', { clientX: 1200, clientY: 1200, pointerId: 1 });
    expect(el.style.left).toBe('892px');
    expect(el.style.top).toBe('760px');

    dispatchPointer(window, 'pointerup', { clientX: 1200, clientY: 1200, pointerId: 1 });
    expect(el.dataset.dragging).toBeUndefined();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    expect(saved).toEqual({
      anchorX: 'right',
      offsetX: 8,
      anchorY: 'bottom',
      offsetY: 8,
    });
  });

  it('engages drag mode on long-press hold (>= 220ms) and suppresses trailing click', () => {
    const el = mountShortcut();

    dispatchPointer(el, 'pointerdown', { clientX: 900, clientY: 310, pointerId: 1 });
    expect(el.dataset.dragging).toBeUndefined();

    vi.advanceTimersByTime(220);
    expect(el.dataset.dragging).toBe('true');

    dispatchPointer(window, 'pointerup', { clientX: 900, clientY: 310, pointerId: 1 });
    expect(el.dataset.dragging).toBeUndefined();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('restores saved edge-anchored position on reload and clamps inside a smaller viewport on resize', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ anchorX: 'right', offsetX: 20, anchorY: 'bottom', offsetY: 30 }),
    );
    setViewport(1000, 800);
    const el = mountShortcut(880, 300, 100, 32);

    // right anchor: 1000 - 20 - 100 = 880, bottom anchor: 800 - 30 - 32 = 738
    expect(el.style.left).toBe('880px');
    expect(el.style.top).toBe('738px');
    expect(el.style.right).toBe('auto');
    expect(el.style.bottom).toBe('auto');

    setViewport(320, 480);
    window.dispatchEvent(new Event('resize'));
    // 320 - 20 - 100 = 200, 480 - 30 - 32 = 418
    expect(el.style.left).toBe('200px');
    expect(el.style.top).toBe('418px');

    // Tiny viewport forces clamping to EDGE_MARGIN = 8
    setViewport(80, 20);
    window.dispatchEvent(new Event('resize'));
    expect(el.style.left).toBe('8px');
    expect(el.style.top).toBe('8px');
  });
});

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { cn } from '../../../utils/cn';

type Side = 'left' | 'right';
type MobileDrawerProps = {
  side: Side;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeLabel: string;
  /** Stacking of the whole drawer. */
  className?: string;
  panelClassName?: string;
  /** Keeps the content mounted while closed; otherwise it exists only while it can be seen. */
  keepMounted?: boolean;
  children: ReactNode;
};

/** Movement before a touch counts as horizontal or vertical. */
const DIRECTION_PX = 10;
/** A faster release moves the drawer that way however far it was dragged. */
const FLING_PX_PER_MS = 0.4;
/** Only the end of a drag says how fast it was released. */
const VELOCITY_WINDOW_MS = 100;
const SETTLE_MS = 220;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

/** Surfaces that use a sideways drag themselves, or that cover the drawers. A focused field drags its cursor. */
const IGNORED = 'input:focus, textarea:focus, input[type="range"], [contenteditable="true"], [role="tablist"], [role="dialog"], [role="separator"], [role="slider"], [draggable="true"], [data-swipe-ignore]';

/** One drawer at a time: an open one is closed before the opposite one can be dragged. */
const openDrawers = new Set<Side>();

function scrollsSideways(target: Element): boolean {
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

type Drag = { x: number; y: number; from: number; width: number; position: number; samples: Array<{ x: number; at: number }> };

/**
 * A drawer over the page that follows the finger. The drag may start anywhere,
 * because Android and iOS keep the screen edge for going back.
 */
export function MobileDrawer({ side, open, onOpenChange, closeLabel, className, panelClassName, keepMounted = false, children }: MobileDrawerProps) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLButtonElement>(null);
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ open, onOpenChange });
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);

  useLayoutEffect(() => { latest.current = { open, onOpenChange }; });

  // Positions are written straight to the elements: a render per touch event would drop frames.
  const [move] = useState(() => (position: number, animate: boolean) => {
    if (!root.current || !panel.current || !backdrop.current) return;
    clearTimeout(settling.current);
    const hidden = (1 - position) * (side === 'left' ? -100 : 100);
    panel.current.style.transition = animate ? `translate ${SETTLE_MS}ms ${EASING}` : 'none';
    backdrop.current.style.transition = animate ? `opacity ${SETTLE_MS}ms ${EASING}` : 'none';
    panel.current.style.translate = `${hidden}% 0`;
    backdrop.current.style.opacity = String(position);
    if (position > 0 || !animate) {
      root.current.style.visibility = 'visible';
      return;
    }
    settling.current = setTimeout(() => {
      if (root.current) root.current.style.visibility = 'hidden';
      setPresent(false);
    }, SETTLE_MS);
  });

  useLayoutEffect(() => {
    if (open) openDrawers.add(side);
    else openDrawers.delete(side);
    move(open ? 1 : 0, true);
    return () => { openDrawers.delete(side); };
  }, [move, open, side]);
  useEffect(() => () => clearTimeout(settling.current), []);

  useEffect(() => {
    const opens = side === 'left' ? 1 : -1;
    let start: { x: number; y: number } | null = null;
    let drag: Drag | null = null;

    const settle = (position: number) => {
      drag = null;
      const next = position === 1;
      move(position, true);
      if (next === latest.current.open) return;
      // Puts the on-screen keyboard away, as tapping the menu button does.
      if (next && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      latest.current.onOpenChange(next);
    };

    const onStart = (event: TouchEvent) => {
      start = null;
      // A second finger is a pinch.
      if (drag) return settle(drag.from);
      const target = event.target;
      if (event.touches.length !== 1 || !(target instanceof Element)) return;
      if (openDrawers.size > 0 && !openDrawers.has(side)) return;
      if (target.closest(IGNORED) || document.querySelector('[aria-modal="true"]') || scrollsSideways(target)) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    };

    const onMove = (event: TouchEvent) => {
      const { clientX: x, clientY: y } = event.touches[0];
      if (start) {
        const dx = x - start.x;
        const dy = y - start.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < DIRECTION_PX) return;
        start = null;
        const from = latest.current.open ? 1 : 0;
        const wanted = dx * opens > 0 ? 1 : 0;
        // A selection means that its handles are being dragged.
        if (Math.abs(dy) > Math.abs(dx) || wanted === from || window.getSelection()?.isCollapsed === false) return;
        setPresent(true);
        drag = { x, y, from, width: panel.current?.offsetWidth || window.innerWidth, position: from, samples: [] };
      }
      if (!drag) return;
      drag.position = Math.min(1, Math.max(0, drag.from + ((x - drag.x) * opens) / drag.width));
      drag.samples = [...drag.samples.filter(({ at }) => event.timeStamp - at <= VELOCITY_WINDOW_MS), { x, at: event.timeStamp }];
      move(drag.position, false);
    };

    const onEnd = (event: TouchEvent) => {
      start = null;
      if (!drag) return;
      const samples = drag.samples.filter(({ at }) => event.timeStamp - at <= VELOCITY_WINDOW_MS);
      const first = samples[0];
      const last = samples.at(-1);
      const speed = first && last && last.at > first.at ? ((last.x - first.x) * opens) / (last.at - first.at) : 0;
      if (Math.abs(speed) > FLING_PX_PER_MS) settle(speed > 0 ? 1 : 0);
      else settle(drag.position > 0.5 ? 1 : 0);
    };

    const onCancel = () => {
      start = null;
      if (drag) settle(drag.from);
    };

    // Captured, so that no component can swallow the end of a drag.
    const options = { capture: true, passive: true };
    window.addEventListener('touchstart', onStart, options);
    window.addEventListener('touchmove', onMove, options);
    window.addEventListener('touchend', onEnd, options);
    window.addEventListener('touchcancel', onCancel, options);
    return () => {
      window.removeEventListener('touchstart', onStart, options);
      window.removeEventListener('touchmove', onMove, options);
      window.removeEventListener('touchend', onEnd, options);
      window.removeEventListener('touchcancel', onCancel, options);
    };
  }, [move, side]);

  return (
    <div ref={root} data-drawer={side} className={cn('invisible fixed inset-0', className)}>
      <button
        ref={backdrop}
        type="button"
        aria-label={closeLabel}
        onClick={() => onOpenChange(false)}
        className="absolute inset-0 bg-background/80 opacity-0"
      />
      <div
        ref={panel}
        className={cn(
          'absolute inset-y-0 will-change-[translate]',
          side === 'left' ? 'left-0 -translate-x-full' : 'right-0 translate-x-full',
          panelClassName,
        )}
      >
        {(keepMounted || present) && children}
      </div>
    </div>
  );
}

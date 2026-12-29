import { useEffect } from 'react';

import { useAppShellStore } from '../stores/useAppShellStore';

/** Movement before a touch counts as horizontal or vertical. */
const DIRECTION_PX = 10;
const SWIPE_PX = 60;

/** Surfaces that use a sideways drag themselves, or that cover the sidebars. A focused field drags its cursor. */
const IGNORED = 'input:focus, textarea:focus, input[type="range"], [contenteditable="true"], [role="tablist"], [role="dialog"], [role="separator"], [role="slider"], [draggable="true"], [data-swipe-ignore]';

type RightSidebar = { isOpen: boolean; open: () => void; close: () => void };

function scrollsSideways(target: Element): boolean {
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

/**
 * Opens and closes the mobile drawers with a sideways swipe. It may start
 * anywhere, because Android and iOS keep the screen edge for going back.
 * An open drawer is closed before the opposite one can open.
 */
export function useSidebarSwipe(enabled: boolean, right?: RightSidebar) {
  const hasRight = right !== undefined;
  const rightOpen = right?.isOpen ?? false;
  const openRight = right?.open;
  const closeRight = right?.close;

  useEffect(() => {
    if (!enabled) return;
    let swipe: { x: number; y: number; leftOpen: boolean } | null = null;

    const onStart = (event: TouchEvent) => {
      swipe = null;
      const target = event.target;
      if (event.touches.length !== 1 || !(target instanceof Element)) return;
      if (target.closest(IGNORED) || document.querySelector('[aria-modal="true"]') || scrollsSideways(target)) return;
      // Read before the drawer's backdrop closes it on this same touch.
      const leftOpen = useAppShellStore.getState().sidebarOpen;
      swipe = { x: event.touches[0].clientX, y: event.touches[0].clientY, leftOpen };
    };

    const onMove = (event: TouchEvent) => {
      if (!swipe) return;
      // A second finger is a pinch; a selection means its handles are being dragged.
      if (event.touches.length !== 1 || window.getSelection()?.isCollapsed === false) {
        swipe = null;
        return;
      }
      const dx = event.touches[0].clientX - swipe.x;
      const dy = event.touches[0].clientY - swipe.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DIRECTION_PX) return;
      if (Math.abs(dy) * 1.5 > Math.abs(dx)) {
        swipe = null;
        return;
      }
      if (Math.abs(dx) < SWIPE_PX) return;

      const { leftOpen } = swipe;
      const { setSidebarOpen } = useAppShellStore.getState();
      swipe = null;
      if (leftOpen) {
        if (dx < 0) setSidebarOpen(false);
      } else if (hasRight && rightOpen) {
        if (dx > 0) closeRight?.();
      } else {
        // Puts the on-screen keyboard away, as tapping the menu button does.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        if (dx > 0) setSidebarOpen(true);
        else openRight?.();
      }
    };

    const onEnd = () => { swipe = null; };

    // Captured, because the drawers stop their touches from bubbling.
    const options = { capture: true, passive: true };
    window.addEventListener('touchstart', onStart, options);
    window.addEventListener('touchmove', onMove, options);
    window.addEventListener('touchend', onEnd, options);
    window.addEventListener('touchcancel', onEnd, options);
    return () => {
      window.removeEventListener('touchstart', onStart, options);
      window.removeEventListener('touchmove', onMove, options);
      window.removeEventListener('touchend', onEnd, options);
      window.removeEventListener('touchcancel', onEnd, options);
    };
  }, [enabled, hasRight, rightOpen, openRight, closeRight]);
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SetStateAction } from 'react';

// Only an actual return to the tail should re-arm a detached reader.
const BOTTOM_THRESHOLD = 2;

type UseChatFollowScrollArgs = {
  // The attached node, not a ref object: the transcript pane mounts and
  // unmounts under the landing view while this hook stays mounted, so a ref
  // read at first-effect time binds listeners to nothing and never retries.
  container: HTMLDivElement | null;
  enabled: boolean;
  /** Changes when React commits transcript content or a run changes state. */
  contentRevision?: unknown;
  /** Cancels any initial-session landing work when the reader takes control. */
  onUserScrollAway?: () => void;
};

function isNearBottom(node: HTMLDivElement) {
  return node.scrollHeight - node.scrollTop - node.clientHeight < BOTTOM_THRESHOLD;
}

export function useChatFollowScroll({ container, enabled, contentRevision, onUserScrollAway }: UseChatFollowScrollArgs) {
  const [isFollowing, setIsFollowing] = useState(true);
  const isFollowingRef = useRef(true);
  const enabledRef = useRef(enabled);
  const lastScrollTop = useRef(0);
  const hasLeftTail = useRef(false);
  const lastViewport = useRef<{ width: number; height: number } | null>(null);
  const onUserScrollAwayRef = useRef(onUserScrollAway);
  onUserScrollAwayRef.current = onUserScrollAway;
  enabledRef.current = enabled;

  const setFollowing = useCallback((value: SetStateAction<boolean>) => {
    const following = typeof value === 'function' ? value(isFollowingRef.current) : value;
    isFollowingRef.current = following;
    if (following) hasLeftTail.current = false;
    setIsFollowing(following);
  }, []);
  const follow = useCallback(() => setFollowing(true), [setFollowing]);
  const scrollToBottom = useCallback(() => {
    if (container) container.scrollTop = container.scrollHeight;
    setFollowing(true);
  }, [container, setFollowing]);
  const handleScroll = useCallback(() => {
    if (!container) return;
    const top = container.scrollTop;
    const movedDown = top > lastScrollTop.current;
    lastScrollTop.current = top;
    const viewport = { width: container.clientWidth, height: container.clientHeight };
    const previous = lastViewport.current;
    lastViewport.current = viewport;
    // A sidebar width change can clamp scrollTop without reader intent.
    if (previous && (previous.width !== viewport.width || previous.height !== viewport.height)) return;
    // A wheel-up stops following before the browser applies its scroll delta.
    // Its first scroll event (or a late event from our previous bottom pin)
    // can still be near the tail. Neither is a deliberate return to it.
    if (!isFollowingRef.current) {
      if (!isNearBottom(container)) hasLeftTail.current = true;
      else if (hasLeftTail.current && movedDown && enabledRef.current && document.visibilityState !== 'hidden') follow();
    }
  }, [container, follow]);

  // Reconciliation may replace a running work block with its final result,
  // including a same-height replacement that never notifies ResizeObserver.
  // Pin the visible commit before it paints, not after a frame of stale offset.
  useLayoutEffect(() => {
    if (contentRevision === undefined || !container || !enabled || !isFollowingRef.current || document.visibilityState === 'hidden') return;
    container.scrollTop = container.scrollHeight;
  }, [container, contentRevision, enabled, isFollowing]);

  useEffect(() => {
    const node = container;
    if (!node) return;

    lastScrollTop.current = node.scrollTop;
    lastViewport.current = { width: node.clientWidth, height: node.clientHeight };
    const stopFollowing = () => {
      lastScrollTop.current = node.scrollTop;
      hasLeftTail.current = !isNearBottom(node);
      setFollowing(false);
      onUserScrollAwayRef.current?.();
    };
    const onWheel = (event: WheelEvent) => {
      // With no scrolled distance there is nothing above to leave for: a
      // bounce, an overscroll or a short transcript reports the same negative
      // delta, and stopping there parked the pane on content it never left.
      if (event.deltaY < 0 && node.scrollTop > 0) stopFollowing();
      else if (event.deltaY > 0 && !isFollowingRef.current) hasLeftTail.current = true;
    };
    let touchStartY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touchStartY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const touchY = event.touches[0]?.clientY;
      if (touchStartY === null || touchY === undefined) return;
      if (touchY > touchStartY && node.scrollTop > 0) stopFollowing();
      else if (touchY < touchStartY && !isFollowingRef.current) hasLeftTail.current = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      // Only a grab of the vertical scrollbar track (past the client box) is a
      // scroll intent; the pane's own gutter and padding also report the node.
      if (event.target === node && event.offsetX >= node.clientWidth) stopFollowing();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editing = target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
      if (editing) return;
      if (node.scrollTop > 0 && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) stopFollowing();
      else if (!isFollowingRef.current && ['ArrowDown', 'PageDown', 'End'].includes(event.key)) hasLeftTail.current = true;
    };

    // Explicit history navigation must also cancel follow ownership: a
    // full-history commit may have rearmed it at the old restored tail.
    node.addEventListener('chat:message-navigation', stopFollowing);
    node.addEventListener('scroll', handleScroll, { passive: true });
    node.addEventListener('wheel', onWheel, { passive: true });
    node.addEventListener('touchstart', onTouchStart, { passive: true });
    node.addEventListener('touchmove', onTouchMove, { passive: true });
    node.addEventListener('pointerdown', onPointerDown, { passive: true });
    node.addEventListener('keydown', onKeyDown);
    return () => {
      node.removeEventListener('chat:message-navigation', stopFollowing);
      node.removeEventListener('scroll', handleScroll);
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('keydown', onKeyDown);
    };
  }, [container, handleScroll, setFollowing]);

  // Background tabs coalesce paints and ResizeObserver notifications, so a
  // transcript that grew while the reader was away can arrive without the
  // resize callback that pins the pane. Land the tail once rendering resumes.
  useEffect(() => {
    const node = container;
    if (!node) return;
    let frame = 0;
    let settle = 0;
    const pin = () => {
      if (document.visibilityState === 'visible' && isFollowingRef.current && enabledRef.current) node.scrollTop = node.scrollHeight;
    };
    const onVisibility = () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      if (document.visibilityState !== 'visible') return;
      // Correct the old offset immediately and again before each of the next
      // two paints: background layout and reconnect commits can arrive later.
      pin();
      frame = requestAnimationFrame(() => {
        pin();
        settle = requestAnimationFrame(pin);
      });
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
    };
  }, [container]);

  useEffect(() => {
    const node = container;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let content = node.firstElementChild;
    const observer = new ResizeObserver(() => {
      if (isFollowingRef.current && enabledRef.current && document.visibilityState !== 'hidden') node.scrollTop = node.scrollHeight;
    });
    // Observe both the transcript content and the scroll viewport itself so a
    // shrinking viewport (e.g. a queued message card or growing composer below)
    // keeps the latest message pinned above the bottom edge.
    observer.observe(node);
    if (content) observer.observe(content);
    const frame = requestAnimationFrame(() => {
      const nextContent = node.firstElementChild;
      if (nextContent && nextContent !== content) {
        if (content) observer.unobserve(content);
        content = nextContent;
        observer.observe(content);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [container, enabled]);

  return { isFollowing, isFollowingRef, setFollowing, follow, scrollToBottom, handleScroll };
}

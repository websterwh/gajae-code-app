import { useEffect, useRef, useState } from 'react';

import { MIN_AGENT_SIDEBAR_CHAT_WIDTH } from '../agentSidebarState';

const KEY = 'agent-sidebar-width';
const DEFAULT = 320;
const MIN = 220;
const MAX = 640;
const clamp = (width: number, max = MAX) => Math.round(Math.max(MIN, Math.min(max, width)));
function readWidth() {
  try {
    const saved = Number(localStorage.getItem(KEY));
    return Number.isFinite(saved) && saved > 0 ? clamp(saved) : DEFAULT;
  } catch { return DEFAULT; }
}
function save(width: number) {
  try { localStorage.setItem(KEY, String(width)); } catch { /* optional */ }
}

export function useAgentSidebarResize(isMobile: boolean) {
  const ref = useRef<HTMLElement>(null);
  const [preferred, setPreferred] = useState(readWidth);
  const [max, setMax] = useState(MAX);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number; latest: number } | null>(null);
  const width = clamp(preferred, max);
  useEffect(() => {
    if (isMobile || !ref.current?.parentElement) return;
    const parent = ref.current.parentElement;
    const measure = () => {
      if (parent.clientWidth > 0) setMax(clamp(parent.clientWidth - MIN_AGENT_SIDEBAR_CHAT_WIDTH));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(parent);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [isMobile]);
  const update = (value: number) => {
    const next = clamp(value, max);
    setPreferred(next);
    save(next);
  };
  const finish = (pointer: number) => {
    if (drag.current?.pointer !== pointer) return;
    save(drag.current.latest);
    drag.current = null;
    setDragging(false);
  };
  return {
    ref, width, dragging, min: MIN, max,
    start(pointer: number, x: number) {
      if (drag.current) return;
      drag.current = { pointer, x, width, latest: width };
      setDragging(true);
    },
    move(pointer: number, x: number) {
      const current = drag.current;
      if (!current || current.pointer !== pointer) return;
      current.latest = clamp(current.width + current.x - x, max);
      setPreferred(current.latest);
    },
    finish, update, reset: () => update(DEFAULT),
  };
}

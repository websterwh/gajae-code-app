import { useEffect, useRef, useState } from 'react';

import { MIN_AGENT_SIDEBAR_CHAT_WIDTH } from '../agentSidebarState';

const KEY = 'agent-sidebar-width';
const DEFAULT = 320;
const MIN = 220;
const MAX = 640;
function readWidth(key: string, initial: number, min: number, limit: number) {
  try {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved > 0 ? Math.max(min, Math.min(limit, saved)) : initial;
  } catch { return initial; }
}
function save(key: string, width: number) {
  try { localStorage.setItem(key, String(width)); } catch { /* optional */ }
}

export function useAgentSidebarResize<T extends HTMLElement = HTMLElement>(isMobile: boolean, options: { key: string; initial: number; min: number; max: number; reserveSelector?: string } = { key: KEY, initial: DEFAULT, min: MIN, max: MAX }) {
  const { key, initial, min, max: limit, reserveSelector } = options;
  const constrain = (value: number, maximum = limit) => Math.round(Math.max(min, Math.min(maximum, value)));
  const ref = useRef<T>(null);
  const [preferred, setPreferred] = useState(() => readWidth(key, initial, min, limit));
  const [max, setMax] = useState(limit);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number; latest: number } | null>(null);
  const width = constrain(preferred, max);
  useEffect(() => {
    if (isMobile || !ref.current?.parentElement) return;
    const parent = ref.current.parentElement;
    const measure = () => {
      const reserved = reserveSelector ? Array.from(parent.querySelectorAll<HTMLElement>(reserveSelector)).reduce((sum, element) => sum + element.getBoundingClientRect().width, 0) : 0;
      if (parent.clientWidth > 0) setMax(Math.max(min, Math.min(limit, parent.clientWidth - MIN_AGENT_SIDEBAR_CHAT_WIDTH - reserved)));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const observe = () => {
      observer?.disconnect();
      observer?.observe(parent);
      if (reserveSelector) for (const element of parent.querySelectorAll(reserveSelector)) observer?.observe(element);
      measure();
    };
    observe();
    const mutations = reserveSelector && typeof MutationObserver !== 'undefined' ? new MutationObserver(observe) : null;
    mutations?.observe(parent, { childList: true });
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); mutations?.disconnect(); window.removeEventListener('resize', measure); };
  }, [isMobile, min, limit, reserveSelector]);
  const update = (value: number) => {
    const next = constrain(value, max);
    setPreferred(next);
    save(key, next);
  };
  const finish = (pointer: number) => {
    if (drag.current?.pointer !== pointer) return;
    save(key, drag.current.latest);
    drag.current = null;
    setDragging(false);
  };
  return {
    ref, width, dragging, min, max,
    start(pointer: number, x: number) {
      if (drag.current) return;
      drag.current = { pointer, x, width, latest: width };
      setDragging(true);
    },
    move(pointer: number, x: number) {
      const current = drag.current;
      if (!current || current.pointer !== pointer) return;
      current.latest = constrain(current.width + current.x - x, max);
      setPreferred(current.latest);
    },
    finish, update, reset: () => update(initial),
  };
}

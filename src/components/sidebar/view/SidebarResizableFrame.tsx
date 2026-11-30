import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';

const STORAGE_KEY = 'sidebar-width';
const DEFAULT_WIDTH = 288;
const MIN_WIDTH = 220;
const MAX_WIDTH = 560;
const MAIN_MIN_WIDTH = 360;

function viewportMax() {
  return typeof window === 'undefined' ? MAX_WIDTH : Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - MAIN_MIN_WIDTH));
}

function clamp(width: number, max: number) {
  return Math.round(Math.max(MIN_WIDTH, Math.min(max, width)));
}

function readWidth() {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    return saved > 0 && Number.isFinite(saved) ? clamp(saved, MAX_WIDTH) : DEFAULT_WIDTH;
  } catch { return DEFAULT_WIDTH; }
}

function saveWidth(width: number) {
  try { localStorage.setItem(STORAGE_KEY, String(width)); } catch { /* optional persistence */ }
}

export default function SidebarResizableFrame({ isMobile, t, children }: { isMobile: boolean; t: TFunction; children: ReactNode }) {
  const [preferredWidth, setPreferredWidth] = useState(readWidth);
  const [maxWidth, setMaxWidth] = useState(viewportMax);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; latestWidth: number } | null>(null);
  const width = clamp(preferredWidth, maxWidth);
  useEffect(() => {
    const resize = () => setMaxWidth(viewportMax());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const updateWidth = (next: number) => {
    const value = clamp(next, maxWidth);
    setPreferredWidth(value);
    saveWidth(value);
  };
  const finish = (pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return;
    saveWidth(drag.current.latestWidth);
    drag.current = null;
    setDragging(false);
  };

  return (
    <div className="relative flex h-full w-full min-w-0 flex-col bg-sidebar md:select-none" style={isMobile ? undefined : { width }} data-testid="sidebar-resizable-frame">
      {children}
      {!isMobile && <div
        role="separator"
        aria-label={t('navigation.resizeSidebar', { defaultValue: 'Resize sidebar' })}
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        tabIndex={0}
        className={`absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:content-[''] hover:after:bg-primary/60 focus-visible:after:bg-primary ${dragging ? 'after:bg-primary' : ''}`}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, latestWidth: width };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          current.latestWidth = clamp(current.startWidth + event.clientX - current.startX, maxWidth);
          setPreferredWidth(current.latestWidth);
        }}
        onPointerUp={(event) => finish(event.pointerId)}
        onPointerCancel={(event) => finish(event.pointerId)}
        onLostPointerCapture={(event) => finish(event.pointerId)}
        onDoubleClick={() => updateWidth(DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 40 : 10;
          const next = event.key === 'ArrowLeft' ? width - step : event.key === 'ArrowRight' ? width + step : event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? maxWidth : null;
          if (next === null) return;
          event.preventDefault();
          updateWidth(next);
        }}
      />}
    </div>
  );
}

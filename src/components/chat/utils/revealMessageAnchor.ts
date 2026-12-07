/** Wait for history before starting the bounded DOM-render retry. A slow
 * fetch must not use up the time reserved for React to mount the target. */
export async function revealMessageAnchor({ load, root, selector, isCurrent, wait = () => new Promise<void>(resolve => setTimeout(resolve, 120)) }: {
  load: () => void | Promise<void>;
  root: () => (ParentNode & EventTarget) | null;
  selector: string;
  isCurrent: () => boolean;
  wait?: () => Promise<void>;
}): Promise<HTMLElement | null> {
  await load();
  for (let attempt = 0; attempt <= 25 && isCurrent(); attempt++) {
    const element = root()?.querySelector<HTMLElement>(selector);
    // History reveals can change thousands of row heights while a browser
    // defers animation frames in a background tab. Complete the explicit jump
    // synchronously instead of leaving an animated scroll competing with that
    // layout and the pane's scroll anchoring.
    if (element) {
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      root()?.dispatchEvent(new Event('chat:message-navigation'));
      return element;
    }
    if (attempt < 25) await wait();
  }
  return null;
}


const treeFlashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Scroll anchors own row layout, but the flash belongs to the actual bubble. */
export function flashTreeMessageBubble(row: HTMLElement): void {
  const bubble = row.querySelector<HTMLElement>('[data-message-highlight-target]');
  if (!bubble) return;
  const previous = treeFlashTimers.get(bubble);
  if (previous !== undefined) {
    clearTimeout(previous);
    bubble.classList.remove('tree-message-highlight-flash');
    // Restart the animation on a repeated jump without altering the row.
    void bubble.offsetWidth;
  }
  bubble.classList.add('tree-message-highlight-flash');
  treeFlashTimers.set(bubble, setTimeout(() => {
    bubble.classList.remove('tree-message-highlight-flash');
    treeFlashTimers.delete(bubble);
  }, 4000));
}

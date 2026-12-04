/** Wait for history before starting the bounded DOM-render retry. A slow
 * fetch must not use up the time reserved for React to mount the target. */
export async function revealMessageAnchor({ load, root, selector, isCurrent, wait = () => new Promise<void>(resolve => setTimeout(resolve, 120)) }: {
  load: () => void | Promise<void>;
  root: () => ParentNode | null;
  selector: string;
  isCurrent: () => boolean;
  wait?: () => Promise<void>;
}): Promise<HTMLElement | null> {
  await load();
  for (let attempt = 0; attempt <= 25 && isCurrent(); attempt++) {
    const element = root()?.querySelector<HTMLElement>(selector);
    if (element) { element.scrollIntoView({ block: 'center', behavior: 'smooth' }); return element; }
    if (attempt < 25) await wait();
  }
  return null;
}

import type { ReactNode } from 'react';
import { Github } from 'lucide-react';

import { usePaletteOps } from '../../../stores/usePaletteOpsStore';

export function githubRepository(href: string): string | null {
  try {
    const url = new URL(href);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.hostname.toLowerCase() !== 'github.com' || !/^https?:$/u.test(url.protocol) || parts.length < 2) return null;
    if (!parts.slice(0, 2).every(part => /^[\w.-]+$/u.test(part))) return null;
    return `${parts[0]}/${parts[1].replace(/\.git$/u, '')}`;
  } catch { return null; }
}

export function textLinks(text: string): Array<{ href: string; start: number }> {
  return [...text.matchAll(/https?:\/\/[^\s<>"`]+/giu)].flatMap(match => {
    const href = match[0].replace(/[.,!?;:]+$/u, '').replace(/\)+$/u, suffix => {
      const opens = (match[0].match(/\(/gu) ?? []).length;
      const closes = (match[0].match(/\)/gu) ?? []).length;
      return suffix.slice(0, Math.max(0, suffix.length - Math.max(0, closes - opens)));
    });
    try { return new URL(href).hostname ? [{ href, start: match.index! }] : []; } catch { return []; }
  });
}

export function ChatLink({ href, children }: { href: string; children?: ReactNode }) {
  const { openExternalUrl } = usePaletteOps();
  const repository = githubRepository(href);
  return <a href={href} title={href} className={repository
    ? 'inline-flex max-w-full items-baseline gap-1 rounded-md bg-foreground/5 px-1.5 py-0.5 align-baseline text-inherit hover:bg-foreground/10'
    : 'text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary'}
    onClick={event => { event.preventDefault(); openExternalUrl(href); }}>
    {repository ? <><Github aria-hidden="true" className="inline size-3.5 shrink-0 self-center" /><span className="truncate">{repository}</span></> : children ?? href}
  </a>;
}

export function LinkedText({ text, overlay = false, renderText = value => value }: { text: string; overlay?: boolean | 'text'; renderText?: (text: string) => ReactNode }) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const link of textLinks(text)) {
    parts.push(<span key={`text-${end}`}>{renderText(text.slice(end, link.start))}</span>);
    parts.push(overlay
      ? <span key={link.start} className={overlay === 'text'
        ? 'text-primary underline decoration-primary/40 underline-offset-2'
        : 'text-transparent underline decoration-primary/60 underline-offset-2'}>{link.href}</span>
      : <ChatLink key={link.start} href={link.href} />);
    end = link.start + link.href.length;
  }
  parts.push(<span key={`text-${end}`}>{renderText(text.slice(end))}</span>);
  return <>{parts}</>;
}

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileIcon, X } from 'lucide-react';

import { authenticatedFetch } from '../../../utils/api';
import type { ChatImage } from '../types/types';

type ChatMessageImagesProps = {
  images: ChatImage[];
  projectId?: string | null;
  toolImages?: boolean;
};

/**
 * Resolves one chat image to a displayable src. Inline data URLs are used
 * directly; path-based attachments are fetched as blobs — first from the
 * global assets route (`~/.gajae-app/assets`), then from the project files route
 * as a fallback for sessions recorded before attachments moved to the global store.
 */
function useChatImageSrc(image: ChatImage, projectId?: string | null, enabled = true): { src: string | null; failed: boolean } {
  const [src, setSrc] = useState<string | null>(image.data || null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    if (image.data) {
      setSrc(image.data);
      setFailed(false);
      return;
    }

    const imagePath = image.path;
    if (!imagePath) {
      setSrc(null);
      setFailed(true);
      return;
    }

    const filename = imagePath.split(/[\\/]/).pop() || '';
    const candidateUrls = [
      `/api/assets/images/${encodeURIComponent(filename)}`,
      ...(projectId
        ? [`/api/projects/${projectId}/files/content?path=${encodeURIComponent(imagePath)}`]
        : []),
    ];

    let objectUrl: string | null = null;
    const controller = new AbortController();

    const load = async () => {
      setFailed(false);
      for (const url of candidateUrls) {
        try {
          const response = await authenticatedFetch(url, { signal: controller.signal });
          if (!response.ok) {
            continue;
          }
          const blob = await response.blob();
          objectUrl = URL.createObjectURL(blob);
          setSrc(objectUrl);
          return;
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return;
          }
        }
      }
      setSrc(null);
      setFailed(true);
    };

    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [image.data, image.path, projectId, enabled]);

  return { src, failed };
}

/**
 * Fullscreen image overlay in the claude.ai style: dark backdrop, centered
 * image, closes on backdrop click, close button, or Escape.
 */
/** Full-screen preview of one image or video. Being modal, it also holds off the sidebar swipe and Escape-to-stop. */
export function MediaLightbox({ src, alt, video = false, onClose }: { src: string; alt: string; video?: boolean; onClose: () => void }) {
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-100 flex items-center justify-center bg-black/80 backdrop-blur-xs"
      // React events leave a portal through its owner; the composer must not see these.
      onClick={(event) => { event.stopPropagation(); onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      <button
        type="button"
        aria-label={video ? 'Close video preview' : 'Close image preview'}
        className="absolute top-4 right-4 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
      >
        <X className="h-5 w-5" />
      </button>
      {video ? (
        <video
          src={src}
          aria-label={alt}
          controls
          playsInline
          onClick={(event) => event.stopPropagation()}
          className="max-h-[80vh] max-w-[92vw] rounded-lg shadow-2xl"
        />
      ) : (
        <img
          src={src}
          alt={alt}
          onClick={(event) => event.stopPropagation()}
          className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
        />
      )}
    </div>,
    document.body,
  );
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg)$/iu;

function isImageAttachment(image: ChatImage): boolean {
  if (image.data?.startsWith('data:image/')) return true;
  if (image.mimeType?.startsWith('image/')) return true;
  const target = image.name || image.path || '';
  return IMAGE_EXTENSION.test(target);
}

function ChatMessageImage({ image, projectId, toolImage = false }: { image: ChatImage; projectId?: string | null; toolImage?: boolean }) {
  const isImage = isImageAttachment(image);
  const placeholder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(isImage && !toolImage);
  useEffect(() => {
    if (visible || !isImage) return;
    const node = placeholder.current;
    if (!node || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect(); }
  , [isImage, visible]);
  const { src, failed } = useChatImageSrc(image, toolImage ? undefined : projectId, visible && isImage);
  const [expanded, setExpanded] = useState(false);
  const alt = image.name || image.path?.split(/[\\/]/).pop() || 'Attached file';

  if (!isImage) {
    return (
      <div className="flex h-12 max-w-56 items-center gap-2 rounded-xl border border-border/50 bg-muted/60 px-3 text-xs text-foreground">
        <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate" title={alt}>{alt}</span>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="flex h-28 w-28 items-center justify-center rounded-xl border border-border/50 bg-muted px-2 text-center text-[10px] text-muted-foreground">
        {alt}
      </div>
    );
  }

  if (!src) {
    return <div ref={placeholder} aria-label={alt} className="h-28 w-28 animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={`Expand ${alt}`}
        className="block overflow-hidden rounded-xl border border-border/50 shadow-xs focus:ring-2 focus:ring-primary/60 focus:outline-hidden"
      >
        <img
          src={src}
          alt={alt}
          loading="lazy"
          className={toolImage ? "h-28 w-28 cursor-zoom-in object-contain" : "h-28 w-28 cursor-zoom-in object-cover transition-transform duration-200 hover:scale-105"}
        />
      </button>
      {expanded && <MediaLightbox src={src} alt={alt} onClose={() => setExpanded(false)} />}
    </>
  );
}

/**
 * Image attachments for a user turn, rendered claude.ai-style: standalone
 * rounded square cards shown above the message bubble. Each thumbnail
 * expands to a fullscreen lightbox on click.
 */
export default function ChatMessageImages({ images, projectId, toolImages = false }: ChatMessageImagesProps) {
  if (!images || images.length === 0) {
    return null;
  }

  return (
    <div className={toolImages ? "flex flex-wrap gap-2" : "flex flex-wrap justify-end gap-2"}>
      {images.map((image, index) => (
        <ChatMessageImage key={`${image.path || image.name || "image"}-${index}`} image={image} projectId={projectId} toolImage={toolImages} />
      ))}
    </div>
  );
}

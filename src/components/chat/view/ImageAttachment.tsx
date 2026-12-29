import { FileIcon, PlayIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { MediaLightbox } from './ChatMessageImages';

interface ImageAttachmentProps {
  file: File;
  progress?: number | null;
  onRemove: () => void;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg)$/iu;

function isImageFile(file: File): boolean {
  return file.type?.startsWith('image/') || IMAGE_EXTENSION.test(file.name);
}

// The extensions the server treats as video. A bare `video/*` test would take
// TypeScript sources, which some platforms label video/mp2t.
const VIDEO_EXTENSION = /\.(?:mp4|m4v|mov|webm|mkv|avi|3gp)$/iu;

function isVideoFile(file: File): boolean {
  return (file.type?.startsWith('video/') && file.type !== 'video/mp2t') || VIDEO_EXTENSION.test(file.name);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PROGRESS_RADIUS = 14;
const PROGRESS_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RADIUS;

const ImageAttachment = ({ file, progress = null, onRemove }: ImageAttachmentProps) => {
  const image = isImageFile(file);
  const video = !image && isVideoFile(file);
  const media = image || video;
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<string | undefined>(undefined);
  const clampedProgress = typeof progress === 'number'
    ? Math.max(0, Math.min(100, Math.round(progress)))
    : null;

  useEffect(() => {
    if (!media) {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, media]);

  return (
    <div className="group relative">
      {media ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label={`Expand ${file.name}`}
          className="relative block cursor-zoom-in overflow-hidden rounded-xl border border-border/50 shadow-xs focus:ring-2 focus:ring-primary/60 focus:outline-hidden"
        >
          {image ? (
            <img src={preview} alt={file.name} className="h-20 w-20 object-cover" />
          ) : (
            <>
              {/* The media fragment makes mobile browsers paint the first frame. */}
              <video src={preview && `${preview}#t=0.001`} muted playsInline preload="metadata" aria-hidden="true" className="pointer-events-none h-20 w-20 bg-black object-cover" />
              <PlayIcon className="absolute inset-0 m-auto size-7 rounded-full bg-black/55 p-1.5 text-white" aria-hidden="true" />
            </>
          )}
        </button>
      ) : (
        <div className="flex h-20 max-w-48 items-center gap-2.5 rounded-xl border border-border/50 bg-background/80 px-3 py-2 shadow-xs">
          <FileIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-foreground" title={file.name}>{file.name}</p>
            <p className="text-[11px] text-muted-foreground">{formatBytes(file.size)}</p>
          </div>
        </div>
      )}
      {clampedProgress !== null && (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={clampedProgress}
          aria-label={`Uploading ${file.name}`}
          className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-black/55 backdrop-blur-[1px]"
        >
          <div className="relative flex size-10 items-center justify-center">
            <svg className="size-10 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
              <circle
                cx="18"
                cy="18"
                r={PROGRESS_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                className="text-white/25"
              />
              <circle
                cx="18"
                cy="18"
                r={PROGRESS_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={PROGRESS_CIRCUMFERENCE}
                strokeDashoffset={PROGRESS_CIRCUMFERENCE * (1 - clampedProgress / 100)}
                className="text-white transition-[stroke-dashoffset] duration-150"
              />
            </svg>
            <span className="absolute text-[10px] font-semibold text-white tabular-nums">
              {clampedProgress}%
            </span>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="absolute -top-1.5 -right-1.5 rounded-full border border-border/40 bg-background/90 p-1 text-foreground shadow-xs backdrop-blur-sm transition-opacity hover:bg-background focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        aria-label="Remove attachment"
      >
        <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      {expanded && preview && <MediaLightbox src={preview} alt={file.name} video={video} onClose={() => setExpanded(false)} />}
    </div>
  );
};

export default ImageAttachment;



import { FileIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

interface ImageAttachmentProps {
  file: File;
  progress?: number | null;
  onRemove: () => void;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg)$/iu;

function isImageFile(file: File): boolean {
  return file.type?.startsWith('image/') || IMAGE_EXTENSION.test(file.name);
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
  const [preview, setPreview] = useState<string | undefined>(undefined);
  const clampedProgress = typeof progress === 'number'
    ? Math.max(0, Math.min(100, Math.round(progress)))
    : null;

  useEffect(() => {
    if (!image) {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, image]);

  return (
    <div className="group relative">
      {image ? (
        <div className="overflow-hidden rounded-xl border border-border/50 shadow-xs">
          <img src={preview} alt={file.name} className="h-20 w-20 object-cover" />
        </div>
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
          className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/55 backdrop-blur-[1px]"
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
    </div>
  );
};

export default ImageAttachment;



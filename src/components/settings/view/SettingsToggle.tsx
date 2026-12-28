import { cn } from '../../../utils/cn';

type SettingsToggleProps = { checked: boolean; onChange: (value: boolean) => void; ariaLabel: string; disabled?: boolean };

export default function SettingsToggle({ checked, onChange, ariaLabel, disabled }: SettingsToggleProps) {
  const trackClass = checked ? 'border-primary bg-primary' : ['border-border', 'bg-muted'].join(' ');
  const thumbClass = checked
    ? ['translate-x-[22px]', 'bg-white'].join(' ')
    : ['translate-x-[2px]', 'bg-foreground/60 dark:bg-foreground/80'].join(' ');
  const controlClass = [
    'relative inline-flex h-7 w-12 shrink-0 select-none',
    'cursor-pointer touch-manipulation items-center rounded-full border-2 transition-colors duration-200',
    'outline-hidden focus:outline-hidden [-webkit-tap-highlight-color:transparent]',
  ].join(' ');
  const focusClass = [
    '[@media(hover:hover)_and_(pointer:fine)]:focus-visible:ring-2 [@media(hover:hover)_and_(pointer:fine)]:focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:focus-visible:ring-offset-2',
    '[@media(hover:hover)_and_(pointer:fine)]:focus-visible:ring-offset-background',
  ].join(' ');
  const handleClass = [
    'pointer-events-none inline-block h-5 w-5 rounded-full shadow-xs',
    'transition-transform duration-200',
  ].join(' ');

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onPointerUp={(event) => {
        if (event.pointerType !== 'mouse') event.currentTarget.blur();
      }}
      onClick={() => onChange(!checked)}
      className={cn(
        controlClass,
        focusClass,
        trackClass,
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          handleClass,
          thumbClass,
        )}
      />
    </button>
  );
}

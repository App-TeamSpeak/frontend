import type { CSSProperties } from 'react';

type ProgressIndicatorProps = {
  label: string;
  progress?: number;
  size?: 'regular' | 'compact';
  className?: string;
};

/** Accessible shared progress bar. Omit `progress` when the operation has no measurable completion. */
export function ProgressIndicator({ label, progress, size = 'regular', className = '' }: ProgressIndicatorProps) {
  const determinate = typeof progress === 'number' && Number.isFinite(progress);
  const value = determinate ? Math.min(100, Math.max(0, progress)) : undefined;
  const style = value === undefined ? undefined : { '--progress-value': value / 100 } as CSSProperties;

  return (
    <div
      className={`progress-indicator progress-indicator--${size}${determinate ? ' progress-indicator--determinate' : ''}${className ? ` ${className}` : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? 100 : undefined}
      aria-valuenow={value}
      aria-valuetext={value === undefined ? 'En curso' : `${value}%`}
      style={style}
    >
      <span className="progress-indicator__bar" />
    </div>
  );
}

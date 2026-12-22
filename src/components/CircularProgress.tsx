import React from 'react';

interface CircularProgressProps {
  /** Percentage from 0 to 100, or null for indeterminate active state. */
  percent: number | null;
  size?: number;
  strokeWidth?: number;
  label?: string;
}

export const CircularProgress: React.FC<CircularProgressProps> = ({
  percent,
  size = 56,
  strokeWidth = 5,
  label = 'Transfer progress',
}) => {
  const clamped = percent === null ? null : Math.min(100, Math.max(0, percent));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    clamped === null ? circumference * 0.72 : circumference * (1 - clamped / 100);

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped === null ? undefined : Math.round(clamped)}
    >
      {/* Subtle compositor-only pulsing halo */}
      <span
        aria-hidden="true"
        className="absolute inset-0 rounded-full border-2 border-[#2553E8]/35 dark:border-[#4F7CFF]/40 transfer-pulse-ring pointer-events-none"
      />

      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className={`-rotate-90 ${clamped === null ? 'transfer-indeterminate-spin' : ''}`}
      >
        {/* Background track */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-slate-200 dark:text-slate-800"
        />
        {/* Active progress arc */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="text-[#2553E8] dark:text-[#4F7CFF] circular-progress-arc"
        />
      </svg>

      <span className="absolute inset-0 flex items-center justify-center font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100 tabular-nums select-none">
        {clamped === null ? '…' : `${Math.round(clamped)}%`}
      </span>
    </div>
  );
};

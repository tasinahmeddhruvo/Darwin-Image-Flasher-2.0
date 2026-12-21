export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'Not reported';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(1)} MiB`;
  const gib = mib / 1024;
  return `${gib.toFixed(2)} GiB`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  const mib = bytesPerSec / (1024 * 1024);
  if (mib >= 1) return `${mib.toFixed(1)} MiB/s`;
  return `${(bytesPerSec / 1024).toFixed(0)} KiB/s`;
}

export function formatHexId(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function nowTimestamp(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds(),
  ).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function shortHash(hex: string | null | undefined): string {
  if (!hex) return '—';
  if (hex.length <= 20) return hex;
  return `${hex.slice(0, 12)}…${hex.slice(-8)}`;
}

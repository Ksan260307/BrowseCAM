/** Small display helpers shared across components. */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function formatResolution(width: number, height: number): string {
  if (!width || !height) return '—';
  return `${width}×${height}`;
}

/** Relative time in whole units, for the "joined 3 min ago" label. */
export function relativeTime(fromSeconds: number, nowMs: number = Date.now()): { value: number; unit: 'second' | 'minute' | 'hour' | 'day' } {
  const elapsed = Math.max(0, Math.floor(nowMs / 1000 - fromSeconds));
  if (elapsed < 60) return { value: elapsed, unit: 'second' };
  if (elapsed < 3600) return { value: Math.floor(elapsed / 60), unit: 'minute' };
  if (elapsed < 86400) return { value: Math.floor(elapsed / 3600), unit: 'hour' };
  return { value: Math.floor(elapsed / 86400), unit: 'day' };
}

export function formatClock(atSeconds: number): string {
  const date = new Date(atSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function percent(value: number): string {
  return `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
}

/** Filename for downloaded snapshots: browsecam_<name>_<timestamp>.jpg */
export function snapshotFilename(cameraName: string, at: Date = new Date()): string {
  const safe = cameraName.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '') || 'camera';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    at.getFullYear(),
    pad(at.getMonth() + 1),
    pad(at.getDate()),
    '-',
    pad(at.getHours()),
    pad(at.getMinutes()),
    pad(at.getSeconds()),
  ].join('');
  return `browsecam_${safe}_${stamp}.jpg`;
}

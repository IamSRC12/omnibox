import type { OmniBoxAPI } from '../../shared/ipc-schema';

export function hasElectronApi(): boolean {
  return typeof window !== 'undefined' && Boolean(window.omnibox);
}

export function getApi(): OmniBoxAPI {
  if (!hasElectronApi()) {
    throw new Error(
      'OmniBox desktop bridge (window.omnibox) is unavailable. Launch OmniBox inside Electron.',
    );
  }
  return window.omnibox;
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec?: number | null): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Converts a local filesystem path into a privileged `omnibox-file://` URL
 * so Electron allows loading PDFs, videos (with HTTP Range seeking), audio,
 * and images even when the renderer runs on `http://localhost:5173`.
 */
export function toLocalMediaUrl(filePath?: string | null): string {
  if (!filePath) return '';
  if (/^(https?:|data:|blob:|omnibox-file:)/i.test(filePath)) return filePath;
  if (hasElectronApi()) {
    return `omnibox-file://local?path=${encodeURIComponent(filePath)}`;
  }
  const normalized = filePath.replace(/\\/g, '/');
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/');
  return normalized.startsWith('/') ? `file://${encodedPath}` : `file:///${encodedPath}`;
}

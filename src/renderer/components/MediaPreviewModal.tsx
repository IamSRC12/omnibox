import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Film, Loader2, Music, Play, Scissors, X } from 'lucide-react';
import type { MediaPreviewResult } from '../../shared/ipc-schema';
import { formatDuration, getApi, hasElectronApi } from '../lib/api';

export interface MediaPreviewTarget {
  title: string;
  url: string;
  duration?: number;
  thumbnail?: string;
  videoId?: string;
  previewUrl?: string;
}

interface MediaPreviewModalProps {
  target: MediaPreviewTarget | null;
  onClose: () => void;
  onSetClipStart?: (timeLabel: string) => void;
  onSetClipEnd?: (timeLabel: string) => void;
}

function safeVideoId(id?: string): string | undefined {
  if (!id || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return undefined;
  return encodeURIComponent(id);
}

function toTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const MediaPreviewModal: React.FC<MediaPreviewModalProps> = ({
  target,
  onClose,
  onSetClipStart,
  onSetClipEnd,
}) => {
  const [loading, setLoading] = useState(false);
  const [resolved, setResolved] = useState<MediaPreviewResult | null>(null);
  const [playerMode, setPlayerMode] = useState<'stream' | 'embed'>('stream');
  const [currentTime, setCurrentTime] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Parents pass inline onClose callbacks; keep the latest in a ref so the
  // preview effect does not cancel/refetch on every parent re-render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!target) {
      setResolved(null);
      setError(null);
      setCurrentTime(0);
      return;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);

    let cancelled = false;
    setError(null);
    setCurrentTime(0);

    if (target.previewUrl) {
      setResolved({
        streamUrl: target.previewUrl,
        embedUrl: safeVideoId(target.videoId)
          ? `https://www.youtube-nocookie.com/embed/${safeVideoId(target.videoId)}?rel=0`
          : undefined,
        videoId: target.videoId,
        title: target.title,
      });
      setPlayerMode('stream');
      setLoading(false);
      return () => {
        window.removeEventListener('keydown', onKey);
      };
    }

    if (!hasElectronApi()) {
      setResolved({
        embedUrl: safeVideoId(target.videoId)
          ? `https://www.youtube-nocookie.com/embed/${safeVideoId(target.videoId)}?rel=0`
          : undefined,
        videoId: target.videoId,
      });
      setPlayerMode(target.videoId ? 'embed' : 'stream');
      return () => {
        window.removeEventListener('keydown', onKey);
      };
    }

    setLoading(true);
    setResolved(null);
    getApi()
      .downloader.getPreviewStream(target.url)
      .then((res) => {
        if (cancelled) return;
        setResolved(res);
        if (res.streamUrl || res.audioUrl) {
          setPlayerMode('stream');
        } else if (res.embedUrl) {
          setPlayerMode('embed');
        } else {
          setError('No playable preview stream was returned for this URL.');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (target.videoId) {
          setResolved({
            embedUrl: safeVideoId(target.videoId)
              ? `https://www.youtube-nocookie.com/embed/${safeVideoId(target.videoId)}?rel=0`
              : undefined,
            videoId: target.videoId,
          });
          setPlayerMode('embed');
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load preview stream.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [target]);

  if (!target) return null;

  const hasStream = Boolean(resolved?.streamUrl || resolved?.audioUrl);
  const hasEmbed = Boolean(resolved?.embedUrl);

  const captureTime = (): string => {
    const t = videoRef.current?.currentTime ?? audioRef.current?.currentTime ?? currentTime;
    return toTimestamp(t);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${target.title}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-4 py-3 border-b"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Play size={15} className="shrink-0" style={{ color: 'var(--accent)' }} />
            <h3 className="text-sm font-semibold truncate" style={{ color: 'var(--text-ink)' }}>
              {target.title}
            </h3>
            {target.duration ? (
              <span
                className="text-[11px] font-mono px-2 py-0.5 rounded-md border shrink-0"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-muted)',
                }}
              >
                {formatDuration(target.duration)}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasStream && hasEmbed && (
              <div
                className="flex items-center rounded-lg p-0.5 border text-[11px]"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
              >
                <button
                  type="button"
                  onClick={() => setPlayerMode('stream')}
                  className="px-2 py-1 rounded-md font-medium transition-colors"
                  style={{
                    backgroundColor: playerMode === 'stream' ? 'var(--primary)' : 'transparent',
                    color: playerMode === 'stream' ? '#fff' : 'var(--text-muted)',
                  }}
                >
                  Direct Stream
                </button>
                <button
                  type="button"
                  onClick={() => setPlayerMode('embed')}
                  className="px-2 py-1 rounded-md font-medium transition-colors"
                  style={{
                    backgroundColor: playerMode === 'embed' ? 'var(--primary)' : 'transparent',
                    color: playerMode === 'embed' ? '#fff' : 'var(--text-muted)',
                  }}
                >
                  Embed
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="p-1.5 rounded-lg border hover:opacity-80 transition-opacity"
              style={{
                borderColor: 'var(--border)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-muted)',
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Player Surface */}
        <div className="aspect-video w-full bg-black flex items-center justify-center relative">
          {loading && (
            <div className="flex flex-col items-center gap-2 text-slate-300">
              <Loader2 size={28} className="animate-spin" style={{ color: 'var(--primary)' }} />
              <span className="text-xs">Resolving preview stream locally via yt-dlp...</span>
            </div>
          )}

          {!loading && error && (
            <div className="flex flex-col items-center gap-3 px-6 text-center max-w-md">
              <Film size={28} className="text-slate-400" />
              <p className="text-xs text-slate-300">{error}</p>
              {hasElectronApi() && (
                <button
                  type="button"
                  onClick={() => {
                    let parsed: URL | null = null;
                    try {
                      parsed = new URL(target.url);
                    } catch {
                      parsed = null;
                    }
                    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
                      setError('Only http(s) URLs can be opened in the browser.');
                      return;
                    }
                    void getApi()
                      .shell.openExternal(parsed.toString())
                      .catch((err: unknown) =>
                        setError(err instanceof Error ? err.message : 'Failed to open browser.'),
                      );
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--primary)' }}
                >
                  <ExternalLink size={13} />
                  Open in Browser
                </button>
              )}
            </div>
          )}

          {!loading && !error && playerMode === 'stream' && resolved?.streamUrl && (
            <video
              ref={videoRef}
              src={resolved.streamUrl}
              poster={target.thumbnail}
              controls
              autoPlay
              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
              onError={() => {
                if (hasEmbed) setPlayerMode('embed');
                else setError('Direct stream playback failed (site may block hotlinking).');
              }}
              className="w-full h-full object-contain"
            />
          )}

          {!loading && !error && playerMode === 'stream' && !resolved?.streamUrl && resolved?.audioUrl && (
            <div className="flex flex-col items-center gap-4 w-full px-8">
              <div className="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center">
                <Music size={28} className="text-emerald-400" />
              </div>
              <audio
                ref={audioRef}
                src={resolved.audioUrl}
                controls
                autoPlay
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                className="w-full max-w-md"
              />
            </div>
          )}

          {!loading && !error && playerMode === 'embed' && resolved?.embedUrl && (
            <iframe
              src={resolved.embedUrl}
              title={target.title}
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          )}
        </div>

        {/* Footer with Clip Markers */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t text-xs"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <span style={{ color: 'var(--text-muted)' }}>
            {playerMode === 'stream' && hasStream
              ? `Playback position: ${toTimestamp(currentTime)} — preview before downloading or mark clip bounds`
              : 'Previewing media before download'}
          </span>

          {(onSetClipStart || onSetClipEnd) && playerMode === 'stream' && hasStream && (
            <div className="flex items-center gap-2">
              {onSetClipStart && (
                <button
                  type="button"
                  onClick={() => onSetClipStart(captureTime())}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium hover:opacity-90"
                  style={{
                    borderColor: 'var(--border)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-ink)',
                  }}
                >
                  <Scissors size={12} style={{ color: 'var(--primary)' }} />
                  Set Clip Start ({toTimestamp(currentTime)})
                </button>
              )}
              {onSetClipEnd && (
                <button
                  type="button"
                  onClick={() => onSetClipEnd(captureTime())}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium hover:opacity-90"
                  style={{
                    borderColor: 'var(--border)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-ink)',
                  }}
                >
                  <Scissors size={12} style={{ color: 'var(--accent)' }} />
                  Set Clip End ({toTimestamp(currentTime)})
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

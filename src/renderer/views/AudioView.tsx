import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  FolderOpen,
  Gauge,
  GitMerge,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Sliders,
  Sparkles,
  Tag,
  Trash2,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { AudioOpRequest } from '../../shared/ipc-schema';
import { formatDuration, getApi, hasElectronApi, toLocalMediaUrl } from '../lib/api';

type AudioTab = 'eq' | 'trim' | 'merge' | 'loudness' | 'slowed' | 'pitch' | 'tags' | 'ringtone';

const BAND_LABELS = ['32Hz', '64Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];
const BAND_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

function buildReverbImpulse(ctx: AudioContext, decay: number): AudioBuffer {
  const sec = Math.max(0.4, Math.min(4.5, 0.7 + decay * 3.2));
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * sec);
  const impulse = ctx.createBuffer(2, len, rate);
  const power = 1.6 + (1 - decay) * 2.4;
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, power);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

const EQ_PRESETS: Array<{ id: string; label: string; bands: number[] }> = [
  { id: 'flat', label: 'Flat', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass-boost', label: 'Bass Boost', bands: [6, 5, 4, 2, 0, 0, 0, 1, 2, 2] },
  { id: 'vocal', label: 'Vocal', bands: [-2, -2, 0, 2, 4, 4, 3, 1, 0, -1] },
  { id: 'rock', label: 'Rock', bands: [4, 3, 1, -1, -1, 1, 3, 4, 5, 4] },
  { id: 'electronic', label: 'Electronic', bands: [5, 4, 2, 0, -2, 0, 2, 4, 5, 4] },
  { id: 'podcast', label: 'Podcast', bands: [-3, -2, 0, 3, 4, 3, 2, 1, -1, -2] },
  { id: 'treble', label: 'Treble', bands: [-2, -1, 0, 0, 0, 1, 3, 5, 6, 7] },
];

const TABS: Array<{ id: AudioTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'eq', label: 'Equalizer & FX', icon: Sliders },
  { id: 'trim', label: 'Trim & Cut', icon: Scissors },
  { id: 'merge', label: 'Merge & Crossfade', icon: GitMerge },
  { id: 'loudness', label: 'Loudness LUFS', icon: Waves },
  { id: 'slowed', label: 'Slowed + Reverb', icon: Sparkles },
  { id: 'pitch', label: 'Pitch & Speed', icon: Gauge },
  { id: 'tags', label: 'ID3 Tags', icon: Tag },
  { id: 'ringtone', label: 'Ringtone Maker', icon: Bell },
];

function toFileUrl(p: string): string {
  return toLocalMediaUrl(p);
}

export const AudioView: React.FC<ViewProps> = ({ initialInput, onNavigate }) => {
  const [tab, setTab] = useState<AudioTab>('eq');
  const [filePath, setFilePath] = useState('');
  const [duration, setDuration] = useState(0);
  const [sampleRate, setSampleRate] = useState<number | undefined>(undefined);
  const [channels, setChannels] = useState<number | undefined>(undefined);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [currentTime, setCurrentTime] = useState(0);

  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(60);
  const [bands, setBands] = useState<number[]>([3.2, -1.5, 0, 2.5, 4.8, 1.2, -0.6, 1.8, 3.5, 4.0]);
  const [activePreset, setActivePreset] = useState<string>('custom');

  const [outFormat, setOutFormat] = useState<'wav' | 'flac' | 'mp3' | 'opus'>('flac');
  const [normalizeLufs, setNormalizeLufs] = useState(true);
  const [targetLufs, setTargetLufs] = useState(-14);
  const [fadeIn, setFadeIn] = useState(0);
  const [fadeOut, setFadeOut] = useState(0);
  const [tempo, setTempo] = useState(1.0);
  const [pitch, setPitch] = useState(0);
  const [reverbDecay, setReverbDecay] = useState(0.5);
  const [reverbWet, setReverbWet] = useState(0.45);
  const [slowedEnabled, setSlowedEnabled] = useState(true);
  const [mergeList, setMergeList] = useState<string[]>([]);
  const [crossfadeSec, setCrossfadeSec] = useState(2.5);
  const [ringtoneFormat, setRingtoneFormat] = useState<'m4r' | 'mp3'>('m4r');
  const [tags, setTags] = useState({ title: '', artist: '', album: '', year: '', genre: '', track: '' });
  const [previewFx, setPreviewFx] = useState(true);
  const [spectrum, setSpectrum] = useState<number[]>(() => Array(24).fill(0));
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);
  const dspRef = useRef<{
    ctx: AudioContext;
    source: MediaElementAudioSourceNode;
    filters: BiquadFilterNode[];
    dryGain: GainNode;
    wetGain: GainNode;
    convolver: ConvolverNode;
    masterGain: GainNode;
    analyser: AnalyserNode;
    el: HTMLAudioElement;
  } | null>(null);

  const ensureDspGraph = () => {
    const el = audioRef.current;
    if (!el) return null;
    if (dspRef.current && dspRef.current.el === el) {
      if (dspRef.current.ctx.state === 'suspended') {
        void dspRef.current.ctx.resume().catch(() => {});
      }
      return dspRef.current;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      const source = ctx.createMediaElementSource(el);
      const filters = BAND_FREQS.map((freq) => {
        const f = ctx.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.4;
        f.gain.value = 0;
        return f;
      });
      let chain: AudioNode = source;
      for (const f of filters) {
        chain.connect(f);
        chain = f;
      }
      const dryGain = ctx.createGain();
      const wetGain = ctx.createGain();
      const convolver = ctx.createConvolver();
      convolver.buffer = buildReverbImpulse(ctx, reverbDecay);
      const masterGain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.78;

      chain.connect(dryGain);
      dryGain.connect(masterGain);
      chain.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(masterGain);
      masterGain.connect(analyser);
      analyser.connect(ctx.destination);

      dspRef.current = { ctx, source, filters, dryGain, wetGain, convolver, masterGain, analyser, el };
      return dspRef.current;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    return () => {
      if (dspRef.current) {
        void dspRef.current.ctx.close().catch(() => {});
        dspRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const dsp = dspRef.current;
    if (!dsp) return;
    try {
      dsp.convolver.buffer = buildReverbImpulse(dsp.ctx, reverbDecay);
    } catch {
      // ignore
    }
  }, [reverbDecay]);

  useEffect(() => {
    const el = audioRef.current as (HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean }) | null;
    if (el) {
      if (!previewFx) {
        el.playbackRate = 1;
        el.preservesPitch = true;
        el.webkitPreservesPitch = true;
      } else if (tab === 'slowed' && slowedEnabled) {
        el.playbackRate = 0.82;
        el.preservesPitch = false;
        el.webkitPreservesPitch = false;
      } else if (tempo !== 1 || pitch !== 0) {
        const pitchRatio = Math.pow(2, pitch / 12);
        const targetRate = Math.max(0.25, Math.min(4, tempo * (pitch !== 0 ? pitchRatio : 1)));
        el.playbackRate = targetRate;
        const preserve = pitch === 0;
        el.preservesPitch = preserve;
        el.webkitPreservesPitch = preserve;
      } else {
        el.playbackRate = 1;
        el.preservesPitch = true;
        el.webkitPreservesPitch = true;
      }
    }

    const dsp = dspRef.current;
    if (!dsp) return;
    const now = dsp.ctx.currentTime;
    const eqActive = previewFx && (tab === 'eq' || bands.some((b) => Math.abs(b) > 0.05));
    dsp.filters.forEach((f, idx) => {
      f.gain.setTargetAtTime(eqActive ? (bands[idx] ?? 0) : 0, now, 0.02);
    });
    const revActive = previewFx && tab === 'slowed';
    dsp.wetGain.gain.setTargetAtTime(revActive ? reverbWet : 0, now, 0.03);
    dsp.dryGain.gain.setTargetAtTime(revActive ? Math.max(0.35, 1 - reverbWet * 0.45) : 1, now, 0.03);

    let gainMul = 1;
    if (previewFx && normalizeLufs) {
      const dbDelta = Math.max(-9, Math.min(6, (targetLufs - -14) * 0.6));
      gainMul *= Math.pow(10, dbDelta / 20);
    }
    if (previewFx && duration > 0) {
      const winStart = tab === 'trim' || tab === 'ringtone' ? trimStart : 0;
      const winEnd = tab === 'trim' || tab === 'ringtone' ? trimEnd : duration;
      if (fadeIn > 0 && currentTime < winStart + fadeIn) {
        gainMul *= Math.max(0.02, (currentTime - winStart) / fadeIn);
      }
      if (fadeOut > 0 && currentTime > winEnd - fadeOut) {
        gainMul *= Math.max(0.02, (winEnd - currentTime) / fadeOut);
      }
    }
    dsp.masterGain.gain.setTargetAtTime(Math.max(0, Math.min(2.2, gainMul)), now, 0.03);
  }, [previewFx, tab, bands, slowedEnabled, reverbWet, tempo, pitch, normalizeLufs, targetLufs, fadeIn, fadeOut, currentTime, duration, trimStart, trimEnd]);

  useEffect(() => {
    if (!playing) {
      setSpectrum(Array(24).fill(0));
      return;
    }
    let raf = 0;
    const bins = new Uint8Array(32);
    const tick = () => {
      const dsp = dspRef.current;
      if (dsp) {
        dsp.analyser.getByteFrequencyData(bins);
        const bars: number[] = [];
        for (let i = 0; i < 24; i++) {
          bars.push(Math.round((bins[i] / 255) * 100));
        }
        setSpectrum(bars);
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [playing]);
  const safeDuration = duration > 0 ? duration : 180;

  const loadAudio = async (p: string) => {
    setFilePath(p);
    setStatus(null);
    if (!hasElectronApi()) return;
    const res = await getApi()
      .audio.run({ operation: 'probe', inputPaths: [p] })
      .catch((err: unknown) => {
        setStatus({ type: 'err', text: err instanceof Error ? err.message : String(err) });
        return null;
      });
    if (res?.ok && res.meta) {
      const m = res.meta as {
        duration?: number;
        sampleRate?: number;
        channels?: number;
        peaks?: number[];
        tags?: Record<string, string>;
      };
      const dur = m.duration ?? 0;
      setDuration(dur);
      setTrimStart(0);
      setTrimEnd(dur > 0 ? dur : 60);
      setSampleRate(m.sampleRate);
      setChannels(m.channels);
      setPeaks(Array.isArray(m.peaks) ? m.peaks : []);
      if (m.tags) {
        setTags({
          title: m.tags.title || m.tags.TITLE || '',
          artist: m.tags.artist || m.tags.ARTIST || '',
          album: m.tags.album || m.tags.ALBUM || '',
          year: m.tags.date || m.tags.year || m.tags.DATE || '',
          genre: m.tags.genre || m.tags.GENRE || '',
          track: m.tags.track || m.tags.TRACK || '',
        });
      }
    }
  };

  useEffect(() => {
    if (initialInput && !initialInput.startsWith('http')) {
      void loadAudio(initialInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInput]);

  const handleOpen = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFile({
      title: 'Select audio file',
      filters: [{ name: 'Audio', extensions: ['mp3', 'flac', 'wav', 'm4a', 'ogg', 'opus', 'aac', 'wma', 'aiff'] }],
    });
    if (picked) await loadAudio(picked);
  };

  const handleAddMerge = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFiles({
      title: 'Select tracks to merge',
      filters: [{ name: 'Audio', extensions: ['mp3', 'flac', 'wav', 'm4a', 'ogg', 'opus', 'aac'] }],
    });
    if (picked.length > 0) setMergeList((prev) => [...prev, ...picked.filter((p) => !prev.includes(p))]);
  };

  const togglePlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      ensureDspGraph();
      if (previewFx && (tab === 'trim' || tab === 'ringtone') && trimEnd > trimStart) {
        if (a.currentTime < trimStart || a.currentTime >= trimEnd - 0.1) {
          a.currentTime = trimStart;
          setCurrentTime(trimStart);
        }
      }
      void a.play().catch(() => {});
      setPlaying(true);
    } else {
      a.pause();
      setPlaying(false);
    }
  };

  const handleWaveClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = waveRef.current;
    if (!el || !duration) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const sec = frac * duration;
    setCurrentTime(sec);
    if (audioRef.current) audioRef.current.currentTime = sec;
  };

  const handleExport = async () => {
    if (!hasElectronApi()) return;
    if (tab === 'merge') {
      if (mergeList.length < 2) {
        setStatus({ type: 'err', text: 'Select at least 2 tracks to merge.' });
        return;
      }
      setBusy(true);
      try {
        const res = await getApi().audio.run({
          operation: 'merge',
          inputPaths: mergeList,
          format: outFormat,
          crossfadeSec,
        } as AudioOpRequest);
        setStatus(res.ok ? { type: 'ok', text: res.message || 'Merge queued.' } : { type: 'err', text: res.error || 'Failed.' });
      } catch (err) {
        setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Merge failed.' });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!filePath) {
      setStatus({ type: 'err', text: 'Open an audio file first.' });
      return;
    }

    let op: AudioOpRequest['operation'] = 'eq';
    if (tab === 'trim') op = 'trim';
    else if (tab === 'loudness') op = 'normalize';
    else if (tab === 'slowed') op = 'speed-pitch';
    else if (tab === 'pitch') op = 'speed-pitch';
    else if (tab === 'tags') op = 'id3-write';
    else if (tab === 'ringtone') op = 'ringtone';

    const req = {
      operation: op,
      inputPaths: [filePath],
      format: tab === 'ringtone' ? (ringtoneFormat === 'm4r' ? 'm4a' : 'mp3') : outFormat,
      ringtoneFormat: tab === 'ringtone' ? ringtoneFormat : undefined,
      bitrateKbps: outFormat === 'mp3' ? 320 : outFormat === 'opus' ? 160 : 320,
      startTime: tab === 'trim' || tab === 'ringtone' ? String(trimStart.toFixed(2)) : undefined,
      endTime: tab === 'trim' || tab === 'ringtone' ? String(trimEnd.toFixed(2)) : undefined,
      eqBands: bands,
      targetLufs: normalizeLufs ? targetLufs : undefined,
      fadeInSec: fadeIn > 0 ? fadeIn : undefined,
      fadeOutSec: fadeOut > 0 ? fadeOut : undefined,
      tempo,
      pitchSemitones: pitch,
      slowedReverb: tab === 'slowed' && slowedEnabled,
      reverbDecay,
      reverbWet,
      tags: tab === 'tags' ? tags : undefined,
    } as AudioOpRequest;

    setBusy(true);
    try {
      const res = await getApi().audio.run(req);
      setStatus(res.ok ? { type: 'ok', text: res.message || 'Audio job queued.' } : { type: 'err', text: res.error || 'Failed.' });
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Audio export failed.' });
    } finally {
      setBusy(false);
    }
  };

  // EQ curve SVG coordinates
  const eqPath = useMemo(() => {
    const pts = bands.map((g, i) => ({
      x: 40 + (i / 9) * 720,
      y: 60 - (g / 12) * 46,
    }));
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      const cx = (pts[i - 1].x + pts[i].x) / 2;
      d += ` C ${cx} ${pts[i - 1].y}, ${cx} ${pts[i].y}, ${pts[i].x} ${pts[i].y}`;
    }
    return { pts, d };
  }, [bands]);

  const fallbackPeaks = useMemo(
    () => Array.from({ length: 140 }, (_, i) => 0.2 + 0.65 * Math.abs(Math.sin(i * 0.19) * Math.cos(i * 0.06))),
    [],
  );
  const displayPeaks = peaks.length > 0 ? peaks : fallbackPeaks;
  const playFrac = safeDuration > 0 ? currentTime / safeDuration : 0;

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-3.5">
      {filePath && (
        <audio
          ref={audioRef}
          src={toFileUrl(filePath)}
          muted={muted}
          loop={loop}
          crossOrigin="anonymous"
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            if (previewFx && (tab === 'trim' || tab === 'ringtone') && trimEnd > trimStart && t >= trimEnd) {
              if (loop) {
                e.currentTarget.currentTime = trimStart;
                setCurrentTime(trimStart);
              } else {
                e.currentTarget.pause();
                setPlaying(false);
                setCurrentTime(trimEnd);
              }
              return;
            }
            setCurrentTime(t);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          className="hidden"
        />
      )}

      {/* Horizontal Tool Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-border pb-1">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                active
                  ? 'border-accent text-accent bg-accent-soft/50'
                  : 'border-transparent text-muted hover:text-ink hover:bg-hover'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Main Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4 items-start">
        <div className="space-y-4 min-w-0">
          {/* Interactive Waveform Card */}
          <section className="ob-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-elevated border border-border flex items-center justify-center shrink-0">
                  <Music className="w-4 h-4 text-accent" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink truncate">
                    {filePath ? filePath.split(/[\\/]/).pop() : 'No audio track loaded'}
                  </div>
                  <div className="text-[11px] text-subtle tabular-nums">
                    {sampleRate ? `${Math.round(sampleRate / 1000)} kHz` : '—'} · {channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : '—'} · {formatDuration(duration)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={togglePlay}
                  disabled={!filePath}
                  className="p-2 rounded-full bg-primary text-white hover:bg-primary-hover disabled:opacity-40"
                >
                  {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button type="button" onClick={() => { if (audioRef.current) audioRef.current.currentTime = Math.max(0, currentTime - 10); }} className="p-1.5 rounded hover:bg-hover text-muted">
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={() => { if (audioRef.current) audioRef.current.currentTime = Math.min(safeDuration, currentTime + 10); }} className="p-1.5 rounded hover:bg-hover text-muted">
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={() => setLoop((l) => !l)} className={`p-1.5 rounded hover:bg-hover ${loop ? 'text-accent' : 'text-muted'}`}>
                  <Repeat className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs font-mono text-ink tabular-nums px-1">
                  {formatDuration(currentTime)} / {formatDuration(duration)}
                </span>
                <button type="button" onClick={() => setMuted((m) => !m)} className="p-1.5 rounded hover:bg-hover text-muted">
                  {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    if (audioRef.current) audioRef.current.volume = v;
                  }}
                  className="w-20 hidden sm:block"
                />
                <button
                  type="button"
                  onClick={() => setPreviewFx((v) => !v)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                    previewFx
                      ? 'bg-accent-soft border-accent text-accent'
                      : 'bg-canvas border-border text-muted hover:text-ink'
                  }`}
                  title="A/B toggle live Web Audio output preview vs original audio"
                >
                  {previewFx ? 'Preview FX: ON' : 'Original (Bypass)'}
                </button>
                <button type="button" onClick={handleOpen} className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5">
                  <FolderOpen className="w-3.5 h-3.5" />
                  Open
                </button>
              </div>
            </div>

            {/* Ruler */}
            <div className="flex justify-between text-[10px] font-mono text-subtle tabular-nums px-1">
              {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => (
                <span key={f}>{formatDuration(safeDuration * f)}</span>
              ))}
            </div>

            {/* SVG Waveform Canvas */}
            <div
              ref={waveRef}
              onClick={handleWaveClick}
              className="relative h-36 rounded-lg bg-canvas border border-border overflow-hidden cursor-pointer flex items-center"
            >
              <svg viewBox={`0 0 ${displayPeaks.length * 4} 120`} preserveAspectRatio="none" className="w-full h-32">
                <line x1="0" y1="60" x2={displayPeaks.length * 4} y2="60" stroke="var(--border)" strokeWidth="1" />
                {displayPeaks.map((pk, idx) => {
                  const h = Math.max(4, pk * 102);
                  const posPct = idx / displayPeaks.length;
                  const played = posPct <= playFrac && filePath;
                  return (
                    <rect
                      key={idx}
                      x={idx * 4 + 0.6}
                      y={60 - h / 2}
                      width={2.6}
                      height={h}
                      rx={1.2}
                      fill={played ? '#10b981' : '#38bdf8'}
                      opacity={filePath ? (played ? 0.95 : 0.7) : 0.25}
                    />
                  );
                })}
              </svg>

              {/* Playhead */}
              {filePath && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-accent shadow-glow"
                  style={{ left: `${playFrac * 100}%` }}
                />
              )}

              {/* Live Real-Time Output Spectrum Meter */}
              {playing && (
                <div className="pointer-events-none absolute right-2 bottom-2 flex items-end gap-[2px] h-10 px-1.5 py-1 rounded bg-black/55 border border-white/10">
                  {spectrum.map((lvl, idx) => (
                    <div
                      key={idx}
                      className="w-1 rounded-t transition-all duration-75"
                      style={{
                        height: `${Math.max(8, lvl)}%`,
                        backgroundColor: previewFx ? 'var(--accent)' : '#94a3b8',
                      }}
                    />
                  ))}
                </div>
              )}

              {/* Active FX Badges */}
              {filePath && previewFx && (
                <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
                  {bands.some((b) => Math.abs(b) > 0.05) && (
                    <span className="px-1.5 py-0.5 rounded bg-black/65 text-[9.5px] font-mono text-accent border border-accent/30">
                      EQ Live
                    </span>
                  )}
                  {tab === 'slowed' && (
                    <span className="px-1.5 py-0.5 rounded bg-black/65 text-[9.5px] font-mono text-primary border border-primary/30">
                      {slowedEnabled ? '0.82x + ' : ''}Reverb {Math.round(reverbWet * 100)}%
                    </span>
                  )}
                  {(tab === 'pitch' && (tempo !== 1 || pitch !== 0)) && (
                    <span className="px-1.5 py-0.5 rounded bg-black/65 text-[9.5px] font-mono text-primary border border-primary/30">
                      {tempo.toFixed(2)}x · {pitch > 0 ? `+${pitch}` : pitch}st
                    </span>
                  )}
                  {(fadeIn > 0 || fadeOut > 0) && (
                    <span className="px-1.5 py-0.5 rounded bg-black/65 text-[9.5px] font-mono text-slate-200 border border-white/15">
                      Fade {fadeIn}s/{fadeOut}s
                    </span>
                  )}
                </div>
              )}

              {/* Trim handles visual indicators */}
              {(tab === 'trim' || tab === 'ringtone') && duration > 0 && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 border-x-2 border-accent bg-accent/10"
                  style={{
                    left: `${(trimStart / duration) * 100}%`,
                    width: `${Math.max(1, ((trimEnd - trimStart) / duration) * 100)}%`,
                  }}
                />
              )}
            </div>
          </section>

          {/* Dynamic Center Panel */}
          {tab === 'eq' && (
            <section className="ob-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">10-Band Parametric Equalizer</h2>
                <button
                  type="button"
                  onClick={() => { setBands(Array(10).fill(0)); setActivePreset('flat'); }}
                  className="text-xs text-muted hover:text-ink flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Flat
                </button>
              </div>

              {/* Response Curve Graph */}
              <div className="rounded-lg bg-canvas border border-border p-2">
                <svg viewBox="0 0 800 120" className="w-full h-24">
                  <line x1="20" y1="60" x2="780" y2="60" stroke="var(--border-strong)" strokeDasharray="4 4" />
                  <text x="6" y="20" fill="var(--text-subtle)" fontSize="10">+12 dB</text>
                  <text x="12" y="64" fill="var(--text-subtle)" fontSize="10">0 dB</text>
                  <text x="6" y="110" fill="var(--text-subtle)" fontSize="10">-12 dB</text>
                  <path d={eqPath.d} fill="none" stroke="url(#eqGrad)" strokeWidth="3" strokeLinecap="round" />
                  <defs>
                    <linearGradient id="eqGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="var(--accent)" />
                      <stop offset="50%" stopColor="var(--primary)" />
                      <stop offset="100%" stopColor="var(--accent)" />
                    </linearGradient>
                  </defs>
                  {eqPath.pts.map((pt, i) => (
                    <circle key={i} cx={pt.x} cy={pt.y} r="5" fill="var(--accent)" stroke="var(--bg-canvas)" strokeWidth="2" />
                  ))}
                </svg>
              </div>

              {/* 10 Vertical Band Faders */}
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-2 pt-1">
                {bands.map((val, i) => (
                  <div key={BAND_LABELS[i]} className="flex flex-col items-center gap-2">
                    <span className="text-[11px] font-mono text-ink tabular-nums">
                      {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                    </span>
                    <div className="h-28 flex items-center justify-center">
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={val}
                        onChange={(e) => {
                          const next = [...bands];
                          next[i] = Number(e.target.value);
                          setBands(next);
                          setActivePreset('custom');
                        }}
                        className="w-24 -rotate-90 origin-center"
                      />
                    </div>
                    <span className="text-[10px] font-mono text-subtle">{BAND_LABELS[i]}</span>
                  </div>
                ))}
              </div>

              {/* Presets */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                {EQ_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { setBands([...p.bands]); setActivePreset(p.id); }}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                      activePreset === p.id
                        ? 'bg-accent-soft border-accent text-accent'
                        : 'bg-canvas border-border text-muted hover:text-ink hover:border-border-strong'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </section>
          )}

          {(tab === 'trim' || tab === 'ringtone') && (
            <section className="ob-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">
                  {tab === 'ringtone' ? 'Ringtone Clip Maker (Max 40s)' : 'Trim & Cut Selection'}
                </h2>
                {tab === 'ringtone' && (
                  <div className="grid grid-cols-2 p-0.5 rounded-lg bg-canvas border border-border">
                    {(['m4r', 'mp3'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setRingtoneFormat(fmt)}
                        className={`px-3 py-1 rounded text-xs font-medium uppercase ${ringtoneFormat === fmt ? 'bg-accent text-black' : 'text-muted'}`}
                      >
                        {fmt} {fmt === 'm4r' ? '(iOS)' : '(Android)'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between">
                    <span>Start Time (s)</span>
                    <span className="font-mono text-ink">{formatDuration(trimStart)}</span>
                  </div>
                  <input type="range" min={0} max={safeDuration} step={0.5} value={trimStart} onChange={(e) => setTrimStart(Math.min(Number(e.target.value), Math.max(0, trimEnd - 1)))} className="w-full" />
                </label>
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between">
                    <span>End Time (s)</span>
                    <span className="font-mono text-ink">{formatDuration(trimEnd)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={safeDuration}
                    step={0.5}
                    value={trimEnd}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      const maxE = tab === 'ringtone' ? Math.min(safeDuration, trimStart + 40) : safeDuration;
                      setTrimEnd(Math.max(trimStart + 1, Math.min(maxE, v)));
                    }}
                    className="w-full"
                  />
                </label>
              </div>
            </section>
          )}

          {tab === 'merge' && (
            <section className="ob-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">Merge &amp; Crossfade ({mergeList.length} tracks)</h2>
                <button type="button" onClick={handleAddMerge} className="ob-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" /> Add Tracks
                </button>
              </div>
              <label className="flex items-center gap-3 text-xs text-muted">
                <span>Crossfade Duration</span>
                <input type="range" min={0} max={10} step={0.5} value={crossfadeSec} onChange={(e) => setCrossfadeSec(Number(e.target.value))} className="flex-1" />
                <span className="font-mono text-ink w-10">{crossfadeSec.toFixed(1)}s</span>
              </label>
              {mergeList.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border-strong py-10 text-center text-xs text-subtle">
                  Add 2 or more audio files to concatenate with smooth triangular crossfade.
                </div>
              ) : (
                <div className="space-y-2">
                  {mergeList.map((p, idx) => (
                    <div key={p} className="flex items-center justify-between px-3 py-2 rounded-lg bg-elevated border border-border text-xs">
                      <span className="truncate text-ink">{idx + 1}. {p.split(/[\\/]/).pop()}</span>
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => void loadAudio(p)} className="p-1 text-accent hover:text-ink" title="Load & preview track"><Play className="w-3.5 h-3.5" /></button>
                        <button type="button" disabled={idx === 0} onClick={() => setMergeList((prev) => { const n = [...prev]; [n[idx - 1], n[idx]] = [n[idx], n[idx - 1]]; return n; })} className="p-1 text-muted hover:text-ink disabled:opacity-30"><ArrowUp className="w-3.5 h-3.5" /></button>
                        <button type="button" disabled={idx === mergeList.length - 1} onClick={() => setMergeList((prev) => { const n = [...prev]; [n[idx + 1], n[idx]] = [n[idx], n[idx + 1]]; return n; })} className="p-1 text-muted hover:text-ink disabled:opacity-30"><ArrowDown className="w-3.5 h-3.5" /></button>
                        <button type="button" onClick={() => setMergeList((prev) => prev.filter((_, i) => i !== idx))} className="p-1 text-subtle hover:text-danger"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {tab === 'loudness' && (
            <section className="ob-card p-5 space-y-4">
              <h2 className="text-sm font-semibold text-ink">Loudness Normalization (EBU R128 / LUFS)</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { label: 'Streaming', lufs: -14 },
                  { label: 'Podcast', lufs: -16 },
                  { label: 'Broadcast', lufs: -23 },
                  { label: 'Club / Loud', lufs: -9 },
                ].map((opt) => (
                  <button
                    key={opt.lufs}
                    type="button"
                    onClick={() => { setTargetLufs(opt.lufs); setNormalizeLufs(true); }}
                    className={`p-3 rounded-lg border text-center transition-colors ${
                      targetLufs === opt.lufs ? 'bg-accent-soft border-accent text-accent' : 'bg-canvas border-border text-muted hover:text-ink'
                    }`}
                  >
                    <div className="text-sm font-mono font-semibold">{opt.lufs} LUFS</div>
                    <div className="text-[10px] mt-0.5">{opt.label}</div>
                  </button>
                ))}
              </div>
              <input type="range" min={-24} max={-6} step={1} value={targetLufs} onChange={(e) => setTargetLufs(Number(e.target.value))} className="w-full" />
            </section>
          )}

          {tab === 'slowed' && (
            <section className="ob-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">Slowed + Reverb Generator</h2>
                <label className="flex items-center gap-2 text-xs text-ink cursor-pointer">
                  <input type="checkbox" checked={slowedEnabled} onChange={(e) => setSlowedEnabled(e.target.checked)} className="accent-accent" />
                  Apply 0.82x pitch-coupled slowdown
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between"><span>Echo Decay</span><span className="font-mono text-ink">{Math.round(reverbDecay * 100)}%</span></div>
                  <input type="range" min={0.1} max={0.9} step={0.05} value={reverbDecay} onChange={(e) => setReverbDecay(Number(e.target.value))} className="w-full" />
                </label>
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between"><span>Wet Mix</span><span className="font-mono text-ink">{Math.round(reverbWet * 100)}%</span></div>
                  <input type="range" min={0.1} max={0.9} step={0.05} value={reverbWet} onChange={(e) => setReverbWet(Number(e.target.value))} className="w-full" />
                </label>
              </div>
            </section>
          )}

          {tab === 'pitch' && (
            <section className="ob-card p-5 space-y-4">
              <h2 className="text-sm font-semibold text-ink">Independent Pitch &amp; Tempo</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between"><span>Playback Speed</span><span className="font-mono text-ink">{tempo.toFixed(2)}x</span></div>
                  <input type="range" min={0.5} max={2.0} step={0.05} value={tempo} onChange={(e) => setTempo(Number(e.target.value))} className="w-full" />
                </label>
                <label className="space-y-1.5 text-xs text-muted">
                  <div className="flex justify-between"><span>Pitch Shift</span><span className="font-mono text-ink">{pitch > 0 ? `+${pitch}` : pitch} st</span></div>
                  <input type="range" min={-12} max={12} step={1} value={pitch} onChange={(e) => setPitch(Number(e.target.value))} className="w-full" />
                </label>
              </div>
            </section>
          )}

          {tab === 'tags' && (
            <section className="ob-card p-5 space-y-3">
              <h2 className="text-sm font-semibold text-ink">ID3 Metadata Tag Editor</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['title', 'artist', 'album', 'year', 'genre', 'track'] as const).map((k) => (
                  <label key={k} className="space-y-1">
                    <span className="text-xs text-muted capitalize">{k}</span>
                    <input
                      value={tags[k]}
                      onChange={(e) => setTags((prev) => ({ ...prev, [k]: e.target.value }))}
                      className="ob-input w-full h-8 px-2.5 text-xs"
                    />
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right Audio Inspector */}
        <aside className="ob-card p-5 space-y-4">
          <div className="text-sm font-semibold text-ink">Audio Inspector</div>

          {/* Output Format */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Output Format</div>
            <div className="grid grid-cols-4 gap-1">
              {(['wav', 'flac', 'mp3', 'opus'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setOutFormat(fmt)}
                  className={`py-1.5 rounded-lg text-[11px] font-semibold uppercase border transition-colors ${
                    outFormat === fmt
                      ? 'bg-accent-soft border-accent text-accent'
                      : 'bg-canvas border-border text-muted hover:text-ink'
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
            <div className="text-[11px] text-subtle">
              {outFormat === 'flac' ? 'Lossless Compression · Studio Quality' : outFormat === 'wav' ? 'Uncompressed PCM' : outFormat === 'mp3' ? 'MP3 320 kbps CBR' : 'OPUS 160 kbps High Efficiency'}
            </div>
          </div>

          {/* Loudness Norm */}
          <div className="space-y-2 pt-2 border-t border-border">
            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <div className="text-xs font-medium text-ink">Loudness Normalization</div>
                <div className="text-[11px] text-subtle">{targetLufs} LUFS (Streaming Standard)</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={normalizeLufs}
                onClick={() => setNormalizeLufs((v) => !v)}
                className={`w-10 h-5 rounded-full relative shrink-0 transition-colors ${normalizeLufs ? 'bg-accent' : 'bg-border-strong'}`}
              >
                <span className={`absolute left-0 top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${normalizeLufs ? 'translate-x-[22px]' : 'translate-x-[2px]'}`} />
              </button>
            </label>
          </div>

          {/* Fade In / Out */}
          <div className="space-y-3 pt-2 border-t border-border">
            <div className="text-xs text-muted">Fade In / Fade Out</div>
            <label className="flex items-center gap-2.5 text-xs">
              <span className="text-subtle w-14">Fade In</span>
              <input type="range" min={0} max={10} step={0.5} value={fadeIn} onChange={(e) => setFadeIn(Number(e.target.value))} className="flex-1" />
              <span className="font-mono text-ink w-8 text-right">{fadeIn.toFixed(1)}s</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs">
              <span className="text-subtle w-14">Fade Out</span>
              <input type="range" min={0} max={10} step={0.5} value={fadeOut} onChange={(e) => setFadeOut(Number(e.target.value))} className="flex-1" />
              <span className="font-mono text-ink w-8 text-right">{fadeOut.toFixed(1)}s</span>
            </label>
          </div>

          {/* Speed & Pitch Dials */}
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border">
            <div className="rounded-xl bg-canvas border border-border p-3 text-center">
              <div className="w-16 h-16 mx-auto rounded-full border-4 border-accent/30 flex items-center justify-center">
                <span className="font-mono text-sm font-semibold text-ink tabular-nums">{tempo.toFixed(2)}x</span>
              </div>
              <div className="text-[11px] font-medium text-ink mt-1.5">Speed</div>
              <div className="text-[10px] text-subtle">0.5x – 2.0x</div>
            </div>
            <div className="rounded-xl bg-canvas border border-border p-3 text-center">
              <div className="w-16 h-16 mx-auto rounded-full border-4 border-primary/40 flex items-center justify-center">
                <span className="font-mono text-sm font-semibold text-ink tabular-nums">{pitch > 0 ? `+${pitch}` : pitch} st</span>
              </div>
              <div className="text-[11px] font-medium text-ink mt-1.5">Pitch Shift</div>
              <div className="text-[10px] text-subtle">-12 to +12 st</div>
            </div>
          </div>

          {status && (
            <div className={`rounded-lg px-3 py-2 text-xs border ${status.type === 'ok' ? 'bg-accent-soft border-accent/30 text-accent' : 'bg-danger/10 border-danger/30 text-danger'}`}>
              <div>{status.text}</div>
              {status.type === 'ok' && (
                <button type="button" onClick={() => onNavigate('queue')} className="mt-1 underline font-semibold">
                  View Queue
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={handleExport}
            className="ob-btn-accent w-full py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50"
          >
            Export Audio
          </button>
          <div className="text-[11px] text-center text-subtle">
            {outFormat.toUpperCase()} · {normalizeLufs ? `${targetLufs} LUFS · ` : ''}100% Local FFmpeg
          </div>
        </aside>
      </div>
    </div>
  );
};

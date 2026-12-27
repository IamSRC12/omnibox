import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Crop,
  Droplets,
  FlipHorizontal,
  FlipVertical,
  FolderOpen,
  Grid3x3,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  Maximize2,
  Minimize2,
  MoveHorizontal,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ShieldOff,
  Stamp,
  Trash2,
  Unlink2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { ImageOpRequest } from '../../shared/ipc-schema';
import { formatBytes, getApi, hasElectronApi, toLocalMediaUrl } from '../lib/api';

type ImageTab = 'compress' | 'crop' | 'filters' | 'watermark' | 'collage' | 'blur' | 'favicon' | 'exif';

interface ImageProbeMeta {
  width: number;
  height: number;
  format: string;
  space?: string;
  channels?: number;
  density?: number;
  hasAlpha?: boolean;
  hasProfile?: boolean;
  hasExif?: boolean;
  exifBytes?: number;
  iccBytes?: number;
  iptcBytes?: number;
  xmpBytes?: number;
  sizeBytes: number;
  originalDataUrl?: string;
}

const TABS: Array<{ id: ImageTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'compress', label: 'Compress & Resize', icon: Minimize2 },
  { id: 'crop', label: 'Crop & Rotate', icon: Crop },
  { id: 'filters', label: 'Filters & Color', icon: Palette },
  { id: 'watermark', label: 'Watermark', icon: Stamp },
  { id: 'collage', label: 'Collage Maker', icon: LayoutGrid },
  { id: 'blur', label: 'Blur / Pixelate', icon: Droplets },
  { id: 'favicon', label: 'Favicon & Icons', icon: Grid3x3 },
  { id: 'exif', label: 'EXIF Stripper', icon: ShieldOff },
];

const FAVICON_ALL_SIZES = [16, 32, 48, 64, 128, 180, 192, 512];

export const ImageView: React.FC<ViewProps> = ({ initialInput }) => {
  const [tab, setTab] = useState<ImageTab>('compress');
  const [filePath, setFilePath] = useState('');
  const [probe, setProbe] = useState<ImageProbeMeta | null>(null);
  const [origDataUrl, setOrigDataUrl] = useState('');
  const [previewDataUrl, setPreviewDataUrl] = useState('');
  const [compressedBytes, setCompressedBytes] = useState(0);
  const [savingsPct, setSavingsPct] = useState(0);
  const [splitPos, setSplitPos] = useState(50);
  const [zoom, setZoom] = useState(100);
  const [checker, setChecker] = useState(false);

  // Transform settings
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [aspectLock, setAspectLock] = useState(true);
  const [quality, setQuality] = useState(85);
  const [format, setFormat] = useState<'webp' | 'png' | 'jpeg' | 'avif'>('webp');
  const [stripMeta, setStripMeta] = useState(true);
  const [optimizePalette, setOptimizePalette] = useState(true);

  const [rotateAngle, setRotateAngle] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [cropRect, setCropRect] = useState({ left: 0, top: 0, width: 0, height: 0 });

  const [brightness, setBrightness] = useState(1);
  const [contrast, setContrast] = useState(1);
  const [saturation, setSaturation] = useState(1);
  const [grayscale, setGrayscale] = useState(false);
  const [sepia, setSepia] = useState(false);
  const [sharpen, setSharpen] = useState(false);
  const [tintHex, setTintHex] = useState('');

  const [wmEnabled, setWmEnabled] = useState(false);
  const [wmText, setWmText] = useState('© OmniBox');
  const [wmOpacity, setWmOpacity] = useState(0.75);
  const [wmPos, setWmPos] = useState<'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'>('bottom-right');
  const [wmColor, setWmColor] = useState('#ffffff');

  const [blurMode, setBlurMode] = useState<'blur' | 'pixelate'>('pixelate');
  const [blurIntensity, setBlurIntensity] = useState(16);
  const [blurBox, setBlurBox] = useState({ leftPct: 30, topPct: 30, widthPct: 30, heightPct: 25 });

  const [collagePaths, setCollagePaths] = useState<string[]>([]);
  const [collageCols, setCollageCols] = useState(2);
  const [collageGap, setCollageGap] = useState(12);
  const [collageBg, setCollageBg] = useState('#0f1117');

  const [faviconSizes, setFaviconSizes] = useState<number[]>([...FAVICON_ALL_SIZES]);
  const [includeIco, setIncludeIco] = useState(true);

  const [previewUpdating, setPreviewUpdating] = useState(false);
  const previewSeqRef = useRef(0);
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const imageStageRef = useRef<HTMLDivElement | null>(null);
  const draggingSplit = useRef(false);
  const blurDragRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origBox: { leftPct: number; topPct: number; widthPct: number; heightPct: number };
  } | null>(null);
  const previewTimer = useRef<number | null>(null);

  const buildRequest = useCallback(
    (previewOnly: boolean): ImageOpRequest & Record<string, unknown> => {
      const req: ImageOpRequest & Record<string, unknown> = {
        operation: tab === 'exif' ? 'strip-exif' : tab === 'blur' ? 'blur-region' : tab === 'filters' ? 'filter' : 'compress',
        inputPaths: [filePath],
        format,
        quality,
        width: width > 0 ? width : undefined,
        height: height > 0 ? height : undefined,
        maintainAspect: aspectLock,
        rotateAngle,
        flipH,
        flipV,
        brightness,
        contrast,
        saturation,
        grayscale,
        sepia,
        sharpen,
        tintHex: tintHex || undefined,
        watermarkText: (wmEnabled || tab === 'watermark') && wmText ? wmText : undefined,
        watermarkOpacity: wmOpacity,
        watermarkPosition: wmPos,
        watermarkColor: wmColor,
        stripMetadata: stripMeta,
        optimizePalette,
        previewOnly,
      };
      if (tab === 'crop' && cropRect.width > 0 && cropRect.height > 0) {
        req.cropRect = cropRect;
      }
      if (tab === 'blur' && probe) {
        req.region = {
          left: Math.round((blurBox.leftPct / 100) * probe.width),
          top: Math.round((blurBox.topPct / 100) * probe.height),
          width: Math.round((blurBox.widthPct / 100) * probe.width),
          height: Math.round((blurBox.heightPct / 100) * probe.height),
          mode: blurMode,
        };
        req.blurSigma = blurIntensity;
        req.pixelateSize = blurIntensity;
      }
      return req;
    },
    [
      tab, filePath, format, quality, width, height, aspectLock, rotateAngle, flipH, flipV,
      brightness, contrast, saturation, grayscale, sepia, sharpen, tintHex,
      wmEnabled, wmText, wmOpacity, wmPos, wmColor, stripMeta, optimizePalette,
      cropRect, blurBox, blurMode, blurIntensity, probe,
    ],
  );

  const runPreview = useCallback(async () => {
    if (!filePath || !hasElectronApi() || tab === 'collage' || tab === 'favicon') return;
    const seq = ++previewSeqRef.current;
    setPreviewUpdating(true);
    try {
      const res = await getApi()
        .image.run(buildRequest(true) as ImageOpRequest)
        .catch(() => null);
      if (seq !== previewSeqRef.current) return;
      if (res?.ok && res.meta) {
        const m = res.meta as { previewDataUrl?: string; compressedBytes?: number; savingsPercent?: number };
        if (m.previewDataUrl) setPreviewDataUrl(m.previewDataUrl);
        if (typeof m.compressedBytes === 'number') setCompressedBytes(m.compressedBytes);
        if (typeof m.savingsPercent === 'number') setSavingsPct(m.savingsPercent);
      }
    } finally {
      if (seq === previewSeqRef.current) setPreviewUpdating(false);
    }
  }, [filePath, tab, buildRequest]);

  useEffect(() => {
    if (!filePath) return;
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      void runPreview();
    }, 220);
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [filePath, runPreview]);

  const loadImage = async (p: string) => {
    setFilePath(p);
    setStatus(null);
    if (!hasElectronApi()) return;
    const res = await getApi()
      .image.run({ operation: 'probe', inputPaths: [p] })
      .catch((err: unknown) => {
        setStatus({ type: 'err', text: err instanceof Error ? err.message : String(err) });
        return null;
      });
    if (res?.ok && res.meta) {
      const m = res.meta as unknown as ImageProbeMeta;
      setProbe(m);
      setWidth(m.width);
      setHeight(m.height);
      setCropRect({ left: 0, top: 0, width: m.width, height: m.height });
      const fallbackUrl = toLocalMediaUrl(p);
      setOrigDataUrl(m.originalDataUrl || fallbackUrl);
      setPreviewDataUrl(m.originalDataUrl || fallbackUrl);
      setCompressedBytes(m.sizeBytes);
      setSavingsPct(0);
    }
  };

  useEffect(() => {
    if (initialInput && !initialInput.startsWith('http')) {
      void loadImage(initialInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInput]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (draggingSplit.current && splitContainerRef.current) {
        const rect = splitContainerRef.current.getBoundingClientRect();
        const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
        setSplitPos(pct);
        return;
      }
      if (blurDragRef.current && imageStageRef.current) {
        const drag = blurDragRef.current;
        const rect = imageStageRef.current.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const dxPct = ((e.clientX - drag.startX) / rect.width) * 100;
        const dyPct = ((e.clientY - drag.startY) / rect.height) * 100;
        if (drag.mode === 'move') {
          const leftPct = Math.max(0, Math.min(100 - drag.origBox.widthPct, Math.round(drag.origBox.leftPct + dxPct)));
          const topPct = Math.max(0, Math.min(100 - drag.origBox.heightPct, Math.round(drag.origBox.topPct + dyPct)));
          setBlurBox({ ...drag.origBox, leftPct, topPct });
        } else {
          const widthPct = Math.max(5, Math.min(100 - drag.origBox.leftPct, Math.round(drag.origBox.widthPct + dxPct)));
          const heightPct = Math.max(5, Math.min(100 - drag.origBox.topPct, Math.round(drag.origBox.heightPct + dyPct)));
          setBlurBox({ ...drag.origBox, widthPct, heightPct });
        }
      }
    };
    const onUp = () => {
      draggingSplit.current = false;
      blurDragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleOpenImage = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFile({
      title: 'Select image file',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'gif', 'bmp', 'heic'] }],
    });
    if (picked) await loadImage(picked);
  };

  const handleAddCollage = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFiles({
      title: 'Select collage images',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff'] }],
    });
    if (picked.length > 0) setCollagePaths((prev) => [...prev, ...picked.filter((p) => !prev.includes(p))]);
  };

  const handleWidthChange = (val: number) => {
    setWidth(val);
    if (aspectLock && probe && probe.width > 0) {
      setHeight(Math.round((val / probe.width) * probe.height));
    }
  };

  const handleHeightChange = (val: number) => {
    setHeight(val);
    if (aspectLock && probe && probe.height > 0) {
      setWidth(Math.round((val / probe.height) * probe.width));
    }
  };

  const handleSave = async () => {
    if (!hasElectronApi()) return;
    setBusy(true);
    setStatus(null);
    try {
      if (tab === 'collage') {
        if (collagePaths.length < 2) {
          setStatus({ type: 'err', text: 'Select at least 2 images for a collage.' });
          return;
        }
        const res = await getApi().image.run({
          operation: 'sprite-sheet',
          inputPaths: collagePaths,
          format,
          quality,
          collageCols,
          collageGap,
          collageBg,
        } as ImageOpRequest);
        if (res.ok && res.meta) {
          const m = res.meta as { previewDataUrl?: string };
          if (m.previewDataUrl) setPreviewDataUrl(m.previewDataUrl);
          setStatus({ type: 'ok', text: `Saved collage: ${res.outputPath?.split(/[\\/]/).pop()}` });
        } else {
          setStatus({ type: 'err', text: res.error || 'Collage failed.' });
        }
        return;
      }

      if (!filePath) {
        setStatus({ type: 'err', text: 'Open an image first.' });
        return;
      }

      if (tab === 'favicon') {
        const res = await getApi().image.run({
          operation: 'favicon-pack',
          inputPaths: [filePath],
          faviconSizes,
          generateIco: includeIco,
        } as ImageOpRequest);
        setStatus(res.ok ? { type: 'ok', text: res.message || 'Icon pack generated.' } : { type: 'err', text: res.error || 'Failed.' });
        return;
      }

      const res = await getApi().image.run(buildRequest(false) as ImageOpRequest);
      setStatus(res.ok ? { type: 'ok', text: res.message || 'Image saved.' } : { type: 'err', text: res.error || 'Save failed.' });
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-ink tracking-tight">Image Studio &amp; Batch Editor</h1>
          <p className="text-xs text-muted tabular-nums mt-0.5">
            {filePath && probe
              ? `${filePath.split(/[\\/]/).pop()} · ${probe.width} × ${probe.height} · ${formatBytes(probe.sizeBytes)} · Sharp (libvips)`
              : '100% deterministic local image studio powered by Sharp'}
          </p>
        </div>
        <button type="button" onClick={handleOpenImage} className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5">
          <FolderOpen className="w-3.5 h-3.5" />
          Open Image
        </button>
      </div>

      {/* Tool Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-surface border border-border">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                active ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-ink hover:bg-hover'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Split Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4 items-start">
        {/* Left Canvas / Comparison Viewport */}
        <section className="ob-card overflow-hidden">
          <div
            ref={splitContainerRef}
            className="relative h-[440px] w-full flex items-center justify-center overflow-hidden select-none"
            style={{
              background: checker
                ? 'repeating-conic-gradient(var(--bg-elevated) 0% 25%, var(--bg-canvas) 0% 50%) 50% / 20px 20px'
                : 'var(--bg-canvas)',
            }}
          >
            {tab === 'collage' ? (
              <div className="p-5 w-full h-full flex flex-col items-center justify-center gap-3 overflow-auto">
                {collagePaths.length > 0 ? (
                  <div
                    className="w-full max-w-[640px] max-h-full rounded-xl border border-border overflow-auto shadow-lg"
                    style={{
                      backgroundColor: collageBg,
                      padding: `${Math.max(4, Math.min(32, collageGap))}px`,
                    }}
                  >
                    <div
                      className="grid"
                      style={{
                        gridTemplateColumns: `repeat(${Math.max(1, Math.min(6, collageCols))}, minmax(0, 1fr))`,
                        gap: `${Math.max(0, Math.min(32, collageGap))}px`,
                      }}
                    >
                      {collagePaths.map((p, idx) => (
                        <div key={`${p}-${idx}`} className="aspect-square rounded overflow-hidden bg-black/25">
                          <img
                            src={toLocalMediaUrl(p)}
                            alt={`Collage tile ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-center space-y-2 text-subtle">
                    <LayoutGrid className="w-10 h-10 mx-auto opacity-40" />
                    <div className="text-sm">Add 2+ images in the Collage panel to preview your live grid</div>
                    <button type="button" onClick={handleAddCollage} className="ob-btn-primary px-4 py-1.5 text-xs">Add Collage Images</button>
                  </div>
                )}
              </div>
            ) : tab === 'favicon' && filePath ? (
              <div className="p-6 w-full h-full flex flex-col items-center justify-center gap-5 overflow-auto">
                <div className="text-xs font-medium text-muted">Live Multi-Size Favicon Output Preview</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full max-w-xl">
                  <div className="rounded-xl bg-[#0f1117] border border-border p-4 space-y-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400">Dark Background</div>
                    <div className="flex flex-wrap items-end gap-4">
                      {[16, 32, 48, 64, 96].map((sz) => (
                        <div key={sz} className="flex flex-col items-center gap-1.5">
                          <img
                            src={origDataUrl || toLocalMediaUrl(filePath)}
                            alt={`${sz}px icon`}
                            style={{ width: `${sz}px`, height: `${sz}px` }}
                            className="rounded object-cover border border-white/10"
                          />
                          <span className="text-[10px] font-mono text-slate-400">{sz}px</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">Light Background</div>
                    <div className="flex flex-wrap items-end gap-4">
                      {[16, 32, 48, 64, 96].map((sz) => (
                        <div key={sz} className="flex flex-col items-center gap-1.5">
                          <img
                            src={origDataUrl || toLocalMediaUrl(filePath)}
                            alt={`${sz}px icon`}
                            style={{ width: `${sz}px`, height: `${sz}px` }}
                            className="rounded object-cover border border-slate-200"
                          />
                          <span className="text-[10px] font-mono text-slate-600">{sz}px</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : !filePath ? (
              <div className="text-center space-y-2.5 text-subtle">
                <ImageIcon className="w-12 h-12 mx-auto opacity-35" />
                <div className="text-sm font-medium text-muted">Drop or open an image to start editing</div>
                <button type="button" onClick={handleOpenImage} className="ob-btn-primary px-4 py-2 text-xs">
                  Choose Image File
                </button>
              </div>
            ) : (
              <div
                ref={imageStageRef}
                className="relative w-full h-full flex items-center justify-center"
                style={{ transform: `scale(${zoom / 100})`, transition: 'transform 120ms ease' }}
              >
                {/* Original Layer (Left) */}
                {origDataUrl && (
                  <img
                    src={origDataUrl}
                    alt="Original"
                    draggable={false}
                    className="max-h-full max-w-full object-contain pointer-events-none"
                  />
                )}

                {/* Compressed Layer (Right clipped) */}
                {previewDataUrl && (
                  <img
                    src={previewDataUrl}
                    alt="Compressed preview"
                    draggable={false}
                    className="absolute inset-0 m-auto max-h-full max-w-full object-contain pointer-events-none"
                    style={{ clipPath: `inset(0 0 0 ${splitPos}%)` }}
                  />
                )}

                {/* Draggable & Resizable Region Blur Preview Overlay */}
                {tab === 'blur' && (
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      blurDragRef.current = {
                        mode: 'move',
                        startX: e.clientX,
                        startY: e.clientY,
                        origBox: { ...blurBox },
                      };
                    }}
                    className="absolute border-2 border-dashed border-accent bg-accent/15 rounded cursor-move z-30 select-none group"
                    style={{
                      left: `${blurBox.leftPct}%`,
                      top: `${blurBox.topPct}%`,
                      width: `${blurBox.widthPct}%`,
                      height: `${blurBox.heightPct}%`,
                    }}
                    title="Drag to move · Drag bottom-right corner to resize"
                  >
                    <span className="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-accent text-[#052e16] text-[10px] font-semibold whitespace-nowrap pointer-events-none">
                      Drag to move · Resize ↘
                    </span>
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        blurDragRef.current = {
                          mode: 'resize',
                          startX: e.clientX,
                          startY: e.clientY,
                          origBox: { ...blurBox },
                        };
                      }}
                      className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-sm bg-accent border border-white cursor-nwse-resize shadow"
                      title="Drag to resize"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Live Crop Boundary Overlay */}
            {filePath && tab === 'crop' && probe && probe.width > 0 && probe.height > 0 && (
              <div className="pointer-events-none absolute bottom-3 left-3 px-2.5 py-1 rounded-full bg-primary/85 text-white text-[10.5px] font-mono z-20">
                Crop: {cropRect.width}×{cropRect.height} @ ({cropRect.left},{cropRect.top}) · Rot {rotateAngle}°
              </div>
            )}

            {previewUpdating && (
              <div className="pointer-events-none absolute bottom-3 right-3 px-2 py-0.5 rounded-full bg-black/70 text-accent text-[10px] font-mono z-20">
                Updating preview...
              </div>
            )}

            {/* Split Slider Divider */}
            {filePath && tab !== 'collage' && tab !== 'favicon' && (
              <>
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white/90 shadow-lg z-20 cursor-ew-resize"
                  style={{ left: `${splitPos}%` }}
                  onPointerDown={() => { draggingSplit.current = true; }}
                >
                  <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-surface/95 border-2 border-white shadow-xl flex items-center justify-center text-ink">
                    <MoveHorizontal className="w-4 h-4" />
                  </div>
                </div>

                {/* Corner Badges */}
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-black/70 text-white text-[11px] font-medium tabular-nums z-10">
                  Original ({formatBytes(probe?.sizeBytes)} {probe?.format?.toUpperCase()})
                </div>
                <div
                  className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[11px] font-medium tabular-nums z-10 ${
                    savingsPct >= 0 ? 'bg-accent text-[#052e16]' : 'bg-warning text-black'
                  }`}
                >
                  Compressed ({formatBytes(compressedBytes)} {format.toUpperCase()} · {savingsPct >= 0 ? `-${savingsPct}%` : `+${Math.abs(savingsPct)}%`})
                </div>
              </>
            )}
          </div>

          {/* Bottom Viewer Toolbar */}
          <div className="px-4 py-2.5 bg-elevated/60 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setZoom((z) => Math.max(25, z - 25))} className="p-1 rounded hover:bg-hover text-muted"><ZoomOut className="w-3.5 h-3.5" /></button>
              <input type="range" min={25} max={250} step={5} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-24" />
              <span className="font-mono text-ink w-10 tabular-nums">{zoom}%</span>
              <button type="button" onClick={() => setZoom((z) => Math.min(250, z + 25))} className="p-1 rounded hover:bg-hover text-muted"><ZoomIn className="w-3.5 h-3.5" /></button>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setZoom(100)} className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1">
                <Maximize2 className="w-3 h-3" /> Fit
              </button>
              <button type="button" onClick={() => void runPreview()} className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1">
                <RefreshCw className="w-3 h-3" /> Refresh
              </button>
              <button
                type="button"
                onClick={() => setChecker((c) => !c)}
                className={`px-2.5 py-1 rounded text-[11px] border ${checker ? 'bg-primary-soft border-primary text-primary' : 'border-border text-muted'}`}
              >
                Grid
              </button>
              {probe && (
                <span className="font-mono text-subtle tabular-nums hidden sm:inline">
                  {width || probe.width} × {height || probe.height} px
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Right Contextual Inspector */}
        <aside className="ob-card p-5 space-y-4">
          <div className="text-sm font-semibold text-ink">
            {tab === 'compress' && 'Compression Settings'}
            {tab === 'crop' && 'Crop & Transform'}
            {tab === 'filters' && 'Filters & Color'}
            {tab === 'watermark' && 'Watermark Overlay'}
            {tab === 'collage' && 'Collage Grid Settings'}
            {tab === 'blur' && 'Blur / Pixelate Region'}
            {tab === 'favicon' && 'Favicon & Icon Pack'}
            {tab === 'exif' && 'EXIF & GPS Inspector'}
          </div>

          {tab === 'compress' && (
            <>
              <div className="space-y-1.5">
                <div className="text-xs text-muted">Width × Height</div>
                <div className="flex items-center gap-2">
                  <input type="number" min={1} value={width || ''} onChange={(e) => handleWidthChange(Number(e.target.value) || 0)} className="ob-input h-8 w-full px-2 text-xs font-mono" placeholder="W" />
                  <button
                    type="button"
                    onClick={() => setAspectLock((v) => !v)}
                    title="Toggle Aspect Ratio Lock"
                    className={`p-1.5 rounded-lg border shrink-0 ${aspectLock ? 'bg-primary-soft border-primary text-primary' : 'border-border text-muted'}`}
                  >
                    {aspectLock ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
                  </button>
                  <input type="number" min={1} value={height || ''} onChange={(e) => handleHeightChange(Number(e.target.value) || 0)} className="ob-input h-8 w-full px-2 text-xs font-mono" placeholder="H" />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-muted">Quality</span>
                  <span className="font-mono font-semibold text-ink tabular-nums">{quality}%</span>
                </div>
                <input type="range" min={10} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} className="w-full" />
              </div>

              <div className="space-y-1.5">
                <div className="text-xs text-muted">Output Format</div>
                <div className="grid grid-cols-4 gap-1">
                  {(['webp', 'png', 'jpeg', 'avif'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setFormat(fmt)}
                      className={`py-1.5 rounded-lg text-[11px] font-semibold uppercase border ${
                        format === fmt ? 'bg-primary border-primary text-white' : 'bg-canvas border-border text-muted hover:text-ink'
                      }`}
                    >
                      {fmt === 'jpeg' ? 'JPG' : fmt}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 pt-1 border-t border-border">
                <label className="flex items-center justify-between text-xs cursor-pointer">
                  <span className="text-ink">Strip EXIF &amp; GPS Metadata</span>
                  <input type="checkbox" checked={stripMeta} onChange={(e) => setStripMeta(e.target.checked)} className="accent-accent" />
                </label>
                <label className="flex items-center justify-between text-xs cursor-pointer">
                  <span className="text-ink">Add Corner Watermark</span>
                  <input type="checkbox" checked={wmEnabled} onChange={(e) => setWmEnabled(e.target.checked)} className="accent-accent" />
                </label>
                <label className="flex items-center justify-between text-xs cursor-pointer">
                  <span className="text-ink">Optimize Palette / mozjpeg</span>
                  <input type="checkbox" checked={optimizePalette} onChange={(e) => setOptimizePalette(e.target.checked)} className="accent-accent" />
                </label>
              </div>

              {probe && (
                <div className="rounded-lg bg-canvas border border-border px-3 py-2 text-xs text-muted tabular-nums">
                  Size: <span className="text-ink font-medium">{formatBytes(probe.sizeBytes)}</span> →{' '}
                  <span className={savingsPct >= 0 ? 'text-accent font-semibold' : 'text-warning font-semibold'}>
                    ~{formatBytes(compressedBytes)} ({savingsPct >= 0 ? `-${savingsPct}%` : `+${Math.abs(savingsPct)}%`})
                  </span>
                </div>
              )}
            </>
          )}

          {tab === 'crop' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setRotateAngle((a) => (a - 90 + 360) % 360)} className="ob-btn-ghost py-2 text-xs flex items-center justify-center gap-1.5"><RotateCcw className="w-3.5 h-3.5" /> -90°</button>
                <button type="button" onClick={() => setRotateAngle((a) => (a + 90) % 360)} className="ob-btn-ghost py-2 text-xs flex items-center justify-center gap-1.5"><RotateCw className="w-3.5 h-3.5" /> +90°</button>
                <button type="button" onClick={() => setFlipH((f) => !f)} className={`py-2 rounded-lg text-xs border flex items-center justify-center gap-1.5 ${flipH ? 'bg-primary-soft border-primary text-primary' : 'border-border text-muted'}`}><FlipHorizontal className="w-3.5 h-3.5" /> Flip H</button>
                <button type="button" onClick={() => setFlipV((f) => !f)} className={`py-2 rounded-lg text-xs border flex items-center justify-center gap-1.5 ${flipV ? 'bg-primary-soft border-primary text-primary' : 'border-border text-muted'}`}><FlipVertical className="w-3.5 h-3.5" /> Flip V</button>
              </div>
              <div className="text-xs text-muted">Crop Region (px)</div>
              <div className="grid grid-cols-2 gap-2">
                {(['left', 'top', 'width', 'height'] as const).map((k) => (
                  <label key={k} className="space-y-1">
                    <span className="text-[10px] text-subtle capitalize">{k}</span>
                    <input
                      type="number"
                      min={0}
                      value={cropRect[k]}
                      onChange={(e) => setCropRect((prev) => ({ ...prev, [k]: Number(e.target.value) || 0 }))}
                      className="ob-input h-8 w-full px-2 text-xs font-mono"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {tab === 'filters' && (
            <div className="space-y-3">
              {[
                { label: 'Brightness', val: brightness, set: setBrightness, min: 0.3, max: 2.0 },
                { label: 'Contrast', val: contrast, set: setContrast, min: 0.3, max: 2.2 },
                { label: 'Saturation', val: saturation, set: setSaturation, min: 0, max: 2.5 },
              ].map((s) => (
                <label key={s.label} className="block space-y-1 text-xs">
                  <div className="flex justify-between"><span className="text-muted">{s.label}</span><span className="font-mono text-ink">{Math.round(s.val * 100)}%</span></div>
                  <input type="range" min={s.min} max={s.max} step={0.05} value={s.val} onChange={(e) => s.set(Number(e.target.value))} className="w-full" />
                </label>
              ))}
              <div className="space-y-2 pt-1 border-t border-border">
                <label className="flex items-center justify-between text-xs"><span className="text-ink">Grayscale</span><input type="checkbox" checked={grayscale} onChange={(e) => setGrayscale(e.target.checked)} className="accent-primary" /></label>
                <label className="flex items-center justify-between text-xs"><span className="text-ink">Sepia Tone</span><input type="checkbox" checked={sepia} onChange={(e) => setSepia(e.target.checked)} className="accent-primary" /></label>
                <label className="flex items-center justify-between text-xs"><span className="text-ink">Sharpen Details</span><input type="checkbox" checked={sharpen} onChange={(e) => setSharpen(e.target.checked)} className="accent-primary" /></label>
                <label className="flex items-center justify-between text-xs">
                  <span className="text-ink">Color Tint</span>
                  <div className="flex items-center gap-1.5">
                    <input type="color" value={tintHex || '#6366f1'} onChange={(e) => setTintHex(e.target.value)} className="w-6 h-6 rounded border-0 bg-transparent" />
                    {tintHex && <button type="button" onClick={() => setTintHex('')} className="text-[10px] text-subtle hover:text-ink">Clear</button>}
                  </div>
                </label>
              </div>
              <button
                type="button"
                onClick={() => { setBrightness(1); setContrast(1); setSaturation(1); setGrayscale(false); setSepia(false); setSharpen(false); setTintHex(''); }}
                className="ob-btn-ghost w-full py-1.5 text-xs"
              >
                Reset Filters
              </button>
            </div>
          )}

          {tab === 'watermark' && (
            <div className="space-y-3">
              <label className="space-y-1 block">
                <span className="text-xs text-muted">Watermark Text</span>
                <input value={wmText} onChange={(e) => setWmText(e.target.value)} className="ob-input h-8 w-full px-2.5 text-xs" />
              </label>
              <label className="space-y-1 block text-xs">
                <div className="flex justify-between"><span className="text-muted">Opacity</span><span className="font-mono text-ink">{Math.round(wmOpacity * 100)}%</span></div>
                <input type="range" min={0.1} max={1} step={0.05} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} className="w-full" />
              </label>
              <label className="flex items-center justify-between text-xs">
                <span className="text-muted">Text Color</span>
                <input type="color" value={wmColor} onChange={(e) => setWmColor(e.target.value)} className="w-7 h-7 rounded bg-transparent border-0" />
              </label>
              <select value={wmPos} onChange={(e) => setWmPos(e.target.value as typeof wmPos)} className="ob-input h-8 w-full px-2 text-xs">
                <option value="bottom-right">Bottom Right</option>
                <option value="bottom-left">Bottom Left</option>
                <option value="top-right">Top Right</option>
                <option value="top-left">Top Left</option>
                <option value="center">Center</option>
              </select>
            </div>
          )}

          {tab === 'collage' && (
            <div className="space-y-3">
              <button type="button" onClick={handleAddCollage} className="ob-btn-primary w-full py-1.5 text-xs flex items-center justify-center gap-1.5">
                <Plus className="w-3.5 h-3.5" /> Add Images ({collagePaths.length})
              </button>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {collagePaths.map((p, i) => (
                  <div key={p} className="flex items-center justify-between px-2 py-1 rounded bg-canvas border border-border text-[11px]">
                    <span className="truncate">{p.split(/[\\/]/).pop()}</span>
                    <button type="button" onClick={() => setCollagePaths((prev) => prev.filter((_, idx) => idx !== i))} className="text-subtle hover:text-danger"><Trash2 className="w-3 h-3" /></button>
                  </div>
                ))}
              </div>
              <label className="block text-xs space-y-1"><div className="flex justify-between"><span className="text-muted">Columns</span><span className="font-mono text-ink">{collageCols}</span></div><input type="range" min={1} max={5} value={collageCols} onChange={(e) => setCollageCols(Number(e.target.value))} className="w-full" /></label>
              <label className="block text-xs space-y-1"><div className="flex justify-between"><span className="text-muted">Gap</span><span className="font-mono text-ink">{collageGap}px</span></div><input type="range" min={0} max={48} value={collageGap} onChange={(e) => setCollageGap(Number(e.target.value))} className="w-full" /></label>
              <label className="flex items-center justify-between text-xs"><span className="text-muted">Background</span><input type="color" value={collageBg} onChange={(e) => setCollageBg(e.target.value)} className="w-7 h-7 bg-transparent border-0" /></label>
            </div>
          )}

          {tab === 'blur' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 p-0.5 rounded-lg bg-canvas border border-border">
                {(['pixelate', 'blur'] as const).map((m) => (
                  <button key={m} type="button" onClick={() => setBlurMode(m)} className={`py-1.5 rounded text-xs font-medium capitalize ${blurMode === m ? 'bg-primary text-white' : 'text-muted'}`}>{m}</button>
                ))}
              </div>
              <label className="block text-xs space-y-1"><div className="flex justify-between"><span className="text-muted">Intensity</span><span className="font-mono text-ink">{blurIntensity}</span></div><input type="range" min={4} max={48} value={blurIntensity} onChange={(e) => setBlurIntensity(Number(e.target.value))} className="w-full" /></label>
              {(['leftPct', 'topPct', 'widthPct', 'heightPct'] as const).map((k) => (
                <label key={k} className="block text-xs space-y-1">
                  <div className="flex justify-between"><span className="text-muted">{k.replace('Pct', '')} %</span><span className="font-mono text-ink">{blurBox[k]}%</span></div>
                  <input type="range" min={0} max={100} value={blurBox[k]} onChange={(e) => setBlurBox((prev) => ({ ...prev, [k]: Number(e.target.value) }))} className="w-full" />
                </label>
              ))}
            </div>
          )}

          {tab === 'favicon' && (
            <div className="space-y-3">
              <div className="text-xs text-muted">Included PNG Sizes</div>
              <div className="grid grid-cols-4 gap-1.5">
                {FAVICON_ALL_SIZES.map((s) => {
                  const checked = faviconSizes.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setFaviconSizes((prev) => (checked ? prev.filter((x) => x !== s) : [...prev, s].sort((a, b) => a - b)))}
                      className={`py-1.5 rounded-lg text-[11px] font-mono border ${checked ? 'bg-accent-soft border-accent text-accent' : 'bg-canvas border-border text-subtle'}`}
                    >
                      {s}px
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span className="text-ink">Bundle multi-size favicon.ico</span>
                <input type="checkbox" checked={includeIco} onChange={(e) => setIncludeIco(e.target.checked)} className="accent-accent" />
              </label>
            </div>
          )}

          {tab === 'exif' && (
            <div className="space-y-2 text-xs">
              {probe ? (
                <div className="rounded-lg bg-canvas border border-border divide-y divide-border">
                  {[
                    ['Format', probe.format.toUpperCase()],
                    ['Color Space', probe.space || 'sRGB'],
                    ['EXIF Bytes', `${probe.exifBytes ?? 0} B`],
                    ['ICC Profile', `${probe.iccBytes ?? 0} B`],
                    ['IPTC / XMP', `${(probe.iptcBytes ?? 0) + (probe.xmpBytes ?? 0)} B`],
                    ['Alpha Channel', probe.hasAlpha ? 'Yes' : 'No'],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between px-3 py-1.5">
                      <span className="text-subtle">{k}</span>
                      <span className="font-mono text-ink">{v}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-subtle text-center py-4">Open an image to inspect embedded metadata.</div>
              )}
            </div>
          )}

          {status && (
            <div className={`rounded-lg px-3 py-2 text-xs border ${status.type === 'ok' ? 'bg-accent-soft border-accent/30 text-accent' : 'bg-danger/10 border-danger/30 text-danger'}`}>
              {status.text}
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="ob-btn-accent w-full py-2.5 text-sm disabled:opacity-50"
          >
            {tab === 'favicon'
              ? 'Generate Icon Pack'
              : tab === 'collage'
                ? 'Generate Collage'
                : tab === 'exif'
                  ? 'Strip All EXIF & GPS'
                  : 'Save Image'}
          </button>
          <div className="text-[11px] text-center text-subtle">
            100% Local Processing · Zero Uploads
          </div>
        </aside>
      </div>
    </div>
  );
};

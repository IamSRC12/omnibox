import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  Archive,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Droplets,
  Eraser,
  FileCheck,
  FileImage,
  FilePlus2,
  FileText,
  FolderOpen,
  GripVertical,
  Hash,
  Layers,
  Loader2,
  Lock,
  Minimize2,
  PenTool,
  Plus,
  RotateCw,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Type,
  Unlock,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { OpResult, PdfOpRequest } from '../../shared/ipc-schema';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import { formatBytes, getApi, hasElectronApi, toLocalMediaUrl } from '../lib/api';

GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

type ToolId =
  | 'merge'
  | 'split'
  | 'compress'
  | 'sign'
  | 'redact'
  | 'protect'
  | 'unlock'
  | 'sanitize'
  | 'watermark'
  | 'page-numbers'
  | 'pages'
  | 'overlay'
  | 'images'
  | 'pdf-a'
  | 'metadata'
  | 'text';

interface PdfPageInfo {
  index: number;
  width: number;
  height: number;
  widthIn: number;
  heightIn: number;
  rotation: number;
}

interface PdfInspectInfo {
  filePath: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  encrypted: boolean;
  pages: PdfPageInfo[];
  metadata: {
    title: string;
    author: string;
    subject: string;
    keywords: string[];
    creator: string;
    producer: string;
    creationDate: string | null;
    modificationDate: string | null;
  };
  qpdfAvailable: boolean;
  qpdfPath: string | null;
}

interface RedactionBox {
  id: string;
  page: number; // 1-indexed
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  color: string;
  label: string;
}

const PRIMARY_TOOLS: Array<{ id: ToolId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'merge', label: 'Merge', icon: FilePlus2 },
  { id: 'split', label: 'Split', icon: Scissors },
  { id: 'compress', label: 'Compress', icon: Minimize2 },
  { id: 'sign', label: 'Sign', icon: PenTool },
  { id: 'redact', label: 'Redact', icon: Square },
  { id: 'protect', label: 'Protect', icon: Lock },
  { id: 'unlock', label: 'Unlock', icon: Unlock },
  { id: 'sanitize', label: 'Sanitize', icon: ShieldCheck },
  { id: 'watermark', label: 'Watermark', icon: Droplets },
];

const SECONDARY_TOOLS: Array<{ id: ToolId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'page-numbers', label: 'Page #', icon: Hash },
  { id: 'pages', label: 'Rotate / Order', icon: ArrowUpDown },
  { id: 'overlay', label: 'Overlay', icon: Layers },
  { id: 'images', label: 'Images ↔ PDF', icon: FileImage },
  { id: 'pdf-a', label: 'PDF/A', icon: Archive },
  { id: 'metadata', label: 'Metadata', icon: FileCheck },
  { id: 'text', label: 'Extract Text', icon: Type },
];

function mapSubToolToTool(sub?: string): ToolId | null {
  if (!sub) return null;
  const s = sub.toLowerCase();
  if (s.includes('merge')) return 'merge';
  if (s.includes('split')) return 'split';
  if (s.includes('compress')) return 'compress';
  if (s.includes('sign')) return 'sign';
  if (s.includes('redact')) return 'redact';
  if (s.includes('protect')) return 'protect';
  if (s.includes('unlock')) return 'unlock';
  if (s.includes('sanitize')) return 'sanitize';
  if (s.includes('watermark')) return 'watermark';
  if (s.includes('number')) return 'page-numbers';
  if (s.includes('rotate') || s.includes('reorder') || s.includes('delete') || s.includes('extract-pdf-pages')) return 'pages';
  if (s.includes('overlay')) return 'overlay';
  if (s.includes('image')) return 'images';
  if (s.includes('pdf-a') || s.includes('archival')) return 'pdf-a';
  if (s.includes('meta') || s.includes('flatten')) return 'metadata';
  if (s.includes('text')) return 'text';
  return null;
}

export const PdfView: React.FC<ViewProps> = ({ subTool, initialInput, engines, onNavigate }) => {
  const [activeTool, setActiveTool] = useState<ToolId>(() => mapSubToolToTool(subTool) ?? 'compress');
  const [files, setFiles] = useState<string[]>([]);
  const [imageFiles, setImageFiles] = useState<string[]>([]);
  const [overlayPath, setOverlayPath] = useState<string>('');
  const [overlayOpacity, setOverlayOpacity] = useState<number>(0.85);
  const [info, setInfo] = useState<PdfInspectInfo | null>(null);
  const [pageOrder, setPageOrder] = useState<number[]>([]);
  const [pageRotations, setPageRotations] = useState<Record<number, number>>({});
  const [selectedPage, setSelectedPage] = useState<number>(1); // 1-indexed position in original
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number>(100);
  const [viewerMode, setViewerMode] = useState<'canvas' | 'native'>('canvas');
  const [thumbUrls, setThumbUrls] = useState<Record<number, string>>({});
  const [pdfReady, setPdfReady] = useState<boolean>(false);
  const [pdfRenderError, setPdfRenderError] = useState<string>('');
  const [canvasDims, setCanvasDims] = useState<{ w: number; h: number }>({ w: 520, h: 673 });
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const pageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [result, setResult] = useState<OpResult | null>(null);
  const [extractedText, setExtractedText] = useState<string>('');

  // Compression & quick toggles (matching mockup right inspector)
  const [compressionLevel, setCompressionLevel] = useState<'low' | 'medium' | 'high'>('medium');
  const [protectEnabled, setProtectEnabled] = useState<boolean>(false);
  const [password, setPassword] = useState<string>('');
  const [ownerPassword, setOwnerPassword] = useState<string>('');
  const [pdfaEnabled, setPdfaEnabled] = useState<boolean>(false);
  const [sanitizeEnabled, setSanitizeEnabled] = useState<boolean>(true);
  const [watermarkEnabled, setWatermarkEnabled] = useState<boolean>(false);
  const [watermarkMode, setWatermarkMode] = useState<'text' | 'image'>('text');
  const [watermarkText, setWatermarkText] = useState<string>('CONFIDENTIAL');
  const [watermarkImagePath, setWatermarkImagePath] = useState<string>('');
  const [watermarkOpacity, setWatermarkOpacity] = useState<number>(25);
  const [watermarkAngle, setWatermarkAngle] = useState<number>(35);
  const [watermarkPosition, setWatermarkPosition] = useState<'diagonal' | 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'tile'>('diagonal');
  const [watermarkSize, setWatermarkSize] = useState<number>(48);

  // Split / pages options
  const [splitMode, setSplitMode] = useState<'each' | 'ranges'>('ranges');
  const [pageRanges, setPageRanges] = useState<string>('1-2');

  // Page numbers
  const [pageNumberPosition, setPageNumberPosition] = useState<'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-left' | 'top-center' | 'top-right'>('bottom-center');
  const [pageNumberFormat, setPageNumberFormat] = useState<string>('Page {n} of {total}');
  const [pageNumberMargin, setPageNumberMargin] = useState<number>(24);
  const [pageNumberStart, setPageNumberStart] = useState<number>(1);
  const [pageNumberSize, setPageNumberSize] = useState<number>(10);

  // Images <-> PDF
  const [imagesDirection, setImagesDirection] = useState<'to-pdf' | 'from-pdf'>('to-pdf');
  const [imgPageSize, setImgPageSize] = useState<'fit' | 'a4' | 'letter'>('a4');
  const [imgFormat, setImgFormat] = useState<'png' | 'jpeg'>('png');
  const [imgDpi, setImgDpi] = useState<number>(150);

  // Metadata / PDF/A
  const [metaTitle, setMetaTitle] = useState<string>('');
  const [metaAuthor, setMetaAuthor] = useState<string>('');
  const [metaSubject, setMetaSubject] = useState<string>('');
  const [metaKeywords, setMetaKeywords] = useState<string>('');
  const [metaCreator, setMetaCreator] = useState<string>('OmniBox PDF Studio');

  // Sign studio
  const [sigMode, setSigMode] = useState<'draw' | 'type'>('draw');
  const [sigTyped, setSigTyped] = useState<string>('Alex Rivera');
  const [sigSigner, setSigSigner] = useState<string>('Alex Rivera');
  const [sigReason, setSigReason] = useState<string>('Approved Offline');
  const [sigTimestamp, setSigTimestamp] = useState<boolean>(true);
  const [sigPosition, setSigPosition] = useState<'bottom-right' | 'bottom-left' | 'bottom-center' | 'top-right'>('bottom-right');
  const [sigColor, setSigColor] = useState<string>('#0f172a');
  const [sigStrokeWidth, setSigStrokeWidth] = useState<number>(2.5);
  const [sigDataUrl, setSigDataUrl] = useState<string>('');
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingSig = useRef<boolean>(false);

  // Redact drawing
  const [redactions, setRedactions] = useState<RedactionBox[]>([]);
  const [redactLabel, setRedactLabel] = useState<string>('REDACTED');
  const [redactColor, setRedactColor] = useState<string>('#000000');
  const [stripMetaOnRedact, setStripMetaOnRedact] = useState<boolean>(true);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [draftRect, setDraftRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const dragStartRef = useRef<{ xPct: number; yPct: number } | null>(null);

  const qpdfInstalled = useMemo(() => {
    if (info) return info.qpdfAvailable;
    return Boolean(engines?.engines.find((e) => e.id === 'qpdf')?.installed);
  }, [info, engines]);

  useEffect(() => {
    const mapped = mapSubToolToTool(subTool);
    if (mapped) setActiveTool(mapped);
  }, [subTool]);

  const inspectPdf = useCallback(async (filePath: string) => {
    if (!hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await getApi().pdf.run({
        operation: 'inspect',
        inputPaths: [filePath],
      } as unknown as PdfOpRequest);
      if (res.ok && res.meta) {
        const data = res.meta as unknown as PdfInspectInfo;
        setInfo(data);
        setPageOrder(data.pages.map((p) => p.index));
        setPageRotations({});
        setSelectedPage(1);
        setRedactions([]);
        setMetaTitle(data.metadata.title);
        setMetaAuthor(data.metadata.author);
        setMetaSubject(data.metadata.subject);
        setMetaKeywords(data.metadata.keywords.join(', '));
        setMetaCreator(data.metadata.creator || 'OmniBox PDF Studio');
      } else {
        setResult(res);
      }
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : String(err) } as OpResult);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (initialInput && /\.pdf$/i.test(initialInput)) {
      setFiles([initialInput]);
      void inspectPdf(initialInput);
    }
  }, [initialInput, inspectPdf]);

  // Load PDF into PDF.js for real page thumbnails + WYSIWYG edit canvas
  const activeFile = files[0] ?? '';
  useEffect(() => {
    let cancelled = false;
    setThumbUrls({});
    setPdfReady(false);
    setPdfRenderError('');

    if (pdfDocRef.current) {
      void (pdfDocRef.current as unknown as { destroy?: () => Promise<void> }).destroy?.()?.catch(() => {});
      pdfDocRef.current = null;
    }
    if (!activeFile) return;

    const loadingTask = getDocument({ url: toLocalMediaUrl(activeFile) });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          void (doc as unknown as { destroy?: () => Promise<void> }).destroy?.()?.catch(() => {});
          return;
        }
        pdfDocRef.current = doc;
        setPdfReady(true);

        const total = doc.numPages;
        const maxThumbs = Math.min(total, 120);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        for (let p = 1; p <= maxThumbs; p++) {
          if (cancelled) break;
          try {
            const page = await doc.getPage(p);
            if (cancelled) break;
            const vp1 = page.getViewport({ scale: 1 });
            const scale = 160 / Math.max(1, vp1.width);
            const vp = page.getViewport({ scale });
            canvas.width = Math.max(1, Math.round(vp.width));
            canvas.height = Math.max(1, Math.round(vp.height));
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
            const url = canvas.toDataURL('image/jpeg', 0.78);
            page.cleanup();
            if (!cancelled) {
              setThumbUrls((prev) => ({ ...prev, [p]: url }));
            }
          } catch {
            // skip unreadable thumbnail page
          }
          if (p >= 12 && p % 4 === 0) {
            await new Promise((r) => setTimeout(r, 18));
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPdfRenderError(err instanceof Error ? err.message : 'PDF preview unavailable');
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
      if (pdfDocRef.current) {
        void (pdfDocRef.current as unknown as { destroy?: () => Promise<void> }).destroy?.()?.catch(() => {});
        pdfDocRef.current = null;
      }
    };
  }, [activeFile]);

  // Render active page to crisp HiDPI WYSIWYG canvas (honors local rotation + zoom)
  const activeRotVal = pageRotations[selectedPage] ?? 0;
  useEffect(() => {
    if (!pdfReady || viewerMode !== 'canvas' || !pdfDocRef.current || !pageCanvasRef.current) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const run = async () => {
      const doc = pdfDocRef.current;
      const canvas = pageCanvasRef.current;
      if (!doc || !canvas || selectedPage < 1 || selectedPage > doc.numPages) return;
      try {
        const page = await doc.getPage(selectedPage);
        if (cancelled) return;
        const rot = (page.rotate + activeRotVal) % 360;
        const vp1 = page.getViewport({ scale: 1, rotation: rot });
        const targetCssW = Math.round(Math.max(260, Math.min(980, 560 * (zoom / 100))));
        const cssScale = targetCssW / Math.max(1, vp1.width);
        const targetCssH = Math.round(vp1.height * cssScale);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale: cssScale * dpr, rotation: rot });

        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        setCanvasDims({ w: targetCssW, h: targetCssH });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
        await renderTask.promise;
      } catch {
        // ignore cancelled render tasks
      }
    };

    void run();
    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfReady, viewerMode, selectedPage, activeRotVal, zoom, activeTool]);

  // Size estimation heuristic for live compression gauge
  const estimatedBytes = useMemo(() => {
    if (!info) return 0;
    const ratio = compressionLevel === 'high' ? 0.35 : compressionLevel === 'medium' ? 0.58 : 0.82;
    return Math.round(info.fileSize * ratio);
  }, [info, compressionLevel]);

  const estimatedSavedPct = useMemo(() => {
    if (!info || info.fileSize <= 0) return 0;
    return Math.round(((info.fileSize - estimatedBytes) / info.fileSize) * 100);
  }, [info, estimatedBytes]);

  const openPdfDialog = async (multi = false) => {
    if (!hasElectronApi()) return;
    const api = getApi();
    if (multi) {
      const picked = await api.dialog.openFiles({
        title: 'Select PDF files',
        filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      });
      if (picked.length > 0) {
        const next = activeTool === 'merge' ? [...files, ...picked] : picked;
        setFiles(next);
        await inspectPdf(next[0]);
      }
    } else {
      const picked = await api.dialog.openFile({
        title: 'Open PDF document',
        filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
      });
      if (picked) {
        setFiles([picked]);
        await inspectPdf(picked);
      }
    }
  };

  const openImagesDialog = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFiles({
      title: 'Select Images for PDF',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'bmp', 'gif'] }],
    });
    if (picked.length > 0) setImageFiles((prev) => [...prev, ...picked]);
  };

  // Signature canvas drawing handlers
  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handleSigPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    isDrawingSig.current = true;
    canvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.strokeStyle = sigColor;
    ctx.lineWidth = sigStrokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };

  const handleSigPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingSig.current || !sigCanvasRef.current) return;
    const ctx = sigCanvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const handleSigPointerUp = () => {
    if (!isDrawingSig.current || !sigCanvasRef.current) return;
    isDrawingSig.current = false;
    setSigDataUrl(sigCanvasRef.current.toDataURL('image/png'));
  };

  const clearSigCanvas = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setSigDataUrl('');
  };

  // Interactive Redaction Box drawing on page preview
  const handlePreviewPointerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeTool !== 'redact' || !previewRef.current) return;
    const rect = previewRef.current.getBoundingClientRect();
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    dragStartRef.current = { xPct, yPct };
    setDraftRect({ x: xPct, y: yPct, w: 0, h: 0 });
  };

  const handlePreviewPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || !previewRef.current) return;
    const rect = previewRef.current.getBoundingClientRect();
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    const start = dragStartRef.current;
    setDraftRect({
      x: Math.min(start.xPct, xPct),
      y: Math.min(start.yPct, yPct),
      w: Math.abs(xPct - start.xPct),
      h: Math.abs(yPct - start.yPct),
    });
  };

  const handlePreviewPointerUp = () => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    if (draftRect && draftRect.w >= 2 && draftRect.h >= 1.2) {
      setRedactions((prev) => [
        ...prev,
        {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          page: selectedPage,
          xPct: Math.round(draftRect.x * 10) / 10,
          yPct: Math.round(draftRect.y * 10) / 10,
          wPct: Math.round(draftRect.w * 10) / 10,
          hPct: Math.round(draftRect.h * 10) / 10,
          color: redactColor,
          label: redactLabel,
        },
      ]);
    }
    setDraftRect(null);
  };

  // Drag-and-drop reorder thumbnails
  const handleDropPage = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      return;
    }
    setPageOrder((prev) => {
      const next = [...prev];
      const [moved] = next.splice(dragIdx, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
    setDragIdx(null);
  };

  const rotatePageLocal = (pageNum: number) => {
    setPageRotations((prev) => ({
      ...prev,
      [pageNum]: ((prev[pageNum] ?? 0) + 90) % 360,
    }));
  };

  const deletePageLocal = (pageNum: number) => {
    setPageOrder((prev) => (prev.length <= 1 ? prev : prev.filter((p) => p !== pageNum)));
  };

  // Execute active PDF tool
  const executeTool = async (overrideOp?: string) => {
    if (!hasElectronApi()) return;
    setBusy(true);
    setResult(null);
    try {
      const api = getApi();
      const opKey = overrideOp ?? activeTool;
      let payload: Record<string, unknown> = { inputPaths: files };

      switch (opKey) {
        case 'merge':
          if (files.length < 2) {
            setResult({ ok: false, error: 'Add at least 2 PDF files to merge.' });
            return;
          }
          payload = { operation: 'merge', inputPaths: files };
          break;
        case 'split':
          payload = {
            operation: 'split',
            inputPaths: files.slice(0, 1),
            splitMode,
            pages: splitMode === 'each' ? 'each' : pageRanges,
          };
          break;
        case 'compress':
          payload = {
            operation: 'compress',
            inputPaths: files.slice(0, 1),
            compressionLevel,
          };
          break;
        case 'sign':
          payload = {
            operation: 'sign',
            inputPaths: files.slice(0, 1),
            signatureMode: sigMode,
            signatureDataUrl: sigMode === 'draw' ? sigDataUrl : undefined,
            signatureText: sigTyped,
            signatureSigner: sigSigner,
            signatureReason: sigReason,
            signatureIncludeTimestamp: sigTimestamp,
            signaturePage: selectedPage,
            signaturePosition: sigPosition,
          };
          break;
        case 'redact':
          payload = {
            operation: 'redact',
            inputPaths: files.slice(0, 1),
            redactions,
            stripMetadataOnRedact: stripMetaOnRedact,
          };
          break;
        case 'protect':
          payload = {
            operation: 'protect',
            inputPaths: files.slice(0, 1),
            password,
            ownerPassword: ownerPassword || password,
          };
          break;
        case 'unlock':
          payload = {
            operation: 'unlock',
            inputPaths: files.slice(0, 1),
            password,
          };
          break;
        case 'sanitize':
          payload = { operation: 'sanitize', inputPaths: files.slice(0, 1) };
          break;
        case 'watermark':
          payload = {
            operation: 'watermark',
            inputPaths: files.slice(0, 1),
            watermarkText,
            watermarkImagePath: watermarkMode === 'image' ? watermarkImagePath : undefined,
            watermarkOpacity: watermarkOpacity / 100,
            watermarkAngle,
            watermarkPosition,
            watermarkSize,
          };
          break;
        case 'page-numbers':
          payload = {
            operation: 'page-numbers',
            inputPaths: files.slice(0, 1),
            pageNumberPosition,
            pageNumberFormat,
            pageNumberMargin,
            pageNumberStart,
            pageNumberSize,
          };
          break;
        case 'pages': {
          // Apply reorder (or rotation if only rotating current page)
          const hasRotate = Object.values(pageRotations).some((r) => r > 0);
          if (hasRotate) {
            const firstRotEntry = Object.entries(pageRotations).find(([, r]) => r > 0);
            if (firstRotEntry) {
              const targetPage = Number(firstRotEntry[0]);
              const rot = (firstRotEntry[1] === 180 || firstRotEntry[1] === 270 ? firstRotEntry[1] : 90) as 90 | 180 | 270;
              payload = {
                operation: 'rotate',
                inputPaths: files.slice(0, 1),
                pages: String(targetPage),
                rotation: rot,
              };
              break;
            }
          }
          payload = {
            operation: 'reorder',
            inputPaths: files.slice(0, 1),
            order: pageOrder,
          };
          break;
        }
        case 'rotate-all':
          payload = {
            operation: 'rotate',
            inputPaths: files.slice(0, 1),
            rotation: 90,
          };
          break;
        case 'overlay':
          payload = {
            operation: 'overlay',
            inputPaths: files.slice(0, 1),
            overlayPath,
            overlayOpacity,
          };
          break;
        case 'images':
          if (imagesDirection === 'to-pdf') {
            if (imageFiles.length === 0) {
              setResult({ ok: false, error: 'Add one or more images (PNG, JPG, WebP, etc.).' });
              return;
            }
            payload = {
              operation: 'images-to-pdf',
              inputPaths: imageFiles,
              pageSize: imgPageSize,
              imageFormat: imgFormat,
              pageMargin: imgPageSize === 'fit' ? 0 : 24,
            };
          } else {
            payload = {
              operation: 'pdf-to-images',
              inputPaths: files.slice(0, 1),
              imageFormat: imgFormat,
              dpi: imgDpi,
            };
          }
          break;
        case 'pdf-a':
          payload = {
            operation: 'pdf-a',
            inputPaths: files.slice(0, 1),
            metadata: {
              title: metaTitle,
              author: metaAuthor,
              subject: metaSubject,
              keywords: metaKeywords.split(',').map((s) => s.trim()).filter(Boolean),
            },
            creator: metaCreator,
          };
          break;
        case 'metadata':
          payload = {
            operation: 'metadata-edit',
            inputPaths: files.slice(0, 1),
            metadata: {
              title: metaTitle,
              author: metaAuthor,
              subject: metaSubject,
              keywords: metaKeywords.split(',').map((s) => s.trim()).filter(Boolean),
            },
            creator: metaCreator,
          };
          break;
        case 'flatten':
          payload = { operation: 'flatten', inputPaths: files.slice(0, 1) };
          break;
        case 'text':
          payload = { operation: 'extract-text', inputPaths: files.slice(0, 1) };
          break;
        default:
          return;
      }

      const res = await api.pdf.run(payload as unknown as PdfOpRequest);
      setResult(res);
      if (opKey === 'text' && res.ok && res.meta && typeof res.meta.textPreview === 'string') {
        setExtractedText(res.meta.textPreview);
      }
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const activePageInfo = info?.pages.find((p) => p.index === selectedPage) ?? info?.pages[0];
  const currentPageRedactions = redactions.filter((r) => r.page === selectedPage);
  const pageAspect = activePageInfo ? activePageInfo.width / Math.max(1, activePageInfo.height) : 8.5 / 11;
  const pageDisplayW = Math.round(380 * (zoom / 100));
  const pageDisplayH = Math.round(pageDisplayW / pageAspect);
  const activeRot = pageRotations[selectedPage] ?? 0;

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Top PDF Studio Toolbar */}
      <div className="shrink-0 bg-surface border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-3 flex-wrap justify-between">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-ink leading-tight">PDF Studio &amp; Document Toolkit</h1>
            <p className="text-[11px] text-subtle">Offline document processing, security &amp; composition</p>
          </div>

          {/* Primary Tool Icon Bar (matching 05_PDF_Studio.png) */}
          <div className="flex items-center gap-1 overflow-x-auto py-0.5">
            {PRIMARY_TOOLS.map((t) => {
              const Icon = t.icon;
              const isActive = activeTool === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTool(t.id)}
                  className={`flex flex-col items-center justify-center px-2.5 py-1.5 rounded-lg text-[10.5px] font-medium transition-colors shrink-0 ${
                    isActive
                      ? 'bg-primary-soft text-primary border border-primary/40'
                      : 'text-muted hover:bg-hover hover:text-ink border border-transparent'
                  }`}
                >
                  <Icon className="w-4 h-4 mb-0.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          {/* Zoom + Export controls */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center bg-canvas border border-border rounded-lg p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewerMode('canvas')}
                className={`px-2 py-1 rounded font-medium transition-colors ${viewerMode === 'canvas' ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
                title="WYSIWYG Edit Canvas with exact live overlays"
              >
                Edit Canvas
              </button>
              <button
                type="button"
                onClick={() => setViewerMode('native')}
                className={`px-2 py-1 rounded font-medium transition-colors ${viewerMode === 'native' ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
                title="Chromium Native PDF Viewer"
              >
                Native PDF
              </button>
            </div>
            <div className="flex items-center bg-canvas border border-border rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(50, z - 10))}
                className="p-1.5 text-muted hover:text-ink hover:bg-hover"
                title="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 text-xs font-mono text-ink min-w-[46px] text-center">{zoom}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(180, z + 10))}
                className="p-1.5 text-muted hover:text-ink hover:bg-hover"
                title="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => openPdfDialog(activeTool === 'merge')}
              className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Open
            </button>

            <button
              type="button"
              disabled={busy || (activeTool !== 'images' && files.length === 0)}
              onClick={() => executeTool()}
              className="ob-btn-accent px-3.5 py-1.5 text-xs flex items-center gap-1.5 disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              Export PDF
            </button>
          </div>
        </div>

        {/* Secondary tool pills */}
        <div className="flex items-center gap-1.5 mt-2 pt-2 border-t border-border overflow-x-auto">
          <span className="text-[10px] uppercase tracking-wider text-subtle mr-1 shrink-0">More Tools:</span>
          {SECONDARY_TOOLS.map((t) => {
            const Icon = t.icon;
            const isActive = activeTool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTool(t.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors shrink-0 ${
                  isActive
                    ? 'bg-primary text-white'
                    : 'bg-elevated text-muted hover:text-ink hover:bg-hover border border-border'
                }`}
              >
                <Icon className="w-3 h-3" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main 3-Pane Studio */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Thumbnail Rail */}
        <aside className="w-48 shrink-0 bg-surface border-r border-border flex flex-col overflow-hidden">
          <div className="px-3 py-2 border-b border-border flex items-center justify-between">
            <span className="text-xs font-semibold text-ink">
              {activeTool === 'merge' ? `Files (${files.length})` : `Pages (${pageOrder.length})`}
            </span>
            {activeTool === 'merge' && (
              <button
                type="button"
                onClick={() => openPdfDialog(true)}
                className="text-primary hover:bg-primary-soft p-1 rounded"
                title="Add PDFs"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
            {activeTool === 'merge' ? (
              files.length === 0 ? (
                <div className="text-[11px] text-subtle text-center py-8 px-2">
                  Add 2 or more PDF files to combine into one document.
                </div>
              ) : (
                files.map((f, i) => (
                  <div
                    key={`${f}-${i}`}
                    className="p-2 rounded-lg bg-elevated border border-border text-xs flex items-center gap-2"
                  >
                    <FileText className="w-4 h-4 text-primary shrink-0" />
                    <span className="truncate flex-1 text-ink text-[11px]" title={f}>
                      {f.split(/[\\/]/).pop()}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-subtle hover:text-danger"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )
            ) : pageOrder.length === 0 ? (
              <div className="text-[11px] text-subtle text-center py-10 px-2">
                Open a PDF to inspect pages, drag to reorder, rotate, or delete.
              </div>
            ) : (
              pageOrder.map((pageNum, idx) => {
                const rot = pageRotations[pageNum] ?? 0;
                const isSelected = selectedPage === pageNum;
                const hasRedact = redactions.some((r) => r.page === pageNum);
                return (
                  <div
                    key={`p-${pageNum}`}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDropPage(idx)}
                    onClick={() => setSelectedPage(pageNum)}
                    className={`group relative rounded-xl p-2 cursor-pointer border transition-all ${
                      isSelected
                        ? 'bg-primary-soft border-primary shadow-sm'
                        : 'bg-elevated border-border hover:border-border-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] text-subtle">
                        <GripVertical className="w-3 h-3 opacity-60" />#{idx + 1}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            rotatePageLocal(pageNum);
                          }}
                          className="p-0.5 rounded text-muted hover:text-ink hover:bg-hover"
                          title="Rotate 90°"
                        >
                          <RotateCw className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePageLocal(pageNum);
                          }}
                          className="p-0.5 rounded text-muted hover:text-danger hover:bg-hover"
                          title="Remove page"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Real rendered PDF page thumbnail */}
                    <div
                      className="mx-auto w-[92px] h-[120px] bg-white rounded shadow-sm border border-slate-300/80 overflow-hidden flex items-center justify-center relative"
                    >
                      {thumbUrls[pageNum] ? (
                        <img
                          src={thumbUrls[pageNum]}
                          alt={`Page ${pageNum}`}
                          draggable={false}
                          className="max-w-full max-h-full object-contain transition-transform duration-150"
                          style={{ transform: `rotate(${rot}deg)` }}
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center gap-1 text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span className="text-[9px] font-mono">p.{pageNum}</span>
                        </div>
                      )}
                      {hasRedact && (
                        <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-white text-[8px] font-bold">
                          REDACT
                        </span>
                      )}
                    </div>

                    <div className="text-center text-[11px] font-medium text-ink mt-1.5">
                      Page {pageNum}
                      {rot > 0 && <span className="text-[10px] text-primary ml-1">({rot}°)</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Center Document Preview Canvas */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden bg-canvas">
          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            {activeTool === 'images' && imagesDirection === 'to-pdf' ? (
              <div className="flex-1 overflow-auto flex items-center justify-center p-6">
                <div className="w-full max-w-xl ob-card p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">Images → PDF Builder</h2>
                    <p className="text-xs text-subtle">Pack PNG, JPEG, WebP, AVIF, TIFF, or BMP images into one PDF.</p>
                  </div>
                  <button type="button" onClick={openImagesDialog} className="ob-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5">
                    <Plus className="w-3.5 h-3.5" /> Add Images
                  </button>
                </div>
                {imageFiles.length === 0 ? (
                  <button
                    type="button"
                    onClick={openImagesDialog}
                    className="w-full py-12 border-2 border-dashed border-border-strong rounded-xl text-center hover:border-primary transition-colors"
                  >
                    <FileImage className="w-8 h-8 mx-auto text-primary mb-2" />
                    <div className="text-sm font-medium text-ink">Click to select images</div>
                    <div className="text-xs text-subtle mt-1">Processed locally via Sharp + pdf-lib</div>
                  </button>
                ) : (
                  <div className="space-y-1.5 max-h-72 overflow-y-auto">
                    {imageFiles.map((img, i) => (
                      <div key={`${img}-${i}`} className="flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg bg-elevated border border-border text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            src={toLocalMediaUrl(img)}
                            alt={img.split(/[\\/]/).pop() || 'Image'}
                            className="w-9 h-9 rounded object-cover border border-border bg-canvas shrink-0"
                          />
                          <span className="truncate text-ink">{i + 1}. {img.split(/[\\/]/).pop()}</span>
                        </div>
                        <button type="button" onClick={() => setImageFiles((p) => p.filter((_, idx) => idx !== i))} className="text-subtle hover:text-danger">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              </div>
            ) : !info ? (
              <div className="flex-1 overflow-auto flex items-center justify-center p-6">
              <div className="max-w-md w-full ob-card p-8 text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-primary-soft text-primary flex items-center justify-center mx-auto">
                  <FileText className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-ink">Open a PDF Document</h2>
                  <p className="text-xs text-muted mt-1">
                    100% offline deterministic PDF studio powered by pdf-lib, Sharp, and optional qpdf. Zero uploads.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openPdfDialog(activeTool === 'merge')}
                    className="ob-btn-primary px-4 py-2 text-xs font-medium flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-4 h-4" />
                    Choose PDF File(s)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTool('images');
                      setImagesDirection('to-pdf');
                    }}
                    className="ob-btn-ghost px-3 py-2 text-xs flex items-center gap-1.5"
                  >
                    <FileImage className="w-3.5 h-3.5" />
                    Images → PDF
                  </button>
                </div>
              </div>
              </div>
            ) : (
              <div className="flex-1 min-h-0 flex flex-col w-full h-full">
                {activeTool === 'redact' && (
                  <div className="shrink-0 px-3 py-1.5 bg-warning/15 border-b border-warning/40 text-warning text-[11px] font-medium flex items-center justify-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Click and drag directly on the page below to draw permanent opaque redaction boxes.
                  </div>
                )}

                {/* Full-size Live Document Viewer Canvas */}
                {extractedText && activeTool === 'text' ? (
                  <pre className="m-4 text-xs font-mono text-ink whitespace-pre-wrap overflow-y-auto flex-1 bg-elevated p-4 rounded-xl border border-border">
                    {extractedText}
                  </pre>
                ) : viewerMode === 'native' && files[0] ? (
                  <div className="relative flex-1 min-h-0 w-full bg-canvas overflow-hidden">
                    <iframe
                      key={`${files[0]}-p${selectedPage}`}
                      src={`${toLocalMediaUrl(files[0])}#page=${selectedPage}&toolbar=1&navpanes=0&view=FitH`}
                      title={info.fileName}
                      className="w-full h-full border-0 bg-white"
                    />
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 w-full overflow-auto bg-canvas/90 p-6 flex items-start justify-center">
                    <div
                      ref={previewRef}
                      onMouseDown={handlePreviewPointerDown}
                      onMouseMove={handlePreviewPointerMove}
                      onMouseUp={handlePreviewPointerUp}
                      onMouseLeave={handlePreviewPointerUp}
                      className={`relative bg-white shadow-2xl border border-border/80 select-none overflow-hidden shrink-0 ${
                        activeTool === 'redact' ? 'cursor-crosshair' : ''
                      }`}
                      style={{ width: `${canvasDims.w}px`, height: `${canvasDims.h}px` }}
                    >
                      <canvas
                        ref={pageCanvasRef}
                        className="block w-full h-full"
                        style={{ width: `${canvasDims.w}px`, height: `${canvasDims.h}px` }}
                      />

                      {!pdfReady && !pdfRenderError && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/90 text-slate-500 text-xs">
                          <Loader2 className="w-5 h-5 animate-spin text-primary" />
                          Rendering page {selectedPage}...
                        </div>
                      )}

                      {pdfRenderError && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-50 p-6 text-center text-xs text-slate-600">
                          <div>Canvas preview failed: {pdfRenderError}</div>
                          <button
                            type="button"
                            onClick={() => setViewerMode('native')}
                            className="ob-btn-primary px-3 py-1.5 text-xs"
                          >
                            Switch to Native PDF Viewer
                          </button>
                        </div>
                      )}

                      {/* Live Watermark Overlay (Text + Image + Positions + Tile) */}
                      {(watermarkEnabled || activeTool === 'watermark') && (
                        watermarkMode === 'image' && watermarkImagePath ? (
                          <div
                            className={`pointer-events-none absolute inset-0 flex p-8 overflow-hidden ${
                              watermarkPosition === 'top-left'
                                ? 'items-start justify-start'
                                : watermarkPosition === 'top-right'
                                  ? 'items-start justify-end'
                                  : watermarkPosition === 'bottom-left'
                                    ? 'items-end justify-start'
                                    : watermarkPosition === 'bottom-right'
                                      ? 'items-end justify-end'
                                      : 'items-center justify-center'
                            }`}
                            style={{ opacity: watermarkOpacity / 100 }}
                          >
                            <img
                              src={toLocalMediaUrl(watermarkImagePath)}
                              alt="Watermark preview"
                              className="max-w-[45%] max-h-[35%] object-contain"
                              style={{ transform: `rotate(${-watermarkAngle}deg)` }}
                            />
                          </div>
                        ) : watermarkText ? (
                          watermarkPosition === 'tile' ? (
                            <div
                              className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-4 place-items-center overflow-hidden p-4"
                              style={{ opacity: watermarkOpacity / 100 }}
                            >
                              {Array.from({ length: 12 }).map((_, idx) => (
                                <span
                                  key={idx}
                                  className="font-bold tracking-widest text-slate-700 whitespace-nowrap"
                                  style={{
                                    fontSize: `${Math.max(11, Math.round(watermarkSize * 0.35 * (zoom / 100)))}px`,
                                    transform: `rotate(${-watermarkAngle}deg)`,
                                  }}
                                >
                                  {watermarkText}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div
                              className={`pointer-events-none absolute inset-0 flex p-8 overflow-hidden ${
                                watermarkPosition === 'top-left'
                                  ? 'items-start justify-start'
                                  : watermarkPosition === 'top-right'
                                    ? 'items-start justify-end'
                                    : watermarkPosition === 'bottom-left'
                                      ? 'items-end justify-start'
                                      : watermarkPosition === 'bottom-right'
                                        ? 'items-end justify-end'
                                        : 'items-center justify-center'
                              }`}
                              style={{ opacity: watermarkOpacity / 100 }}
                            >
                              <span
                                className="font-bold tracking-widest text-slate-700 whitespace-nowrap"
                                style={{
                                  fontSize: `${Math.max(14, Math.round(watermarkSize * 0.55 * (zoom / 100)))}px`,
                                  transform: `rotate(${-watermarkAngle}deg)`,
                                }}
                              >
                                {watermarkText}
                              </span>
                            </div>
                          )
                        ) : null
                      )}

                      {/* Live Signature Stamp Overlay */}
                      {activeTool === 'sign' && (
                        <div
                          className={`pointer-events-none absolute w-48 rounded border border-indigo-500/80 bg-indigo-50/90 p-2 shadow-sm ${
                            sigPosition === 'top-right'
                              ? 'top-5 right-5'
                              : sigPosition === 'bottom-left'
                                ? 'bottom-5 left-5'
                                : sigPosition === 'bottom-center'
                                  ? 'bottom-5 left-1/2 -translate-x-1/2'
                                  : 'bottom-5 right-5'
                          }`}
                        >
                          {sigMode === 'draw' && sigDataUrl ? (
                            <img src={sigDataUrl} alt="Signature preview" className="h-9 object-contain" />
                          ) : (
                            <div className="text-base italic font-serif font-bold text-indigo-950 truncate">
                              {sigTyped || sigSigner || 'Signed'}
                            </div>
                          )}
                          {sigTimestamp && (
                            <div className="border-t border-indigo-200 mt-1 pt-1 text-[8px] text-slate-600">
                              <div className="font-semibold text-slate-800">{sigSigner || 'Local Signer'}</div>
                              <div>{sigReason} · UTC timestamp</div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Live Page Number Preview */}
                      {activeTool === 'page-numbers' && (
                        <div
                          className={`pointer-events-none absolute left-5 right-5 text-slate-700 flex ${
                            pageNumberPosition.startsWith('top') ? 'top-3' : 'bottom-3'
                          } ${
                            pageNumberPosition.includes('left')
                              ? 'justify-start'
                              : pageNumberPosition.includes('right')
                                ? 'justify-end'
                                : 'justify-center'
                          }`}
                          style={{ fontSize: `${Math.max(9, Math.round(pageNumberSize * (zoom / 100)))}px` }}
                        >
                          {pageNumberFormat
                            .replace(/\{n\}/g, String(pageNumberStart + selectedPage - 1))
                            .replace(/\{total\}/g, String(pageNumberStart + info.pageCount - 1))}
                        </div>
                      )}

                      {/* Drawn Redaction Boxes */}
                      {currentPageRedactions.map((box) => (
                        <div
                          key={box.id}
                          className="absolute flex items-center justify-center text-white text-[9px] font-bold tracking-wider"
                          style={{
                            left: `${box.xPct}%`,
                            top: `${box.yPct}%`,
                            width: `${box.wPct}%`,
                            height: `${box.hPct}%`,
                            backgroundColor: box.color,
                          }}
                        >
                          {box.label}
                        </div>
                      ))}

                      {/* Active Drag Redaction Preview */}
                      {draftRect && (
                        <div
                          className="absolute border-2 border-rose-500 bg-black/75 pointer-events-none"
                          style={{
                            left: `${draftRect.x}%`,
                            top: `${draftRect.y}%`,
                            width: `${draftRect.w}%`,
                            height: `${draftRect.h}%`,
                          }}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Center bottom status strip */}
          <div className="shrink-0 h-8 px-4 bg-surface border-t border-border flex items-center justify-between text-[11px] text-muted">
            <div className="flex items-center gap-3">
              <span>
                {info ? `Page ${selectedPage} of ${info.pageCount}` : 'No document loaded'}
              </span>
              <span>·</span>
              <span>{zoom}%</span>
              {activePageInfo && (
                <>
                  <span>·</span>
                  <span className="font-mono">{activePageInfo.width}×{activePageInfo.height} pt</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                  qpdfInstalled ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'
                }`}
              >
                {qpdfInstalled ? 'qpdf Ready' : 'qpdf Optional (Not Installed)'}
              </span>
              <span className="text-subtle">100% Offline</span>
            </div>
          </div>
        </main>

        {/* Right Properties Inspector Panel */}
        <aside className="w-80 shrink-0 bg-surface border-l border-border flex flex-col overflow-hidden">
          <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">Properties Inspector</h2>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-elevated border border-border text-muted uppercase">
              {activeTool}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Size Reduction Estimate Card (matching 05_PDF_Studio.png) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted font-medium">Size Reduction Estimate</span>
                {info && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-success/15 text-success">
                    -{estimatedSavedPct}% Saved
                  </span>
                )}
              </div>
              <div className="text-sm font-semibold text-ink font-mono">
                {info ? `${formatBytes(info.fileSize)} → ${formatBytes(estimatedBytes)}` : '— → —'}
              </div>
              <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: info ? `${100 - estimatedSavedPct}%` : '0%' }}
                />
              </div>
            </div>

            {/* Compression Level Slider */}
            <div className="space-y-1.5 pb-3 border-b border-border">
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink font-medium">Compression Level</span>
                <span className="text-muted">
                  {compressionLevel === 'high' ? 'High / Max' : compressionLevel === 'medium' ? 'Optimal' : 'Low'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={1}
                value={compressionLevel === 'low' ? 0 : compressionLevel === 'medium' ? 1 : 2}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setCompressionLevel(v === 0 ? 'low' : v === 1 ? 'medium' : 'high');
                }}
                className="w-full"
              />
              <div className="flex justify-between text-[10px] text-subtle">
                <span>Low</span>
                <span>Medium</span>
                <span>High / Max</span>
              </div>
            </div>

            {/* Contextual Tool Options */}
            {activeTool === 'split' && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink">Split Options</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSplitMode('ranges')}
                    className={`py-1.5 rounded-lg text-xs border ${splitMode === 'ranges' ? 'bg-primary text-white border-primary' : 'bg-elevated text-muted border-border'}`}
                  >
                    Custom Ranges
                  </button>
                  <button
                    type="button"
                    onClick={() => setSplitMode('each')}
                    className={`py-1.5 rounded-lg text-xs border ${splitMode === 'each' ? 'bg-primary text-white border-primary' : 'bg-elevated text-muted border-border'}`}
                  >
                    Every Page
                  </button>
                </div>
                {splitMode === 'ranges' && (
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted">Ranges (use ; for separate PDFs)</label>
                    <input
                      type="text"
                      value={pageRanges}
                      onChange={(e) => setPageRanges(e.target.value)}
                      placeholder="1-2;3-4;5"
                      className="ob-input w-full px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                )}
              </div>
            )}

            {activeTool === 'sign' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1 bg-canvas p-1 rounded-lg border border-border">
                  <button
                    type="button"
                    onClick={() => setSigMode('draw')}
                    className={`py-1 rounded-md text-xs font-medium ${sigMode === 'draw' ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
                  >
                    Draw Pad
                  </button>
                  <button
                    type="button"
                    onClick={() => setSigMode('type')}
                    className={`py-1 rounded-md text-xs font-medium ${sigMode === 'type' ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
                  >
                    Typed
                  </button>
                </div>

                {sigMode === 'draw' ? (
                  <div className="space-y-1.5">
                    <div className="relative rounded-lg overflow-hidden border border-border bg-white">
                      <canvas
                        ref={sigCanvasRef}
                        width={280}
                        height={110}
                        onPointerDown={handleSigPointerDown}
                        onPointerMove={handleSigPointerMove}
                        onPointerUp={handleSigPointerUp}
                        onPointerLeave={handleSigPointerUp}
                        className="w-full h-28 touch-none cursor-crosshair"
                      />
                      <button
                        type="button"
                        onClick={clearSigCanvas}
                        className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-600"
                        title="Clear signature"
                      >
                        <Eraser className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                      <div className="flex items-center gap-1.5">
                        {['#0f172a', '#1d4ed8', '#047857'].map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setSigColor(c)}
                            className={`w-4 h-4 rounded-full border-2 ${sigColor === c ? 'border-primary' : 'border-transparent'}`}
                            style={{ backgroundColor: c }}
                          />
                        ))}
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={6}
                        step={0.5}
                        value={sigStrokeWidth}
                        onChange={(e) => setSigStrokeWidth(Number(e.target.value))}
                        className="w-24"
                      />
                    </div>
                  </div>
                ) : (
                  <input
                    type="text"
                    value={sigTyped}
                    onChange={(e) => setSigTyped(e.target.value)}
                    placeholder="Type your signature..."
                    className="ob-input w-full px-2.5 py-2 text-base italic font-serif"
                  />
                )}

                <input
                  type="text"
                  value={sigSigner}
                  onChange={(e) => setSigSigner(e.target.value)}
                  placeholder="Signer name"
                  className="ob-input w-full px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={sigReason}
                  onChange={(e) => setSigReason(e.target.value)}
                  placeholder="Reason / note"
                  className="ob-input w-full px-2.5 py-1.5 text-xs"
                />
                <select
                  value={sigPosition}
                  onChange={(e) => setSigPosition(e.target.value as typeof sigPosition)}
                  className="ob-input w-full px-2.5 py-1.5 text-xs"
                >
                  <option value="bottom-right">Bottom Right</option>
                  <option value="bottom-left">Bottom Left</option>
                  <option value="bottom-center">Bottom Center</option>
                  <option value="top-right">Top Right</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sigTimestamp}
                    onChange={(e) => setSigTimestamp(e.target.checked)}
                  />
                  Include UTC timestamp &amp; border card
                </label>
              </div>
            )}

            {activeTool === 'redact' && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink">Redaction Boxes ({redactions.length})</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={redactLabel}
                    onChange={(e) => setRedactLabel(e.target.value)}
                    placeholder="Label"
                    className="ob-input px-2 py-1 text-xs"
                  />
                  <input
                    type="color"
                    value={redactColor}
                    onChange={(e) => setRedactColor(e.target.value)}
                    className="h-7 w-full rounded border border-border bg-canvas cursor-pointer"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stripMetaOnRedact}
                    onChange={(e) => setStripMetaOnRedact(e.target.checked)}
                  />
                  Strip document metadata on redact
                </label>
                {redactions.length > 0 && (
                  <div className="space-y-1 max-h-36 overflow-y-auto">
                    {redactions.map((box, i) => (
                      <div key={box.id} className="flex items-center justify-between px-2 py-1 rounded bg-elevated border border-border text-[11px]">
                        <span className="text-ink font-mono">
                          #{i + 1} P{box.page} ({Math.round(box.wPct)}%×{Math.round(box.hPct)}%)
                        </span>
                        <button type="button" onClick={() => setRedactions((p) => p.filter((b) => b.id !== box.id))} className="text-subtle hover:text-danger">
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {(activeTool === 'protect' || activeTool === 'unlock') && (
              <div className="space-y-2.5">
                <div className={`p-2.5 rounded-lg border text-[11px] ${qpdfInstalled ? 'bg-success/10 border-success/30 text-success' : 'bg-warning/10 border-warning/30 text-warning'}`}>
                  {qpdfInstalled
                    ? 'qpdf detected — real AES-256 PDF encryption is ready.'
                    : 'qpdf is not installed. Password protection/unlocking requires qpdf (never faked). Install qpdf and refresh in Settings.'}
                  {!qpdfInstalled && (
                    <button
                      type="button"
                      onClick={() => onNavigate('settings', 'engines')}
                      className="block mt-1 underline font-medium"
                    >
                      Open Engine Settings
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={activeTool === 'protect' ? 'User password to open' : 'Current PDF password'}
                  className="ob-input w-full px-2.5 py-1.5 text-xs"
                />
                {activeTool === 'protect' && (
                  <input
                    type="password"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    placeholder="Owner password (optional)"
                    className="ob-input w-full px-2.5 py-1.5 text-xs"
                  />
                )}
              </div>
            )}

            {activeTool === 'page-numbers' && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink">Page Numbering</div>
                <input
                  type="text"
                  value={pageNumberFormat}
                  onChange={(e) => setPageNumberFormat(e.target.value)}
                  placeholder="Page {n} of {total}"
                  className="ob-input w-full px-2.5 py-1.5 text-xs font-mono"
                />
                <select
                  value={pageNumberPosition}
                  onChange={(e) => setPageNumberPosition(e.target.value as typeof pageNumberPosition)}
                  className="ob-input w-full px-2.5 py-1.5 text-xs"
                >
                  <option value="bottom-center">Bottom Center</option>
                  <option value="bottom-right">Bottom Right</option>
                  <option value="bottom-left">Bottom Left</option>
                  <option value="top-right">Top Right</option>
                  <option value="top-center">Top Center</option>
                  <option value="top-left">Top Left</option>
                </select>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[10px] text-subtle">Start #</label>
                    <input type="number" min={1} value={pageNumberStart} onChange={(e) => setPageNumberStart(Math.max(1, Number(e.target.value)))} className="ob-input w-full px-2 py-1 text-xs" />
                  </div>
                  <div>
                    <label className="text-[10px] text-subtle">Margin</label>
                    <input type="number" min={8} max={100} value={pageNumberMargin} onChange={(e) => setPageNumberMargin(Number(e.target.value))} className="ob-input w-full px-2 py-1 text-xs" />
                  </div>
                  <div>
                    <label className="text-[10px] text-subtle">Size</label>
                    <input type="number" min={6} max={32} value={pageNumberSize} onChange={(e) => setPageNumberSize(Number(e.target.value))} className="ob-input w-full px-2 py-1 text-xs" />
                  </div>
                </div>
              </div>
            )}

            {activeTool === 'pages' && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-ink">Page Order &amp; Rotation</div>
                <p className="text-[11px] text-muted">
                  Drag thumbnail cards on the left rail to reorder, click the rotate icon to spin a page, or trash icon to drop pages. Click Export PDF to save.
                </p>
                <button
                  type="button"
                  disabled={busy || !info}
                  onClick={() => executeTool('rotate-all')}
                  className="ob-btn-ghost w-full py-1.5 text-xs flex items-center justify-center gap-1.5"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Rotate All Pages +90°
                </button>
              </div>
            )}

            {activeTool === 'overlay' && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink">Overlay PDF Stamp</div>
                <button
                  type="button"
                  onClick={async () => {
                    if (!hasElectronApi()) return;
                    const p = await getApi().dialog.openFile({
                      title: 'Select overlay PDF',
                      filters: [{ name: 'PDF', extensions: ['pdf'] }],
                    });
                    if (p) setOverlayPath(p);
                  }}
                  className="ob-btn-ghost w-full py-2 text-xs truncate px-2"
                >
                  {overlayPath ? overlayPath.split(/[\\/]/).pop() : 'Choose Overlay PDF...'}
                </button>
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>Opacity</span>
                  <span>{Math.round(overlayOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            )}

            {activeTool === 'images' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-1 bg-canvas p-1 rounded-lg border border-border">
                  <button
                    type="button"
                    onClick={() => setImagesDirection('to-pdf')}
                    className={`py-1 rounded-md text-xs font-medium ${imagesDirection === 'to-pdf' ? 'bg-primary text-white' : 'text-muted'}`}
                  >
                    Images → PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setImagesDirection('from-pdf')}
                    className={`py-1 rounded-md text-xs font-medium ${imagesDirection === 'from-pdf' ? 'bg-primary text-white' : 'text-muted'}`}
                  >
                    PDF → Images
                  </button>
                </div>
                <select value={imgFormat} onChange={(e) => setImgFormat(e.target.value as 'png' | 'jpeg')} className="ob-input w-full px-2.5 py-1.5 text-xs">
                  <option value="png">PNG (Lossless)</option>
                  <option value="jpeg">JPEG (Compact)</option>
                </select>
                {imagesDirection === 'to-pdf' ? (
                  <select value={imgPageSize} onChange={(e) => setImgPageSize(e.target.value as 'fit' | 'a4' | 'letter')} className="ob-input w-full px-2.5 py-1.5 text-xs">
                    <option value="a4">A4 Page</option>
                    <option value="letter">US Letter</option>
                    <option value="fit">Fit to Image</option>
                  </select>
                ) : (
                  <div>
                    <label className="text-[11px] text-muted">DPI ({imgDpi})</label>
                    <input type="range" min={72} max={300} step={6} value={imgDpi} onChange={(e) => setImgDpi(Number(e.target.value))} className="w-full" />
                  </div>
                )}
              </div>
            )}

            {(activeTool === 'metadata' || activeTool === 'pdf-a') && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-ink">
                  {activeTool === 'pdf-a' ? 'PDF/A-2b Archival Tags' : 'Document Metadata'}
                </div>
                <input type="text" value={metaTitle} onChange={(e) => setMetaTitle(e.target.value)} placeholder="Title" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                <input type="text" value={metaAuthor} onChange={(e) => setMetaAuthor(e.target.value)} placeholder="Author" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                <input type="text" value={metaSubject} onChange={(e) => setMetaSubject(e.target.value)} placeholder="Subject" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                <input type="text" value={metaKeywords} onChange={(e) => setMetaKeywords(e.target.value)} placeholder="Keywords (comma separated)" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                <input type="text" value={metaCreator} onChange={(e) => setMetaCreator(e.target.value)} placeholder="Creator tool" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                {activeTool === 'metadata' && (
                  <button
                    type="button"
                    disabled={busy || !info}
                    onClick={() => executeTool('flatten')}
                    className="ob-btn-ghost w-full py-1.5 text-xs"
                  >
                    Flatten Interactive Forms
                  </button>
                )}
              </div>
            )}

            {/* Always-visible Inspector Toggles (faithful to 05_PDF_Studio.png) */}
            <div className="pt-3 border-t border-border space-y-3">
              {/* Password Protection */}
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium text-ink">Password Protection</div>
                  <div className="text-[10.5px] text-subtle">Require password to open</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setProtectEnabled((v) => !v);
                    setActiveTool('protect');
                  }}
                  className={`w-9 h-5 rounded-full transition-colors p-0.5 ${protectEnabled ? 'bg-primary' : 'bg-elevated border border-border'}`}
                >
                  <div className={`w-4 h-4 rounded-full bg-white transition-transform ${protectEnabled ? 'translate-x-4' : ''}`} />
                </button>
              </div>

              {/* PDF/A Archival */}
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium text-ink">PDF/A Archival (ISO 19005)</div>
                  <div className="text-[10.5px] text-subtle">PDF/A-2b XMP archival metadata</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPdfaEnabled((v) => !v);
                    setActiveTool('pdf-a');
                  }}
                  className={`w-9 h-5 rounded-full transition-colors p-0.5 ${pdfaEnabled ? 'bg-primary' : 'bg-elevated border border-border'}`}
                >
                  <div className={`w-4 h-4 rounded-full bg-white transition-transform ${pdfaEnabled ? 'translate-x-4' : ''}`} />
                </button>
              </div>

              {/* Watermark */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-ink">Watermark</div>
                  <button
                    type="button"
                    onClick={() => {
                      setWatermarkEnabled((v) => !v);
                      setActiveTool('watermark');
                    }}
                    className={`w-9 h-5 rounded-full transition-colors p-0.5 ${watermarkEnabled || activeTool === 'watermark' ? 'bg-primary' : 'bg-elevated border border-border'}`}
                  >
                    <div className={`w-4 h-4 rounded-full bg-white transition-transform ${watermarkEnabled || activeTool === 'watermark' ? 'translate-x-4' : ''}`} />
                  </button>
                </div>
                {(watermarkEnabled || activeTool === 'watermark') && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-1 bg-canvas p-0.5 rounded border border-border text-[10.5px]">
                      <button type="button" onClick={() => setWatermarkMode('text')} className={`py-1 rounded ${watermarkMode === 'text' ? 'bg-elevated text-ink font-medium' : 'text-subtle'}`}>Text</button>
                      <button type="button" onClick={() => setWatermarkMode('image')} className={`py-1 rounded ${watermarkMode === 'image' ? 'bg-elevated text-ink font-medium' : 'text-subtle'}`}>Image</button>
                    </div>
                    {watermarkMode === 'text' ? (
                      <input
                        type="text"
                        value={watermarkText}
                        onChange={(e) => setWatermarkText(e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!hasElectronApi()) return;
                          const p = await getApi().dialog.openFile({ filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
                          if (p) setWatermarkImagePath(p);
                        }}
                        className="ob-btn-ghost w-full py-1.5 text-xs truncate px-2"
                      >
                        {watermarkImagePath ? watermarkImagePath.split(/[\\/]/).pop() : 'Choose Image...'}
                      </button>
                    )}
                    <div className="flex items-center gap-2 text-[11px] text-muted">
                      <span className="shrink-0">Opacity:</span>
                      <input type="range" min={5} max={100} value={watermarkOpacity} onChange={(e) => setWatermarkOpacity(Number(e.target.value))} className="flex-1" />
                      <span className="font-mono w-8 text-right">{watermarkOpacity}%</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select value={watermarkPosition} onChange={(e) => setWatermarkPosition(e.target.value as typeof watermarkPosition)} className="ob-input px-2 py-1 text-[11px]">
                        <option value="diagonal">Diagonal</option>
                        <option value="center">Center</option>
                        <option value="tile">Tiled Grid</option>
                        <option value="top-left">Top Left</option>
                        <option value="top-right">Top Right</option>
                        <option value="bottom-left">Bottom Left</option>
                        <option value="bottom-right">Bottom Right</option>
                      </select>
                      <div className="flex items-center gap-1 ob-input px-2 py-1 text-[11px]">
                        <AlignCenter className="w-3 h-3 text-subtle" />
                        <input
                          type="number"
                          value={watermarkAngle}
                          onChange={(e) => setWatermarkAngle(Number(e.target.value))}
                          className="w-full bg-transparent outline-none font-mono"
                          title="Angle (degrees)"
                        />
                        <span className="text-subtle">°</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted">
                      <span className="shrink-0">Font pt:</span>
                      <input type="range" min={12} max={120} value={watermarkSize} onChange={(e) => setWatermarkSize(Number(e.target.value))} className="flex-1" />
                      <span className="font-mono w-7 text-right">{watermarkSize}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Sanitize Metadata & Scripts */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-ink">Sanitize Metadata &amp; Scripts</div>
                  <button
                    type="button"
                    onClick={() => {
                      setSanitizeEnabled((v) => !v);
                      setActiveTool('sanitize');
                    }}
                    className={`w-9 h-5 rounded-full transition-colors p-0.5 ${sanitizeEnabled || activeTool === 'sanitize' ? 'bg-primary' : 'bg-elevated border border-border'}`}
                  >
                    <div className={`w-4 h-4 rounded-full bg-white transition-transform ${sanitizeEnabled || activeTool === 'sanitize' ? 'translate-x-4' : ''}`} />
                  </button>
                </div>
                <div className="space-y-1 text-[11px] text-muted pl-0.5">
                  <div className="flex items-center gap-1.5"><Check className="w-3 h-3 text-success" /> Remove XMP &amp; author metadata</div>
                  <div className="flex items-center gap-1.5"><Check className="w-3 h-3 text-success" /> Strip JavaScript &amp; OpenAction</div>
                  <div className="flex items-center gap-1.5"><Check className="w-3 h-3 text-success" /> Purge embedded attachments</div>
                </div>
              </div>
            </div>

            {/* Operation Result Banner */}
            {result && (
              <div
                className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                  result.ok ? 'bg-success/10 border-success/30 text-ink' : 'bg-danger/10 border-danger/30 text-ink'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {result.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-danger shrink-0" />
                  )}
                  {result.ok ? 'Done' : 'Error'}
                </div>
                <div className="text-[11px] text-muted leading-relaxed">
                  {result.ok ? result.message : result.error}
                </div>
                {result.meta && typeof result.meta.beforeBytes === 'number' && typeof result.meta.afterBytes === 'number' && (
                  <div className="text-[10.5px] font-mono text-subtle">
                    {formatBytes(result.meta.beforeBytes)} → {formatBytes(result.meta.afterBytes)}
                  </div>
                )}
                {result.ok && result.outputPath && (
                  <div className="flex gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => hasElectronApi() && getApi().shell.showItemInFolder(result.outputPath!)}
                      className="ob-btn-ghost px-2 py-1 text-[10.5px]"
                    >
                      Reveal in Folder
                    </button>
                    <button
                      type="button"
                      onClick={() => hasElectronApi() && getApi().shell.openPath(result.outputPath!)}
                      className="ob-btn-ghost px-2 py-1 text-[10.5px]"
                    >
                      Open
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { ipcMain } from 'electron';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFStream,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import sharp from 'sharp';
import type { MainContext } from '../context';
import {
  IPC,
  type OpResult,
  type PdfOpRequest,
  type PdfOperation,
} from '../../shared/ipc-schema';

const execFileAsync = promisify(execFile);

export type ExtendedPdfOperation =
  | PdfOperation
  | 'inspect'
  | 'sign'
  | 'redact'
  | 'sanitize'
  | 'overlay'
  | 'pdf-a';

export interface RedactionBox {
  page: number; // 1-indexed
  xPct: number; // 0..100 from left
  yPct: number; // 0..100 from top
  wPct: number; // 0..100 width
  hPct: number; // 0..100 height
  color?: string;
  label?: string;
}

export interface ExtendedPdfOpRequest extends Omit<PdfOpRequest, 'operation' | 'pageNumberPosition'> {
  operation: ExtendedPdfOperation;
  // Watermark extensions
  watermarkImagePath?: string;
  watermarkAngle?: number;
  watermarkPosition?: 'diagonal' | 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'tile';
  watermarkColor?: string;
  // Page numbers extensions
  pageNumberFormat?: string; // e.g. "Page {n} of {total}"
  pageNumberMargin?: number;
  pageNumberStart?: number;
  pageNumberSize?: number;
  pageNumberPosition?: 'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-left' | 'top-center' | 'top-right';
  // Signature options
  signatureMode?: 'draw' | 'type';
  signatureDataUrl?: string;
  signatureText?: string;
  signatureSigner?: string;
  signatureReason?: string;
  signatureIncludeTimestamp?: boolean;
  signaturePage?: number; // 1-indexed, or 0 for last page
  signaturePosition?: 'bottom-right' | 'bottom-left' | 'bottom-center' | 'top-right' | 'custom';
  signatureX?: number; // 0..100 pct
  signatureY?: number; // 0..100 pct from top
  signatureWidth?: number; // points
  // Redact options
  redactions?: RedactionBox[];
  stripMetadataOnRedact?: boolean;
  // Overlay options
  overlayPath?: string;
  overlayOpacity?: number;
  // Split mode
  splitMode?: 'each' | 'ranges';
  // Images-to-PDF options
  pageSize?: 'fit' | 'a4' | 'letter';
  pageMargin?: number;
  // Extended metadata
  creator?: string;
  producer?: string;
}

export interface PdfPageInfo {
  index: number; // 1-indexed
  width: number;
  height: number;
  widthIn: number;
  heightIn: number;
  rotation: number;
}

export interface PdfInspectResult {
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

function parseHexColor(hex?: string, fallback = { r: 0, g: 0, b: 0 }) {
  if (!hex) return rgb(fallback.r, fallback.g, fallback.b);
  const cleaned = hex.replace('#', '').trim();
  const full = cleaned.length === 3
    ? cleaned.split('').map((c) => c + c).join('')
    : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return rgb(fallback.r, fallback.g, fallback.b);
  }
  return rgb(
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  );
}

/**
 * Parses page specification like "1-3,5,8-10" into sorted unique 1-indexed page numbers.
 */
function parsePageRanges(spec: string | undefined, maxPage: number): number[] {
  if (!spec || !spec.trim()) {
    return Array.from({ length: maxPage }, (_, i) => i + 1);
  }
  const result = new Set<number>();
  const parts = spec.split(/[,\s]+/).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const a = Math.max(1, parseInt(rangeMatch[1], 10));
      const b = Math.min(maxPage, parseInt(rangeMatch[2], 10));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end; p++) result.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = parseInt(part, 10);
      if (p >= 1 && p <= maxPage) result.add(p);
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}

/**
 * Parses split groups like "1-2;3-4;5" into arrays of 1-indexed pages.
 */
function parseSplitGroups(spec: string, maxPage: number): number[][] {
  const groups = spec
    .split(';')
    .map((g) => parsePageRanges(g.trim(), maxPage))
    .filter((g) => g.length > 0);
  if (groups.length === 0) {
    const single = parsePageRanges(spec, maxPage);
    return single.length > 0 ? [single] : [];
  }
  return groups;
}

function buildOutputPath(
  inputPath: string,
  suffix: string,
  explicitPath?: string,
  outputDir?: string,
  ext = '.pdf',
): string {
  if (explicitPath) {
    fs.mkdirSync(path.dirname(explicitPath), { recursive: true });
    return explicitPath;
  }
  const dir = outputDir || path.dirname(inputPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(inputPath, path.extname(inputPath));
  let candidate = path.join(dir, `${base}_${suffix}${ext}`);
  if (path.resolve(candidate) === path.resolve(inputPath)) {
    candidate = path.join(dir, `${base}_${suffix}_out${ext}`);
  }
  return candidate;
}

function detectEncryptionMarker(buf: Buffer): boolean {
  // Fast heuristic check for /Encrypt in trailer or xref stream
  const tail = buf.subarray(Math.max(0, buf.length - 65536)).toString('latin1');
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(tail) || /\/Encrypt\s*<</.test(tail)) return true;
  const full = buf.length < 2 * 1024 * 1024 ? buf.toString('latin1') : tail;
  return /\/Encrypt\s+\d+\s+\d+\s+R/.test(full);
}

function savedMeta(beforeBytes: number, afterBytes: number, extra?: Record<string, unknown>) {
  const savedBytes = beforeBytes - afterBytes;
  const savedPercent = beforeBytes > 0 ? Math.round((savedBytes / beforeBytes) * 1000) / 10 : 0;
  return {
    beforeBytes,
    afterBytes,
    savedBytes,
    savedPercent,
    ...extra,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildPdfAXmpPacket(opts: {
  title: string;
  author: string;
  subject: string;
  keywords: string[];
  creator: string;
  producer: string;
  nowIso: string;
}): string {
  const kwItems = opts.keywords
    .filter(Boolean)
    .map((k) => `<rdf:li>${escapeXml(k)}</rdf:li>`)
    .join('');
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>2</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>
        <rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(opts.title)}</rdf:li></rdf:Alt>
      </dc:title>
      <dc:creator>
        <rdf:Seq><rdf:li>${escapeXml(opts.author)}</rdf:li></rdf:Seq>
      </dc:creator>
      <dc:description>
        <rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(opts.subject)}</rdf:li></rdf:Alt>
      </dc:description>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdf:Producer>${escapeXml(opts.producer)}</pdf:Producer>
      <pdf:Keywords>${escapeXml(opts.keywords.join(', '))}</pdf:Keywords>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreatorTool>${escapeXml(opts.creator)}</xmp:CreatorTool>
      <xmp:CreateDate>${escapeXml(opts.nowIso)}</xmp:CreateDate>
      <xmp:ModifyDate>${escapeXml(opts.nowIso)}</xmp:ModifyDate>
    </rdf:Description>${kwItems ? `
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:subject><rdf:Bag>${kwItems}</rdf:Bag></dc:subject>
    </rdf:Description>` : ''}
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

function unescapePdfLiteral(str: string): string {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\b/g, '\b')
    .replace(/\\f/g, '\f')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextFromStreamBuffer(content: string): string {
  const parts: string[] = [];
  // Match BT ... ET text blocks
  const btRegex = /BT([\s\S]*?)ET/g;
  let block: RegExpExecArray | null;
  while ((block = btRegex.exec(content)) !== null) {
    const body = block[1];
    // Extract TJ arrays: [(foo) -10 (bar)] TJ
    const tjArrRegex = /\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g;
    let m: RegExpExecArray | null;
    const blockParts: string[] = [];
    while ((m = tjArrRegex.exec(body)) !== null) {
      const inner = m[1];
      const strRe = /\(([^\\)]*(?:\\.[^\\)]*)*)\)/g;
      let sm: RegExpExecArray | null;
      let line = '';
      while ((sm = strRe.exec(inner)) !== null) {
        line += unescapePdfLiteral(sm[1]);
      }
      if (line.trim()) blockParts.push(line);
    }
    // Extract simple Tj strings: (hello) Tj
    const tjRegex = /\(([^\\)]*(?:\\.[^\\)]*)*)\)\s*Tj/g;
    while ((m = tjRegex.exec(body)) !== null) {
      const decoded = unescapePdfLiteral(m[1]);
      if (decoded.trim()) blockParts.push(decoded);
    }
    if (blockParts.length > 0) parts.push(blockParts.join(' '));
  }
  return parts.join('\n');
}

async function extractTextDeterministic(filePath: string): Promise<string> {
  const raw = fs.readFileSync(filePath);
  const doc = await PDFDocument.load(raw, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageTexts: string[] = [];

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const contentsRef = page.node.get(PDFName.of('Contents'));
    const streams: PDFStream[] = [];
    const resolveStream = (obj: unknown) => {
      const resolved = obj instanceof PDFStream ? obj : doc.context.lookup(obj as never);
      if (resolved instanceof PDFStream) streams.push(resolved);
    };
    if (contentsRef) {
      const lookedUp = doc.context.lookup(contentsRef);
      if (lookedUp instanceof PDFArray) {
        for (let j = 0; j < lookedUp.size(); j++) {
          resolveStream(lookedUp.get(j));
        }
      } else {
        resolveStream(lookedUp);
      }
    }

    const chunks: string[] = [];
    for (const s of streams) {
      const bytes = s.getContents();
      const filter = s.dict.get(PDFName.of('Filter'));
      const filterStr = filter ? filter.toString() : '';
      let decoded: Buffer | null = null;
      if (filterStr.includes('FlateDecode')) {
        try {
          decoded = zlib.inflateSync(Buffer.from(bytes), { maxOutputLength: 64 * 1024 * 1024 });
        } catch {
          try {
            decoded = zlib.inflateRawSync(Buffer.from(bytes), { maxOutputLength: 64 * 1024 * 1024 });
          } catch {
            decoded = null;
          }
        }
      } else {
        decoded = Buffer.from(bytes);
      }
      if (decoded) {
        const text = extractTextFromStreamBuffer(decoded.toString('latin1'));
        if (text.trim()) chunks.push(text.trim());
      }
    }
    pageTexts.push(`--- Page ${i + 1} ---\n${chunks.join('\n') || '(No embedded uncompressed/Flate text layer found)'}`);
  }
  return pageTexts.join('\n\n');
}

function drawWatermarkOnPage(
  page: PDFPage,
  font: PDFFont,
  opts: {
    text: string;
    opacity: number;
    size: number;
    angle: number;
    position: string;
    color: ReturnType<typeof rgb>;
  },
) {
  const { width, height } = page.getSize();
  const textWidth = font.widthOfTextAtSize(opts.text, opts.size);
  const textHeight = opts.size;

  const drawAt = (x: number, y: number) => {
    page.drawText(opts.text, {
      x,
      y,
      size: opts.size,
      font,
      color: opts.color,
      opacity: opts.opacity,
      rotate: degrees(opts.angle),
    });
  };

  if (opts.position === 'tile') {
    const stepX = Math.max(textWidth + 90, 220);
    const stepY = Math.max(textHeight + 130, 180);
    for (let y = 40; y < height; y += stepY) {
      for (let x = 20; x < width; x += stepX) {
        drawAt(x, y);
      }
    }
    return;
  }

  let x = (width - textWidth * Math.cos((opts.angle * Math.PI) / 180)) / 2;
  let y = (height - textWidth * Math.sin((opts.angle * Math.PI) / 180)) / 2;

  switch (opts.position) {
    case 'top-left':
      x = 42;
      y = height - 60;
      break;
    case 'top-right':
      x = width - textWidth - 42;
      y = height - 60;
      break;
    case 'bottom-left':
      x = 42;
      y = 42;
      break;
    case 'bottom-right':
      x = width - textWidth - 42;
      y = 42;
      break;
    case 'center':
    case 'diagonal':
    default:
      break;
  }

  drawAt(Math.max(12, x), Math.max(12, y));
}

async function runInQueue(
  ctx: MainContext,
  title: string,
  subtitle: string,
  source: string | undefined,
  engineLabel: string,
  worker: (report: (pct: number, sub?: string) => void, signal: AbortSignal) => Promise<OpResult>,
): Promise<OpResult> {
  return new Promise<OpResult>((resolve) => {
    let settled = false;
    let jobId = '';
    const finish = (res: OpResult) => {
      if (!settled) {
        settled = true;
        try {
          ctx.queue.off('updated', onQueueUpdated);
        } catch {
          // queue may not expose off() in exotic test doubles
        }
        resolve(res);
      }
    };
    // Settle cleanly if cancelled while PENDING (executor never invoked).
    const onQueueUpdated = (snapshot: { jobs: Array<{ id: string; status: string }> }) => {
      if (!jobId || settled) return;
      const job = snapshot.jobs.find((j) => j.id === jobId);
      if (job && job.status === 'cancelled') {
        finish({ ok: false, error: 'Cancelled', jobId });
      }
    };
    try {
      ctx.queue.on('updated', onQueueUpdated);
    } catch {
      // fallback: the abort listener below still covers the running case
    }

    const enqueued = ctx.queue.enqueue(
      {
        kind: 'pdf',
        title,
        subtitle,
        source,
        engineLabel,
      },
      async (job, helpers) => {
        const onAbort = () => finish({ ok: false, error: 'Cancelled', jobId: job.id });
        if (helpers.signal.aborted) {
          onAbort();
          return undefined;
        }
        helpers.signal.addEventListener('abort', onAbort, { once: true });
        try {
          helpers.reportProgress({ progress: 10, subtitle: 'Preparing document...' });
          const res = await worker((pct, sub) => {
            helpers.reportProgress({ progress: pct, subtitle: sub });
          }, helpers.signal);
          if (helpers.signal.aborted) {
            onAbort();
            return { outputPath: res.outputPath, totalBytes: res.sizeBytes };
          }
          const withJob: OpResult = { ...res, jobId: job.id };
          finish(withJob);
          if (!res.ok) {
            throw new Error(res.error || 'PDF operation failed');
          }
          return {
            outputPath: res.outputPath,
            totalBytes: res.sizeBytes,
          };
        } catch (err) {
          if (helpers.signal.aborted) {
            onAbort();
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            finish({ ok: false, error: msg === 'Cancelled' ? 'Cancelled' : msg, jobId: job.id });
          }
          throw err;
        } finally {
          helpers.signal.removeEventListener('abort', onAbort);
        }
      },
    );
    jobId = enqueued.id;
  });
}

async function handleInspect(ctx: MainContext, filePath: string): Promise<OpResult> {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: `File not found: ${filePath}` };
  }
  const stat = fs.statSync(filePath);
  const raw = fs.readFileSync(filePath);
  const qpdfPath = await ctx.engines.resolvePath('qpdf');
  const heuristicEncrypted = detectEncryptionMarker(raw);

  const doc = await PDFDocument.load(raw, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const encrypted = doc.isEncrypted || heuristicEncrypted;
  const pages: PdfPageInfo[] = doc.getPages().map((page, idx) => {
    const { width, height } = page.getSize();
    return {
      index: idx + 1,
      width: Math.round(width * 10) / 10,
      height: Math.round(height * 10) / 10,
      widthIn: Math.round((width / 72) * 100) / 100,
      heightIn: Math.round((height / 72) * 100) / 100,
      rotation: ((page.getRotation().angle % 360) + 360) % 360,
    };
  });

  const kwRaw = doc.getKeywords() ?? '';
  const info: PdfInspectResult = {
    filePath,
    fileName: path.basename(filePath),
    fileSize: stat.size,
    pageCount: pages.length,
    encrypted,
    pages,
    metadata: {
      title: doc.getTitle() ?? '',
      author: doc.getAuthor() ?? '',
      subject: doc.getSubject() ?? '',
      keywords: kwRaw
        ? kwRaw.split(/[;,]/).map((s) => s.trim()).filter(Boolean)
        : [],
      creator: doc.getCreator() ?? '',
      producer: doc.getProducer() ?? '',
      creationDate: doc.getCreationDate()?.toISOString() ?? null,
      modificationDate: doc.getModificationDate()?.toISOString() ?? null,
    },
    qpdfAvailable: Boolean(qpdfPath),
    qpdfPath,
  };

  return {
    ok: true,
    sizeBytes: stat.size,
    message: `Inspected ${info.fileName} (${info.pageCount} pages${encrypted ? ', encrypted' : ''})`,
    meta: info as unknown as Record<string, unknown>,
  };
}

export function registerPdfHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.PDF_OP, async (_event, rawReq: PdfOpRequest): Promise<OpResult> => {
    const req = rawReq as unknown as ExtendedPdfOpRequest;
    const op = req?.operation;
    const inputs = (req?.inputPaths ?? []).filter((p) => typeof p === 'string' && p.length > 0);

    if (!op) return { ok: false, error: 'Missing PDF operation' };

    try {
      // Non-queued fast inspection
      if (op === 'inspect' || op === 'metadata-view') {
        if (inputs.length === 0) return { ok: false, error: 'Select a PDF file to inspect' };
        return await handleInspect(ctx, inputs[0]);
      }

      if (inputs.length === 0) {
        return { ok: false, error: 'No input files provided' };
      }

      const firstInput = inputs[0];
      const beforeBytes = inputs.reduce((acc, p) => {
        try {
          return acc + fs.statSync(p).size;
        } catch {
          return acc;
        }
      }, 0);

      switch (op) {
        case 'merge': {
          return await runInQueue(ctx, `Merge ${inputs.length} PDFs`, path.basename(firstInput), firstInput, 'pdf-lib', async (report) => {
            const merged = await PDFDocument.create();
            for (let i = 0; i < inputs.length; i++) {
              report(15 + Math.round(((i + 1) / inputs.length) * 70), `Appending ${path.basename(inputs[i])}`);
              const bytes = fs.readFileSync(inputs[i]);
              const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
              const copied = await merged.copyPages(src, src.getPageIndices());
              copied.forEach((p) => merged.addPage(p));
            }
            const outPath = buildOutputPath(firstInput, 'merged', req.outputPath, req.outputDir);
            const saved = await merged.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Merged ${inputs.length} PDFs (${merged.getPageCount()} pages)`,
              meta: savedMeta(beforeBytes, saved.length, {
                pageCount: merged.getPageCount(),
                engine: 'pdf-lib',
              }),
            };
          });
        }

        case 'split': {
          return await runInQueue(ctx, 'Split PDF', path.basename(firstInput), firstInput, 'pdf-lib', async (report) => {
            const src = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const total = src.getPageCount();
            const dir = req.outputDir || path.dirname(firstInput);
            fs.mkdirSync(dir, { recursive: true });
            const base = path.basename(firstInput, path.extname(firstInput));

            const mode = req.splitMode === 'ranges' || (req.pages && req.pages.trim() && req.pages.trim() !== 'each')
              ? 'ranges'
              : 'each';

            const groups: number[][] =
              mode === 'each'
                ? Array.from({ length: total }, (_, i) => [i + 1])
                : parseSplitGroups(req.pages ?? '', total);

            if (groups.length === 0) {
              return { ok: false, error: 'No valid page numbers found in split range' };
            }

            const outputs: string[] = [];
            let outBytes = 0;
            for (let g = 0; g < groups.length; g++) {
              report(15 + Math.round(((g + 1) / groups.length) * 75), `Writing part ${g + 1}/${groups.length}`);
              const outDoc = await PDFDocument.create();
              const indices = groups[g].map((p) => p - 1);
              const copied = await outDoc.copyPages(src, indices);
              copied.forEach((p) => outDoc.addPage(p));
              const saved = await outDoc.save({ useObjectStreams: true });
              const label = mode === 'each'
                ? `page_${String(groups[g][0]).padStart(3, '0')}`
                : `part_${String(g + 1).padStart(2, '0')}_p${groups[g][0]}-${groups[g][groups[g].length - 1]}`;
              const outPath = path.join(dir, `${base}_${label}.pdf`);
              fs.writeFileSync(outPath, saved);
              outputs.push(outPath);
              outBytes += saved.length;
            }

            return {
              ok: true,
              outputPath: outputs[0],
              outputPaths: outputs,
              sizeBytes: outBytes,
              message: `Split into ${outputs.length} PDF file(s)`,
              meta: savedMeta(beforeBytes, outBytes, { filesCount: outputs.length, engine: 'pdf-lib' }),
            };
          });
        }

        case 'compress': {
          const level = req.compressionLevel ?? 'medium';
          const qpdfPath = await ctx.engines.resolvePath('qpdf');
          const engineLabel = qpdfPath ? 'qpdf + pdf-lib' : 'pdf-lib';

          return await runInQueue(ctx, `Compress PDF (${level})`, path.basename(firstInput), firstInput, engineLabel, async (report) => {
            const outPath = buildOutputPath(firstInput, 'compressed', req.outputPath, req.outputDir);
            const raw = fs.readFileSync(firstInput);
            const doc = await PDFDocument.load(raw, { ignoreEncryption: true, updateMetadata: false });

            if (level === 'high') {
              doc.setProducer('');
              doc.setCreator('');
              doc.setKeywords([]);
              doc.catalog.delete(PDFName.of('Metadata'));
            }

            report(40, 'Re-serializing object streams...');
            const pdfLibBytes = await doc.save({
              useObjectStreams: true,
              addDefaultPage: false,
              objectsPerTick: 50,
            });

            let bestBytes = Buffer.from(pdfLibBytes);
            let usedEngine = 'pdf-lib';

            if (qpdfPath) {
              report(70, 'Optimizing streams with qpdf...');
              const tmpIn = path.join(path.dirname(outPath), `.tmp_ob_in_${Date.now()}.pdf`);
              const tmpOut = path.join(path.dirname(outPath), `.tmp_ob_qpdf_${Date.now()}.pdf`);
              try {
                fs.writeFileSync(tmpIn, raw);
                const compLv = level === 'high' ? '9' : level === 'medium' ? '7' : '5';
                await execFileAsync(
                  qpdfPath,
                  [
                    '--linearize',
                    '--compress-streams=y',
                    '--recompress-flate',
                    `--compression-level=${compLv}`,
                    '--object-streams=generate',
                    tmpIn,
                    tmpOut,
                  ],
                  { timeout: 60000, windowsHide: true },
                );
                if (fs.existsSync(tmpOut)) {
                  const qpdfBytes = fs.readFileSync(tmpOut);
                  if (qpdfBytes.length > 0 && qpdfBytes.length < bestBytes.length) {
                    bestBytes = qpdfBytes;
                    usedEngine = 'qpdf (linearized + Flate)';
                  }
                }
              } catch {
                // Keep pdf-lib output as fallback
              } finally {
                try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch { /* ignore */ }
                try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
              }
            }

            fs.writeFileSync(outPath, bestBytes);
            const delta = beforeBytes - bestBytes.length;
            const pct = beforeBytes > 0 ? Math.round((delta / beforeBytes) * 1000) / 10 : 0;
            const note = !qpdfPath
              ? ' (Install qpdf for deeper stream recompression & linearization)'
              : '';
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: bestBytes.length,
              message: delta >= 0
                ? `Compressed ${pct}% smaller using ${usedEngine}${note}`
                : `Re-serialized with ${usedEngine} (file already compact)${note}`,
              meta: savedMeta(beforeBytes, bestBytes.length, { engine: usedEngine, qpdfAvailable: Boolean(qpdfPath) }),
            };
          });
        }

        case 'rotate': {
          const rot = req.rotation ?? 90;
          return await runInQueue(ctx, `Rotate PDF (${rot}°)`, path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const targetPages = parsePageRanges(req.pages, doc.getPageCount());
            for (const p of targetPages) {
              const page = doc.getPage(p - 1);
              const current = page.getRotation().angle;
              page.setRotation(degrees((current + rot) % 360));
            }
            const outPath = buildOutputPath(firstInput, 'rotated', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Rotated ${targetPages.length} page(s) by ${rot}°`,
              meta: savedMeta(beforeBytes, saved.length, { rotatedPages: targetPages, engine: 'pdf-lib' }),
            };
          });
        }

        case 'reorder': {
          return await runInQueue(ctx, 'Reorder PDF Pages', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const src = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const total = src.getPageCount();
            const order = (req.order ?? []).filter((p) => p >= 1 && p <= total);
            if (order.length === 0) {
              return { ok: false, error: 'Invalid or empty page order list' };
            }
            const outDoc = await PDFDocument.create();
            const copied = await outDoc.copyPages(src, order.map((p) => p - 1));
            copied.forEach((p) => outDoc.addPage(p));
            const outPath = buildOutputPath(firstInput, 'reordered', req.outputPath, req.outputDir);
            const saved = await outDoc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Reordered ${order.length} pages`,
              meta: savedMeta(beforeBytes, saved.length, { order, engine: 'pdf-lib' }),
            };
          });
        }

        case 'extract-pages': {
          return await runInQueue(ctx, 'Extract PDF Pages', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const src = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const pages = parsePageRanges(req.pages, src.getPageCount());
            if (pages.length === 0) return { ok: false, error: 'No valid pages selected' };
            const outDoc = await PDFDocument.create();
            const copied = await outDoc.copyPages(src, pages.map((p) => p - 1));
            copied.forEach((p) => outDoc.addPage(p));
            const outPath = buildOutputPath(firstInput, 'extracted', req.outputPath, req.outputDir);
            const saved = await outDoc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Extracted ${pages.length} page(s)`,
              meta: savedMeta(beforeBytes, saved.length, { pages, engine: 'pdf-lib' }),
            };
          });
        }

        case 'delete-pages': {
          return await runInQueue(ctx, 'Delete PDF Pages', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const src = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const total = src.getPageCount();
            const removeSet = new Set(parsePageRanges(req.pages, total));
            const keepIndices: number[] = [];
            for (let i = 1; i <= total; i++) {
              if (!removeSet.has(i)) keepIndices.push(i - 1);
            }
            if (keepIndices.length === 0) {
              return { ok: false, error: 'Cannot delete all pages from a PDF' };
            }
            const outDoc = await PDFDocument.create();
            const copied = await outDoc.copyPages(src, keepIndices);
            copied.forEach((p) => outDoc.addPage(p));
            const outPath = buildOutputPath(firstInput, 'trimmed', req.outputPath, req.outputDir);
            const saved = await outDoc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Removed ${removeSet.size} page(s); ${keepIndices.length} remaining`,
              meta: savedMeta(beforeBytes, saved.length, { removedCount: removeSet.size, engine: 'pdf-lib' }),
            };
          });
        }

        case 'watermark': {
          return await runInQueue(ctx, 'Watermark PDF', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const opacity = Math.max(0.05, Math.min(1, req.watermarkOpacity ?? 0.25));
            const targetPages = parsePageRanges(req.pages, doc.getPageCount());

            if (req.watermarkImagePath && fs.existsSync(req.watermarkImagePath)) {
              const pngBuf = await sharp(req.watermarkImagePath).rotate().png().toBuffer();
              const img = await doc.embedPng(pngBuf);
              const pos = req.watermarkPosition ?? 'center';
              for (const p of targetPages) {
                const page = doc.getPage(p - 1);
                const { width, height } = page.getSize();
                const scale = Math.min((width * 0.45) / img.width, (height * 0.45) / img.height, 1);
                const drawW = img.width * scale;
                const drawH = img.height * scale;
                let x = (width - drawW) / 2;
                let y = (height - drawH) / 2;
                if (pos === 'top-left') { x = 36; y = height - drawH - 36; }
                else if (pos === 'top-right') { x = width - drawW - 36; y = height - drawH - 36; }
                else if (pos === 'bottom-left') { x = 36; y = 36; }
                else if (pos === 'bottom-right') { x = width - drawW - 36; y = 36; }
                page.drawImage(img, {
                  x,
                  y,
                  width: drawW,
                  height: drawH,
                  opacity,
                  rotate: degrees(req.watermarkAngle ?? 0),
                });
              }
            } else {
              const text = (req.watermarkText ?? 'CONFIDENTIAL').trim() || 'CONFIDENTIAL';
              const font = await doc.embedFont(StandardFonts.HelveticaBold);
              const size = Math.max(8, Math.min(160, req.watermarkSize ?? 48));
              const angle = req.watermarkAngle ?? (req.watermarkPosition === 'center' ? 0 : 35);
              const color = parseHexColor(req.watermarkColor, { r: 0.45, g: 0.45, b: 0.55 });
              for (const p of targetPages) {
                drawWatermarkOnPage(doc.getPage(p - 1), font, {
                  text,
                  opacity,
                  size,
                  angle,
                  position: req.watermarkPosition ?? 'diagonal',
                  color,
                });
              }
            }

            const outPath = buildOutputPath(firstInput, 'watermarked', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Applied watermark to ${targetPages.length} page(s)`,
              meta: savedMeta(beforeBytes, saved.length, { engine: 'pdf-lib' }),
            };
          });
        }

        case 'page-numbers': {
          return await runInQueue(ctx, 'Add Page Numbers', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const font = await doc.embedFont(StandardFonts.Helvetica);
            const pages = doc.getPages();
            const total = pages.length;
            const startNum = req.pageNumberStart ?? 1;
            const margin = Math.max(8, Math.min(120, req.pageNumberMargin ?? 24));
            const fontSize = Math.max(6, Math.min(36, req.pageNumberSize ?? 10));
            const template = req.pageNumberFormat || 'Page {n} of {total}';
            const pos = (req.pageNumberPosition ?? 'bottom-center') as string;

            for (let i = 0; i < total; i++) {
              const page = pages[i];
              const { width, height } = page.getSize();
              const label = template
                .replace(/\{n\}/g, String(startNum + i))
                .replace(/\{total\}/g, String(startNum + total - 1));
              const tw = font.widthOfTextAtSize(label, fontSize);
              let x = (width - tw) / 2;
              let y = margin;
              if (pos.includes('left')) x = margin;
              else if (pos.includes('right')) x = width - tw - margin;
              if (pos.startsWith('top')) y = height - margin - fontSize;

              page.drawText(label, {
                x,
                y,
                size: fontSize,
                font,
                color: rgb(0.25, 0.28, 0.35),
              });
            }

            const outPath = buildOutputPath(firstInput, 'numbered', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Stamped page numbers on ${total} page(s)`,
              meta: savedMeta(beforeBytes, saved.length, { engine: 'pdf-lib' }),
            };
          });
        }

        case 'sign': {
          return await runInQueue(ctx, 'Sign PDF', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const total = doc.getPageCount();
            const targetIdx = !req.signaturePage || req.signaturePage <= 0
              ? total - 1
              : Math.min(total - 1, req.signaturePage - 1);
            const page = doc.getPage(targetIdx);
            const { width, height } = page.getSize();

            const boxW = Math.max(120, Math.min(340, req.signatureWidth ?? 210));
            const boxH = req.signatureIncludeTimestamp !== false ? 76 : 56;
            const pos = req.signaturePosition ?? 'bottom-right';
            let x = width - boxW - 36;
            let y = 36;
            if (pos === 'bottom-left') { x = 36; y = 36; }
            else if (pos === 'bottom-center') { x = (width - boxW) / 2; y = 36; }
            else if (pos === 'top-right') { x = width - boxW - 36; y = height - boxH - 36; }
            else if (pos === 'custom') {
              x = Math.max(12, Math.min(width - boxW - 12, ((req.signatureX ?? 65) / 100) * width));
              y = Math.max(12, Math.min(height - boxH - 12, height - ((req.signatureY ?? 85) / 100) * height - boxH));
            }

            // Subtle signature card backdrop
            page.drawRectangle({
              x,
              y,
              width: boxW,
              height: boxH,
              color: rgb(0.96, 0.98, 1),
              borderColor: rgb(0.39, 0.4, 0.95),
              borderWidth: 1,
              opacity: 0.94,
            });

            const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
            const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
            const fontItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

            const sigAreaTop = y + boxH - 8;
            const sigAreaH = req.signatureIncludeTimestamp !== false ? 36 : 40;

            if (req.signatureMode === 'draw' && req.signatureDataUrl?.startsWith('data:image/png;base64,')) {
              const b64 = req.signatureDataUrl.replace(/^data:image\/png;base64,/, '');
              const pngImg = await doc.embedPng(Buffer.from(b64, 'base64'));
              const scale = Math.min((boxW - 20) / pngImg.width, sigAreaH / pngImg.height);
              const drawW = pngImg.width * scale;
              const drawH = pngImg.height * scale;
              page.drawImage(pngImg, {
                x: x + 10,
                y: sigAreaTop - drawH,
                width: drawW,
                height: drawH,
              });
            } else {
              const typed = (req.signatureText || req.signatureSigner || 'Signed').trim();
              const sigSize = Math.min(26, Math.max(14, (boxW - 24) / Math.max(6, typed.length * 0.55)));
              page.drawText(typed, {
                x: x + 12,
                y: sigAreaTop - sigSize - 4,
                size: sigSize,
                font: fontItalic,
                color: rgb(0.08, 0.14, 0.36),
              });
            }

            if (req.signatureIncludeTimestamp !== false) {
              const signer = (req.signatureSigner || 'Local Signer').trim();
              const reason = (req.signatureReason || 'Document Approval').trim();
              const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
              page.drawLine({
                start: { x: x + 10, y: y + 28 },
                end: { x: x + boxW - 10, y: y + 28 },
                thickness: 0.5,
                color: rgb(0.75, 0.78, 0.86),
              });
              page.drawText(`Signed by: ${signer}`, {
                x: x + 10,
                y: y + 17,
                size: 7.5,
                font: fontBold,
                color: rgb(0.15, 0.2, 0.32),
              });
              page.drawText(`${reason} • ${stamp}`, {
                x: x + 10,
                y: y + 7,
                size: 6.5,
                font: fontRegular,
                color: rgb(0.4, 0.45, 0.55),
              });
            }

            const outPath = buildOutputPath(firstInput, 'signed', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Embedded visual signature stamp on page ${targetIdx + 1}`,
              meta: savedMeta(beforeBytes, saved.length, { page: targetIdx + 1, engine: 'pdf-lib' }),
            };
          });
        }

        case 'redact': {
          const boxes = req.redactions ?? [];
          if (boxes.length === 0) {
            return { ok: false, error: 'Draw at least one redaction box on the page before exporting' };
          }
          return await runInQueue(ctx, `Redact PDF (${boxes.length} boxes)`, path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            // Preferred path: rasterize pages and rebuild as images so the
            // underlying text/metadata truly cannot be extracted. Falls back
            // to a visual overlay (with an explicit warning) only when Poppler
            // is unavailable.
            let pdftoppmPath: string | null = null;
            for (const d of (process.env.PATH ?? '').split(path.delimiter)) {
              const candidate = path.join(d, process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm');
              if (fs.existsSync(candidate)) { pdftoppmPath = candidate; break; }
            }
            if (pdftoppmPath) {
              const tmpDir = fs.mkdtempSync(path.join(path.dirname(firstInput), '.omnibox-redact-'));
              try {
                await execFileAsync(pdftoppmPath, ['-png', '-r', '200', firstInput, path.join(tmpDir, 'page')], {
                  timeout: 180000,
                  windowsHide: true,
                });
                const pageFiles = fs.readdirSync(tmpDir)
                  .filter((n) => n.startsWith('page') && n.toLowerCase().endsWith('.png'))
                  .sort();
                if (pageFiles.length > 0) {
                  const outDoc = await PDFDocument.create();
                  for (let i = 0; i < pageFiles.length; i++) {
                    const pageNum = i + 1;
                    let imgBuf: Buffer = fs.readFileSync(path.join(tmpDir, pageFiles[i]));
                    const pageBoxes = boxes.filter(
                      (b) => Math.max(1, Math.min(pageFiles.length, b.page)) === pageNum,
                    );
                    if (pageBoxes.length > 0) {
                      const meta = await sharp(imgBuf).metadata();
                      const W = meta.width ?? 0;
                      const H = meta.height ?? 0;
                      if (W > 0 && H > 0) {
                        const rects = pageBoxes
                          .map((b) => {
                            const x = Math.round((b.xPct / 100) * W);
                            const y = Math.round((b.yPct / 100) * H);
                            const w = Math.max(1, Math.round((b.wPct / 100) * W));
                            const h = Math.max(1, Math.round((b.hPct / 100) * H));
                            const fill =
                              b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#000000';
                            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
                          })
                          .join('');
                        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${rects}</svg>`;
                        imgBuf = await sharp(imgBuf).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
                      }
                    }
                    const embedded = await outDoc.embedPng(imgBuf);
                    const newPage = outDoc.addPage([embedded.width, embedded.height]);
                    newPage.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
                  }
                  const rasterOutPath = buildOutputPath(firstInput, 'redacted', req.outputPath, req.outputDir);
                  const rasterSaved = await outDoc.save({ useObjectStreams: true });
                  fs.writeFileSync(rasterOutPath, rasterSaved);
                  return {
                    ok: true,
                    outputPath: rasterOutPath,
                    sizeBytes: rasterSaved.length,
                    message: `Raster-redacted ${boxes.length} box(es) across ${pageFiles.length} page(s): pages were rebuilt as images, so underlying text and metadata cannot be recovered from this file.`,
                    meta: savedMeta(beforeBytes, rasterSaved.length, {
                      redactionCount: boxes.length,
                      engine: 'pdftoppm + sharp + pdf-lib (raster redact)',
                    }),
                  };
                }
              } catch {
                // fall through to overlay redaction below
              } finally {
                try {
                  fs.rmSync(tmpDir, { recursive: true, force: true });
                } catch {
                  // ignore temp cleanup failures
                }
              }
            }
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const font = await doc.embedFont(StandardFonts.HelveticaBold);
            const total = doc.getPageCount();

            for (const box of boxes) {
              const idx = Math.max(0, Math.min(total - 1, box.page - 1));
              const page = doc.getPage(idx);
              const { width, height } = page.getSize();
              const rw = (Math.max(0.5, box.wPct) / 100) * width;
              const rh = (Math.max(0.5, box.hPct) / 100) * height;
              const rx = (box.xPct / 100) * width;
              const ry = height - ((box.yPct + box.hPct) / 100) * height;
              page.drawRectangle({
                x: rx,
                y: ry,
                width: rw,
                height: rh,
                color: parseHexColor(box.color, { r: 0, g: 0, b: 0 }),
                opacity: 1,
              });
              if (box.label) {
                const fsSize = Math.min(9, rh * 0.65);
                if (fsSize >= 5) {
                  page.drawText(box.label, {
                    x: rx + 3,
                    y: ry + (rh - fsSize) / 2,
                    size: fsSize,
                    font,
                    color: rgb(1, 1, 1),
                  });
                }
              }
            }

            if (req.stripMetadataOnRedact !== false) {
              doc.setTitle('');
              doc.setAuthor('');
              doc.setSubject('');
              doc.setKeywords([]);
              doc.setCreator('');
              doc.setProducer('');
              doc.catalog.delete(PDFName.of('Metadata'));
            }

            const outPath = buildOutputPath(firstInput, 'redacted', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Applied ${boxes.length} opaque redaction box(es) and stripped metadata. Note: visual overlay does not delete underlying selectable text streams; flatten/rasterize for high-security redaction.`,
              meta: savedMeta(beforeBytes, saved.length, { redactionCount: boxes.length, engine: 'pdf-lib' }),
            };
          });
        }

        case 'protect': {
          const qpdfPath = await ctx.engines.resolvePath('qpdf');
          if (!qpdfPath) {
            return {
              ok: false,
              error: 'qpdf is not installed. Real PDF AES-256 encryption requires qpdf — install qpdf and refresh Engines in Settings. OmniBox never fakes encryption.',
              meta: { qpdfAvailable: false },
            };
          }
          const userPw = req.password ?? '';
          const ownerPw = req.ownerPassword || userPw;
          if (!userPw) return { ok: false, error: 'Enter a password to protect the PDF' };

          return await runInQueue(ctx, 'Protect PDF (AES-256)', path.basename(firstInput), firstInput, 'qpdf', async () => {
            const outPath = buildOutputPath(firstInput, 'protected', req.outputPath, req.outputDir);
            await execFileAsync(
              qpdfPath,
              ['--encrypt', userPw, ownerPw, '256', '--', firstInput, outPath],
              { timeout: 60000, windowsHide: true },
            );
            const outSize = fs.statSync(outPath).size;
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: outSize,
              message: 'PDF encrypted with AES-256 via qpdf',
              meta: savedMeta(beforeBytes, outSize, { engine: 'qpdf (AES-256)' }),
            };
          });
        }

        case 'unlock': {
          const qpdfPath = await ctx.engines.resolvePath('qpdf');
          if (!qpdfPath) {
            return {
              ok: false,
              error: 'qpdf is not installed. Removing PDF password encryption requires qpdf — install qpdf and refresh Engines in Settings.',
              meta: { qpdfAvailable: false },
            };
          }
          const pw = req.password ?? '';
          return await runInQueue(ctx, 'Unlock PDF', path.basename(firstInput), firstInput, 'qpdf', async () => {
            const outPath = buildOutputPath(firstInput, 'unlocked', req.outputPath, req.outputDir);
            await execFileAsync(
              qpdfPath,
              [`--password=${pw}`, '--decrypt', firstInput, outPath],
              { timeout: 60000, windowsHide: true },
            );
            const outSize = fs.statSync(outPath).size;
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: outSize,
              message: 'PDF password removed via qpdf',
              meta: savedMeta(beforeBytes, outSize, { engine: 'qpdf' }),
            };
          });
        }

        case 'sanitize': {
          return await runInQueue(ctx, 'Sanitize PDF', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true, updateMetadata: false });
            const stripped: string[] = [];

            const catalog = doc.catalog;
            for (const key of ['OpenAction', 'AA', 'Metadata', 'AcroForm', 'MarkInfo', 'StructTreeRoot']) {
              const name = PDFName.of(key);
              if (catalog.has(name)) {
                catalog.delete(name);
                stripped.push(`Catalog /${key}`);
              }
            }

            const namesDict = catalog.lookup(PDFName.of('Names'));
            if (namesDict instanceof PDFDict) {
              for (const nKey of ['JavaScript', 'EmbeddedFiles']) {
                const nk = PDFName.of(nKey);
                if (namesDict.has(nk)) {
                  namesDict.delete(nk);
                  stripped.push(`Names /${nKey}`);
                }
              }
            }

            let jsAnnotsRemoved = 0;
            for (const page of doc.getPages()) {
              if (page.node.has(PDFName.of('AA'))) {
                page.node.delete(PDFName.of('AA'));
                stripped.push('Page /AA actions');
              }
              const annots = page.node.lookup(PDFName.of('Annots'));
              if (annots instanceof PDFArray) {
                for (let i = annots.size() - 1; i >= 0; i--) {
                  const ref = annots.get(i);
                  const annot = doc.context.lookup(ref);
                  let risky = false;
                  if (annot instanceof PDFDict) {
                    const action = annot.lookup(PDFName.of('A'));
                    if (action instanceof PDFDict) {
                      const s = action.get(PDFName.of('S'))?.toString() ?? '';
                      if (s === '/JavaScript' || s === '/Launch') risky = true;
                    }
                    if (annot.has(PDFName.of('AA'))) {
                      annot.delete(PDFName.of('AA'));
                      jsAnnotsRemoved++;
                    }
                  }
                  if (risky) {
                    annots.remove(i);
                    jsAnnotsRemoved++;
                  }
                }
              }
            }
            if (jsAnnotsRemoved > 0) stripped.push(`${jsAnnotsRemoved} JS/Launch annotations`);

            // Scrub Info dictionary
            doc.setTitle('');
            doc.setAuthor('');
            doc.setSubject('');
            doc.setKeywords([]);
            doc.setCreator('');
            doc.setProducer('');
            stripped.push('Document Info metadata (Title, Author, Subject, Keywords, Creator, Producer)');

            const outPath = buildOutputPath(firstInput, 'sanitized', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Sanitized PDF (${stripped.length} item category/categories scrubbed)`,
              meta: savedMeta(beforeBytes, saved.length, { stripped, engine: 'pdf-lib' }),
            };
          });
        }

        case 'overlay': {
          const overlayPath = req.overlayPath || inputs[1];
          if (!overlayPath || !fs.existsSync(overlayPath)) {
            return { ok: false, error: 'Select an overlay PDF file to stamp onto the base PDF' };
          }
          return await runInQueue(ctx, 'Overlay PDFs', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const baseDoc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const overlayDoc = await PDFDocument.load(fs.readFileSync(overlayPath), { ignoreEncryption: true });
            const embeddedPages = await baseDoc.embedPdf(overlayDoc, overlayDoc.getPageIndices());
            const opacity = Math.max(0.05, Math.min(1, req.overlayOpacity ?? 1));
            const basePages = baseDoc.getPages();

            for (let i = 0; i < basePages.length; i++) {
              const target = basePages[i];
              const ov = embeddedPages[Math.min(i, embeddedPages.length - 1)];
              const { width, height } = target.getSize();
              target.drawPage(ov, {
                x: 0,
                y: 0,
                width,
                height,
                opacity,
              });
            }

            const outPath = buildOutputPath(firstInput, 'overlaid', req.outputPath, req.outputDir);
            const saved = await baseDoc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Overlaid ${path.basename(overlayPath)} onto ${basePages.length} page(s)`,
              meta: savedMeta(beforeBytes, saved.length, { engine: 'pdf-lib' }),
            };
          });
        }

        case 'images-to-pdf': {
          return await runInQueue(ctx, `Images → PDF (${inputs.length})`, path.basename(firstInput), firstInput, 'sharp + pdf-lib', async (report) => {
            const doc = await PDFDocument.create();
            const margin = Math.max(0, req.pageMargin ?? 0);
            const sizeMode = req.pageSize ?? 'fit';
            const jpegMode = req.imageFormat === 'jpeg';

            for (let i = 0; i < inputs.length; i++) {
              const imgPath = inputs[i];
              report(10 + Math.round(((i + 1) / inputs.length) * 80), `Embedding ${path.basename(imgPath)}`);
              const pipeline = sharp(imgPath).rotate();
              const buf = jpegMode
                ? await pipeline.jpeg({ quality: 90 }).toBuffer()
                : await pipeline.png().toBuffer();
              const embedded = jpegMode ? await doc.embedJpg(buf) : await doc.embedPng(buf);

              let pageW = embedded.width + margin * 2;
              let pageH = embedded.height + margin * 2;
              if (sizeMode === 'a4') { pageW = 595.28; pageH = 841.89; }
              else if (sizeMode === 'letter') { pageW = 612; pageH = 792; }

              const page = doc.addPage([pageW, pageH]);
              const availW = Math.max(10, pageW - margin * 2);
              const availH = Math.max(10, pageH - margin * 2);
              const scale = sizeMode === 'fit'
                ? 1
                : Math.min(availW / embedded.width, availH / embedded.height);
              const drawW = embedded.width * scale;
              const drawH = embedded.height * scale;
              page.drawImage(embedded, {
                x: (pageW - drawW) / 2,
                y: (pageH - drawH) / 2,
                width: drawW,
                height: drawH,
              });
            }

            const outPath = buildOutputPath(firstInput, 'images', req.outputPath, req.outputDir, '.pdf');
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: `Created ${inputs.length}-page PDF from images`,
              meta: savedMeta(beforeBytes, saved.length, { pageCount: inputs.length, engine: 'sharp + pdf-lib' }),
            };
          });
        }

        case 'pdf-to-images': {
          const fmt = req.imageFormat === 'jpeg' ? 'jpeg' : 'png';
          const dpi = Math.max(72, Math.min(300, req.dpi ?? 150));
          const magickPath = await ctx.engines.resolvePath('magick');
          let pdftoppmPath: string | null = null;
          for (const d of (process.env.PATH ?? '').split(path.delimiter)) {
            const candidate = path.join(d, process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm');
            if (fs.existsSync(candidate)) { pdftoppmPath = candidate; break; }
          }

          if (!pdftoppmPath && !magickPath) {
            return {
              ok: false,
              error: 'PDF page rasterization requires Poppler (pdftoppm) or ImageMagick (magick) installed locally. Install either tool and refresh Engines in Settings.',
            };
          }

          const dir = req.outputDir || path.join(path.dirname(firstInput), `${path.basename(firstInput, '.pdf')}_pages`);
          fs.mkdirSync(dir, { recursive: true });
          const base = path.basename(firstInput, path.extname(firstInput));

          return await runInQueue(ctx, `PDF → ${fmt.toUpperCase()} (${dpi} DPI)`, path.basename(firstInput), firstInput, pdftoppmPath ? 'pdftoppm' : 'ImageMagick', async () => {
            if (pdftoppmPath) {
              const flag = fmt === 'jpeg' ? '-jpeg' : '-png';
              await execFileAsync(pdftoppmPath, [flag, '-r', String(dpi), firstInput, path.join(dir, `${base}_page`)], {
                timeout: 120000,
                windowsHide: true,
              });
            } else if (magickPath) {
              const ext = fmt === 'jpeg' ? 'jpg' : 'png';
              await execFileAsync(
                magickPath,
                ['-density', String(dpi), firstInput, '-quality', '92', path.join(dir, `${base}_page_%03d.${ext}`)],
                { timeout: 120000, windowsHide: true },
              );
            }
            const extMatch = fmt === 'jpeg' ? /\.(jpe?g)$/i : /\.png$/i;
            const outFiles = fs.readdirSync(dir)
              .filter((n) => n.startsWith(`${base}_page`) && extMatch.test(n))
              .sort()
              .map((n) => path.join(dir, n));
            const totalSize = outFiles.reduce((s, f) => s + fs.statSync(f).size, 0);
            return {
              ok: true,
              outputPath: outFiles[0] ?? dir,
              outputPaths: outFiles,
              sizeBytes: totalSize,
              message: `Rendered ${outFiles.length} ${fmt.toUpperCase()} page image(s)`,
              meta: savedMeta(beforeBytes, totalSize, { count: outFiles.length, engine: pdftoppmPath ? 'pdftoppm' : 'magick' }),
            };
          });
        }

        case 'extract-text': {
          return await runInQueue(ctx, 'Extract PDF Text', path.basename(firstInput), firstInput, 'pdf-lib + zlib', async () => {
            const text = await extractTextDeterministic(firstInput);
            const outPath = buildOutputPath(firstInput, 'text', req.outputPath, req.outputDir, '.txt');
            fs.writeFileSync(outPath, text, 'utf8');
            const outSize = Buffer.byteLength(text, 'utf8');
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: outSize,
              message: `Extracted ${text.length.toLocaleString()} characters from PDF streams`,
              meta: { textPreview: text.slice(0, 6000), fullLength: text.length, engine: 'deterministic stream parser' },
            };
          });
        }

        case 'flatten': {
          return await runInQueue(ctx, 'Flatten PDF Forms', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            let fieldCount = 0;
            try {
              const form = doc.getForm();
              fieldCount = form.getFields().length;
              if (fieldCount > 0) form.flatten();
            } catch {
              // No form or unsupported form structure
            }
            const outPath = buildOutputPath(firstInput, 'flattened', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: fieldCount > 0
                ? `Flattened ${fieldCount} interactive form field(s)`
                : 'No interactive AcroForm fields found; saved clean copy',
              meta: savedMeta(beforeBytes, saved.length, { fieldCount, engine: 'pdf-lib' }),
            };
          });
        }

        case 'metadata-edit': {
          return await runInQueue(ctx, 'Edit PDF Metadata', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const m = req.metadata ?? {};
            if (m.title !== undefined) doc.setTitle(m.title);
            if (m.author !== undefined) doc.setAuthor(m.author);
            if (m.subject !== undefined) doc.setSubject(m.subject);
            if (m.keywords !== undefined) doc.setKeywords(m.keywords);
            if (req.creator !== undefined) doc.setCreator(req.creator);
            if (req.producer !== undefined) doc.setProducer(req.producer);
            doc.setModificationDate(new Date());
            const outPath = buildOutputPath(firstInput, 'meta', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: 'Updated PDF document metadata',
              meta: savedMeta(beforeBytes, saved.length, { engine: 'pdf-lib' }),
            };
          });
        }

        case 'pdf-a': {
          return await runInQueue(ctx, 'Tag PDF/A-2b Metadata', path.basename(firstInput), firstInput, 'pdf-lib', async () => {
            const doc = await PDFDocument.load(fs.readFileSync(firstInput), { ignoreEncryption: true });
            const now = new Date();
            const title = req.metadata?.title || doc.getTitle() || path.basename(firstInput, '.pdf');
            const author = req.metadata?.author || doc.getAuthor() || 'OmniBox User';
            const subject = req.metadata?.subject || doc.getSubject() || 'Archival PDF/A-2b tagged document';
            const keywords = req.metadata?.keywords?.length
              ? req.metadata.keywords
              : (doc.getKeywords()?.split(/[;,]/).map((s) => s.trim()).filter(Boolean) ?? []);
            const creator = req.creator || doc.getCreator() || 'OmniBox PDF Studio';
            const producer = req.producer || 'OmniBox Offline PDF Engine (pdf-lib)';

            doc.setTitle(title);
            doc.setAuthor(author);
            doc.setSubject(subject);
            if (keywords.length > 0) doc.setKeywords(keywords);
            doc.setCreator(creator);
            doc.setProducer(producer);
            doc.setModificationDate(now);
            if (!doc.getCreationDate()) doc.setCreationDate(now);

            const xmp = buildPdfAXmpPacket({
              title,
              author,
              subject,
              keywords,
              creator,
              producer,
              nowIso: now.toISOString(),
            });
            const metaStream = doc.context.stream(xmp, {
              Type: PDFName.of('Metadata'),
              Subtype: PDFName.of('XML'),
            });
            doc.catalog.set(PDFName.of('Metadata'), doc.context.register(metaStream));

            const outPath = buildOutputPath(firstInput, 'pdfa', req.outputPath, req.outputDir);
            const saved = await doc.save({ useObjectStreams: true });
            fs.writeFileSync(outPath, saved);
            return {
              ok: true,
              outputPath: outPath,
              sizeBytes: saved.length,
              message: 'Tagged PDF/A-2b (ISO 19005-2) XMP archival metadata packet',
              meta: savedMeta(beforeBytes, saved.length, { standard: 'PDF/A-2b', engine: 'pdf-lib' }),
            };
          });
        }

        default:
          return { ok: false, error: `Unsupported PDF operation: ${String(op)}` };
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

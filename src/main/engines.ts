import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BinaryEngineId,
  DiskStorageInfo,
  EngineStatus,
  EnginesReport,
  GpuEncoderInfo,
} from '../shared/ipc-schema';

const execFileAsync = promisify(execFile);

interface EngineSpec {
  id: BinaryEngineId;
  name: string;
  binaries: string[];
  versionArgs: string[];
  commonPaths: () => string[];
  fallbackNote?: string;
}

const isWin = process.platform === 'win32';
const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
const programFiles = process.env.PROGRAMFILES ?? 'C:\\Program Files';
const programFilesX86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';

function getBundled7z(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sevenBin = require('7zip-bin') as { path7za?: string };
    if (sevenBin?.path7za && fs.existsSync(sevenBin.path7za)) {
      return sevenBin.path7za;
    }
  } catch {
    // ignore
  }
  return null;
}

const ENGINE_SPECS: EngineSpec[] = [
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    binaries: isWin ? ['ffmpeg.exe'] : ['ffmpeg'],
    versionArgs: ['-version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', 'ffmpeg', 'bin', 'ffmpeg.exe'),
            'C:\\ffmpeg\\bin\\ffmpeg.exe',
            path.join(programFiles, 'ffmpeg', 'bin', 'ffmpeg.exe'),
          ]
        : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'],
    fallbackNote: 'Required for video/audio processing and stream remuxing',
  },
  {
    id: 'ffprobe',
    name: 'FFprobe',
    binaries: isWin ? ['ffprobe.exe'] : ['ffprobe'],
    versionArgs: ['-version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', 'ffmpeg', 'bin', 'ffprobe.exe'),
            'C:\\ffmpeg\\bin\\ffprobe.exe',
            path.join(programFiles, 'ffmpeg', 'bin', 'ffprobe.exe'),
          ]
        : ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'],
  },
  {
    id: 'yt-dlp',
    name: 'yt-dlp',
    binaries: isWin ? ['yt-dlp.exe'] : ['yt-dlp'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', 'yt-dlp', 'yt-dlp.exe'),
            path.join(localAppData, 'Programs', 'Python', 'Python312', 'Scripts', 'yt-dlp.exe'),
            path.join(localAppData, 'Programs', 'Python', 'Python313', 'Scripts', 'yt-dlp.exe'),
            path.join(localAppData, 'Programs', 'Python', 'Python311', 'Scripts', 'yt-dlp.exe'),
          ]
        : ['/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp'],
    fallbackNote: 'Direct HTTP download works without yt-dlp',
  },
  {
    id: 'aria2c',
    name: 'aria2c',
    binaries: isWin ? ['aria2c.exe'] : ['aria2c'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', 'aria2', 'aria2c.exe'),
            path.join(programFiles, 'aria2', 'aria2c.exe'),
            'C:\\aria2\\aria2c.exe',
          ]
        : ['/opt/homebrew/bin/aria2c', '/usr/local/bin/aria2c', '/usr/bin/aria2c'],
    fallbackNote: 'Falls back to Node.js native HTTP/HTTPS multi-stream downloader',
  },
  {
    id: '7z',
    name: '7-Zip',
    binaries: isWin ? ['7z.exe', '7za.exe'] : ['7z', '7zz', '7za'],
    versionArgs: [],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', '7-Zip', '7z.exe'),
            path.join(programFiles, '7-Zip', '7z.exe'),
            path.join(programFilesX86, '7-Zip', '7z.exe'),
          ]
        : ['/opt/homebrew/bin/7z', '/usr/local/bin/7z', '/usr/bin/7z'],
    fallbackNote: 'Uses bundled 7zip-bin automatically when system 7z is missing',
  },
  {
    id: 'qpdf',
    name: 'qpdf',
    binaries: isWin ? ['qpdf.exe'] : ['qpdf'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [path.join(programFiles, 'qpdf', 'bin', 'qpdf.exe')]
        : ['/opt/homebrew/bin/qpdf', '/usr/local/bin/qpdf', '/usr/bin/qpdf'],
    fallbackNote: 'Most PDF ops run natively via pdf-lib; qpdf unlocks PDF encryption/compression',
  },
  {
    id: 'magick',
    name: 'ImageMagick',
    binaries: isWin ? ['magick.exe'] : ['magick', 'convert'],
    versionArgs: ['-version'],
    commonPaths: () =>
      isWin
        ? [path.join(programFiles, 'ImageMagick-7.1.1-Q16-HDRI', 'magick.exe')]
        : ['/opt/homebrew/bin/magick', '/usr/local/bin/magick', '/usr/bin/magick'],
    fallbackNote: 'Image studio uses bundled Sharp (libvips) natively',
  },
  {
    id: 'libreoffice',
    name: 'LibreOffice',
    binaries: isWin ? ['soffice.exe'] : ['soffice', 'libreoffice'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(programFiles, 'LibreOffice', 'program', 'soffice.exe'),
            path.join(programFilesX86, 'LibreOffice', 'program', 'soffice.exe'),
          ]
        : ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/usr/bin/soffice'],
    fallbackNote: 'Optional for DOCX/XLSX/PPTX → PDF conversions',
  },
  {
    id: 'pandoc',
    name: 'Pandoc',
    binaries: isWin ? ['pandoc.exe'] : ['pandoc'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Pandoc', 'pandoc.exe'),
            path.join(programFiles, 'Pandoc', 'pandoc.exe'),
          ]
        : ['/opt/homebrew/bin/pandoc', '/usr/local/bin/pandoc', '/usr/bin/pandoc'],
    fallbackNote: 'Markdown/HTML/JSON/CSV/YAML convert natively in Node.js',
  },
  {
    id: 'python',
    name: 'Python',
    binaries: isWin ? ['python.exe', 'python3.exe'] : ['python3', 'python'],
    versionArgs: ['--version'],
    commonPaths: () =>
      isWin
        ? [
            path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
            path.join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
            path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe'),
          ]
        : ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'],
  },
  {
    id: 'exiftool',
    name: 'ExifTool',
    binaries: isWin ? ['exiftool.exe'] : ['exiftool'],
    versionArgs: ['-ver'],
    commonPaths: () =>
      isWin
        ? [path.join(localAppData, 'Programs', 'exiftool', 'exiftool.exe'), 'C:\\exiftool\\exiftool.exe']
        : ['/opt/homebrew/bin/exiftool', '/usr/local/bin/exiftool', '/usr/bin/exiftool'],
    fallbackNote: 'Uses Sharp metadata stripping & ffprobe inspection as built-in fallback',
  },
];

async function findInPath(binaryName: string): Promise<string | null> {
  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    // Skip relative PATH entries (e.g. "."): resolving them against the
    // working directory would let a planted binary in a project folder be
    // executed at startup.
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, binaryName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function readVersion(binPath: string, args: string[]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binPath, args, {
      timeout: 5000,
      windowsHide: true,
    });
    const combined = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
    const firstLine = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (!firstLine) return null;
    return firstLine.slice(0, 90);
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    const text = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}`.trim();
    const firstLine = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return firstLine ? firstLine.slice(0, 90) : null;
  }
}

export class EngineManager {
  private cache: EnginesReport | null = null;

  async getReport(force = false): Promise<EnginesReport> {
    if (this.cache && !force) return this.cache;

    const engines = await Promise.all(
      ENGINE_SPECS.map(async (spec): Promise<EngineStatus> => {
        let foundPath: string | null = null;
        let source: EngineStatus['source'] = 'missing';

        const parseDateVer = (v: string | null): number[] => {
          if (!v) return [];
          const m = v.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\.(\d+))?/);
          if (!m) return [];
          return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0)];
        };
        const isNewerVer = (a: number[], b: number[]): boolean => {
          for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const av = a[i] ?? 0;
            const bv = b[i] ?? 0;
            if (av !== bv) return av > bv;
          }
          return false;
        };

        if (spec.id === 'yt-dlp') {
          const candidates: Array<{ p: string; src: EngineStatus['source'] }> = [];
          const seen = new Set<string>();
          for (const candidate of spec.commonPaths()) {
            try {
              const norm = path.resolve(candidate).toLowerCase();
              if (!seen.has(norm) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                seen.add(norm);
                candidates.push({ p: candidate, src: 'common-path' });
              }
            } catch {
              // ignore
            }
          }
          for (const bin of spec.binaries) {
            const hit = await findInPath(bin);
            if (hit) {
              const norm = path.resolve(hit).toLowerCase();
              if (!seen.has(norm)) {
                seen.add(norm);
                candidates.push({ p: hit, src: 'system-path' });
              }
            }
          }
          let bestVer: number[] = [];
          let bestVerStr: string | null = null;
          for (const c of candidates) {
            const verStr = await readVersion(c.p, spec.versionArgs);
            const parsed = parseDateVer(verStr);
            if (!foundPath || isNewerVer(parsed, bestVer)) {
              foundPath = c.p;
              source = c.src;
              bestVer = parsed;
              bestVerStr = verStr;
            }
          }
          if (foundPath) {
            return {
              id: spec.id,
              name: spec.name,
              installed: true,
              path: foundPath,
              version: bestVerStr,
              source,
              fallbackNote: spec.fallbackNote,
            };
          }
        } else {
          // Known install locations first: an arbitrary writable directory
          // early on PATH must not win over the real installation, since
          // startup probing executes whatever it finds.
          for (const candidate of spec.commonPaths()) {
            try {
              if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                foundPath = candidate;
                source = 'common-path';
                break;
              }
            } catch {
              // ignore
            }
          }

          if (!foundPath) {
            for (const bin of spec.binaries) {
              const hit = await findInPath(bin);
              if (hit) {
                foundPath = hit;
                source = 'system-path';
                break;
              }
            }
          }
        }

        if (!foundPath && spec.id === '7z') {
          const bundled = getBundled7z();
          if (bundled) {
            foundPath = bundled;
            source = 'bundled';
          }
        }

        if (!foundPath) {
          return {
            id: spec.id,
            name: spec.name,
            installed: false,
            path: null,
            version: null,
            source: 'missing',
            fallbackNote: spec.fallbackNote,
          };
        }

        const version = await readVersion(foundPath, spec.versionArgs);
        return {
          id: spec.id,
          name: spec.name,
          installed: true,
          path: foundPath,
          version,
          source,
          fallbackNote: spec.fallbackNote,
        };
      }),
    );

    const ffmpeg = engines.find((e) => e.id === 'ffmpeg');
    const gpuEncoders = await this.detectGpuEncoders(ffmpeg?.path ?? null);

    const bestVideoEncoder = this.pickBestEncoder(gpuEncoders, 'auto');

    this.cache = {
      engines,
      gpuEncoders,
      bestVideoEncoder,
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      checkedAt: Date.now(),
    };
    return this.cache;
  }

  getPath(id: BinaryEngineId): string | null {
    return this.cache?.engines.find((e) => e.id === id)?.path ?? null;
  }

  async resolvePath(id: BinaryEngineId): Promise<string | null> {
    if (!this.cache) await this.getReport(false);
    const cached = this.getPath(id);
    if (cached) {
      try {
        if (fs.existsSync(cached) && fs.statSync(cached).isFile()) return cached;
      } catch {
        // stale cache entry — fall through to a fresh probe
      }
      await this.getReport(true);
      return this.getPath(id);
    }
    return cached;
  }

  pickBestEncoder(
    gpuEncoders: GpuEncoderInfo[],
    preferred: 'auto' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox' | 'vaapi' | 'cpu',
  ): string {
    if (preferred === 'cpu') return 'libx264';
    const order =
      preferred === 'auto'
        ? ['nvidia', 'apple', 'intel', 'amd', 'vaapi']
        : [
            preferred === 'nvenc'
              ? 'nvidia'
              : preferred === 'qsv'
                ? 'intel'
                : preferred === 'amf'
                  ? 'amd'
                  : preferred === 'videotoolbox'
                    ? 'apple'
                    : 'vaapi',
          ];

    for (const vendor of order) {
      const info = gpuEncoders.find((g) => g.vendor === vendor && g.available);
      if (info && info.encoders.length > 0) {
        const h264 = info.encoders.find((e) => e.startsWith('h264_'));
        return h264 ?? info.encoders[0];
      }
    }
    return 'libx264';
  }

  private async detectGpuEncoders(ffmpegPath: string | null): Promise<GpuEncoderInfo[]> {
    const cpuEntry: GpuEncoderInfo = {
      vendor: 'cpu',
      name: 'CPU Software (libx264 / libx265 / libaom)',
      encoders: ['libx264', 'libx265', 'libvpx-vp9'],
      available: Boolean(ffmpegPath),
    };

    if (!ffmpegPath) return [cpuEntry];

    try {
      const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], {
        timeout: 6000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });

      const lines = stdout.split(/\r?\n/);
      const found = new Set<string>();
      for (const line of lines) {
        const m = line.match(/^\s*V[A-Z.]{5}\s+(\S+)/);
        if (m) found.add(m[1]);
      }

      const pick = (suffix: string) =>
        ['h264_', 'hevc_', 'av1_'].map((p) => `${p}${suffix}`).filter((e) => found.has(e));

      const nvenc = pick('nvenc');
      const qsv = pick('qsv');
      const amf = pick('amf');
      const vt = pick('videotoolbox');
      const vaapi = pick('vaapi');

      const result: GpuEncoderInfo[] = [];
      if (nvenc.length > 0) {
        result.push({ vendor: 'nvidia', name: 'NVIDIA NVENC', encoders: nvenc, available: true });
      }
      if (qsv.length > 0) {
        result.push({ vendor: 'intel', name: 'Intel Quick Sync (QSV)', encoders: qsv, available: true });
      }
      if (amf.length > 0) {
        result.push({ vendor: 'amd', name: 'AMD AMF', encoders: amf, available: true });
      }
      if (vt.length > 0) {
        result.push({ vendor: 'apple', name: 'Apple VideoToolbox', encoders: vt, available: true });
      }
      if (vaapi.length > 0) {
        result.push({ vendor: 'vaapi', name: 'VAAPI Hardware', encoders: vaapi, available: true });
      }
      result.push(cpuEntry);
      return result;
    } catch {
      return [cpuEntry];
    }
  }

  getDiskInfo(targetPath?: string): DiskStorageInfo {
    const fallback = process.platform === 'win32' ? 'C:\\' : '/';
    const resolved = targetPath && fs.existsSync(targetPath) ? targetPath : fallback;
    try {
      const stats = fs.statfsSync(resolved);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const gb = 1024 ** 3;
      return {
        path: resolved,
        totalBytes,
        freeBytes,
        usedBytes,
        freeGb: Math.round((freeBytes / gb) * 10) / 10,
        totalGb: Math.round((totalBytes / gb) * 10) / 10,
        usedPercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
      };
    } catch {
      return {
        path: resolved,
        totalBytes: 0,
        freeBytes: 0,
        usedBytes: 0,
        freeGb: 0,
        totalGb: 0,
        usedPercent: 0,
      };
    }
  }
}

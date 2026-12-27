import type { AccentSwatchId, ThemeId, UiDensity } from './themes';

// ── Navigation / Route IDs ─────────────────────────────────────────────────
export type ToolRouteId =
  | 'home'
  | 'downloader'
  | 'sniffer'
  | 'converters'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'image'
  | 'files'
  | 'dev'
  | 'security'
  | 'network'
  | 'pipelines'
  | 'queue'
  | 'settings';

export interface NavEventPayload {
  route: ToolRouteId;
  subTool?: string;
  initialInput?: string;
}

// ── Settings & Store ───────────────────────────────────────────────────────
export interface AppSettings {
  theme: ThemeId;
  accent: AccentSwatchId;
  glassmorphism: boolean;
  density: UiDensity;
  followSystemTheme: boolean;
  downloadDir: string;
  tempDir: string;
  maxConcurrentJobs: number;
  maxDownloadConnections: number;
  speedLimitKBps: number; // 0 = unlimited
  proxyUrl: string;
  userAgent: string;
  useHardwareAccel: boolean;
  preferredGpuEncoder: 'auto' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox' | 'vaapi' | 'cpu';
  embedChapters: boolean;
  embedSubtitles: boolean;
  embedThumbnail: boolean;
  removeSponsors: boolean;
  autoCleanTempDays: number;
  minimizeToTray: boolean;
  showNotifications: boolean;
  extensionBridgePort: number;
  extensionBridgeEnabled: boolean;
  globalShortcut: string;
  defaultOutputFormat: string;
  cookiesFilePath: string;
}

export interface WatchFolder {
  id: string;
  path: string;
  enabled: boolean;
  filePattern: string; // e.g. "*.png;*.jpg" or "*"
  action: 'convert-webp' | 'convert-mp4' | 'compress-pdf' | 'extract-archive' | 'run-pipeline' | 'strip-exif';
  pipelineId?: string;
  outputDir?: string;
  deleteOriginal: boolean;
  processedCount: number;
  lastTriggeredAt?: number;
}

export interface HistoryEntry {
  id: string;
  kind: 'download' | 'convert' | 'pdf' | 'video' | 'audio' | 'image' | 'file' | 'security' | 'pipeline';
  title: string;
  source?: string;
  outputPath?: string;
  status: 'completed' | 'failed' | 'cancelled';
  sizeBytes?: number;
  durationMs?: number;
  timestamp: number;
}

export interface PresetEntry {
  id: string;
  name: string;
  category: 'downloader' | 'video' | 'audio' | 'image' | 'pdf' | 'converter';
  config: Record<string, unknown>;
  createdAt: number;
}

export interface BookmarkEntry {
  id: string;
  title: string;
  url: string;
  createdAt: number;
}

// ── Engines & System ───────────────────────────────────────────────────────
export type BinaryEngineId =
  | 'ffmpeg'
  | 'ffprobe'
  | 'yt-dlp'
  | 'aria2c'
  | '7z'
  | 'qpdf'
  | 'magick'
  | 'libreoffice'
  | 'pandoc'
  | 'python'
  | 'exiftool';

export interface EngineStatus {
  id: BinaryEngineId;
  name: string;
  installed: boolean;
  path: string | null;
  version: string | null;
  source: 'system-path' | 'common-path' | 'bundled' | 'missing';
  fallbackNote?: string;
}

export interface GpuEncoderInfo {
  vendor: 'nvidia' | 'intel' | 'amd' | 'apple' | 'vaapi' | 'cpu';
  name: string;
  encoders: string[]; // e.g. ['h264_nvenc', 'hevc_nvenc', 'av1_nvenc']
  available: boolean;
}

export interface EnginesReport {
  engines: EngineStatus[];
  gpuEncoders: GpuEncoderInfo[];
  bestVideoEncoder: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  checkedAt: number;
}

export interface DiskStorageInfo {
  path: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  freeGb: number;
  totalGb: number;
  usedPercent: number;
}

// ── Queue ──────────────────────────────────────────────────────────────────
export type QueueJobKind =
  | 'download'
  | 'convert'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'image'
  | 'archive'
  | 'security'
  | 'pipeline'
  | 'watch';

export type QueueJobStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface QueueJob {
  id: string;
  kind: QueueJobKind;
  title: string;
  subtitle?: string;
  source?: string;
  outputPath?: string;
  outputDir?: string;
  formatLabel?: string;
  engineLabel?: string;
  status: QueueJobStatus;
  priority: number; // higher runs earlier
  progress: number; // 0..100
  speedBytesPerSec?: number;
  speedLabel?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  etaSeconds?: number;
  etaLabel?: string;
  error?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  meta?: Record<string, unknown>;
}

export interface QueueSnapshot {
  jobs: QueueJob[];
  activeCount: number;
  pendingCount: number;
  completedCount: number;
  failedCount: number;
  totalSpeedBytesPerSec: number;
  maxConcurrent: number;
}

// ── Downloader & Sniffer ───────────────────────────────────────────────────
export interface DownloadFormat {
  formatId: string;
  ext: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  abr?: number;
  tbr?: number;
  filesize?: number;
  filesizeApprox?: number;
  note?: string;
  hasVideo: boolean;
  hasAudio: boolean;
  label: string;
  url?: string;
}

export interface MediaPreviewResult {
  streamUrl?: string;
  audioUrl?: string;
  embedUrl?: string;
  mimeType?: string;
  title?: string;
  duration?: number;
  videoId?: string;
}

export interface MediaSearchEntry {
  id: string;
  title: string;
  url: string;
  duration?: number;
  thumbnail?: string;
  uploader?: string;
  videoId?: string;
}

export interface CookiesStatus {
  present: boolean;
  lineCount: number;
  path: string;
}

export interface PlexoAdapterInfo {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  kind: 'ethernet' | 'wifi' | 'usb' | 'adapter';
}

export interface PlexoAdapterConfig {
  address: string;
  name: string;
  enabled: boolean;
  speedLimitKBps?: number;
  dataCapMB?: number;
}

export interface PlexoDownloadRequest {
  url: string;
  outputDir?: string;
  filename?: string;
  adapters: PlexoAdapterConfig[];
  chunkSizeMB?: number;
  workersPerAdapter?: number;
}

export interface MediaInfo {
  id: string;
  url: string;
  title: string;
  uploader?: string;
  channel?: string;
  extractor?: string;
  platform?: string;
  videoId?: string;
  previewUrl?: string;
  duration?: number;
  durationLabel?: string;
  thumbnail?: string;
  description?: string;
  viewCount?: number;
  uploadDate?: string;
  isPlaylist?: boolean;
  playlistCount?: number;
  entries?: Array<{
    id: string;
    title: string;
    url: string;
    duration?: number;
    thumbnail?: string;
    uploader?: string;
    videoId?: string;
  }>;
  formats: DownloadFormat[];
  subtitles?: string[];
  chaptersCount?: number;
  bestSizeBytes?: number;
  has4K?: boolean;
  hasHdr?: boolean;
}

export interface DownloadRequest {
  url: string;
  title?: string;
  outputDir?: string;
  formatId?: string;
  mode?: 'video' | 'audio' | 'subtitle' | 'thumbnail' | 'direct';
  container?: 'mp4' | 'mkv' | 'webm' | 'mp3' | 'flac' | 'wav' | 'm4a' | 'opus' | 'srt' | 'vtt';
  qualityLabel?: string;
  embedChapters?: boolean;
  embedSubtitles?: boolean;
  embedThumbnail?: boolean;
  removeSponsors?: boolean;
  videoOnly?: boolean;
  overwrite?: boolean;
  clipStart?: string;
  clipEnd?: string;
  connections?: number;
  speedLimitKBps?: number;
  cookiesFilePath?: string;
  playlistItems?: string;
}

export interface SniffedMediaItem {
  id: string;
  url: string;
  pageUrl?: string;
  pageTitle?: string;
  filename: string;
  mimeType: string;
  mediaType: 'video' | 'audio' | 'stream' | 'image' | 'subtitle' | 'document' | 'other';
  ext: string;
  sizeBytes?: number;
  resolution?: string;
  isM3u8?: boolean;
  isMpd?: boolean;
  headers?: Record<string, string>;
  source: 'webview' | 'extension' | 'manual';
  detectedAt: number;
}

export interface ExtensionBridgeStatus {
  running: boolean;
  port: number;
  host: string;
  token: string;
  connectedClients: number;
  receivedCount: number;
  lastEventAt?: number;
  extensionPath?: string;
}

// ── Conversion & Media Ops ─────────────────────────────────────────────────
export interface ConversionTask {
  inputPaths: string[];
  targetFormat: string;
  outputDir?: string;
  category?: 'auto' | 'video' | 'audio' | 'image' | 'document' | 'data' | 'archive';
  quality?: number; // 1..100
  preset?: string;
  useGpu?: boolean;
  preserveMetadata?: boolean;
  overwrite?: boolean;
  options?: Record<string, unknown>;
}

export interface OpResult {
  ok: boolean;
  outputPath?: string;
  outputPaths?: string[];
  jobId?: string;
  message?: string;
  error?: string;
  sizeBytes?: number;
  meta?: Record<string, unknown>;
}

export type PdfOperation =
  | 'merge'
  | 'split'
  | 'compress'
  | 'rotate'
  | 'reorder'
  | 'extract-pages'
  | 'delete-pages'
  | 'watermark'
  | 'page-numbers'
  | 'protect'
  | 'unlock'
  | 'metadata-view'
  | 'metadata-edit'
  | 'images-to-pdf'
  | 'pdf-to-images'
  | 'extract-text'
  | 'flatten';

export interface PdfOpRequest {
  operation: PdfOperation;
  inputPaths: string[];
  outputPath?: string;
  outputDir?: string;
  pages?: string; // e.g. "1-3,5"
  rotation?: 90 | 180 | 270;
  order?: number[]; // 1-indexed page order
  watermarkText?: string;
  watermarkOpacity?: number;
  watermarkSize?: number;
  password?: string;
  ownerPassword?: string;
  compressionLevel?: 'low' | 'medium' | 'high';
  metadata?: {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string[];
  };
  pageNumberPosition?: 'bottom-center' | 'bottom-right' | 'top-right';
  imageFormat?: 'png' | 'jpeg';
  dpi?: number;
}

export type VideoOperation =
  | 'probe'
  | 'compress'
  | 'trim'
  | 'concat'
  | 'resize'
  | 'convert'
  | 'extract-audio'
  | 'mute'
  | 'speed'
  | 'rotate'
  | 'to-gif'
  | 'burn-subtitles'
  | 'extract-subtitles'
  | 'watermark'
  | 'screenshot'
  | 'thumbnails'
  | 'reverse'
  | 'crop';

export interface VideoOpRequest {
  operation: VideoOperation;
  inputPaths: string[];
  outputPath?: string;
  outputDir?: string;
  format?: string;
  codec?: 'auto' | 'h264' | 'hevc' | 'av1' | 'vp9' | 'copy';
  useGpu?: boolean;
  crf?: number;
  targetSizeMb?: number;
  bitrateKbps?: number;
  width?: number;
  height?: number;
  fps?: number;
  startTime?: string;
  endTime?: string;
  speed?: number; // 0.25..4
  rotation?: 90 | 180 | 270;
  flip?: 'none' | 'hflip' | 'vflip';
  subtitlePath?: string;
  watermarkPath?: string;
  watermarkPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
  cropRect?: { x: number; y: number; w: number; h: number };
  gifWidth?: number;
  gifFps?: number;
  screenshotTime?: string;
}

export type AudioOperation =
  | 'probe'
  | 'convert'
  | 'trim'
  | 'merge'
  | 'normalize'
  | 'volume'
  | 'fade'
  | 'speed-pitch'
  | 'eq'
  | 'denoise'
  | 'silence-remove'
  | 'extract-channels'
  | 'id3-read'
  | 'id3-write'
  | 'waveform'
  | 'ringtone';

export interface AudioOpRequest {
  operation: AudioOperation;
  inputPaths: string[];
  outputPath?: string;
  outputDir?: string;
  format?: 'mp3' | 'flac' | 'wav' | 'm4a' | 'ogg' | 'opus' | 'aac';
  bitrateKbps?: number;
  sampleRate?: number;
  channels?: 1 | 2;
  startTime?: string;
  endTime?: string;
  targetLufs?: number;
  gainDb?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  tempo?: number;
  eqPreset?: 'flat' | 'bass-boost' | 'vocal' | 'treble' | 'podcast' | 'night';
  eqBands?: number[];
  silenceDb?: number;
  silenceDurationSec?: number;
  tags?: {
    title?: string;
    artist?: string;
    album?: string;
    year?: string;
    genre?: string;
    track?: string;
  };
}

export type ImageOperation =
  | 'probe'
  | 'convert'
  | 'resize'
  | 'crop'
  | 'rotate-flip'
  | 'compress'
  | 'watermark'
  | 'strip-exif'
  | 'read-exif'
  | 'blur-region'
  | 'filter'
  | 'favicon-pack'
  | 'palette'
  | 'sprite-sheet'
  | 'ico';

export interface ImageOpRequest {
  operation: ImageOperation;
  inputPaths: string[];
  outputPath?: string;
  outputDir?: string;
  format?: 'png' | 'jpeg' | 'webp' | 'avif' | 'tiff' | 'gif' | 'bmp' | 'ico';
  quality?: number;
  width?: number;
  height?: number;
  fit?: 'cover' | 'contain' | 'fill' | 'inside' | 'outside';
  maintainAspect?: boolean;
  cropRect?: { left: number; top: number; width: number; height: number };
  rotateAngle?: number;
  flipH?: boolean;
  flipV?: boolean;
  grayscale?: boolean;
  blurSigma?: number;
  sharpen?: boolean;
  brightness?: number;
  saturation?: number;
  watermarkText?: string;
  watermarkImagePath?: string;
  watermarkOpacity?: number;
  watermarkPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
  targetSizeKb?: number;
}

// ── Files & Archives ───────────────────────────────────────────────────────
export type ArchiveOperation =
  | 'create'
  | 'extract'
  | 'list'
  | 'test'
  | 'bulk-rename'
  | 'find-duplicates'
  | 'folder-size'
  | 'split-file'
  | 'join-file'
  | 'empty-folders'
  | 'checksum-tree';

export interface ArchiveRequest {
  operation: ArchiveOperation;
  inputPaths: string[];
  outputPath?: string;
  outputDir?: string;
  format?: 'zip' | '7z' | 'tar' | 'gzip';
  compressionLevel?: 0 | 1 | 3 | 5 | 7 | 9;
  password?: string;
  renameRules?: {
    prefix?: string;
    suffix?: string;
    find?: string;
    replace?: string;
    useRegex?: boolean;
    caseMode?: 'keep' | 'lower' | 'upper' | 'title' | 'kebab' | 'snake';
    sequenceStart?: number;
    sequencePad?: number;
    dryRun?: boolean;
  };
  splitSizeMb?: number;
  minSizeBytes?: number;
  algorithm?: 'md5' | 'sha1' | 'sha256' | 'sha512';
}

export interface DuplicateGroup {
  hash: string;
  sizeBytes: number;
  files: string[];
}

export interface FolderSizeNode {
  path: string;
  name: string;
  sizeBytes: number;
  fileCount: number;
  isDir: boolean;
  children?: FolderSizeNode[];
}

export interface RenamePreviewItem {
  oldPath: string;
  newPath: string;
  oldName: string;
  newName: string;
  conflict: boolean;
}

// ── Security & Privacy ─────────────────────────────────────────────────────
export type SecurityOperation =
  | 'hash-text'
  | 'hash-file'
  | 'verify-checksum'
  | 'encrypt-file'
  | 'decrypt-file'
  | 'encrypt-text'
  | 'decrypt-text'
  | 'shred-file'
  | 'strip-metadata'
  | 'inspect-metadata'
  | 'password-gen'
  | 'hmac';

export interface SecurityRequest {
  operation: SecurityOperation;
  inputPaths?: string[];
  outputPath?: string;
  text?: string;
  secret?: string;
  expectedHash?: string;
  algorithm?: 'md5' | 'sha1' | 'sha256' | 'sha512';
  shredPasses?: number;
  passwordLength?: number;
  includeUpper?: boolean;
  includeLower?: boolean;
  includeNumbers?: boolean;
  includeSymbols?: boolean;
  excludeAmbiguous?: boolean;
  passphraseWords?: number;
}

// ── Network / LAN Share / QR ───────────────────────────────────────────────
export interface NetworkServerStatus {
  running: boolean;
  port: number;
  host: string;
  urls: string[];
  sharedDir: string;
  allowUpload: boolean;
  pinEnabled: boolean;
  pin?: string;
  qrDataUrl?: string;
  requestCount: number;
  filesCount: number;
}

export interface LanInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  family: string;
}

export interface QrGenerateRequest {
  text: string;
  size?: number;
  margin?: number;
  errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
  darkColor?: string;
  lightColor?: string;
  format?: 'png-data-url' | 'svg';
}

// ── Pipelines (Node Automation) ────────────────────────────────────────────
export interface PipelineNodeData {
  label: string;
  kind: 'trigger' | 'video' | 'audio' | 'image' | 'pdf' | 'file' | 'security' | 'output' | 'condition';
  operation: string;
  params: Record<string, unknown>;
}

export interface PipelineGraph {
  id: string;
  name: string;
  description?: string;
  nodes: Array<{
    id: string;
    type: string;
    position: { x: number; y: number };
    data: PipelineNodeData;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }>;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  runCount: number;
}

export interface PipelineRunResult {
  ok: boolean;
  pipelineId: string;
  steps: Array<{
    nodeId: string;
    label: string;
    status: 'completed' | 'failed' | 'skipped';
    durationMs: number;
    outputPaths: string[];
    error?: string;
  }>;
  finalOutputs: string[];
  totalDurationMs: number;
}

// ── Dialog Options ─────────────────────────────────────────────────────────
export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface OpenDialogOptions {
  title?: string;
  filters?: FileFilter[];
  defaultPath?: string;
}

export interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: FileFilter[];
}

// ── IPC Channel Map ────────────────────────────────────────────────────────
export const IPC = {
  // Core
  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',
  SETTINGS_RESET: 'settings:reset',
  HISTORY_GET: 'history:get',
  HISTORY_CLEAR: 'history:clear',
  PRESETS_GET: 'presets:get',
  PRESETS_SAVE: 'presets:save',
  PRESETS_DELETE: 'presets:delete',
  BOOKMARKS_GET: 'bookmarks:get',
  BOOKMARKS_SAVE: 'bookmarks:save',
  BOOKMARKS_DELETE: 'bookmarks:delete',

  // Engines & System
  ENGINES_GET: 'engines:get',
  ENGINES_REFRESH: 'engines:refresh',
  DISK_INFO: 'disk:info',
  APP_INFO: 'app:info',
  APP_THEME_CHANGED: 'app:theme-changed',
  TEMP_CLEAN: 'temp:clean',
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_IS_MAXIMIZED: 'window:is-maximized',

  // Dialogs & Shell
  DIALOG_OPEN_FILE: 'dialog:open-file',
  DIALOG_OPEN_FILES: 'dialog:open-files',
  DIALOG_OPEN_FOLDER: 'dialog:open-folder',
  DIALOG_SAVE_FILE: 'dialog:save-file',
  SHELL_SHOW_IN_FOLDER: 'shell:show-in-folder',
  SHELL_OPEN_PATH: 'shell:open-path',
  SHELL_OPEN_EXTERNAL: 'shell:open-external',
  CLIPBOARD_READ: 'clipboard:read',
  CLIPBOARD_WRITE: 'clipboard:write',
  FS_READ_TEXT: 'fs:read-text',
  FS_WRITE_TEXT: 'fs:write-text',
  FS_STAT: 'fs:stat',
  FS_LIST_DIR: 'fs:list-dir',

  // Queue
  QUEUE_GET: 'queue:get',
  QUEUE_PAUSE: 'queue:pause',
  QUEUE_RESUME: 'queue:resume',
  QUEUE_CANCEL: 'queue:cancel',
  QUEUE_RETRY: 'queue:retry',
  QUEUE_REMOVE: 'queue:remove',
  QUEUE_CLEAR_FINISHED: 'queue:clear-finished',
  QUEUE_SET_CONCURRENCY: 'queue:set-concurrency',
  QUEUE_UPDATED: 'queue:updated',

  // Downloader
  DL_ANALYZE: 'downloader:analyze',
  DL_START: 'downloader:start',
  DL_DIRECT: 'downloader:direct',
  DL_UPDATE_YTDLP: 'downloader:update-ytdlp',
  DL_CHECK_URL: 'downloader:check-url',
  DL_SEARCH: 'downloader:search',
  DL_EXTRACT_URLS: 'downloader:extract-urls',
  DL_PREVIEW_STREAM: 'downloader:preview-stream',
  DL_COOKIES_STATUS: 'downloader:cookies-status',
  DL_COOKIES_SAVE: 'downloader:cookies-save',
  DL_COOKIES_CLEAR: 'downloader:cookies-clear',
  DL_BUNDLE_ZIP: 'downloader:bundle-zip',
  DL_NET_INTERFACES: 'downloader:net-interfaces',
  DL_PLEXO_START: 'downloader:plexo-start',

  // Sniffer & Extension Bridge
  SNIFFER_LIST: 'sniffer:list',
  SNIFFER_ADD: 'sniffer:add',
  SNIFFER_CLEAR: 'sniffer:clear',
  SNIFFER_REMOVE: 'sniffer:remove',
  SNIFFER_DOWNLOAD: 'sniffer:download',
  SNIFFER_DETECTED: 'sniffer:detected',
  EXT_BRIDGE_STATUS: 'ext-bridge:status',
  EXT_BRIDGE_START: 'ext-bridge:start',
  EXT_BRIDGE_STOP: 'ext-bridge:stop',
  EXT_BRIDGE_REGEN_TOKEN: 'ext-bridge:regen-token',
  EXT_BRIDGE_EXPORT_PATH: 'ext-bridge:export-path',

  // Media & Converters
  CONVERTER_RUN: 'converter:run',
  VIDEO_OP: 'video:op',
  AUDIO_OP: 'audio:op',
  IMAGE_OP: 'image:op',
  MEDIA_PROBE: 'media:probe',

  // PDF
  PDF_OP: 'pdf:op',

  // Files & Archives
  FILES_OP: 'files:op',

  // Security
  SECURITY_OP: 'security:op',

  // Network & QR
  NETWORK_SERVER_STATUS: 'network:server-status',
  NETWORK_SERVER_START: 'network:server-start',
  NETWORK_SERVER_STOP: 'network:server-stop',
  NETWORK_INTERFACES: 'network:interfaces',
  NETWORK_QR_GENERATE: 'network:qr-generate',
  NETWORK_PORT_CHECK: 'network:port-check',

  // Pipelines
  PIPELINES_LIST: 'pipelines:list',
  PIPELINES_SAVE: 'pipelines:save',
  PIPELINES_DELETE: 'pipelines:delete',
  PIPELINES_RUN: 'pipelines:run',

  // Watch Folders
  WATCH_LIST: 'watch:list',
  WATCH_ADD: 'watch:add',
  WATCH_UPDATE: 'watch:update',
  WATCH_REMOVE: 'watch:remove',
  WATCH_TRIGGERED: 'watch:triggered',

  // Events
  NAVIGATE: 'event:navigate',
  TOAST: 'event:toast',
} as const;

export interface ToastPayload {
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
}

export interface FileStatInfo {
  path: string;
  name: string;
  sizeBytes: number;
  isDir: boolean;
  isFile: boolean;
  ext: string;
  modifiedAt: number;
  createdAt: number;
}

// ── Public Preload API (window.omnibox) ────────────────────────────────────
export interface OmniBoxAPI {
  // Core
  settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
    reset(): Promise<AppSettings>;
  };
  history: {
    get(limit?: number): Promise<HistoryEntry[]>;
    clear(): Promise<boolean>;
  };
  presets: {
    get(category?: PresetEntry['category']): Promise<PresetEntry[]>;
    save(entry: Omit<PresetEntry, 'id' | 'createdAt'> & { id?: string }): Promise<PresetEntry>;
    delete(id: string): Promise<boolean>;
  };
  bookmarks: {
    get(): Promise<BookmarkEntry[]>;
    save(entry: { title: string; url: string }): Promise<BookmarkEntry>;
    delete(id: string): Promise<boolean>;
  };

  // Engines & System
  engines: {
    get(): Promise<EnginesReport>;
    refresh(): Promise<EnginesReport>;
  };
  system: {
    diskInfo(targetPath?: string): Promise<DiskStorageInfo>;
    appInfo(): Promise<{ name: string; version: string; platform: string; arch: string; userData: string }>;
    cleanTemp(): Promise<{ removedFiles: number; freedBytes: number }>;
    windowMinimize(): void;
    windowMaximize(): void;
    windowClose(): void;
    isWindowMaximized(): Promise<boolean>;
  };

  // Dialogs & Shell
  dialog: {
    openFile(opts?: OpenDialogOptions): Promise<string | null>;
    openFiles(opts?: OpenDialogOptions): Promise<string[]>;
    openFolder(opts?: OpenDialogOptions): Promise<string | null>;
    saveFile(opts?: SaveDialogOptions): Promise<string | null>;
  };
  shell: {
    showItemInFolder(targetPath: string): Promise<boolean>;
    openPath(targetPath: string): Promise<string>;
    openExternal(url: string): Promise<boolean>;
  };
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<boolean>;
  };
  fs: {
    readText(filePath: string): Promise<string>;
    writeText(filePath: string, content: string): Promise<boolean>;
    stat(filePath: string): Promise<FileStatInfo | null>;
    listDir(dirPath: string): Promise<FileStatInfo[]>;
    getPathForFile(file: unknown): string;
  };

  // Queue
  queue: {
    get(): Promise<QueueSnapshot>;
    pause(jobId: string): Promise<boolean>;
    resume(jobId: string): Promise<boolean>;
    cancel(jobId: string): Promise<boolean>;
    retry(jobId: string): Promise<boolean>;
    remove(jobId: string): Promise<boolean>;
    clearFinished(): Promise<number>;
    setConcurrency(limit: number): Promise<number>;
    onUpdated(cb: (snapshot: QueueSnapshot) => void): () => void;
  };

  // Downloader
  downloader: {
    analyze(url: string): Promise<MediaInfo>;
    start(req: DownloadRequest): Promise<OpResult>;
    directDownload(url: string, outputDir?: string, filename?: string): Promise<OpResult>;
    updateYtdlp(): Promise<OpResult>;
    isSupportedUrl(url: string): Promise<boolean>;
    search(query: string, opts?: { officialAudioOnly?: boolean; limit?: number }): Promise<MediaSearchEntry[]>;
    extractUrls(text: string): Promise<string[]>;
    getPreviewStream(url: string): Promise<MediaPreviewResult>;
    cookiesStatus(): Promise<CookiesStatus>;
    cookiesSave(content: string): Promise<{ ok: boolean; lineCount: number }>;
    cookiesClear(): Promise<boolean>;
    bundleZip(filePaths: string[], outputPath?: string): Promise<OpResult>;
    getNetInterfaces(): Promise<PlexoAdapterInfo[]>;
    startPlexo(req: PlexoDownloadRequest): Promise<OpResult>;
  };

  // Sniffer & Extension Bridge
  sniffer: {
    list(): Promise<SniffedMediaItem[]>;
    add(item: Omit<SniffedMediaItem, 'id' | 'detectedAt'>): Promise<SniffedMediaItem>;
    remove(id: string): Promise<boolean>;
    clear(): Promise<boolean>;
    download(item: SniffedMediaItem, outputDir?: string): Promise<OpResult>;
    onDetected(cb: (item: SniffedMediaItem) => void): () => void;
  };
  extensionBridge: {
    status(): Promise<ExtensionBridgeStatus>;
    start(port?: number): Promise<ExtensionBridgeStatus>;
    stop(): Promise<ExtensionBridgeStatus>;
    regenerateToken(): Promise<ExtensionBridgeStatus>;
    getExtensionPath(): Promise<string>;
  };

  // Media & Converters
  converter: {
    run(task: ConversionTask): Promise<OpResult>;
  };
  video: {
    run(req: VideoOpRequest): Promise<OpResult>;
  };
  audio: {
    run(req: AudioOpRequest): Promise<OpResult>;
  };
  image: {
    run(req: ImageOpRequest): Promise<OpResult>;
  };
  media: {
    probe(filePath: string): Promise<Record<string, unknown>>;
  };

  // PDF
  pdf: {
    run(req: PdfOpRequest): Promise<OpResult>;
  };

  // Files & Archives
  files: {
    run(req: ArchiveRequest): Promise<OpResult>;
  };

  // Security
  security: {
    run(req: SecurityRequest): Promise<OpResult>;
  };

  // Network & QR
  network: {
    serverStatus(): Promise<NetworkServerStatus>;
    serverStart(opts: { dir: string; port?: number; allowUpload?: boolean; pin?: string }): Promise<NetworkServerStatus>;
    serverStop(): Promise<NetworkServerStatus>;
    interfaces(): Promise<LanInterfaceInfo[]>;
    generateQr(req: QrGenerateRequest): Promise<{ ok: boolean; data: string; error?: string }>;
    checkPort(host: string, port: number): Promise<{ open: boolean; latencyMs?: number; error?: string }>;
  };

  // Pipelines
  pipelines: {
    list(): Promise<PipelineGraph[]>;
    save(pipeline: Omit<PipelineGraph, 'createdAt' | 'updatedAt' | 'runCount'> & { createdAt?: number; runCount?: number }): Promise<PipelineGraph>;
    delete(id: string): Promise<boolean>;
    run(id: string, inputPaths: string[]): Promise<PipelineRunResult>;
  };

  // Watch Folders
  watchFolders: {
    list(): Promise<WatchFolder[]>;
    add(folder: Omit<WatchFolder, 'id' | 'processedCount'>): Promise<WatchFolder>;
    update(id: string, patch: Partial<WatchFolder>): Promise<WatchFolder | null>;
    remove(id: string): Promise<boolean>;
    onTriggered(cb: (payload: { folderId: string; filePath: string; action: string }) => void): () => void;
  };

  // Events
  onNavigate(cb: (payload: NavEventPayload) => void): () => void;
  onToast(cb: (payload: ToastPayload) => void): () => void;
  onSystemThemeChange(cb: (isDark: boolean) => void): () => void;
}

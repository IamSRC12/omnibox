import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AppSettings,
  BookmarkEntry,
  HistoryEntry,
  PipelineGraph,
  PresetEntry,
  QueueJob,
  WatchFolder,
} from '../shared/ipc-schema';

export interface StoreSchema {
  settings: AppSettings;
  history: HistoryEntry[];
  presets: PresetEntry[];
  watchFolders: WatchFolder[];
  pipelines: PipelineGraph[];
  bookmarks: BookmarkEntry[];
  queueJobs: QueueJob[];
  extensionBridgeToken: string;
}

export function getDefaultSettings(): AppSettings {
  const downloads = (() => {
    try {
      return app.getPath('downloads');
    } catch {
      return path.join(os.homedir(), 'Downloads');
    }
  })();

  const tempDir = path.join(os.tmpdir(), 'omnibox-temp');

  return {
    theme: 'midnight-slate',
    accent: 'indigo',
    glassmorphism: true,
    density: 'comfortable',
    followSystemTheme: false,
    downloadDir: path.join(downloads, 'OmniBox'),
    tempDir,
    maxConcurrentJobs: 3,
    maxDownloadConnections: 8,
    speedLimitKBps: 0,
    proxyUrl: '',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    useHardwareAccel: true,
    preferredGpuEncoder: 'auto',
    embedChapters: true,
    embedSubtitles: false,
    embedThumbnail: true,
    removeSponsors: false,
    autoCleanTempDays: 7,
    minimizeToTray: false,
    showNotifications: true,
    extensionBridgePort: 48291,
    extensionBridgeEnabled: true,
    globalShortcut: 'CommandOrControl+Shift+O',
    defaultOutputFormat: 'mp4',
    cookiesFilePath: '',
  };
}

function getDefaultData(): StoreSchema {
  return {
    settings: getDefaultSettings(),
    history: [],
    presets: [],
    watchFolders: [],
    pipelines: [],
    bookmarks: [
      {
        id: 'bm-1',
        title: 'Big Buck Bunny (Demo MP4)',
        url: 'https://test-videos.co.uk/bigbuckbunny/mp4-h264',
        createdAt: Date.now(),
      },
    ],
    queueJobs: [],
    extensionBridgeToken: crypto.randomBytes(16).toString('hex'),
  };
}

export class AppStore {
  private filePath: string;
  private data: StoreSchema;

  constructor(customPath?: string) {
    const userData = (() => {
      try {
        return app.getPath('userData');
      } catch {
        return path.join(os.homedir(), '.omnibox');
      }
    })();
    this.filePath = customPath ?? path.join(userData, 'omnibox-store.json');
    this.data = this.load();
  }

  private load(): StoreSchema {
    const defaults = getDefaultData();
    try {
      if (!fs.existsSync(this.filePath)) {
        this.persist(defaults);
        return defaults;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      const mergedSettings = { ...defaults.settings, ...(parsed.settings ?? {}) };
      if (typeof mergedSettings.maxConcurrentJobs !== 'number' || !Number.isFinite(mergedSettings.maxConcurrentJobs)) {
        mergedSettings.maxConcurrentJobs = defaults.settings.maxConcurrentJobs;
      } else {
        mergedSettings.maxConcurrentJobs = Math.max(1, Math.min(16, Math.round(mergedSettings.maxConcurrentJobs)));
      }
      return {
        settings: mergedSettings,
        history: Array.isArray(parsed.history) ? parsed.history : [],
        presets: Array.isArray(parsed.presets) ? parsed.presets : [],
        watchFolders: Array.isArray(parsed.watchFolders) ? parsed.watchFolders : [],
        pipelines: Array.isArray(parsed.pipelines) ? parsed.pipelines : [],
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : defaults.bookmarks,
        queueJobs: Array.isArray(parsed.queueJobs) ? parsed.queueJobs.slice(0, 200) : [],
        extensionBridgeToken:
          typeof parsed.extensionBridgeToken === 'string' && parsed.extensionBridgeToken.length >= 16
            ? parsed.extensionBridgeToken
            : defaults.extensionBridgeToken,
      };
    } catch (err) {
      // Preserve the unreadable store for manual recovery instead of
      // silently overwriting it (with all history/presets) on next save.
      try {
        if (fs.existsSync(this.filePath)) {
          const backup = `${this.filePath}.bak-${Date.now()}`;
          fs.copyFileSync(this.filePath, backup);
          console.error(
            `[store] Corrupt store backed up to ${path.basename(backup)}; starting from defaults.`,
            err,
          );
        }
      } catch {
        // ignore backup failures
      }
      return defaults;
    }
  }

  private persist(next: StoreSchema): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      // Persistence failures (ENOSPC/EPERM, locked file) must never throw
      // into queue completion listeners or IPC handlers.
      console.error('[store] Failed to persist store:', err);
    }
  }

  private save(): void {
    this.persist(this.data);
  }

  getDataPath(): string {
    return this.filePath;
  }

  getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const safe: Partial<AppSettings> = patch && typeof patch === 'object' ? { ...patch } : {};
    if (typeof safe.maxConcurrentJobs === 'number') {
      safe.maxConcurrentJobs = Number.isFinite(safe.maxConcurrentJobs)
        ? Math.max(1, Math.min(16, Math.round(safe.maxConcurrentJobs)))
        : this.data.settings.maxConcurrentJobs;
    }
    if (typeof safe.maxDownloadConnections === 'number') {
      safe.maxDownloadConnections = Number.isFinite(safe.maxDownloadConnections)
        ? Math.max(1, Math.min(32, Math.round(safe.maxDownloadConnections)))
        : this.data.settings.maxDownloadConnections;
    }
    if (typeof safe.extensionBridgePort === 'number') {
      safe.extensionBridgePort = Number.isFinite(safe.extensionBridgePort)
        ? Math.max(1024, Math.min(65535, Math.round(safe.extensionBridgePort)))
        : this.data.settings.extensionBridgePort;
    }
    this.data.settings = { ...this.data.settings, ...safe };
    this.save();
    return this.getSettings();
  }

  resetSettings(): AppSettings {
    this.data.settings = getDefaultSettings();
    this.save();
    return this.getSettings();
  }

  getHistory(limit = 200): HistoryEntry[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(500, Math.round(limit))) : 200;
    return this.data.history.slice(0, safeLimit);
  }

  addHistory(entry: Omit<HistoryEntry, 'id' | 'timestamp'>): HistoryEntry {
    const full: HistoryEntry = {
      ...entry,
      id: crypto.randomUUID(),
      timestamp: Date.now(),
    };
    this.data.history.unshift(full);
    if (this.data.history.length > 500) {
      this.data.history = this.data.history.slice(0, 500);
    }
    this.save();
    return full;
  }

  clearHistory(): boolean {
    this.data.history = [];
    this.save();
    return true;
  }

  getPresets(category?: PresetEntry['category']): PresetEntry[] {
    if (!category) return [...this.data.presets];
    return this.data.presets.filter((p) => p.category === category);
  }

  savePreset(entry: Omit<PresetEntry, 'id' | 'createdAt'> & { id?: string }): PresetEntry {
    const idx = entry.id ? this.data.presets.findIndex((p) => p.id === entry.id) : -1;
    if (idx >= 0) {
      const updated: PresetEntry = {
        ...this.data.presets[idx],
        ...entry,
        id: this.data.presets[idx].id,
      };
      this.data.presets[idx] = updated;
      this.save();
      return updated;
    }
    const created: PresetEntry = {
      id: entry.id ?? crypto.randomUUID(),
      name: entry.name,
      category: entry.category,
      config: entry.config,
      createdAt: Date.now(),
    };
    this.data.presets.unshift(created);
    this.save();
    return created;
  }

  deletePreset(id: string): boolean {
    const before = this.data.presets.length;
    this.data.presets = this.data.presets.filter((p) => p.id !== id);
    if (this.data.presets.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getBookmarks(): BookmarkEntry[] {
    return [...this.data.bookmarks];
  }

  saveBookmark(entry: { title: string; url: string }): BookmarkEntry {
    const existing = this.data.bookmarks.find((b) => b.url === entry.url);
    if (existing) {
      existing.title = entry.title;
      this.save();
      return existing;
    }
    const created: BookmarkEntry = {
      id: crypto.randomUUID(),
      title: entry.title || entry.url,
      url: entry.url,
      createdAt: Date.now(),
    };
    this.data.bookmarks.unshift(created);
    this.save();
    return created;
  }

  deleteBookmark(id: string): boolean {
    const before = this.data.bookmarks.length;
    this.data.bookmarks = this.data.bookmarks.filter((b) => b.id !== id);
    if (this.data.bookmarks.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getWatchFolders(): WatchFolder[] {
    return [...this.data.watchFolders];
  }

  setWatchFolders(folders: WatchFolder[]): void {
    this.data.watchFolders = folders;
    this.save();
  }

  getPipelines(): PipelineGraph[] {
    return [...this.data.pipelines];
  }

  savePipeline(
    input: Omit<PipelineGraph, 'createdAt' | 'updatedAt' | 'runCount'> & {
      createdAt?: number;
      runCount?: number;
    },
  ): PipelineGraph {
    const now = Date.now();
    const idx = this.data.pipelines.findIndex((p) => p.id === input.id);
    if (idx >= 0) {
      const updated: PipelineGraph = {
        ...this.data.pipelines[idx],
        ...input,
        updatedAt: now,
      };
      this.data.pipelines[idx] = updated;
      this.save();
      return updated;
    }
    const created: PipelineGraph = {
      ...input,
      id: input.id || crypto.randomUUID(),
      createdAt: input.createdAt ?? now,
      updatedAt: now,
      runCount: input.runCount ?? 0,
    };
    this.data.pipelines.unshift(created);
    this.save();
    return created;
  }

  deletePipeline(id: string): boolean {
    const before = this.data.pipelines.length;
    this.data.pipelines = this.data.pipelines.filter((p) => p.id !== id);
    if (this.data.pipelines.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getQueueJobs(): QueueJob[] {
    return Array.isArray(this.data.queueJobs) ? this.data.queueJobs.map((j) => ({ ...j })) : [];
  }

  setQueueJobs(jobs: QueueJob[]): void {
    this.data.queueJobs = jobs.slice(0, 200).map((j) => ({ ...j }));
    this.save();
  }

  getExtensionBridgeToken(): string {
    return this.data.extensionBridgeToken;
  }

  regenerateExtensionBridgeToken(): string {
    this.data.extensionBridgeToken = crypto.randomBytes(16).toString('hex');
    this.save();
    return this.data.extensionBridgeToken;
  }
}

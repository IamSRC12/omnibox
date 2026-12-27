import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  IPC,
  type NavEventPayload,
  type OmniBoxAPI,
  type QueueSnapshot,
  type SniffedMediaItem,
  type ToastPayload,
} from '../shared/ipc-schema';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: OmniBoxAPI = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
    update: (patch) => ipcRenderer.invoke(IPC.SETTINGS_UPDATE, patch),
    reset: () => ipcRenderer.invoke(IPC.SETTINGS_RESET),
  },
  history: {
    get: (limit) => ipcRenderer.invoke(IPC.HISTORY_GET, limit),
    clear: () => ipcRenderer.invoke(IPC.HISTORY_CLEAR),
  },
  presets: {
    get: (category) => ipcRenderer.invoke(IPC.PRESETS_GET, category),
    save: (entry) => ipcRenderer.invoke(IPC.PRESETS_SAVE, entry),
    delete: (id) => ipcRenderer.invoke(IPC.PRESETS_DELETE, id),
  },
  bookmarks: {
    get: () => ipcRenderer.invoke(IPC.BOOKMARKS_GET),
    save: (entry) => ipcRenderer.invoke(IPC.BOOKMARKS_SAVE, entry),
    delete: (id) => ipcRenderer.invoke(IPC.BOOKMARKS_DELETE, id),
  },
  engines: {
    get: () => ipcRenderer.invoke(IPC.ENGINES_GET),
    refresh: () => ipcRenderer.invoke(IPC.ENGINES_REFRESH),
  },
  system: {
    diskInfo: (targetPath) => ipcRenderer.invoke(IPC.DISK_INFO, targetPath),
    appInfo: () => ipcRenderer.invoke(IPC.APP_INFO),
    cleanTemp: () => ipcRenderer.invoke(IPC.TEMP_CLEAN),
    windowMinimize: () => ipcRenderer.send(IPC.WINDOW_MINIMIZE),
    windowMaximize: () => ipcRenderer.send(IPC.WINDOW_MAXIMIZE),
    windowClose: () => ipcRenderer.send(IPC.WINDOW_CLOSE),
    isWindowMaximized: () => ipcRenderer.invoke(IPC.WINDOW_IS_MAXIMIZED),
  },
  dialog: {
    openFile: (opts) => ipcRenderer.invoke(IPC.DIALOG_OPEN_FILE, opts),
    openFiles: (opts) => ipcRenderer.invoke(IPC.DIALOG_OPEN_FILES, opts),
    openFolder: (opts) => ipcRenderer.invoke(IPC.DIALOG_OPEN_FOLDER, opts),
    saveFile: (opts) => ipcRenderer.invoke(IPC.DIALOG_SAVE_FILE, opts),
  },
  shell: {
    showItemInFolder: (targetPath) => ipcRenderer.invoke(IPC.SHELL_SHOW_IN_FOLDER, targetPath),
    openPath: (targetPath) => ipcRenderer.invoke(IPC.SHELL_OPEN_PATH, targetPath),
    openExternal: (url) => ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL, url),
  },
  clipboard: {
    readText: () => ipcRenderer.invoke(IPC.CLIPBOARD_READ),
    writeText: (text) => ipcRenderer.invoke(IPC.CLIPBOARD_WRITE, text),
  },
  fs: {
    readText: (filePath) => ipcRenderer.invoke(IPC.FS_READ_TEXT, filePath),
    writeText: (filePath, content) => ipcRenderer.invoke(IPC.FS_WRITE_TEXT, filePath, content),
    stat: (filePath) => ipcRenderer.invoke(IPC.FS_STAT, filePath),
    listDir: (dirPath) => ipcRenderer.invoke(IPC.FS_LIST_DIR, dirPath),
    getPathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file as File);
      } catch {
        return '';
      }
    },
  },
  queue: {
    get: () => ipcRenderer.invoke(IPC.QUEUE_GET),
    pause: (jobId) => ipcRenderer.invoke(IPC.QUEUE_PAUSE, jobId),
    resume: (jobId) => ipcRenderer.invoke(IPC.QUEUE_RESUME, jobId),
    cancel: (jobId) => ipcRenderer.invoke(IPC.QUEUE_CANCEL, jobId),
    retry: (jobId) => ipcRenderer.invoke(IPC.QUEUE_RETRY, jobId),
    remove: (jobId) => ipcRenderer.invoke(IPC.QUEUE_REMOVE, jobId),
    clearFinished: () => ipcRenderer.invoke(IPC.QUEUE_CLEAR_FINISHED),
    setConcurrency: (limit) => ipcRenderer.invoke(IPC.QUEUE_SET_CONCURRENCY, limit),
    onUpdated: (cb) => subscribe<QueueSnapshot>(IPC.QUEUE_UPDATED, cb),
  },
  downloader: {
    analyze: (url) => ipcRenderer.invoke(IPC.DL_ANALYZE, url),
    start: (req) => ipcRenderer.invoke(IPC.DL_START, req),
    directDownload: (url, outputDir, filename) =>
      ipcRenderer.invoke(IPC.DL_DIRECT, url, outputDir, filename),
    updateYtdlp: () => ipcRenderer.invoke(IPC.DL_UPDATE_YTDLP),
    isSupportedUrl: (url) => ipcRenderer.invoke(IPC.DL_CHECK_URL, url),
    search: (query, opts) => ipcRenderer.invoke(IPC.DL_SEARCH, query, opts),
    extractUrls: (text) => ipcRenderer.invoke(IPC.DL_EXTRACT_URLS, text),
    getPreviewStream: (url) => ipcRenderer.invoke(IPC.DL_PREVIEW_STREAM, url),
    cookiesStatus: () => ipcRenderer.invoke(IPC.DL_COOKIES_STATUS),
    cookiesSave: (content) => ipcRenderer.invoke(IPC.DL_COOKIES_SAVE, content),
    cookiesClear: () => ipcRenderer.invoke(IPC.DL_COOKIES_CLEAR),
    bundleZip: (filePaths, outputPath) =>
      ipcRenderer.invoke(IPC.DL_BUNDLE_ZIP, filePaths, outputPath),
    getNetInterfaces: () => ipcRenderer.invoke(IPC.DL_NET_INTERFACES),
    startPlexo: (req) => ipcRenderer.invoke(IPC.DL_PLEXO_START, req),
  },
  sniffer: {
    list: () => ipcRenderer.invoke(IPC.SNIFFER_LIST),
    add: (item) => ipcRenderer.invoke(IPC.SNIFFER_ADD, item),
    remove: (id) => ipcRenderer.invoke(IPC.SNIFFER_REMOVE, id),
    clear: () => ipcRenderer.invoke(IPC.SNIFFER_CLEAR),
    download: (item, outputDir) => ipcRenderer.invoke(IPC.SNIFFER_DOWNLOAD, item, outputDir),
    onDetected: (cb) => subscribe<SniffedMediaItem>(IPC.SNIFFER_DETECTED, cb),
  },
  extensionBridge: {
    status: () => ipcRenderer.invoke(IPC.EXT_BRIDGE_STATUS),
    start: (port) => ipcRenderer.invoke(IPC.EXT_BRIDGE_START, port),
    stop: () => ipcRenderer.invoke(IPC.EXT_BRIDGE_STOP),
    regenerateToken: () => ipcRenderer.invoke(IPC.EXT_BRIDGE_REGEN_TOKEN),
    getExtensionPath: () => ipcRenderer.invoke(IPC.EXT_BRIDGE_EXPORT_PATH),
  },
  converter: {
    run: (task) => ipcRenderer.invoke(IPC.CONVERTER_RUN, task),
  },
  video: {
    run: (req) => ipcRenderer.invoke(IPC.VIDEO_OP, req),
  },
  audio: {
    run: (req) => ipcRenderer.invoke(IPC.AUDIO_OP, req),
  },
  image: {
    run: (req) => ipcRenderer.invoke(IPC.IMAGE_OP, req),
  },
  media: {
    probe: (filePath) => ipcRenderer.invoke(IPC.MEDIA_PROBE, filePath),
  },
  pdf: {
    run: (req) => ipcRenderer.invoke(IPC.PDF_OP, req),
  },
  files: {
    run: (req) => ipcRenderer.invoke(IPC.FILES_OP, req),
  },
  security: {
    run: (req) => ipcRenderer.invoke(IPC.SECURITY_OP, req),
  },
  network: {
    serverStatus: () => ipcRenderer.invoke(IPC.NETWORK_SERVER_STATUS),
    serverStart: (opts) => ipcRenderer.invoke(IPC.NETWORK_SERVER_START, opts),
    serverStop: () => ipcRenderer.invoke(IPC.NETWORK_SERVER_STOP),
    interfaces: () => ipcRenderer.invoke(IPC.NETWORK_INTERFACES),
    generateQr: (req) => ipcRenderer.invoke(IPC.NETWORK_QR_GENERATE, req),
    checkPort: (host, port) => ipcRenderer.invoke(IPC.NETWORK_PORT_CHECK, host, port),
  },
  pipelines: {
    list: () => ipcRenderer.invoke(IPC.PIPELINES_LIST),
    save: (pipeline) => ipcRenderer.invoke(IPC.PIPELINES_SAVE, pipeline),
    delete: (id) => ipcRenderer.invoke(IPC.PIPELINES_DELETE, id),
    run: (id, inputPaths) => ipcRenderer.invoke(IPC.PIPELINES_RUN, id, inputPaths),
  },
  watchFolders: {
    list: () => ipcRenderer.invoke(IPC.WATCH_LIST),
    add: (folder) => ipcRenderer.invoke(IPC.WATCH_ADD, folder),
    update: (id, patch) => ipcRenderer.invoke(IPC.WATCH_UPDATE, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.WATCH_REMOVE, id),
    onTriggered: (cb) =>
      subscribe<{ folderId: string; filePath: string; action: string }>(IPC.WATCH_TRIGGERED, cb),
  },
  onNavigate: (cb) => subscribe<NavEventPayload>(IPC.NAVIGATE, cb),
  onToast: (cb) => subscribe<ToastPayload>(IPC.TOAST, cb),
  onSystemThemeChange: (cb) => subscribe<boolean>(IPC.APP_THEME_CHANGED, cb),
};

contextBridge.exposeInMainWorld('omnibox', api);

import type { BrowserWindow } from 'electron';
import type { AppStore } from './store';
import type { EngineManager } from './engines';
import type { JobQueue } from './queue';

export interface MainContext {
  getWindow: () => BrowserWindow | null;
  store: AppStore;
  engines: EngineManager;
  queue: JobQueue;
  emit: (channel: string, payload?: unknown) => void;
  showToast: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

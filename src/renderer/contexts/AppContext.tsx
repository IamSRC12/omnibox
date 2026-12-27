import React, { createContext, useContext } from 'react';
import type {
  AppSettings,
  DiskStorageInfo,
  EnginesReport,
  QueueSnapshot,
  ToastPayload,
  ToolRouteId,
} from '../../shared/ipc-schema';

export interface AppContextValue {
  route: ToolRouteId;
  navigate: (route: ToolRouteId, subTool?: string, initialInput?: string) => void;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  engines: EnginesReport | null;
  queue: QueueSnapshot | null;
  disk: DiskStorageInfo | null;
  gpuReady: boolean;
  gpuLabel: string;
  openCommandPalette: () => void;
  openAbout: () => void;
  notify: (toast: ToastPayload) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{
  value: AppContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <AppContext.Provider value={value}>{children}</AppContext.Provider>
);

export function useAppContext(): AppContextValue | null {
  return useContext(AppContext);
}

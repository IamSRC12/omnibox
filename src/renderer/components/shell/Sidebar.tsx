import React from 'react';
import {
  ArrowLeftRight,
  Download,
  FileText,
  Film,
  FolderArchive,
  Globe,
  HardDrive,
  Home,
  Image as ImageIcon,
  Layers,
  Music,
  Settings,
  Shield,
  Terminal,
  Workflow,
} from 'lucide-react';
import type { DiskStorageInfo, ToolRouteId } from '../../../shared/ipc-schema';
import { formatBytes } from '../../lib/api';
import { BrandLogo } from './BrandLogo';

interface NavItem {
  id: ToolRouteId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const SIDEBAR_NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'downloader', label: 'Downloader', icon: Download },
  { id: 'sniffer', label: 'Browser Sniffer', icon: Globe },
  { id: 'converters', label: 'Converters', icon: ArrowLeftRight },
  { id: 'pdf', label: 'PDF Tools', icon: FileText },
  { id: 'video', label: 'Video', icon: Film },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'image', label: 'Image', icon: ImageIcon },
  { id: 'files', label: 'Files', icon: FolderArchive },
  { id: 'dev', label: 'Dev Tools', icon: Terminal },
  { id: 'security', label: 'Security', icon: Shield },
  { id: 'pipelines', label: 'Pipelines', icon: Workflow },
  { id: 'queue', label: 'Queue', icon: Layers },
  { id: 'settings', label: 'Settings', icon: Settings },
];

interface SidebarProps {
  route: ToolRouteId;
  onNavigate: (route: ToolRouteId, subTool?: string, initialInput?: string) => void;
  activeCount: number;
  disk: DiskStorageInfo | null;
}

export const Sidebar: React.FC<SidebarProps> = ({
  route,
  onNavigate,
  activeCount,
  disk,
}) => (
  <aside className="w-[218px] shrink-0 flex flex-col border-r border-border bg-surface glass-panel select-none">
    {/* Brand Header */}
    <button
      type="button"
      onClick={() => onNavigate('home')}
      className="flex items-center gap-2.5 px-3.5 py-3.5 text-left border-b border-border/60 hover:bg-hover/40 transition-colors"
    >
      <BrandLogo className="w-8 h-8 shrink-0 drop-shadow-sm" />
      <div className="leading-tight min-w-0">
        <div className="text-[15px] font-bold tracking-tight text-ink">OmniBox</div>
        <div className="text-[10.5px] text-subtle truncate">v1.4.0 · Local Toolkit</div>
      </div>
    </button>

    {/* Navigation Items */}
    <nav className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-0.5" aria-label="Primary navigation">
      {SIDEBAR_NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = route === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onNavigate(item.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[13px] font-medium transition-all ${
              isActive
                ? 'bg-primary-soft text-ink border border-primary/50 shadow-sm'
                : 'text-muted hover:bg-hover hover:text-ink border border-transparent'
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive ? 'text-primary' : 'text-subtle'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </span>
            {item.id === 'queue' && activeCount > 0 && (
              <span className="min-w-[20px] h-5 px-1.5 inline-flex items-center justify-center text-[10.5px] font-semibold tabular-nums rounded-full bg-elevated border border-border-strong text-ink">
                {activeCount}
              </span>
            )}
          </button>
        );
      })}
    </nav>

    {/* Bottom Engine Status & Real Disk Storage */}
    <div className="p-3 border-t border-border space-y-2.5">
      <div className="flex items-center gap-2 px-1">
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-60" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-accent" />
        </span>
        <span className="text-[11px] font-medium text-accent truncate">
          Local Engine · 100% Offline
        </span>
      </div>

      <div className="rounded-lg bg-elevated/50 border border-border px-2.5 py-2 space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="flex items-center gap-1.5 text-muted">
            <HardDrive className="w-3 h-3 text-subtle" />
            <span>Storage:</span>
          </span>
          <span className="font-semibold text-ink tabular-nums">
            {disk ? `${disk.freeGb} GB Free` : 'Checking...'}
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${disk ? Math.min(100, Math.max(4, disk.usedPercent)) : 18}%`,
              background: 'linear-gradient(90deg, var(--primary), var(--accent))',
            }}
          />
        </div>
        {disk && (
          <div className="text-[10px] text-subtle truncate tabular-nums">
            {formatBytes(disk.freeBytes)} free of {formatBytes(disk.totalBytes)}
          </div>
        )}
      </div>
    </div>
  </aside>
);

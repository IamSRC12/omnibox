import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CornerDownLeft,
  Download,
  Globe,
  Search,
  Wifi,
} from 'lucide-react';
import type { ToolRouteId } from '../../../shared/ipc-schema';
import { searchTools, TOOL_COUNT, type ToolCatalogItem } from '../../../shared/tools-catalog';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: ToolRouteId, subTool?: string, initialInput?: string) => void;
}

type ActionItem =
  | { kind: 'url-dl'; id: string; url: string }
  | { kind: 'url-sniffer'; id: string; url: string }
  | { kind: 'network-shortcut'; id: string }
  | { kind: 'tool'; id: string; tool: ToolCatalogItem };

function detectUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\/\S+/i.test(trimmed) || /^magnet:\?/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onNavigate,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 15);
    }
  }, [open]);

  const detectedUrl = useMemo(() => detectUrl(query), [query]);
  const toolResults = useMemo(() => searchTools(query, 30), [query]);

  const actions = useMemo<ActionItem[]>(() => {
    const items: ActionItem[] = [];
    if (detectedUrl) {
      items.push({ kind: 'url-dl', id: 'url-dl', url: detectedUrl });
      if (/^https?:\/\//i.test(detectedUrl)) {
        items.push({ kind: 'url-sniffer', id: 'url-sniffer', url: detectedUrl });
      }
    }
    if (!query.trim()) {
      items.push({ kind: 'network-shortcut', id: 'network-shortcut' });
    }
    for (const tool of toolResults) {
      items.push({ kind: 'tool', id: tool.id, tool });
    }
    return items;
  }, [detectedUrl, query, toolResults]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector(`[data-idx="${activeIndex}"]`);
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  if (!open) return null;

  const execute = (item?: ActionItem) => {
    if (!item) return;
    if (item.kind === 'url-dl') {
      onNavigate('downloader', 'analyze-url', item.url);
    } else if (item.kind === 'url-sniffer') {
      onNavigate('sniffer', 'browser', item.url);
    } else if (item.kind === 'network-shortcut') {
      onNavigate('network');
    } else {
      onNavigate(item.tool.route, item.tool.subTool);
    }
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (actions.length ? (i + 1) % actions.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (actions.length ? (i - 1 + actions.length) % actions.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(actions[activeIndex] ?? actions[0]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div
        className="w-full max-w-2xl ob-card border-border-strong shadow-2xl overflow-hidden flex flex-col max-h-[72vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-border bg-elevated/40">
          <Search className="w-4 h-4 text-primary shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`Search ${TOOL_COUNT} offline tools or paste a URL / magnet link...`}
            className="flex-1 bg-transparent outline-none text-sm text-ink placeholder:text-subtle"
          />
          <button
            type="button"
            onClick={onClose}
            className="text-[10.5px] font-mono text-subtle hover:text-ink px-1.5 py-0.5 rounded bg-canvas border border-border"
          >
            ESC
          </button>
        </div>

        {/* Results */}
        <div ref={listRef} className="overflow-y-auto p-2 space-y-0.5 flex-1">
          {actions.map((item, idx) => {
            const isActive = idx === activeIndex;
            if (item.kind === 'url-dl') {
              return (
                <button
                  key={item.id}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                    isActive
                      ? 'bg-primary-soft border border-primary/40 text-ink'
                      : 'hover:bg-hover text-ink border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-md bg-primary text-white flex items-center justify-center shrink-0">
                      <Download className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold">Analyze URL in Downloader</div>
                      <div className="text-[11px] text-muted truncate font-mono">{item.url}</div>
                    </div>
                  </div>
                  <CornerDownLeft className="w-3.5 h-3.5 text-primary shrink-0" />
                </button>
              );
            }

            if (item.kind === 'url-sniffer') {
              return (
                <button
                  key={item.id}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                    isActive
                      ? 'bg-accent-soft border border-accent/40 text-ink'
                      : 'hover:bg-hover text-ink border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-md bg-accent text-white flex items-center justify-center shrink-0">
                      <Globe className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold">Open URL in Browser Sniffer</div>
                      <div className="text-[11px] text-muted truncate font-mono">{item.url}</div>
                    </div>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-accent shrink-0" />
                </button>
              );
            }

            if (item.kind === 'network-shortcut') {
              return (
                <button
                  key={item.id}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                    isActive
                      ? 'bg-primary-soft border border-primary/40'
                      : 'hover:bg-hover border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-md bg-elevated border border-border flex items-center justify-center shrink-0">
                      <Wifi className="w-3.5 h-3.5 text-info" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-ink">
                        Network, LAN Share, QR &amp; Calc
                      </div>
                      <div className="text-[11px] text-subtle truncate">
                        Local Wi-Fi file server, QR generator, TCP port checker &amp; subnet math
                      </div>
                    </div>
                  </div>
                  <span className="px-1.5 py-0.5 text-[10px] rounded bg-elevated border border-border text-muted shrink-0">
                    Quick Jump
                  </span>
                </button>
              );
            }

            const { tool } = item;
            return (
              <button
                key={item.id}
                data-idx={idx}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => execute(item)}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                  isActive
                    ? 'bg-primary-soft border border-primary/40'
                    : 'hover:bg-hover border border-transparent'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink truncate">{tool.name}</div>
                  <div className="text-[11px] text-subtle truncate">{tool.description}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {tool.badge && (
                    <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-elevated border border-border text-muted">
                      {tool.badge}
                    </span>
                  )}
                  <span className="text-[11px] text-subtle min-w-[68px] text-right">
                    {tool.category}
                  </span>
                </div>
              </button>
            );
          })}

          {actions.length === 0 && (
            <div className="py-12 text-center text-sm text-subtle">
              No offline tools match &ldquo;{query}&rdquo;
            </div>
          )}
        </div>

        {/* Footer keyboard hints */}
        <div className="px-4 py-2 border-t border-border bg-elevated/40 flex items-center justify-between text-[10.5px] text-subtle">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1 py-0.5 rounded bg-canvas border border-border font-mono mr-1">↑↓</kbd>
              Navigate
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded bg-canvas border border-border font-mono mr-1">Enter</kbd>
              Open
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded bg-canvas border border-border font-mono mr-1">Esc</kbd>
              Close
            </span>
          </div>
          <span className="tabular-nums">{TOOL_COUNT} offline tools indexed</span>
        </div>
      </div>
    </div>
  );
};

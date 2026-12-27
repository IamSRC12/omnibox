import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  FileText,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Music,
  UploadCloud,
} from 'lucide-react';
import type { ToolRouteId } from '../../../shared/ipc-schema';

export function resolveRouteForFile(fileName: string): {
  route: ToolRouteId;
  label: string;
} {
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';

  if (ext === 'pdf') return { route: 'pdf', label: 'PDF Studio' };
  if (['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'm4v', 'wmv', 'ts'].includes(ext)) {
    return { route: 'video', label: 'Video Studio' };
  }
  if (['mp3', 'flac', 'wav', 'm4a', 'ogg', 'opus', 'aac', 'wma', 'aiff'].includes(ext)) {
    return { route: 'audio', label: 'Audio Studio' };
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'tif', 'gif', 'bmp', 'ico', 'svg'].includes(ext)) {
    return { route: 'image', label: 'Image Studio' };
  }
  if (['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz', 'iso'].includes(ext)) {
    return { route: 'files', label: 'Files & Archives' };
  }
  return { route: 'converters', label: 'Universal Converter' };
}

interface DropOverlayProps {
  onRouteFiles: (route: ToolRouteId, filePath?: string) => void;
}

export const DropOverlay: React.FC<DropOverlayProps> = ({ onRouteFiles }) => {
  const [visible, setVisible] = useState(false);
  const [hintLabel, setHintLabel] = useState('Smart Offline Router');
  const depthRef = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depthRef.current += 1;
      setVisible(true);

      const firstItem = e.dataTransfer?.items?.[0];
      if (firstItem && firstItem.type) {
        if (firstItem.type === 'application/pdf') setHintLabel('Open in PDF Studio');
        else if (firstItem.type.startsWith('video/')) setHintLabel('Open in Video Studio');
        else if (firstItem.type.startsWith('audio/')) setHintLabel('Open in Audio Studio');
        else if (firstItem.type.startsWith('image/')) setHintLabel('Open in Image Studio');
        else setHintLabel('Open in Universal Converter');
      } else {
        setHintLabel('Drop to route to the best offline tool');
      }
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setVisible(false);
    };

    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depthRef.current = 0;
      setVisible(false);

      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const target = resolveRouteForFile(file.name);
      const electronPath =
        window.omnibox?.fs?.getPathForFile?.(file) || (file as File & { path?: string }).path;
      onRouteFiles(target.route, electronPath || file.name);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [onRouteFiles]);

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-[60] bg-canvas/80 backdrop-blur-md flex items-center justify-center p-8 pointer-events-none">
      <div className="w-full max-w-xl rounded-2xl border-2 border-dashed border-primary bg-surface/95 shadow-2xl p-10 text-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-primary-soft border border-primary/40 flex items-center justify-center mx-auto">
          <UploadCloud className="w-8 h-8 text-primary" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-ink">{hintLabel}</h2>
          <p className="text-sm text-muted mt-1">
            OmniBox routes files locally by extension — nothing ever leaves your device.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2 pt-2 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <Film className="w-3 h-3 text-primary" /> Video
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <Music className="w-3 h-3 text-accent" /> Audio
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <ImageIcon className="w-3 h-3 text-info" /> Image
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <FileText className="w-3 h-3 text-warning" /> PDF
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <FolderArchive className="w-3 h-3 text-muted" /> Archives
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-elevated border border-border">
            <ArrowLeftRight className="w-3 h-3 text-primary" /> Converter
          </span>
        </div>
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  CheckCircle2,
  Cpu,
  Crop,
  Download,
  FileArchive,
  FileDown,
  FileText,
  Film,
  FolderOpen,
  FolderOutput,
  Globe,
  Hash,
  Image as ImageIcon,
  LayoutTemplate,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Plus,
  Save,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Subtitles,
  Trash2,
  Upload,
  Volume2,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type {
  PipelineGraph,
  PipelineNodeData,
  PipelineRunResult,
  QueueJob,
} from '../../shared/ipc-schema';
import { getApi, hasElectronApi } from '../lib/api';

type NodeRunStatus = 'idle' | 'loaded' | 'running' | 'done' | 'error' | 'skipped';

interface FlowNodeData extends PipelineNodeData {
  status?: NodeRunStatus;
  summary?: string;
  [key: string]: unknown;
}

type PipelineNode = Node<FlowNodeData, 'pipelineCard'>;

interface PaletteItem {
  operation: string;
  label: string;
  kind: PipelineNodeData['kind'];
  category: 'Input' | 'Video' | 'Audio' | 'Image' | 'PDF & Files' | 'Output';
  description: string;
  defaultParams: Record<string, unknown>;
}

const PALETTE_ITEMS: PaletteItem[] = [
  // Input
  {
    operation: 'input_file',
    label: 'Input: Local Files',
    kind: 'trigger',
    category: 'Input',
    description: 'Load one or more local files',
    defaultParams: { files: [] },
  },
  {
    operation: 'input_url',
    label: 'Input: URL Download',
    kind: 'trigger',
    category: 'Input',
    description: 'Download media via yt-dlp',
    defaultParams: { url: '', quality: '1080p' },
  },
  // Video
  {
    operation: 'video_trim',
    label: 'Video Trim',
    kind: 'video',
    category: 'Video',
    description: 'Cut start/end range cleanly',
    defaultParams: { startTime: '0:00', endTime: '0:30' },
  },
  {
    operation: 'video_reframe',
    label: 'Reframe Aspect',
    kind: 'video',
    category: 'Video',
    description: 'Crop & scale 16:9 / 9:16 / 1:1 / 4:5',
    defaultParams: { aspectRatio: '9:16', resolution: '1080p', useGpu: true },
  },
  {
    operation: 'video_compress',
    label: 'Compress Video',
    kind: 'video',
    category: 'Video',
    description: 'Encode MP4/WebM (NVENC/CPU)',
    defaultParams: {
      format: 'mp4',
      codec: 'hevc',
      crf: 22,
      resolution: '1080p',
      useGpu: true,
      audioBitrate: '192k',
      preset: 'medium',
    },
  },
  {
    operation: 'video_subtitles',
    label: 'Hardcode Subtitles',
    kind: 'video',
    category: 'Video',
    description: 'Burn SRT/ASS captions into video',
    defaultParams: { subtitlePath: '', fontSize: 22, skipIfMissing: true, useGpu: true },
  },
  {
    operation: 'video_gif',
    label: 'Convert to GIF',
    kind: 'video',
    category: 'Video',
    description: 'Palette-optimized animated GIF',
    defaultParams: { fps: 12, width: 480 },
  },
  // Audio
  {
    operation: 'audio_extract',
    label: 'Extract Audio',
    kind: 'audio',
    category: 'Audio',
    description: 'Rip audio track from media',
    defaultParams: { format: 'mp3', bitrate: '320k' },
  },
  {
    operation: 'audio_normalize',
    label: 'Normalize (-14 LUFS)',
    kind: 'audio',
    category: 'Audio',
    description: 'EBU R128 loudness normalization',
    defaultParams: { targetLufs: -14, format: 'mp3', bitrate: '320k' },
  },
  {
    operation: 'audio_eq',
    label: 'Audio Equalizer',
    kind: 'audio',
    category: 'Audio',
    description: 'Apply deterministic EQ preset',
    defaultParams: { eqPreset: 'podcast' },
  },
  // Image
  {
    operation: 'image_convert',
    label: 'Convert Image',
    kind: 'image',
    category: 'Image',
    description: 'WebP / AVIF / PNG / JPEG via Sharp',
    defaultParams: { format: 'webp', quality: 85 },
  },
  {
    operation: 'image_resize',
    label: 'Resize Image',
    kind: 'image',
    category: 'Image',
    description: 'Smart resize with aspect lock',
    defaultParams: { width: 1920, height: 1080, fit: 'inside' },
  },
  {
    operation: 'image_strip_exif',
    label: 'Strip EXIF Metadata',
    kind: 'image',
    category: 'Image',
    description: 'Remove GPS, camera & date tags',
    defaultParams: {},
  },
  // PDF & Files
  {
    operation: 'pdf_compress',
    label: 'Compress PDF',
    kind: 'pdf',
    category: 'PDF & Files',
    description: 'Optimize PDF streams via pdf-lib',
    defaultParams: { compressionLevel: 'medium' },
  },
  {
    operation: 'archive_zip',
    label: 'Archive (ZIP / 7z)',
    kind: 'file',
    category: 'PDF & Files',
    description: 'Bundle files via 7-Zip engine',
    defaultParams: { format: 'zip', archiveName: 'bundle', compressionLevel: 5 },
  },
  {
    operation: 'hash_sha256',
    label: 'SHA-256 Checksum',
    kind: 'security',
    category: 'PDF & Files',
    description: 'Create checksums.sha256 manifest',
    defaultParams: {},
  },
  // Output
  {
    operation: 'export_folder',
    label: 'Export to Output Folder',
    kind: 'output',
    category: 'Output',
    description: 'Copy or move final files',
    defaultParams: { outputDir: '', mode: 'copy', overwrite: false },
  },
];

const PALETTE_CATEGORIES: PaletteItem['category'][] = [
  'Input',
  'Video',
  'Audio',
  'Image',
  'PDF & Files',
  'Output',
];

function getOpIcon(operation: string): React.ComponentType<{ className?: string }> {
  switch (operation) {
    case 'input_file':
      return FileDown;
    case 'input_url':
      return Globe;
    case 'video_trim':
      return Scissors;
    case 'video_reframe':
      return Crop;
    case 'video_compress':
      return Minimize2;
    case 'video_subtitles':
      return Subtitles;
    case 'video_gif':
      return Film;
    case 'audio_extract':
      return Music;
    case 'audio_normalize':
      return Volume2;
    case 'audio_eq':
      return SlidersHorizontal;
    case 'image_convert':
      return ImageIcon;
    case 'image_resize':
      return Maximize2;
    case 'image_strip_exif':
      return ShieldCheck;
    case 'pdf_compress':
      return FileText;
    case 'archive_zip':
      return FileArchive;
    case 'hash_sha256':
      return Hash;
    case 'export_folder':
      return FolderOutput;
    default:
      return Workflow;
  }
}

function summarizeNodeParams(data: PipelineNodeData): string {
  const p = data.params ?? {};
  switch (data.operation) {
    case 'input_file': {
      const files = Array.isArray(p.files) ? p.files : [];
      return files.length > 0 ? `${files.length} file${files.length === 1 ? '' : 's'} loaded` : 'Click to pick files';
    }
    case 'input_url':
      return p.url ? String(p.url).slice(0, 34) : `URL · ${String(p.quality ?? '1080p')}`;
    case 'video_trim':
      return `${String(p.startTime ?? '0:00')} – ${String(p.endTime ?? 'end')}`;
    case 'video_reframe':
      return `${String(p.aspectRatio ?? '9:16')} · ${String(p.resolution ?? '1080p')} · Center Crop`;
    case 'video_compress':
      return `${String(p.format ?? 'mp4').toUpperCase()} ${String(p.codec ?? 'hevc').toUpperCase()} · CRF ${String(p.crf ?? 22)} · ${p.useGpu !== false ? 'HW' : 'CPU'}`;
    case 'video_subtitles':
      return p.subtitlePath
        ? String(p.subtitlePath).split(/[\\/]/).pop() ?? 'SRT loaded'
        : 'Optional SRT · Skip if empty';
    case 'video_gif':
      return `${String(p.width ?? 480)}px · ${String(p.fps ?? 12)} fps`;
    case 'audio_extract':
      return `${String(p.format ?? 'mp3').toUpperCase()} · ${String(p.bitrate ?? '320k')}`;
    case 'audio_normalize':
      return `${String(p.targetLufs ?? -14)} LUFS · ${String(p.format ?? 'mp3').toUpperCase()} ${String(p.bitrate ?? '320k')}`;
    case 'audio_eq':
      return `Preset: ${String(p.eqPreset ?? 'podcast')}`;
    case 'image_convert':
      return `${String(p.format ?? 'webp').toUpperCase()} · Quality ${String(p.quality ?? 85)}`;
    case 'image_resize':
      return `${String(p.width ?? 1920)}×${String(p.height ?? 1080)} · ${String(p.fit ?? 'inside')}`;
    case 'image_strip_exif':
      return 'Remove GPS & EXIF tags';
    case 'pdf_compress':
      return `Level: ${String(p.compressionLevel ?? 'medium')}`;
    case 'archive_zip':
      return `${String(p.archiveName ?? 'bundle')}.${String(p.format ?? 'zip')} (mx=${String(p.compressionLevel ?? 5)})`;
    case 'hash_sha256':
      return 'Generate checksums.sha256';
    case 'export_folder': {
      const dir = String(p.outputDir ?? '').trim();
      const short = dir ? dir.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : 'Default Downloads';
      return `${String(p.mode ?? 'copy') === 'move' ? 'Move' : 'Copy'} → ${short}`;
    }
    default:
      return data.kind;
  }
}

interface TemplateDef {
  id: string;
  name: string;
  description: string;
  badge: string;
  nodes: PipelineNode[];
  edges: Edge[];
}

const TEMPLATES: TemplateDef[] = [
  {
    id: 'tpl-social-reel',
    name: 'Social Video Reframe & Compress',
    description: 'URL / File → Trim & 9:16 Reframe → Hardcode SRT → Compress MP4 → Export',
    badge: 'Video',
    nodes: [
      {
        id: 'n-1',
        type: 'pipelineCard',
        position: { x: 40, y: 120 },
        data: {
          label: 'Input: URL or File',
          kind: 'trigger',
          operation: 'input_url',
          params: { url: '', quality: '1080p' },
          status: 'loaded',
        },
      },
      {
        id: 'n-2',
        type: 'pipelineCard',
        position: { x: 300, y: 120 },
        data: {
          label: '9:16 Reframe',
          kind: 'video',
          operation: 'video_reframe',
          params: { aspectRatio: '9:16', resolution: '1080p', useGpu: true },
          status: 'idle',
        },
      },
      {
        id: 'n-3',
        type: 'pipelineCard',
        position: { x: 560, y: 120 },
        data: {
          label: 'Hardcode SRT Subtitles',
          kind: 'video',
          operation: 'video_subtitles',
          params: { subtitlePath: '', fontSize: 22, skipIfMissing: true, useGpu: true },
          status: 'idle',
        },
      },
      {
        id: 'n-4',
        type: 'pipelineCard',
        position: { x: 820, y: 120 },
        data: {
          label: 'Compress MP4 (HW/CPU)',
          kind: 'video',
          operation: 'video_compress',
          params: {
            format: 'mp4',
            codec: 'hevc',
            crf: 22,
            resolution: '1080p',
            useGpu: true,
            audioBitrate: '192k',
            preset: 'medium',
          },
          status: 'idle',
        },
      },
      {
        id: 'n-5',
        type: 'pipelineCard',
        position: { x: 1080, y: 120 },
        data: {
          label: 'Export to Output Folder',
          kind: 'output',
          operation: 'export_folder',
          params: { outputDir: '', mode: 'copy', overwrite: false },
          status: 'idle',
        },
      },
    ],
    edges: [
      { id: 'e-1-2', source: 'n-1', target: 'n-2', animated: false },
      { id: 'e-2-3', source: 'n-2', target: 'n-3', animated: false },
      { id: 'e-3-4', source: 'n-3', target: 'n-4', animated: false },
      { id: 'e-4-5', source: 'n-4', target: 'n-5', animated: false },
    ],
  },
  {
    id: 'tpl-batch-photos',
    name: 'Batch Photos → WebP + Strip EXIF',
    description: 'Input Files → Resize 1080p → Strip EXIF → Convert WebP → Export',
    badge: 'Image',
    nodes: [
      {
        id: 'p-1',
        type: 'pipelineCard',
        position: { x: 40, y: 120 },
        data: {
          label: 'Input: Local Photos',
          kind: 'trigger',
          operation: 'input_file',
          params: { files: [] },
          status: 'loaded',
        },
      },
      {
        id: 'p-2',
        type: 'pipelineCard',
        position: { x: 300, y: 120 },
        data: {
          label: 'Resize 1080p',
          kind: 'image',
          operation: 'image_resize',
          params: { width: 1920, height: 1080, fit: 'inside' },
          status: 'idle',
        },
      },
      {
        id: 'p-3',
        type: 'pipelineCard',
        position: { x: 560, y: 120 },
        data: {
          label: 'Strip EXIF Metadata',
          kind: 'image',
          operation: 'image_strip_exif',
          params: {},
          status: 'idle',
        },
      },
      {
        id: 'p-4',
        type: 'pipelineCard',
        position: { x: 820, y: 120 },
        data: {
          label: 'Convert to WebP',
          kind: 'image',
          operation: 'image_convert',
          params: { format: 'webp', quality: 85 },
          status: 'idle',
        },
      },
      {
        id: 'p-5',
        type: 'pipelineCard',
        position: { x: 1080, y: 120 },
        data: {
          label: 'Export to Output Folder',
          kind: 'output',
          operation: 'export_folder',
          params: { outputDir: '', mode: 'copy', overwrite: false },
          status: 'idle',
        },
      },
    ],
    edges: [
      { id: 'pe-1-2', source: 'p-1', target: 'p-2' },
      { id: 'pe-2-3', source: 'p-2', target: 'p-3' },
      { id: 'pe-3-4', source: 'p-3', target: 'p-4' },
      { id: 'pe-4-5', source: 'p-4', target: 'p-5' },
    ],
  },
  {
    id: 'tpl-audio-master',
    name: 'Audio → -14 LUFS Normalize → MP3 320k',
    description: 'Input Audio/Video → Normalize -14 LUFS → Podcast EQ → Export',
    badge: 'Audio',
    nodes: [
      {
        id: 'a-1',
        type: 'pipelineCard',
        position: { x: 60, y: 120 },
        data: {
          label: 'Input: Audio / Video',
          kind: 'trigger',
          operation: 'input_file',
          params: { files: [] },
          status: 'loaded',
        },
      },
      {
        id: 'a-2',
        type: 'pipelineCard',
        position: { x: 340, y: 120 },
        data: {
          label: 'Normalize -14 LUFS',
          kind: 'audio',
          operation: 'audio_normalize',
          params: { targetLufs: -14, format: 'mp3', bitrate: '320k' },
          status: 'idle',
        },
      },
      {
        id: 'a-3',
        type: 'pipelineCard',
        position: { x: 620, y: 120 },
        data: {
          label: 'Podcast EQ',
          kind: 'audio',
          operation: 'audio_eq',
          params: { eqPreset: 'podcast' },
          status: 'idle',
        },
      },
      {
        id: 'a-4',
        type: 'pipelineCard',
        position: { x: 900, y: 120 },
        data: {
          label: 'Export to Output Folder',
          kind: 'output',
          operation: 'export_folder',
          params: { outputDir: '', mode: 'copy', overwrite: false },
          status: 'idle',
        },
      },
    ],
    edges: [
      { id: 'ae-1-2', source: 'a-1', target: 'a-2' },
      { id: 'ae-2-3', source: 'a-2', target: 'a-3' },
      { id: 'ae-3-4', source: 'a-3', target: 'a-4' },
    ],
  },
  {
    id: 'tpl-pdf-archive',
    name: 'PDF Compress & Checksum Archive',
    description: 'Input PDF → Compress PDF → SHA-256 Checksum → ZIP Pack → Export',
    badge: 'PDF & Files',
    nodes: [
      {
        id: 'd-1',
        type: 'pipelineCard',
        position: { x: 40, y: 120 },
        data: {
          label: 'Input: PDF Documents',
          kind: 'trigger',
          operation: 'input_file',
          params: { files: [] },
          status: 'loaded',
        },
      },
      {
        id: 'd-2',
        type: 'pipelineCard',
        position: { x: 300, y: 120 },
        data: {
          label: 'Compress PDF',
          kind: 'pdf',
          operation: 'pdf_compress',
          params: { compressionLevel: 'medium' },
          status: 'idle',
        },
      },
      {
        id: 'd-3',
        type: 'pipelineCard',
        position: { x: 560, y: 120 },
        data: {
          label: 'SHA-256 Checksum',
          kind: 'security',
          operation: 'hash_sha256',
          params: {},
          status: 'idle',
        },
      },
      {
        id: 'd-4',
        type: 'pipelineCard',
        position: { x: 820, y: 120 },
        data: {
          label: 'ZIP Archive',
          kind: 'file',
          operation: 'archive_zip',
          params: { format: 'zip', archiveName: 'pdf_bundle', compressionLevel: 5 },
          status: 'idle',
        },
      },
      {
        id: 'd-5',
        type: 'pipelineCard',
        position: { x: 1080, y: 120 },
        data: {
          label: 'Export to Output Folder',
          kind: 'output',
          operation: 'export_folder',
          params: { outputDir: '', mode: 'copy', overwrite: false },
          status: 'idle',
        },
      },
    ],
    edges: [
      { id: 'de-1-2', source: 'd-1', target: 'd-2' },
      { id: 'de-2-3', source: 'd-2', target: 'd-3' },
      { id: 'de-3-4', source: 'd-3', target: 'd-4' },
      { id: 'de-4-5', source: 'd-4', target: 'd-5' },
    ],
  },
];

function StatusBadge({ status, selected }: { status: NodeRunStatus; selected?: boolean }) {
  if (status === 'running') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
        style={{ backgroundColor: 'var(--primary-soft)', color: 'var(--primary)' }}
      >
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        Running
      </span>
    );
  }
  if (status === 'done') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--accent)' }} />
        Complete
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
        style={{ backgroundColor: 'rgba(244, 63, 94, 0.16)', color: 'var(--danger)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--danger)' }} />
        Error
      </span>
    );
  }
  if (selected) {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
        style={{ backgroundColor: 'var(--primary-soft)', color: 'var(--primary)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--primary)' }} />
        Selected
      </span>
    );
  }
  if (status === 'loaded') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--accent)' }} />
        Loaded
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium"
      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-subtle)' }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--text-subtle)' }} />
      {status === 'skipped' ? 'Skipped' : 'Idle'}
    </span>
  );
}

const PipelineCardNode: React.FC<NodeProps<PipelineNode>> = ({ data, selected }) => {
  const Icon = getOpIcon(data.operation);
  const status: NodeRunStatus = data.status ?? (data.kind === 'trigger' ? 'loaded' : 'idle');
  const isTrigger = data.kind === 'trigger';
  const isOutput = data.kind === 'output';

  const borderColor =
    status === 'error'
      ? 'var(--danger)'
      : status === 'running' || selected
        ? 'var(--primary)'
        : status === 'done'
          ? 'var(--accent)'
          : 'var(--border-strong)';

  const shadow =
    status === 'running' || selected
      ? '0 0 0 1px var(--primary), 0 0 24px var(--primary-glow)'
      : status === 'done'
        ? '0 0 16px var(--accent-soft)'
        : status === 'error'
          ? '0 0 18px rgba(244, 63, 94, 0.25)'
          : '0 8px 20px rgba(0, 0, 0, 0.18)';

  return (
    <div
      className="w-[228px] rounded-xl px-3.5 py-3 transition-all duration-200 select-none"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: `1.5px solid ${borderColor}`,
        boxShadow: shadow,
      }}
    >
      {!isTrigger && (
        <Handle
          type="target"
          position={Position.Left}
          style={{
            width: 10,
            height: 10,
            backgroundColor: status === 'done' ? 'var(--accent)' : 'var(--bg-elevated)',
            border: `2px solid ${status === 'done' ? 'var(--accent)' : 'var(--primary)'}`,
          }}
        />
      )}

      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
          style={{
            backgroundColor:
              status === 'running' || selected
                ? 'var(--primary-soft)'
                : status === 'done'
                  ? 'var(--accent-soft)'
                  : 'var(--bg-elevated)',
            color:
              status === 'running' || selected
                ? 'var(--primary)'
                : status === 'done'
                  ? 'var(--accent)'
                  : 'var(--text-muted)',
          }}
        >
          <Icon className="w-4 h-4" />
        </div>
        <StatusBadge status={status} selected={selected} />
      </div>

      <div
        className="text-[13px] font-semibold leading-snug truncate"
        style={{ color: 'var(--text-primary)' }}
      >
        {data.label}
      </div>
      <div
        className="text-[11px] mt-1 truncate font-mono"
        style={{ color: 'var(--text-muted)' }}
      >
        {summarizeNodeParams(data)}
      </div>

      {!isOutput && (
        <Handle
          type="source"
          position={Position.Right}
          style={{
            width: 10,
            height: 10,
            backgroundColor: status === 'done' ? 'var(--accent)' : 'var(--primary)',
            border: '2px solid var(--bg-surface)',
          }}
        />
      )}
    </div>
  );
};

const NODE_TYPES = { pipelineCard: PipelineCardNode };

function serializeEdges(edges: Edge[]): PipelineGraph['edges'] {
  return edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? null,
    targetHandle: e.targetHandle ?? null,
  }));
}

function serializeNodes(nodes: PipelineNode[]): PipelineGraph['nodes'] {
  return nodes.map((n) => ({
    id: n.id,
    type: n.type ?? 'pipelineCard',
    position: n.position,
    data: {
      label: n.data.label,
      kind: n.data.kind,
      operation: n.data.operation,
      params: n.data.params ?? {},
    },
  }));
}

const PipelinesCanvasInner: React.FC<ViewProps> = ({ settings, engines, queue }) => {
  const { fitView, screenToFlowPosition, zoomIn, zoomOut } = useReactFlow();
  const [savedPipelines, setSavedPipelines] = useState<PipelineGraph[]>([]);
  const [pipelineId, setPipelineId] = useState<string>('tpl-social-reel');
  const [pipelineName, setPipelineName] = useState<string>(TEMPLATES[0].name);
  const [nodes, setNodes] = useState<PipelineNode[]>(TEMPLATES[0].nodes);
  const [edges, setEdges] = useState<Edge[]>(TEMPLATES[0].edges);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('n-4');
  const [paletteOpen, setPaletteOpen] = useState<boolean>(true);
  const [templatesOpen, setTemplatesOpen] = useState<boolean>(false);
  const [zoomLabel, setZoomLabel] = useState<number>(100);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('Ready');
  const [lastResult, setLastResult] = useState<PipelineRunResult | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const dragTypeRef = useRef<PaletteItem | null>(null);

  const showNotice = useCallback((type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 3600);
  }, []);

  // Load saved pipelines from store
  const refreshSaved = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const list = await getApi().pipelines.list();
      setSavedPipelines(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  // Live node state sync from queue job metadata!
  useEffect(() => {
    const matchingJob = queue?.jobs.find(
      (j) =>
        j.kind === 'pipeline' &&
        (j.meta as { pipelineId?: string } | undefined)?.pipelineId === pipelineId,
    );
    if (!matchingJob) return;
    const meta = matchingJob.meta as
      | { nodeStates?: Record<string, NodeRunStatus>; pipelineId?: string }
      | undefined;
    if (!meta?.nodeStates) return;

    const states = meta.nodeStates;
    setNodes((prev) =>
      prev.map((n) => {
        const nextStatus = states[n.id];
        if (!nextStatus || n.data.status === nextStatus) return n;
        return { ...n, data: { ...n.data, status: nextStatus } };
      }),
    );
    setEdges((prev) =>
      prev.map((e) => {
        const srcState = states[e.source];
        const color =
          srcState === 'done'
            ? 'var(--accent)'
            : srcState === 'running'
              ? 'var(--primary)'
              : srcState === 'error'
                ? 'var(--danger)'
                : 'var(--border-strong)';
        return {
          ...e,
          animated: srcState === 'running',
          style: { stroke: color, strokeWidth: srcState === 'running' || srcState === 'done' ? 2.5 : 2 },
        };
      }),
    );

    if (matchingJob.status === 'running') {
      setRunning(true);
      setStatusMessage(matchingJob.subtitle ?? 'Running...');
    } else if (matchingJob.status === 'completed') {
      setRunning(false);
      setStatusMessage('Completed');
    } else if (matchingJob.status === 'failed') {
      setRunning(false);
      setStatusMessage('Failed');
    }
  }, [queue, pipelineId]);

  const hasGpu = useMemo(
    () => Boolean(engines?.gpuEncoders?.some((g) => g.vendor !== 'cpu' && g.available)),
    [engines],
  );
  const gpuVendorName = useMemo(() => {
    const found = engines?.gpuEncoders?.find((g) => g.vendor !== 'cpu' && g.available);
    return found ? found.name : 'CPU Software';
  }, [engines]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  const onNodesChange = useCallback((changes: NodeChange<PipelineNode>[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange<Edge>[]) => {
    setEdges((eds) => applyEdgeChanges(changes, eds));
  }, []);

  const onConnect = useCallback((connection: Connection) => {
    setEdges((eds) =>
      addEdge(
        {
          ...connection,
          id: `e-${connection.source}-${connection.target}-${Date.now()}`,
          style: { stroke: 'var(--primary)', strokeWidth: 2 },
        },
        eds,
      ),
    );
  }, []);

  const addNodeFromPalette = useCallback(
    (item: PaletteItem, position?: { x: number; y: number }) => {
      const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const fallbackPos = {
        x: 100 + ((nodes.length * 160) % 720),
        y: 80 + Math.floor(nodes.length / 4) * 140,
      };
      const newNode: PipelineNode = {
        id,
        type: 'pipelineCard',
        position: position ?? fallbackPos,
        data: {
          label: item.label,
          kind: item.kind,
          operation: item.operation,
          params: { ...item.defaultParams },
          status: item.kind === 'trigger' ? 'loaded' : 'idle',
        },
      };
      setNodes((prev) => [...prev, newNode]);
      setSelectedNodeId(id);
    },
    [nodes.length],
  );

  const updateSelectedParam = useCallback(
    (key: string, value: unknown) => {
      if (!selectedNodeId) return;
      setNodes((prev) =>
        prev.map((n) =>
          n.id === selectedNodeId
            ? { ...n, data: { ...n.data, params: { ...(n.data.params ?? {}), [key]: value } } }
            : n,
        ),
      );
    },
    [selectedNodeId],
  );

  const updateSelectedLabel = useCallback(
    (label: string) => {
      if (!selectedNodeId) return;
      setNodes((prev) =>
        prev.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, label } } : n)),
      );
    },
    [selectedNodeId],
  );

  const deleteSelectedNode = useCallback(() => {
    if (!selectedNodeId) return;
    setNodes((prev) => prev.filter((n) => n.id !== selectedNodeId));
    setEdges((prev) => prev.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId));
    setSelectedNodeId(null);
  }, [selectedNodeId]);

  const loadTemplate = useCallback(
    (tpl: TemplateDef) => {
      setPipelineId(`${tpl.id}-${Date.now().toString(36)}`);
      setPipelineName(tpl.name);
      setNodes(tpl.nodes.map((n) => ({ ...n, data: { ...n.data, params: { ...n.data.params } } })));
      setEdges(tpl.edges.map((e) => ({ ...e })));
      setSelectedNodeId(tpl.nodes[Math.min(1, tpl.nodes.length - 1)]?.id ?? null);
      setTemplatesOpen(false);
      setLastResult(null);
      setStatusMessage('Ready');
      setTimeout(() => void fitView({ padding: 0.2 }), 60);
    },
    [fitView],
  );

  const loadSavedPipeline = useCallback(
    (graph: PipelineGraph) => {
      setPipelineId(graph.id);
      setPipelineName(graph.name);
      setNodes(
        graph.nodes.map((n) => ({
          id: n.id,
          type: 'pipelineCard',
          position: n.position,
          data: {
            ...n.data,
            status: n.data.kind === 'trigger' ? 'loaded' : 'idle',
          },
        })),
      );
      setEdges(
        graph.edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? undefined,
          targetHandle: e.targetHandle ?? undefined,
        })),
      );
      setSelectedNodeId(graph.nodes[0]?.id ?? null);
      setLastResult(null);
      setStatusMessage('Ready');
      setTimeout(() => void fitView({ padding: 0.2 }), 60);
    },
    [fitView],
  );

  const handleSave = useCallback(async (): Promise<PipelineGraph | null> => {
    if (!hasElectronApi()) {
      showNotice('err', 'Desktop IPC unavailable outside Electron.');
      return null;
    }
    setSaving(true);
    try {
      const saved = await getApi().pipelines.save({
        id: pipelineId,
        name: pipelineName.trim() || 'Untitled Pipeline',
        nodes: serializeNodes(nodes),
        edges: serializeEdges(edges),
      });
      setPipelineId(saved.id);
      await refreshSaved();
      showNotice('ok', `Saved "${saved.name}" locally.`);
      return saved;
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Save failed');
      return null;
    } finally {
      setSaving(false);
    }
  }, [pipelineId, pipelineName, nodes, edges, refreshSaved, showNotice]);

  const handleDeleteSaved = useCallback(
    async (id: string) => {
      if (!hasElectronApi()) return;
      try {
        await getApi().pipelines.delete(id);
        await refreshSaved();
        showNotice('ok', 'Pipeline removed.');
      } catch (err) {
        showNotice('err', err instanceof Error ? err.message : 'Delete failed');
      }
    },
    [refreshSaved, showNotice],
  );

  const handleExportJson = useCallback(async () => {
    const payload = JSON.stringify(
      {
        name: pipelineName,
        nodes: serializeNodes(nodes),
        edges: serializeEdges(edges),
      },
      null,
      2,
    );
    if (hasElectronApi()) {
      try {
        const dest = await getApi().dialog.saveFile({
          title: 'Export Pipeline JSON',
          defaultPath: `${pipelineName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`,
          filters: [{ name: 'JSON Pipeline', extensions: ['json'] }],
        });
        if (!dest) return;
        await getApi().fs.writeText(dest, payload);
        showNotice('ok', 'Exported pipeline JSON.');
      } catch (err) {
        showNotice('err', err instanceof Error ? err.message : 'Export failed');
      }
      return;
    }
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'pipeline.json';
    a.click();
  }, [pipelineName, nodes, edges, showNotice]);

  const handleImportJson = useCallback(async () => {
    if (!hasElectronApi()) return;
    const file = await getApi().dialog.openFile({
      title: 'Import Pipeline JSON',
      filters: [{ name: 'JSON Pipeline', extensions: ['json'] }],
    });
    if (!file) return;
    try {
      const text = await getApi().fs.readText(file);
      const parsed = JSON.parse(text) as Partial<PipelineGraph>;
      if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        throw new Error('Invalid pipeline JSON format.');
      }
      setPipelineId(`imp-${Date.now().toString(36)}`);
      setPipelineName(parsed.name || 'Imported Pipeline');
      setNodes(
        parsed.nodes.map((n) => ({
          id: n.id,
          type: 'pipelineCard',
          position: n.position ?? { x: 80, y: 120 },
          data: { ...n.data, status: n.data.kind === 'trigger' ? 'loaded' : 'idle' },
        })),
      );
      setEdges(
        parsed.edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? undefined,
          targetHandle: e.targetHandle ?? undefined,
        })),
      );
      setSelectedNodeId(parsed.nodes[0]?.id ?? null);
      showNotice('ok', `Imported "${parsed.name || 'Pipeline'}".`);
      setTimeout(() => void fitView({ padding: 0.2 }), 60);
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Import failed');
    }
  }, [fitView, showNotice]);

  const handleRunPipeline = useCallback(async () => {
    if (!hasElectronApi()) {
      showNotice('err', 'Launch OmniBox inside Electron to execute pipelines.');
      return;
    }
    if (nodes.length === 0) {
      showNotice('err', 'Add at least one node before running.');
      return;
    }

    // Collect configured input files/URLs
    const inputNodes = nodes.filter((n) => n.data.kind === 'trigger');
    let externalInputs: string[] = [];
    for (const n of inputNodes) {
      if (n.data.operation === 'input_file') {
        const files = Array.isArray(n.data.params?.files) ? (n.data.params.files as string[]) : [];
        externalInputs = externalInputs.concat(files);
      } else if (n.data.operation === 'input_url') {
        const u = String(n.data.params?.url ?? '').trim();
        if (u) externalInputs.push(u);
      }
    }

    if (externalInputs.length === 0) {
      const picked = await getApi().dialog.openFiles({
        title: 'Select input file(s) to run through pipeline',
      });
      if (picked.length === 0) return;
      externalInputs = picked;
    }

    // Reset statuses
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        data: { ...n.data, status: n.data.kind === 'trigger' ? 'loaded' : 'idle' },
      })),
    );
    setLastResult(null);
    setRunning(true);
    setStatusMessage('Saving & starting...');

    const saved = await handleSave();
    if (!saved) {
      setRunning(false);
      setStatusMessage('Save failed');
      return;
    }

    try {
      const res = await getApi().pipelines.run(saved.id, externalInputs);
      setLastResult(res);
      setStatusMessage(res.ok ? 'Completed' : 'Failed');
      showNotice(
        res.ok ? 'ok' : 'err',
        res.ok
          ? `Pipeline finished (${res.finalOutputs.length} output file${res.finalOutputs.length === 1 ? '' : 's'})`
          : `Pipeline error: ${res.steps.find((s) => s.status === 'failed')?.error ?? 'Check step log'}`,
      );
      await refreshSaved();
    } catch (err) {
      setStatusMessage('Failed');
      showNotice('err', err instanceof Error ? err.message : 'Execution error');
    } finally {
      setRunning(false);
    }
  }, [nodes, handleSave, refreshSaved, showNotice]);

  const pipelineJobs: QueueJob[] = useMemo(
    () => (queue?.jobs ?? []).filter((j) => j.kind === 'pipeline' || j.kind === 'watch').slice(0, 3),
    [queue],
  );

  const pickInputFiles = async () => {
    if (!hasElectronApi()) return;
    const files = await getApi().dialog.openFiles({ title: 'Select input files' });
    if (files.length === 0) return;
    const existing = Array.isArray(selectedNode?.data.params?.files)
      ? (selectedNode!.data.params.files as string[])
      : [];
    const merged = Array.from(new Set([...existing, ...files]));
    updateSelectedParam('files', merged);
  };

  const pickSubtitleFile = async () => {
    if (!hasElectronApi()) return;
    const file = await getApi().dialog.openFile({
      title: 'Select Subtitle File',
      filters: [{ name: 'Subtitles', extensions: ['srt', 'ass', 'vtt'] }],
    });
    if (file) updateSelectedParam('subtitlePath', file);
  };

  const pickOutputFolder = async () => {
    if (!hasElectronApi()) return;
    const dir = await getApi().dialog.openFolder({
      title: 'Select Export Folder',
      defaultPath: settings?.downloadDir || undefined,
    });
    if (dir) updateSelectedParam('outputDir', dir);
  };

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      {/* Top Toolbar */}
      <div
        className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      >
        <div className="min-w-0 flex items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[15px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                Visual Pipeline Builder
              </h1>
              {savedPipelines.length > 0 && (
                <select
                  value={savedPipelines.some((p) => p.id === pipelineId) ? pipelineId : ''}
                  onChange={(e) => {
                    const hit = savedPipelines.find((p) => p.id === e.target.value);
                    if (hit) loadSavedPipeline(hit);
                  }}
                  className="ob-input text-[11px] px-2 py-0.5 max-w-[180px]"
                >
                  <option value="">Saved ({savedPipelines.length})…</option>
                  {savedPipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              <input
                value={pipelineName}
                onChange={(e) => setPipelineName(e.target.value)}
                className="bg-transparent border-b border-transparent focus:border-[var(--primary)] outline-none text-[11px] font-medium w-[230px]"
                style={{ color: 'var(--text-primary)' }}
              />
              <span>·</span>
              <span>
                Status:{' '}
                <strong
                  style={{
                    color:
                      statusMessage === 'Completed'
                        ? 'var(--accent)'
                        : statusMessage === 'Failed'
                          ? 'var(--danger)'
                          : running
                            ? 'var(--primary)'
                            : 'var(--text-primary)',
                  }}
                >
                  {statusMessage}
                </strong>
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setPaletteOpen((o) => !o)}
            className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Node
          </button>
          <button
            type="button"
            onClick={() => setTemplatesOpen(true)}
            className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
          >
            <LayoutTemplate className="w-3.5 h-3.5" />
            Templates
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save Pipeline
          </button>
          <button
            type="button"
            onClick={() => void handleImportJson()}
            className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            Import
          </button>
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <div
            className="flex items-center rounded-lg border overflow-hidden ml-1"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
          >
            <button
              type="button"
              onClick={() => void zoomOut()}
              className="px-2 py-1.5 text-xs hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
              title="Zoom out"
            >
              −
            </button>
            <span
              className="px-1.5 text-[11px] font-mono tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {zoomLabel}%
            </span>
            <button
              type="button"
              onClick={() => void zoomIn()}
              className="px-2 py-1.5 text-xs hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
              title="Zoom in"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => void fitView({ padding: 0.2 })}
              className="px-2 py-1.5 border-l hover:opacity-80"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              title="Fit view"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Notice Banner */}
      {notice && (
        <div
          className="px-4 py-1.5 text-xs flex items-center justify-between border-b"
          style={{
            backgroundColor: notice.type === 'ok' ? 'var(--accent-soft)' : 'rgba(244,63,94,0.14)',
            borderColor: notice.type === 'ok' ? 'var(--accent)' : 'var(--danger)',
            color: notice.type === 'ok' ? 'var(--accent)' : 'var(--danger)',
          }}
        >
          <span className="flex items-center gap-1.5">
            {notice.type === 'ok' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
            {notice.text}
          </span>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Column Builder Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Node Palette */}
        {paletteOpen && (
          <aside
            className="w-[216px] shrink-0 flex flex-col border-r overflow-y-auto"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
          >
            <div
              className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider flex items-center justify-between border-b"
              style={{ color: 'var(--text-subtle)', borderColor: 'var(--border)' }}
            >
              <span>Node Palette</span>
              <button type="button" onClick={() => setPaletteOpen(false)} style={{ color: 'var(--text-muted)' }}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="p-2 space-y-3">
              {PALETTE_CATEGORIES.map((cat) => (
                <div key={cat}>
                  <div
                    className="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-subtle)' }}
                  >
                    {cat}
                  </div>
                  <div className="space-y-1">
                    {PALETTE_ITEMS.filter((i) => i.category === cat).map((item) => {
                      const Icon = getOpIcon(item.operation);
                      return (
                        <button
                          key={item.operation}
                          type="button"
                          draggable
                          onDragStart={() => {
                            dragTypeRef.current = item;
                          }}
                          onClick={() => addNodeFromPalette(item)}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg border text-left transition-colors"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text-primary)',
                          }}
                          title={`Click or drag to add: ${item.description}`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium truncate">{item.label}</div>
                            <div className="text-[10px] truncate" style={{ color: 'var(--text-subtle)' }}>
                              {item.description}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Center Canvas + Bottom Batch Queue */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div
            className="flex-1 min-h-0 relative omnibox-flow"
            onDragOver={(e) => {
              e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const item = dragTypeRef.current;
              if (!item) return;
              const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
              addNodeFromPalette(item, pos);
              dragTypeRef.current = null;
            }}
          >
            <style>{`
              .omnibox-flow .react-flow__edge-path {
                stroke: var(--border-strong);
                stroke-width: 2.25;
                transition: stroke 160ms ease, stroke-width 160ms ease;
              }
              .omnibox-flow .react-flow__edge:hover .react-flow__edge-path,
              .omnibox-flow .react-flow__edge.selected .react-flow__edge-path {
                stroke: var(--primary);
                stroke-width: 3;
                filter: drop-shadow(0 0 6px var(--primary-glow));
              }
              .omnibox-flow .react-flow__handle {
                width: 11px;
                height: 11px;
                background: var(--bg-surface);
                border: 2px solid var(--primary);
                transition: transform 140ms ease, background 140ms ease, box-shadow 140ms ease;
              }
              .omnibox-flow .react-flow__handle:hover {
                transform: scale(1.28);
                background: var(--primary);
                box-shadow: 0 0 0 4px var(--primary-soft);
              }
              .omnibox-flow .react-flow__controls {
                box-shadow: 0 8px 24px rgba(0,0,0,0.28);
                border: 1px solid var(--border-strong);
                border-radius: 10px;
                overflow: hidden;
                backdrop-filter: blur(10px);
              }
              .omnibox-flow .react-flow__controls-button {
                background-color: var(--bg-surface);
                border-bottom: 1px solid var(--border);
                fill: var(--text-muted);
                color: var(--text-muted);
                width: 30px;
                height: 30px;
              }
              .omnibox-flow .react-flow__controls-button:hover {
                background-color: var(--bg-hover);
                fill: var(--text-primary);
              }
              .omnibox-flow .react-flow__controls-button:last-child {
                border-bottom: none;
              }
              .omnibox-flow .react-flow__minimap {
                background-color: var(--bg-surface);
                border: 1px solid var(--border-strong);
                border-radius: 10px;
                overflow: hidden;
                box-shadow: 0 8px 24px rgba(0,0,0,0.28);
              }
              .omnibox-flow .react-flow__attribution {
                background-color: var(--bg-surface);
                border: 1px solid var(--border);
                border-radius: 6px;
                padding: 2px 6px;
                color: var(--text-muted);
                opacity: 0.85;
                font-size: 10px;
              }
              .omnibox-flow .react-flow__attribution a {
                color: var(--text-muted);
                text-decoration: none;
              }
              .omnibox-flow .react-flow__attribution a:hover {
                color: var(--text-primary);
                text-decoration: underline;
              }
            `}</style>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
              onPaneClick={() => setSelectedNodeId(null)}
              onMove={(_e, vp) => setZoomLabel(Math.round(vp.zoom * 100))}
              fitView
              fitViewOptions={{ padding: 0.22 }}
              deleteKeyCode={['Backspace', 'Delete']}
              defaultEdgeOptions={{
                type: 'smoothstep',
                style: { stroke: 'var(--primary)', strokeWidth: 2.25 },
                animated: true,
              }}
              style={{ backgroundColor: 'var(--bg-canvas)' }}
            >
              <MiniMap
                pannable
                zoomable
                nodeColor="var(--primary)"
                maskColor="rgba(15, 17, 23, 0.55)"
                position="bottom-left"
              />
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1.2}
                color="var(--border-strong)"
              />
              <Controls
                showInteractive={false}
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border)',
                }}
              />
            </ReactFlow>
          </div>

          {/* Bottom Batch Queue Strip matching Mockup 13 */}
          <div
            className="shrink-0 border-t px-4 py-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Batch Queue
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  ({queue?.activeCount ?? 0} processing · {gpuVendorName})
                </span>
              </div>
              {lastResult && (
                <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                  <span style={{ color: lastResult.ok ? 'var(--accent)' : 'var(--danger)' }}>
                    {lastResult.ok ? 'Last run OK' : 'Last run failed'} · {(lastResult.totalDurationMs / 1000).toFixed(1)}s
                  </span>
                  {lastResult.finalOutputs[0] && hasElectronApi() && (
                    <button
                      type="button"
                      onClick={() => void getApi().shell.showItemInFolder(lastResult.finalOutputs[0])}
                      className="inline-flex items-center gap-1 underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      <FolderOpen className="w-3 h-3" />
                      Reveal Output
                    </button>
                  )}
                </div>
              )}
            </div>

            {pipelineJobs.length === 0 ? (
              <div
                className="text-[11px] py-2 px-3 rounded-lg border flex items-center justify-between"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-muted)',
                }}
              >
                <span>No active pipeline jobs. Click &ldquo;Run Pipeline&rdquo; in the inspector to process files end-to-end.</span>
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-subtle)' }}>
                  {nodes.length} nodes · {edges.length} links
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {pipelineJobs.map((job) => (
                  <div
                    key={job.id}
                    className="rounded-lg border px-3 py-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {job.title}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {job.status === 'running' && (
                          <button
                            type="button"
                            onClick={() => void getApi().queue.pause(job.id)}
                            className="p-0.5 hover:opacity-80"
                            style={{ color: 'var(--text-muted)' }}
                            title="Pause"
                          >
                            <Pause className="w-3 h-3" />
                          </button>
                        )}
                        {job.outputPath && (
                          <button
                            type="button"
                            onClick={() => void getApi().shell.showItemInFolder(job.outputPath!)}
                            className="p-0.5 hover:opacity-80"
                            style={{ color: 'var(--text-muted)' }}
                            title="Reveal output"
                          >
                            <FolderOpen className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {job.subtitle ?? job.status}
                    </div>
                    <div className="flex items-center gap-2 mt-1.5">
                      <div
                        className="flex-1 h-1.5 rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--bg-canvas)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-200"
                          style={{
                            width: `${Math.max(2, job.progress)}%`,
                            background:
                              job.status === 'failed'
                                ? 'var(--danger)'
                                : 'linear-gradient(90deg, var(--primary), var(--accent))',
                          }}
                        />
                      </div>
                      <span
                        className="text-[10px] font-mono tabular-nums font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {Math.round(job.progress)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Node Inspector Panel matching Mockup 13 */}
        <aside
          className="w-[292px] shrink-0 flex flex-col border-l overflow-hidden"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
        >
          {selectedNode ? (
            <>
              <div
                className="px-4 py-3 border-b flex items-start justify-between gap-2"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-subtle)' }}>
                    Node Inspector · {selectedNode.data.kind}
                  </div>
                  <input
                    value={selectedNode.data.label}
                    onChange={(e) => updateSelectedLabel(e.target.value)}
                    className="mt-1 w-full bg-transparent text-sm font-semibold outline-none border-b border-transparent focus:border-[var(--primary)]"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  <div className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {selectedNode.data.operation}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={deleteSelectedNode}
                  className="p-1.5 rounded-lg border hover:opacity-80"
                  style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                  title="Delete selected node"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
                {/* Input File */}
                {selectedNode.data.operation === 'input_file' && (
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => void pickInputFiles()}
                      className="w-full ob-btn-ghost py-2 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <FileDown className="w-3.5 h-3.5" />
                      Select Input Files
                    </button>
                    <div className="space-y-1">
                      {((selectedNode.data.params?.files as string[]) ?? []).map((filePath) => (
                        <div
                          key={filePath}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px]"
                          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                        >
                          <span className="truncate" style={{ color: 'var(--text-primary)' }} title={filePath}>
                            {filePath.split(/[\\/]/).pop()}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const next = ((selectedNode.data.params?.files as string[]) ?? []).filter(
                                (f) => f !== filePath,
                              );
                              updateSelectedParam('files', next);
                            }}
                            style={{ color: 'var(--text-subtle)' }}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                      {((selectedNode.data.params?.files as string[]) ?? []).length === 0 && (
                        <div className="text-[11px]" style={{ color: 'var(--text-subtle)' }}>
                          Leave empty to prompt for files when clicking Run Pipeline.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Input URL */}
                {selectedNode.data.operation === 'input_url' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Media URL (yt-dlp)
                      </label>
                      <input
                        value={String(selectedNode.data.params?.url ?? '')}
                        onChange={(e) => updateSelectedParam('url', e.target.value)}
                        placeholder="https://... (leave empty for local file)"
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Quality
                      </label>
                      <select
                        value={String(selectedNode.data.params?.quality ?? '1080p')}
                        onChange={(e) => updateSelectedParam('quality', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="4k">4K (2160p)</option>
                        <option value="1080p">1080p Full HD</option>
                        <option value="720p">720p HD</option>
                        <option value="audio">Audio Only (Best)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Video Trim */}
                {selectedNode.data.operation === 'video_trim' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Start Time
                      </label>
                      <input
                        value={String(selectedNode.data.params?.startTime ?? '0:00')}
                        onChange={(e) => updateSelectedParam('startTime', e.target.value)}
                        placeholder="0:00"
                        className="ob-input w-full px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        End Time
                      </label>
                      <input
                        value={String(selectedNode.data.params?.endTime ?? '')}
                        onChange={(e) => updateSelectedParam('endTime', e.target.value)}
                        placeholder="0:30"
                        className="ob-input w-full px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                  </div>
                )}

                {/* Video Reframe */}
                {selectedNode.data.operation === 'video_reframe' && (
                  <div className="space-y-3.5">
                    <div>
                      <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                        Aspect Ratio
                      </label>
                      <div className="grid grid-cols-4 gap-1.5">
                        {['16:9', '9:16', '1:1', '4:5'].map((ratio) => {
                          const active = String(selectedNode.data.params?.aspectRatio ?? '9:16') === ratio;
                          return (
                            <button
                              key={ratio}
                              type="button"
                              onClick={() => updateSelectedParam('aspectRatio', ratio)}
                              className="py-1.5 rounded-lg text-[11px] font-semibold border transition-colors"
                              style={{
                                backgroundColor: active ? 'var(--primary)' : 'var(--bg-canvas)',
                                borderColor: active ? 'var(--primary)' : 'var(--border)',
                                color: active ? '#fff' : 'var(--text-muted)',
                              }}
                            >
                              {ratio}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                        Resolution
                      </label>
                      <div className="grid grid-cols-4 gap-1.5">
                        {['720p', '1080p', '2K', '4K'].map((res) => {
                          const active = String(selectedNode.data.params?.resolution ?? '1080p') === res;
                          return (
                            <button
                              key={res}
                              type="button"
                              onClick={() => updateSelectedParam('resolution', res)}
                              className="py-1.5 rounded-lg text-[11px] font-medium border transition-colors"
                              style={{
                                backgroundColor: active ? 'var(--primary-soft)' : 'var(--bg-canvas)',
                                borderColor: active ? 'var(--primary)' : 'var(--border)',
                                color: active ? 'var(--primary)' : 'var(--text-muted)',
                              }}
                            >
                              {res}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                      <span style={{ color: 'var(--text-primary)' }}>Hardware Acceleration</span>
                      <input
                        type="checkbox"
                        checked={selectedNode.data.params?.useGpu !== false}
                        onChange={(e) => updateSelectedParam('useGpu', e.target.checked)}
                        className="accent-[var(--accent)] w-4 h-4"
                      />
                    </label>
                  </div>
                )}

                {/* Video Compress */}
                {selectedNode.data.operation === 'video_compress' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
                        Video Encoding
                      </label>
                      <select
                        value={`${String(selectedNode.data.params?.format ?? 'mp4')}:${String(selectedNode.data.params?.codec ?? 'hevc')}`}
                        onChange={(e) => {
                          const [format, codec] = e.target.value.split(':');
                          updateSelectedParam('format', format);
                          updateSelectedParam('codec', codec);
                        }}
                        className="ob-input w-full px-2.5 py-2 text-xs"
                      >
                        <option value="mp4:hevc">MP4 H.265 (HEVC)</option>
                        <option value="mp4:h264">MP4 H.264 (AVC)</option>
                        <option value="webm:vp9">WebM VP9</option>
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span style={{ color: 'var(--text-muted)' }}>Quality (CRF)</span>
                        <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          CRF: {Number(selectedNode.data.params?.crf ?? 22)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={14}
                        max={36}
                        value={Number(selectedNode.data.params?.crf ?? 22)}
                        onChange={(e) => updateSelectedParam('crf', Number(e.target.value))}
                        className="w-full"
                      />
                      <div className="flex justify-between text-[10px]" style={{ color: 'var(--text-subtle)' }}>
                        <span>Higher Quality</span>
                        <span>Lower Size</span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                        Resolution
                      </label>
                      <div className="grid grid-cols-4 gap-1.5">
                        {['720p', '1080p', '2K', '4K'].map((res) => {
                          const active = String(selectedNode.data.params?.resolution ?? '1080p') === res;
                          return (
                            <button
                              key={res}
                              type="button"
                              onClick={() => updateSelectedParam('resolution', res)}
                              className="py-1.5 rounded-lg text-[11px] font-medium border transition-colors"
                              style={{
                                backgroundColor: active ? 'var(--primary)' : 'var(--bg-canvas)',
                                borderColor: active ? 'var(--primary)' : 'var(--border)',
                                color: active ? '#fff' : 'var(--text-muted)',
                              }}
                            >
                              {res}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border"
                      style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                    >
                      <div>
                        <div className="text-xs font-medium flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                          <Cpu className="w-3.5 h-3.5" style={{ color: hasGpu ? 'var(--accent)' : 'var(--text-muted)' }} />
                          Hardware Acceleration
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-subtle)' }}>
                          {gpuVendorName} (auto CPU fallback)
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateSelectedParam('useGpu', selectedNode.data.params?.useGpu === false)}
                        className="w-9 h-5 rounded-full relative transition-colors shrink-0"
                        style={{
                          backgroundColor:
                            selectedNode.data.params?.useGpu !== false ? 'var(--accent)' : 'var(--border-strong)',
                        }}
                      >
                        <span
                          className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all"
                          style={{
                            left: selectedNode.data.params?.useGpu !== false ? '18px' : '2px',
                          }}
                        />
                      </button>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Audio Settings
                      </label>
                      <select
                        value={String(selectedNode.data.params?.audioBitrate ?? '192k')}
                        onChange={(e) => updateSelectedParam('audioBitrate', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="128k">Audio AAC 128k (Stereo)</option>
                        <option value="192k">Audio AAC 192k (Stereo)</option>
                        <option value="320k">Audio AAC 320k (High)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Performance Preset
                      </label>
                      <select
                        value={String(selectedNode.data.params?.preset ?? 'medium')}
                        onChange={(e) => updateSelectedParam('preset', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="fast">Preset: Fast (Smaller wait)</option>
                        <option value="medium">Preset: Medium (Balanced)</option>
                        <option value="slow">Preset: Slow (Best ratio)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Video Subtitles */}
                {selectedNode.data.operation === 'video_subtitles' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Subtitle File (.srt / .ass)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={String(selectedNode.data.params?.subtitlePath ?? '')}
                          onChange={(e) => updateSelectedParam('subtitlePath', e.target.value)}
                          placeholder="Path to .srt file..."
                          className="ob-input flex-1 px-2 py-1.5 text-xs"
                        />
                        <button type="button" onClick={() => void pickSubtitleFile()} className="ob-btn-ghost px-2">
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span style={{ color: 'var(--text-muted)' }}>Font Size</span>
                        <span className="font-mono tabular-nums">{Number(selectedNode.data.params?.fontSize ?? 22)}px</span>
                      </div>
                      <input
                        type="range"
                        min={12}
                        max={48}
                        value={Number(selectedNode.data.params?.fontSize ?? 22)}
                        onChange={(e) => updateSelectedParam('fontSize', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span style={{ color: 'var(--text-muted)' }}>Skip cleanly if no SRT selected</span>
                      <input
                        type="checkbox"
                        checked={selectedNode.data.params?.skipIfMissing !== false}
                        onChange={(e) => updateSelectedParam('skipIfMissing', e.target.checked)}
                      />
                    </label>
                  </div>
                )}

                {/* Video GIF */}
                {selectedNode.data.operation === 'video_gif' && (
                  <div className="space-y-3">
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span style={{ color: 'var(--text-muted)' }}>Frame Rate</span>
                        <span className="font-mono tabular-nums">{Number(selectedNode.data.params?.fps ?? 12)} fps</span>
                      </div>
                      <input
                        type="range"
                        min={6}
                        max={24}
                        value={Number(selectedNode.data.params?.fps ?? 12)}
                        onChange={(e) => updateSelectedParam('fps', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Output Width
                      </label>
                      <select
                        value={String(selectedNode.data.params?.width ?? 480)}
                        onChange={(e) => updateSelectedParam('width', Number(e.target.value))}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="320">320 px</option>
                        <option value="480">480 px</option>
                        <option value="640">640 px</option>
                        <option value="800">800 px</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Audio Extract / Normalize */}
                {(selectedNode.data.operation === 'audio_extract' ||
                  selectedNode.data.operation === 'audio_normalize') && (
                  <div className="space-y-3">
                    {selectedNode.data.operation === 'audio_normalize' && (
                      <div>
                        <div className="flex justify-between text-[11px] mb-1">
                          <span style={{ color: 'var(--text-muted)' }}>Target Loudness</span>
                          <span className="font-mono tabular-nums font-semibold">
                            {Number(selectedNode.data.params?.targetLufs ?? -14)} LUFS
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-24}
                          max={-9}
                          value={Number(selectedNode.data.params?.targetLufs ?? -14)}
                          onChange={(e) => updateSelectedParam('targetLufs', Number(e.target.value))}
                          className="w-full"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Format
                      </label>
                      <select
                        value={String(selectedNode.data.params?.format ?? 'mp3')}
                        onChange={(e) => updateSelectedParam('format', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="mp3">MP3</option>
                        <option value="flac">FLAC (Lossless)</option>
                        <option value="wav">WAV (PCM)</option>
                        <option value="m4a">M4A (AAC)</option>
                        <option value="opus">Opus</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Bitrate
                      </label>
                      <select
                        value={String(selectedNode.data.params?.bitrate ?? '320k')}
                        onChange={(e) => updateSelectedParam('bitrate', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="128k">128 kbps</option>
                        <option value="192k">192 kbps</option>
                        <option value="256k">256 kbps</option>
                        <option value="320k">320 kbps</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Audio EQ */}
                {selectedNode.data.operation === 'audio_eq' && (
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                      EQ Preset
                    </label>
                    <select
                      value={String(selectedNode.data.params?.eqPreset ?? 'podcast')}
                      onChange={(e) => updateSelectedParam('eqPreset', e.target.value)}
                      className="ob-input w-full px-2.5 py-1.5 text-xs"
                    >
                      <option value="flat">Flat (Neutral)</option>
                      <option value="bass-boost">Bass Boost</option>
                      <option value="vocal">Vocal Presence</option>
                      <option value="treble">Treble Air</option>
                      <option value="podcast">Podcast Clarity</option>
                      <option value="night">Night Mode (Dynamics)</option>
                    </select>
                  </div>
                )}

                {/* Image Convert */}
                {selectedNode.data.operation === 'image_convert' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Output Format (Sharp)
                      </label>
                      <select
                        value={String(selectedNode.data.params?.format ?? 'webp')}
                        onChange={(e) => updateSelectedParam('format', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="webp">WebP</option>
                        <option value="avif">AVIF</option>
                        <option value="png">PNG</option>
                        <option value="jpeg">JPEG</option>
                        <option value="tiff">TIFF</option>
                      </select>
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span style={{ color: 'var(--text-muted)' }}>Quality</span>
                        <span className="font-mono tabular-nums">{Number(selectedNode.data.params?.quality ?? 85)}%</span>
                      </div>
                      <input
                        type="range"
                        min={15}
                        max={100}
                        value={Number(selectedNode.data.params?.quality ?? 85)}
                        onChange={(e) => updateSelectedParam('quality', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  </div>
                )}

                {/* Image Resize */}
                {selectedNode.data.operation === 'image_resize' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                          Max Width
                        </label>
                        <input
                          type="number"
                          value={Number(selectedNode.data.params?.width ?? 1920)}
                          onChange={(e) => updateSelectedParam('width', Number(e.target.value))}
                          className="ob-input w-full px-2 py-1.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                          Max Height
                        </label>
                        <input
                          type="number"
                          value={Number(selectedNode.data.params?.height ?? 1080)}
                          onChange={(e) => updateSelectedParam('height', Number(e.target.value))}
                          className="ob-input w-full px-2 py-1.5 text-xs font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Fit Mode
                      </label>
                      <select
                        value={String(selectedNode.data.params?.fit ?? 'inside')}
                        onChange={(e) => updateSelectedParam('fit', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="inside">Inside (Keep aspect)</option>
                        <option value="cover">Cover (Crop center)</option>
                        <option value="contain">Contain (Letterbox)</option>
                        <option value="fill">Fill (Stretch)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Strip EXIF & SHA-256 notes */}
                {selectedNode.data.operation === 'image_strip_exif' && (
                  <div
                    className="p-3 rounded-lg border text-xs leading-relaxed"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Re-encodes image pixel buffers via Sharp without EXIF, GPS location, camera model, or XMP metadata tags.
                  </div>
                )}

                {selectedNode.data.operation === 'hash_sha256' && (
                  <div
                    className="p-3 rounded-lg border text-xs leading-relaxed"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Computes SHA-256 digests for every incoming file, writes <code className="font-mono">checksums.sha256</code>, and passes all files + manifest downstream.
                  </div>
                )}

                {/* PDF Compress */}
                {selectedNode.data.operation === 'pdf_compress' && (
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                      Compression Level (pdf-lib)
                    </label>
                    <select
                      value={String(selectedNode.data.params?.compressionLevel ?? 'medium')}
                      onChange={(e) => updateSelectedParam('compressionLevel', e.target.value)}
                      className="ob-input w-full px-2.5 py-1.5 text-xs"
                    >
                      <option value="low">Low (Object streams only)</option>
                      <option value="medium">Medium (Balanced)</option>
                      <option value="high">High (Strip document metadata)</option>
                    </select>
                  </div>
                )}

                {/* Archive Zip */}
                {selectedNode.data.operation === 'archive_zip' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Archive Format
                      </label>
                      <select
                        value={String(selectedNode.data.params?.format ?? 'zip')}
                        onChange={(e) => updateSelectedParam('format', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="zip">ZIP</option>
                        <option value="7z">7-Zip (.7z)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Archive Name
                      </label>
                      <input
                        value={String(selectedNode.data.params?.archiveName ?? 'bundle')}
                        onChange={(e) => updateSelectedParam('archiveName', e.target.value)}
                        className="ob-input w-full px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span style={{ color: 'var(--text-muted)' }}>Compression</span>
                        <span className="font-mono tabular-nums">Level {Number(selectedNode.data.params?.compressionLevel ?? 5)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={9}
                        value={Number(selectedNode.data.params?.compressionLevel ?? 5)}
                        onChange={(e) => updateSelectedParam('compressionLevel', Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  </div>
                )}

                {/* Export Folder */}
                {selectedNode.data.operation === 'export_folder' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                        Destination Folder
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={String(selectedNode.data.params?.outputDir ?? '')}
                          onChange={(e) => updateSelectedParam('outputDir', e.target.value)}
                          placeholder={settings?.downloadDir || 'Default Downloads/OmniBox'}
                          className="ob-input flex-1 px-2 py-1.5 text-xs"
                        />
                        <button type="button" onClick={() => void pickOutputFolder()} className="ob-btn-ghost px-2">
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                        Transfer Mode
                      </label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(['copy', 'move'] as const).map((m) => {
                          const active = String(selectedNode.data.params?.mode ?? 'copy') === m;
                          return (
                            <button
                              key={m}
                              type="button"
                              onClick={() => updateSelectedParam('mode', m)}
                              className="py-1.5 rounded-lg text-xs font-medium capitalize border"
                              style={{
                                backgroundColor: active ? 'var(--primary-soft)' : 'var(--bg-canvas)',
                                borderColor: active ? 'var(--primary)' : 'var(--border)',
                                color: active ? 'var(--primary)' : 'var(--text-muted)',
                              }}
                            >
                              {m}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span style={{ color: 'var(--text-muted)' }}>Overwrite existing files</span>
                      <input
                        type="checkbox"
                        checked={Boolean(selectedNode.data.params?.overwrite)}
                        onChange={(e) => updateSelectedParam('overwrite', e.target.checked)}
                      />
                    </label>
                  </div>
                )}

                {/* Execution step details if available */}
                {lastResult?.steps.find((s) => s.nodeId === selectedNode.id) && (() => {
                  const step = lastResult.steps.find((s) => s.nodeId === selectedNode.id)!;
                  return (
                    <div
                      className="rounded-lg border p-2.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: step.status === 'failed' ? 'var(--danger)' : 'var(--border)',
                      }}
                    >
                      <div className="font-semibold flex items-center justify-between">
                        <span style={{ color: step.status === 'failed' ? 'var(--danger)' : 'var(--accent)' }}>
                          Last Step: {step.status}
                        </span>
                        <span className="font-mono tabular-nums" style={{ color: 'var(--text-subtle)' }}>
                          {(step.durationMs / 1000).toFixed(2)}s
                        </span>
                      </div>
                      {step.error && (
                        <div className="mt-1 break-words" style={{ color: 'var(--danger)' }}>
                          {step.error}
                        </div>
                      )}
                      {step.outputPaths.length > 0 && (
                        <div className="mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
                          {step.outputPaths.length} output(s)
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
              <Workflow className="w-8 h-8 mb-2" style={{ color: 'var(--text-subtle)' }} />
              <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Select a node
              </div>
              <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                Click any node on the canvas to configure its parameters, or add nodes from the left palette.
              </div>
            </div>
          )}

          {/* Bottom-Docked Primary Run Pipeline Button */}
          <div className="p-3 border-t" style={{ borderColor: 'var(--border)' }}>
            <button
              type="button"
              disabled={running}
              onClick={() => void handleRunPipeline()}
              className="w-full py-2.5 rounded-lg text-sm font-semibold text-white flex items-center justify-center gap-2 transition-all disabled:opacity-60"
              style={{
                backgroundColor: 'var(--primary)',
                boxShadow: '0 4px 18px var(--primary-glow)',
              }}
            >
              {running ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Running Pipeline…
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  Run Pipeline
                </>
              )}
            </button>
          </div>
        </aside>
      </div>

      {/* Templates Modal */}
      {templatesOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setTemplatesOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Pipeline Templates
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Ready-to-run local workflows. Load any template and customize nodes freely.
                </p>
              </div>
              <button type="button" onClick={() => setTemplatesOpen(false)} style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[65vh] overflow-y-auto">
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => loadTemplate(tpl)}
                  className="text-left p-4 rounded-xl border transition-all hover:scale-[1.01]"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      style={{ backgroundColor: 'var(--primary-soft)', color: 'var(--primary)' }}
                    >
                      {tpl.badge}
                    </span>
                    <span className="text-[10px] font-mono" style={{ color: 'var(--text-subtle)' }}>
                      {tpl.nodes.length} nodes
                    </span>
                  </div>
                  <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {tpl.name}
                  </div>
                  <div className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {tpl.description}
                  </div>
                </button>
              ))}
            </div>

            {savedPipelines.length > 0 && (
              <div className="px-5 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
                <div className="text-[11px] font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--text-subtle)' }}>
                  Your Saved Pipelines
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {savedPipelines.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border"
                      style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          loadSavedPipeline(p);
                          setTemplatesOpen(false);
                        }}
                        className="text-left min-w-0 flex-1"
                      >
                        <div className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                          {p.name}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-subtle)' }}>
                          {p.nodes.length} nodes · {p.runCount} run{p.runCount === 1 ? '' : 's'}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSaved(p.id)}
                        className="p-1 hover:opacity-80"
                        style={{ color: 'var(--danger)' }}
                        title="Delete pipeline"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const PipelinesView: React.FC<ViewProps> = (props) => (
  <ReactFlowProvider>
    <PipelinesCanvasInner {...props} />
  </ReactFlowProvider>
);

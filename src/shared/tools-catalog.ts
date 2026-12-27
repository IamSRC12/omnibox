import type { ToolRouteId } from './ipc-schema';

export interface ToolCatalogItem {
  id: string;
  name: string;
  category: string;
  route: ToolRouteId;
  subTool?: string;
  description: string;
  keywords: string[];
  badge?: string;
}

const RAW_TOOLS: Array<[ToolRouteId, string, string, string, string?, string[]?]> = [
  // Downloader (22)
  ['downloader', 'Downloader', 'Analyze Video URL', 'Inspect formats, resolutions, codecs, and subtitles locally', 'yt-dlp', ['analyze', 'inspect', 'url', 'link']],
  ['downloader', 'Downloader', 'YouTube 4K / HDR Downloader', 'Download up to 4K/8K 60fps MP4, MKV, or WebM with chapters', '4K HDR', ['youtube', 'yt', '4k', 'hdr', 'video']],
  ['downloader', 'Downloader', 'Playlist Batch Downloader', 'Download entire playlists or channel sections in parallel', 'Batch', ['playlist', 'batch', 'channel']],
  ['downloader', 'Downloader', 'Audio Extractor (MP3 320k)', 'Extract high-bitrate MP3 audio directly from media URLs', 'MP3', ['mp3', 'audio', 'music', 'extract']],
  ['downloader', 'Downloader', 'Lossless Audio Downloader (FLAC)', 'Save tracks in lossless FLAC or WAV format', 'FLAC', ['flac', 'wav', 'lossless']],
  ['downloader', 'Downloader', 'Subtitle Downloader (SRT/VTT)', 'Download auto or manual captions in SRT, VTT, or ASS', 'SRT', ['subtitle', 'captions', 'srt', 'vtt']],
  ['downloader', 'Downloader', 'Video Clip Range Downloader', 'Download only a specific start-to-end timestamp range', 'Trim', ['clip', 'range', 'section', 'timestamp']],
  ['downloader', 'Downloader', 'Sponsor Segment Removal', 'Automatically skip sponsor segments during download', 'Local', ['sponsorblock', 'skip', 'sponsors']],
  ['downloader', 'Downloader', 'Embed Chapters & Metadata', 'Write title, artist, upload date, and chapters into output file', 'Tags', ['chapters', 'metadata', 'tags']],
  ['downloader', 'Downloader', 'Thumbnail Grabber (Max Res)', 'Save original cover art or highest resolution video thumbnail', 'Image', ['thumbnail', 'cover', 'poster']],
  ['downloader', 'Downloader', 'Instagram Reel & Post Saver', 'Fetch Instagram videos, reels, and carousels locally', 'IG', ['instagram', 'reel', 'ig']],
  ['downloader', 'Downloader', 'TikTok Video Downloader', 'Save TikTok clips with local format selection', 'TT', ['tiktok', 'short']],
  ['downloader', 'Downloader', 'X / Twitter Video Downloader', 'Download embedded videos and GIFs from X posts', 'X', ['twitter', 'x', 'tweet']],
  ['downloader', 'Downloader', 'Reddit Video + Audio Merger', 'Fetch Reddit DASH video and audio tracks and merge cleanly', 'Reddit', ['reddit', 'dash', 'merge']],
  ['downloader', 'Downloader', 'Facebook Video Downloader', 'Download public Facebook videos and reels in HD', 'FB', ['facebook', 'fb', 'reel']],
  ['downloader', 'Downloader', 'Vimeo HD Downloader', 'Download Vimeo videos with subtitle and format choices', 'Vimeo', ['vimeo', 'hd']],
  ['downloader', 'Downloader', 'Twitch VOD & Clip Saver', 'Save Twitch streams, VODs, and clips locally', 'Twitch', ['twitch', 'vod', 'clip']],
  ['downloader', 'Downloader', 'SoundCloud Track Downloader', 'Download SoundCloud tracks and sets with cover art', 'SC', ['soundcloud', 'music', 'track']],
  ['downloader', 'Downloader', 'Dailymotion Downloader', 'Fetch Dailymotion videos across available resolutions', 'DM', ['dailymotion']],
  ['downloader', 'Downloader', 'Direct File Multi-Part Downloader', 'Download HTTP/HTTPS files with resume support', 'HTTP', ['direct', 'http', 'file', 'resume']],
  ['downloader', 'Downloader', 'Cookies Import Downloader', 'Pass a local Netscape cookies.txt for authenticated downloads', 'Auth', ['cookies', 'netscape', 'login']],
  ['downloader', 'Downloader', 'Update yt-dlp Engine', 'Update local yt-dlp extractor binary when needed', 'Engine', ['update', 'yt-dlp', 'extractor']],

  // Browser Sniffer (10)
  ['sniffer', 'Browser Sniffer', 'Built-in Media Sniffer Browser', 'Browse pages in an isolated pane and intercept media streams', 'Live', ['sniffer', 'browser', 'webview']],
  ['sniffer', 'Browser Sniffer', 'HLS / M3U8 Stream Catcher', 'Detect and download adaptive .m3u8 HLS streams via FFmpeg', 'HLS', ['m3u8', 'hls', 'stream']],
  ['sniffer', 'Browser Sniffer', 'DASH / MPD Stream Catcher', 'Capture .mpd manifests and remux locally into MP4', 'DASH', ['mpd', 'dash', 'stream']],
  ['sniffer', 'Browser Sniffer', 'MP4 / WebM Request Sniffer', 'Intercept direct HTML5 video and audio network responses', 'Video', ['mp4', 'webm', 'network']],
  ['sniffer', 'Browser Sniffer', 'Subtitle Request Sniffer', 'Capture .vtt and .srt subtitle tracks loaded by web players', 'SRT', ['vtt', 'srt', 'subtitle']],
  ['sniffer', 'Browser Sniffer', 'Custom Request Headers Forward', 'Preserve Referer and User-Agent when grabbing sniffed streams', 'Headers', ['referer', 'headers', 'ua']],
  ['sniffer', 'Browser Sniffer', 'Browser Extension Bridge', 'Receive sniffed URLs from Chromium/Firefox on 127.0.0.1:48291', 'Bridge', ['extension', 'chrome', 'firefox']],
  ['sniffer', 'Browser Sniffer', 'Companion Extension Exporter', 'Locate ready-to-load Manifest V3 companion extension folder', 'MV3', ['manifest', 'extension', 'export']],
  ['sniffer', 'Browser Sniffer', 'Sniffed Media Filter & Search', 'Filter captured requests by video, audio, stream, or subtitle', 'Filter', ['filter', 'search', 'mime']],
  ['sniffer', 'Browser Sniffer', 'Browser Bookmarks Manager', 'Save frequent pages for fast one-click reopening in Sniffer', 'Local', ['bookmarks', 'saved']],

  // Universal Converters (24)
  ['converters', 'Converters', 'Universal Any-to-Any Converter', 'Auto-detect file types and batch convert locally', 'Batch', ['convert', 'universal', 'batch']],
  ['converters', 'Converters', 'MP4 to MKV Converter', 'Losslessly remux or re-encode MP4 containers to MKV', 'Video', ['mp4', 'mkv', 'remux']],
  ['converters', 'Converters', 'MKV to MP4 Converter', 'Convert MKV videos for broad device compatibility', 'Video', ['mkv', 'mp4']],
  ['converters', 'Converters', 'MOV to MP4 Converter', 'Transcode Apple MOV recordings to standard MP4', 'Video', ['mov', 'mp4']],
  ['converters', 'Converters', 'AVI to MP4 Converter', 'Modernize legacy AVI video files to H.264/HEVC MP4', 'Video', ['avi', 'mp4']],
  ['converters', 'Converters', 'WebM to MP4 Converter', 'Convert web recordings from WebM to MP4', 'Video', ['webm', 'mp4']],
  ['converters', 'Converters', 'MP4 to WebM (VP9)', 'Encode videos to compact WebM VP9 for web playback', 'Video', ['mp4', 'webm', 'vp9']],
  ['converters', 'Converters', 'WAV to MP3 Converter', 'Compress uncompressed WAV audio to MP3', 'Audio', ['wav', 'mp3']],
  ['converters', 'Converters', 'FLAC to MP3 Converter', 'Create portable MP3 copies of lossless FLAC libraries', 'Audio', ['flac', 'mp3']],
  ['converters', 'Converters', 'M4A to MP3 Converter', 'Convert Apple M4A/AAC audio files to MP3', 'Audio', ['m4a', 'aac', 'mp3']],
  ['converters', 'Converters', 'OGG / Opus to WAV', 'Decode OGG or Opus streams to PCM WAV', 'Audio', ['ogg', 'opus', 'wav']],
  ['converters', 'Converters', 'Audio to FLAC Converter', 'Wrap or transcode audio sources into lossless FLAC', 'Audio', ['flac', 'lossless']],
  ['converters', 'Converters', 'PNG to WebP Converter', 'Convert PNG graphics to smaller WebP images', 'Image', ['png', 'webp']],
  ['converters', 'Converters', 'JPG to WebP Converter', 'Shrink JPEG photos into modern WebP format', 'Image', ['jpg', 'jpeg', 'webp']],
  ['converters', 'Converters', 'WebP to PNG Converter', 'Convert WebP images back to lossless PNG', 'Image', ['webp', 'png']],
  ['converters', 'Converters', 'Image to AVIF Converter', 'Next-gen AVIF image encoding via local Sharp engine', 'Image', ['avif', 'sharp']],
  ['converters', 'Converters', 'PNG / JPG to ICO Converter', 'Convert images into Windows .ico icon files', 'Image', ['ico', 'icon']],
  ['converters', 'Converters', 'TIFF to PNG / JPEG', 'Convert archival TIFF images for easy sharing', 'Image', ['tiff', 'png', 'jpg']],
  ['converters', 'Converters', 'JSON to CSV Converter', 'Flatten JSON arrays into spreadsheet-ready CSV', 'Data', ['json', 'csv']],
  ['converters', 'Converters', 'CSV to JSON Converter', 'Parse CSV files with headers into formatted JSON', 'Data', ['csv', 'json']],
  ['converters', 'Converters', 'YAML to JSON Converter', 'Convert YAML configuration files to JSON', 'Data', ['yaml', 'yml', 'json']],
  ['converters', 'Converters', 'JSON to YAML Converter', 'Format JSON objects as clean, readable YAML', 'Data', ['json', 'yaml']],
  ['converters', 'Converters', 'Markdown to HTML Converter', 'Render local Markdown files into standalone HTML', 'Docs', ['markdown', 'md', 'html']],
  ['converters', 'Converters', 'Subtitle SRT to VTT Converter', 'Convert SubRip .srt captions to WebVTT .vtt format', 'Subs', ['srt', 'vtt', 'subtitle']],

  // PDF Studio (18)
  ['pdf', 'PDF Tools', 'Merge PDFs', 'Combine multiple PDF documents into one ordered file', 'pdf-lib', ['merge', 'combine', 'join']],
  ['pdf', 'PDF Tools', 'Split PDF', 'Split a PDF into individual pages or custom page ranges', 'pdf-lib', ['split', 'separate', 'range']],
  ['pdf', 'PDF Tools', 'Compress PDF', 'Reduce PDF file size using local optimization', 'Local', ['compress', 'shrink', 'optimize']],
  ['pdf', 'PDF Tools', 'Rotate PDF Pages', 'Rotate selected or all pages by 90°, 180°, or 270°', 'pdf-lib', ['rotate', 'orientation']],
  ['pdf', 'PDF Tools', 'Reorder PDF Pages', 'Drag and rearrange page sequence visually', 'pdf-lib', ['reorder', 'sort', 'arrange']],
  ['pdf', 'PDF Tools', 'Extract PDF Pages', 'Save a subset of pages into a new PDF file', 'pdf-lib', ['extract', 'subset']],
  ['pdf', 'PDF Tools', 'Delete PDF Pages', 'Remove unwanted pages from an existing PDF', 'pdf-lib', ['delete', 'remove', 'pages']],
  ['pdf', 'PDF Tools', 'Watermark PDF', 'Stamp custom diagonal or centered text watermarks', 'pdf-lib', ['watermark', 'stamp', 'text']],
  ['pdf', 'PDF Tools', 'Add Page Numbers', 'Stamp page numbers across headers or footers', 'pdf-lib', ['numbers', 'paginate', 'footer']],
  ['pdf', 'PDF Tools', 'Images to PDF', 'Pack PNG/JPEG/WebP images into a multi-page PDF', 'pdf-lib', ['images', 'jpg', 'png', 'to pdf']],
  ['pdf', 'PDF Tools', 'PDF Metadata Viewer', 'Inspect title, author, subject, producer, and dates', 'Meta', ['metadata', 'info', 'properties']],
  ['pdf', 'PDF Tools', 'PDF Metadata Editor', 'Update or scrub PDF document metadata fields', 'Meta', ['edit', 'metadata', 'author']],
  ['pdf', 'PDF Tools', 'Flatten PDF Forms', 'Flatten interactive form fields into static page content', 'Forms', ['flatten', 'forms', 'acroform']],
  ['pdf', 'PDF Tools', 'Protect PDF (Password)', 'Encrypt PDF with user/owner passwords (via qpdf if installed)', 'qpdf', ['protect', 'encrypt', 'password']],
  ['pdf', 'PDF Tools', 'Unlock PDF', 'Remove PDF password restrictions with known password', 'qpdf', ['unlock', 'decrypt', 'password']],
  ['pdf', 'PDF Tools', 'PDF Page Count & Inspector', 'Inspect dimensions, rotation, and page count of PDFs', 'Info', ['count', 'dimensions', 'inspect']],
  ['pdf', 'PDF Tools', 'Extract PDF Text', 'Pull embedded text layers out of local PDF files', 'Text', ['text', 'extract', 'copy']],
  ['pdf', 'PDF Tools', 'PDF to Images', 'Export PDF pages to PNG or JPEG images', 'Export', ['pdf to png', 'pdf to jpg', 'render']],

  // Video Studio (20)
  ['video', 'Video', 'Video Compressor (H.264/H.265/AV1)', 'Shrink video files with CRF or target MB size control', 'GPU', ['compress', 'crf', 'size', 'h265', 'av1']],
  ['video', 'Video', 'Video Trimmer / Cutter', 'Cut video segments with fast stream-copy or exact re-encode', 'FFmpeg', ['trim', 'cut', 'clip']],
  ['video', 'Video', 'Video Merger / Concat', 'Join multiple video clips into a single seamless file', 'FFmpeg', ['merge', 'concat', 'join']],
  ['video', 'Video', 'Video Resizer / Scaler', 'Scale to 4K, 1440p, 1080p, 720p, or custom dimensions', 'Scale', ['resize', 'scale', 'resolution']],
  ['video', 'Video', 'Video Cropper', 'Crop frame area by exact pixel coordinates or aspect ratio', 'Crop', ['crop', 'aspect', 'frame']],
  ['video', 'Video', 'Extract Audio Track', 'Rip video audio directly into MP3, FLAC, WAV, or M4A', 'Audio', ['extract', 'audio', 'rip']],
  ['video', 'Video', 'Remove / Mute Audio', 'Strip audio tracks from video without re-encoding video', 'Mute', ['mute', 'silent', 'strip audio']],
  ['video', 'Video', 'Video Speed Controller', 'Speed up or slow down playback from 0.25× to 4×', 'Speed', ['speed', 'slowmo', 'timelapse']],
  ['video', 'Video', 'Rotate & Flip Video', 'Rotate 90/180/270° or mirror horizontally/vertically', 'Rotate', ['rotate', 'flip', 'mirror']],
  ['video', 'Video', 'Video to Animated GIF', 'Generate palette-optimized high-quality animated GIFs', 'GIF', ['gif', 'palette', 'loop']],
  ['video', 'Video', 'Burn-in Subtitles', 'Hardcode SRT or ASS subtitles permanently into video', 'Subs', ['burn', 'hardsub', 'srt', 'ass']],
  ['video', 'Video', 'Extract Subtitle Tracks', 'Demux embedded subtitle streams to SRT/VTT files', 'Subs', ['extract', 'subtitle', 'demux']],
  ['video', 'Video', 'Video Watermark Overlay', 'Composite a PNG logo watermark at any corner or center', 'Overlay', ['watermark', 'logo', 'overlay']],
  ['video', 'Video', 'Frame Grabber / Screenshot', 'Export crisp PNG frame from any exact timestamp', 'Frame', ['screenshot', 'frame', 'snapshot']],
  ['video', 'Video', 'Thumbnail Contact Sheet', 'Generate a grid sheet of preview thumbnails from a video', 'Grid', ['contact sheet', 'thumbnails', 'preview']],
  ['video', 'Video', 'Reverse Video', 'Play video and audio streams backwards locally', 'FX', ['reverse', 'rewind', 'boomerang']],
  ['video', 'Video', 'Frame Rate Converter', 'Convert video FPS to 24, 30, or 60 frames per second', 'FPS', ['fps', 'framerate', '60fps']],
  ['video', 'Video', 'GPU Hardware Transcoder', 'Accelerate encoding via NVENC, QSV, AMF, or VideoToolbox', 'GPU', ['nvenc', 'qsv', 'amf', 'cuda', 'hardware']],
  ['video', 'Video', 'Video Stream Probe (ffprobe)', 'Inspect codecs, bitrate, GOP, HDR, color space, and tracks', 'Probe', ['probe', 'ffprobe', 'inspect', 'mediainfo']],
  ['video', 'Video', 'Two-Pass Target Size Encoder', 'Encode to hit an exact Discord/email MB size budget', 'Target', ['discord', '25mb', 'target size']],

  // Audio Studio (18)
  ['audio', 'Audio', 'Audio Format Converter', 'Convert between MP3, FLAC, WAV, M4A, OGG, Opus, and AAC', 'FFmpeg', ['convert', 'mp3', 'flac', 'wav']],
  ['audio', 'Audio', 'Audio Trimmer / Cutter', 'Slice exact start/end audio segments with precision', 'Trim', ['trim', 'cut', 'slice']],
  ['audio', 'Audio', 'Audio Merger / Joiner', 'Concatenate multiple audio files into one track', 'Merge', ['merge', 'join', 'concat']],
  ['audio', 'Audio', 'Loudness Normalizer (LUFS)', 'Two-pass EBU R128 loudness normalization to -14/-16 LUFS', 'EBU', ['normalize', 'lufs', 'loudnorm']],
  ['audio', 'Audio', 'Volume Booster / Gain', 'Adjust volume in dB with optional clipping safety', 'Gain', ['volume', 'boost', 'db']],
  ['audio', 'Audio', 'Fade In / Fade Out', 'Apply smooth linear or exponential fades at track edges', 'Fade', ['fade', 'intro', 'outro']],
  ['audio', 'Audio', '10-Band Equalizer', 'Shape frequencies with presets (Bass, Vocal, Podcast, Night)', 'EQ', ['eq', 'equalizer', 'bass', 'treble']],
  ['audio', 'Audio', 'Noise Reduction (FFT Denoise)', 'Reduce hiss, hum, and room tone via FFmpeg afftdn', 'Denoise', ['denoise', 'noise', 'cleanup']],
  ['audio', 'Audio', 'Silence Remover', 'Detect and trim leading, trailing, or long silent gaps', 'Trim', ['silence', 'dead air', 'podcast']],
  ['audio', 'Audio', 'Tempo & Pitch Changer', 'Adjust playback speed cleanly using atempo filter', 'Tempo', ['tempo', 'speed', 'pitch']],
  ['audio', 'Audio', 'Mono / Stereo Channel Tool', 'Convert stereo tracks to mono or adjust sample rate', 'Channels', ['mono', 'stereo', 'channels']],
  ['audio', 'Audio', 'Sample Rate Resampler', 'Resample audio to 44.1 kHz, 48 kHz, or 96 kHz', 'Hz', ['resample', '48khz', '44.1khz']],
  ['audio', 'Audio', 'ID3 / Metadata Tag Reader', 'View title, artist, album, year, genre, and embedded tags', 'Tags', ['id3', 'tags', 'metadata']],
  ['audio', 'Audio', 'ID3 / Metadata Tag Editor', 'Write clean title, artist, album, year, and genre tags', 'Tags', ['edit tags', 'id3', 'artist']],
  ['audio', 'Audio', 'Waveform Image Generator', 'Render crisp PNG waveform visualizations of audio files', 'Visual', ['waveform', 'png', 'visual']],
  ['audio', 'Audio', 'Ringtone Maker', 'Trim and export 30-second M4A/MP3 phone ringtones', 'Mobile', ['ringtone', 'm4r', '30s']],
  ['audio', 'Audio', 'Podcast Mastering Preset', 'Chain EQ, denoise, and -16 LUFS normalize for voice', 'Voice', ['podcast', 'master', 'voice']],
  ['audio', 'Audio', 'Audio Stream Probe (ffprobe)', 'Inspect codec, bitrate, channels, sample rate, and duration', 'Probe', ['probe', 'inspect', 'bitrate']],

  // Image Studio (20)
  ['image', 'Image', 'Image Format Converter', 'Convert PNG, JPEG, WebP, AVIF, TIFF, GIF, BMP, and ICO', 'Sharp', ['convert', 'webp', 'avif', 'png']],
  ['image', 'Image', 'Bulk Image Resizer', 'Resize batches by px, percentage, or fit mode', 'Batch', ['resize', 'bulk', 'scale']],
  ['image', 'Image', 'Image Cropper', 'Crop exact regions or social media aspect ratios', 'Crop', ['crop', 'aspect', 'square']],
  ['image', 'Image', 'Image Compressor (Target KB)', 'Shrink images with quality slider or target KB cap', 'Sharp', ['compress', 'optimize', 'kb']],
  ['image', 'Image', 'Rotate & Flip Images', 'Rotate by any angle or flip horizontally/vertically', 'Edit', ['rotate', 'flip', 'mirror']],
  ['image', 'Image', 'Image Watermark Studio', 'Overlay text or logo watermarks with opacity control', 'Overlay', ['watermark', 'logo', 'stamp']],
  ['image', 'Image', 'EXIF Metadata Viewer', 'Read dimensions, color profile, DPI, and camera metadata', 'EXIF', ['exif', 'metadata', 'camera']],
  ['image', 'Image', 'EXIF / Privacy Scrubber', 'Strip GPS, camera serial, and hidden metadata cleanly', 'Privacy', ['strip', 'exif', 'gps', 'privacy']],
  ['image', 'Image', 'Blur & Privacy Filter', 'Apply Gaussian blur across sensitive images or previews', 'Blur', ['blur', 'gaussian', 'redact']],
  ['image', 'Image', 'Image Sharpen & Enhance', 'Crisp unsharp masking, brightness, and saturation controls', 'FX', ['sharpen', 'brightness', 'saturation']],
  ['image', 'Image', 'Grayscale & Monochrome', 'Convert color images to balanced black-and-white', 'FX', ['grayscale', 'bw', 'monochrome']],
  ['image', 'Image', 'Favicon Pack Generator', 'Export 16, 32, 48, 64, 180, 192, 512px PNGs + ICO bundle', 'Web', ['favicon', 'ico', 'pwa', 'icons']],
  ['image', 'Image', 'Color Palette Extractor', 'Extract dominant hex swatches from any local image', 'Colors', ['palette', 'colors', 'hex', 'swatch']],
  ['image', 'Image', 'Social Media Preset Resizer', 'Resize for YouTube thumb, IG, X, LinkedIn, and story ratios', 'Presets', ['social', 'thumbnail', 'instagram']],
  ['image', 'Image', 'DPI / Resolution Inspector', 'Inspect pixel dimensions, channels, and alpha transparency', 'Info', ['dpi', 'dimensions', 'alpha']],
  ['image', 'Image', 'Sprite Sheet Generator', 'Pack multiple PNG frames into a horizontal sprite strip', 'Game', ['sprite', 'sheet', 'atlas']],
  ['image', 'Image', 'ICO Icon Builder', 'Package a crisp Windows .ico file from any PNG/SVG', 'Icon', ['ico', 'windows', 'icon']],
  ['image', 'Image', 'WebP Lossless Optimizer', 'Convert UI screenshots to compact lossless WebP', 'WebP', ['webp', 'lossless', 'screenshot']],
  ['image', 'Image', 'Batch Watermark Applier', 'Stamp your brand mark across dozens of images at once', 'Batch', ['batch', 'watermark']],
  ['image', 'Image', 'Progressive JPEG Converter', 'Re-encode JPEGs with mozjpeg/progressive scan tuning', 'JPEG', ['progressive', 'jpeg', 'mozjpeg']],

  // Files & Archives (18)
  ['files', 'Files', 'Create ZIP Archive', 'Compress files and folders into standard .zip archives', '7z', ['zip', 'archive', 'compress']],
  ['files', 'Files', 'Create 7z Archive (Ultra)', 'High-ratio LZMA2 .7z archive creation with optional password', '7z', ['7z', 'lzma', 'encrypt']],
  ['files', 'Files', 'Create TAR / GZip Archive', 'Package directories into .tar or .tar.gz bundles', '7z', ['tar', 'gzip', 'tgz']],
  ['files', 'Files', 'Extract Any Archive', 'Extract ZIP, 7z, RAR, TAR, GZ, BZ2, XZ, and ISO archives', '7z', ['extract', 'unzip', 'unrar', '7z']],
  ['files', 'Files', 'Archive Contents Inspector', 'List files and compressed sizes inside an archive', '7z', ['list', 'inspect', 'contents']],
  ['files', 'Files', 'Archive Integrity Tester', 'Verify archive CRCs without extracting files to disk', '7z', ['test', 'verify', 'crc']],
  ['files', 'Files', 'Bulk File Renamer', 'Batch rename with regex, prefix/suffix, case, and numbering', 'Regex', ['rename', 'bulk', 'regex', 'batch']],
  ['files', 'Files', 'Duplicate File Finder', 'Find exact duplicate files by size + SHA-256 content hash', 'SHA-256', ['duplicates', 'dedupe', 'hash']],
  ['files', 'Files', 'Folder Size Analyzer', 'Scan directory trees to find the largest folders and files', 'Disk', ['size', 'disk', 'treemap', 'space']],
  ['files', 'Files', 'File Splitter (Chunks)', 'Split large files into fixed-MB numbered parts (.part001)', 'Split', ['split', 'chunk', 'parts']],
  ['files', 'Files', 'File Joiner (Reassemble)', 'Rejoin split .part001 chunks into the original binary file', 'Join', ['join', 'merge', 'parts']],
  ['files', 'Files', 'Empty Folder Finder', 'Locate and review empty subdirectories inside a folder', 'Clean', ['empty', 'folders', 'cleanup']],
  ['files', 'Files', 'Checksum Manifest Generator', 'Generate SHA-256 / MD5 checksum lists for entire folders', 'Hash', ['checksum', 'manifest', 'sha256']],
  ['files', 'Files', 'Case Converter (Filenames)', 'Convert filenames to lowercase, UPPERCASE, Title, kebab, or snake', 'Rename', ['kebab', 'snake', 'case']],
  ['files', 'Files', 'Password-Protected Archive', 'Encrypt .7z or .zip archives with AES-256 header protection', 'AES', ['password', 'encrypt', 'archive']],
  ['files', 'Files', 'Sequence Number Renamer', 'Number sorted media or documents with zero-padded indices', 'Rename', ['sequence', 'number', 'pad']],
  ['files', 'Files', 'Find & Replace Filename Text', 'Preview and replace substrings across hundreds of files', 'Rename', ['replace', 'find', 'filename']],
  ['files', 'Files', 'Dry-Run Rename Safety Preview', 'Preview every rename and detect collisions before touching disk', 'Safe', ['preview', 'dry run', 'collision']],

  // Dev & Text Tools (60)
  ['dev', 'Dev Tools', 'JSON Formatter & Validator', 'Pretty-print, validate, minify, and inspect JSON trees', 'JSON', ['json', 'format', 'validate', 'pretty']],
  ['dev', 'Dev Tools', 'JSON Minifier', 'Strip whitespace from JSON payloads cleanly', 'JSON', ['json', 'minify', 'compact']],
  ['dev', 'Dev Tools', 'JSON ↔ YAML Converter', 'Bidirectional YAML and JSON conversion offline', 'Data', ['yaml', 'json', 'convert']],
  ['dev', 'Dev Tools', 'JSON ↔ CSV Converter', 'Convert flat JSON arrays and CSV spreadsheets both ways', 'Data', ['csv', 'json', 'table']],
  ['dev', 'Dev Tools', 'JSON Path / Key Sorter', 'Sort JSON object keys recursively for deterministic diffs', 'JSON', ['sort', 'keys', 'json']],
  ['dev', 'Dev Tools', 'XML Formatter & Minifier', 'Indent and clean XML/SVG markup documents', 'XML', ['xml', 'format', 'svg']],
  ['dev', 'Dev Tools', 'HTML Formatter & Minifier', 'Format or minify raw HTML snippets locally', 'HTML', ['html', 'format', 'minify']],
  ['dev', 'Dev Tools', 'CSS Formatter & Minifier', 'Beautify or compress CSS stylesheets', 'CSS', ['css', 'format', 'minify']],
  ['dev', 'Dev Tools', 'SQL Formatter', 'Upper-case keywords and indent complex SQL queries', 'SQL', ['sql', 'query', 'format']],
  ['dev', 'Dev Tools', 'Base64 Encoder / Decoder', 'Encode or decode text and UTF-8 strings as Base64', 'Encode', ['base64', 'encode', 'decode']],
  ['dev', 'Dev Tools', 'Base64 URL-Safe Converter', 'Encode/decode RFC 4648 URL-safe Base64 strings', 'Encode', ['base64url', 'rfc4648']],
  ['dev', 'Dev Tools', 'URL Encoder / Decoder', 'Percent-encode or decode URLs and query parameters', 'URL', ['url', 'encode', 'decode', 'percent']],
  ['dev', 'Dev Tools', 'URL Query Parser', 'Break down scheme, host, path, hash, and query params', 'URL', ['url', 'parse', 'query']],
  ['dev', 'Dev Tools', 'HTML Entity Encoder / Decoder', 'Escape or unescape HTML entities (&lt; &gt; &amp;)', 'HTML', ['entity', 'escape', 'unescape']],
  ['dev', 'Dev Tools', 'JWT Decoder & Inspector', 'Decode JWT header, payload, and expiry locally (no upload)', 'JWT', ['jwt', 'token', 'decode', 'exp']],
  ['dev', 'Dev Tools', 'Regex Tester & Highlighter', 'Test regular expressions live with flags and match groups', 'Regex', ['regex', 'regexp', 'match', 'groups']],
  ['dev', 'Dev Tools', 'Regex Cheat Sheet', 'Quick offline reference for anchors, quantifiers, and classes', 'Ref', ['regex', 'cheatsheet']],
  ['dev', 'Dev Tools', 'Text Diff Checker', 'Compare two texts line-by-line or word-by-word with colors', 'Diff', ['diff', 'compare', 'patch']],
  ['dev', 'Dev Tools', 'Hash Generator (MD5/SHA)', 'Compute MD5, SHA-1, SHA-256, and SHA-512 digests offline', 'Crypto', ['md5', 'sha1', 'sha256', 'sha512']],
  ['dev', 'Dev Tools', 'HMAC Generator', 'Compute keyed HMAC-SHA256 / SHA-512 signatures', 'Crypto', ['hmac', 'signature', 'key']],
  ['dev', 'Dev Tools', 'UUID v4 Generator', 'Generate single or bulk RFC 4122 random UUIDs', 'Gen', ['uuid', 'guid', 'random']],
  ['dev', 'Dev Tools', 'ULID Generator', 'Generate lexicographically sortable 26-char ULIDs', 'Gen', ['ulid', 'id', 'sortable']],
  ['dev', 'Dev Tools', 'NanoID / Token Generator', 'Generate custom-length URL-safe random IDs and API tokens', 'Gen', ['nanoid', 'token', 'secret']],
  ['dev', 'Dev Tools', 'Cron Expression Parser', 'Explain 5-field cron schedules and show next run timestamps', 'Cron', ['cron', 'schedule', 'crontab']],
  ['dev', 'Dev Tools', 'Unix Timestamp Converter', 'Convert epoch seconds/ms to ISO-8601, UTC, and local time', 'Time', ['epoch', 'unix', 'timestamp', 'date']],
  ['dev', 'Dev Tools', 'Time Zone Converter', 'Compare timestamps across major world IANA time zones', 'Time', ['timezone', 'utc', 'ist', 'est']],
  ['dev', 'Dev Tools', 'Number Base Converter', 'Convert between binary, octal, decimal, and hex instantly', 'Math', ['hex', 'bin', 'oct', 'dec']],
  ['dev', 'Dev Tools', 'Color Converter (HEX/RGB/HSL)', 'Convert HEX, RGB, and HSL colors with live preview swatch', 'Color', ['hex', 'rgb', 'hsl', 'color']],
  ['dev', 'Dev Tools', 'WCAG Contrast Checker', 'Verify foreground/background contrast ratios for AA & AAA', 'A11y', ['wcag', 'contrast', 'a11y']],
  ['dev', 'Dev Tools', 'Markdown Live Preview', 'Write Markdown side-by-side with rendered HTML preview', 'MD', ['markdown', 'preview', 'html']],
  ['dev', 'Dev Tools', 'Case Converter (Text)', 'Transform text to camel, Pascal, snake, kebab, Title, or UPPER', 'Text', ['camel', 'snake', 'kebab', 'title']],
  ['dev', 'Dev Tools', 'Word / Character Counter', 'Count words, chars, lines, sentences, and reading time', 'Text', ['word', 'count', 'characters']],
  ['dev', 'Dev Tools', 'Line Sorter & Deduplicator', 'Sort lines A-Z, Z-A, numerically, or remove duplicates', 'Text', ['sort', 'unique', 'dedupe', 'lines']],
  ['dev', 'Dev Tools', 'Trim & Whitespace Cleaner', 'Remove extra spaces, blank lines, and normalize endings', 'Text', ['trim', 'whitespace', 'clean']],
  ['dev', 'Dev Tools', 'Find & Replace Text', 'Bulk plain or regex find-and-replace across text blocks', 'Text', ['find', 'replace', 'bulk']],
  ['dev', 'Dev Tools', 'Lorem Ipsum Generator', 'Generate offline placeholder paragraphs, sentences, or words', 'Gen', ['lorem', 'ipsum', 'placeholder']],
  ['dev', 'Dev Tools', 'Slug Generator', 'Turn titles into clean URL-friendly kebab-case slugs', 'Text', ['slug', 'url', 'seo']],
  ['dev', 'Dev Tools', 'String Escape / Unescape', 'Escape JSON, JS, regex, and backslash-escaped strings', 'Text', ['escape', 'unescape', 'json']],
  ['dev', 'Dev Tools', 'Text Reverser / Rot13', 'Reverse characters, words, lines, or apply ROT13 cipher', 'Text', ['reverse', 'rot13', 'cipher']],
  ['dev', 'Dev Tools', 'CSV Table Viewer', 'Preview CSV content in a sortable local data table', 'Data', ['csv', 'table', 'viewer']],
  ['dev', 'Dev Tools', 'JSON Schema Type Generator', 'Generate TypeScript interfaces from sample JSON', 'TS', ['typescript', 'interface', 'json']],
  ['dev', 'Dev Tools', 'Env File Parser & Diff', 'Validate .env syntax and spot missing keys cleanly', 'Env', ['dotenv', 'env', 'keys']],
  ['dev', 'Dev Tools', 'HTTP Status Code Reference', 'Offline guide to 1xx–5xx HTTP status codes and meanings', 'Ref', ['http', 'status', '404', '500']],
  ['dev', 'Dev Tools', 'MIME Type Lookup', 'Lookup file extensions and standard MIME content types', 'Ref', ['mime', 'content-type']],
  ['dev', 'Dev Tools', 'Chmod Permissions Calculator', 'Calculate Unix octal and symbolic file permissions', 'Unix', ['chmod', 'permissions', '755']],
  ['dev', 'Dev Tools', 'CIDR / IPv4 Subnet Calculator', 'Compute network, broadcast, mask, and usable host range', 'Net', ['cidr', 'subnet', 'ipv4', 'netmask']],
  ['dev', 'Dev Tools', 'Byte / Bit Size Converter', 'Convert B, KB, MB, GB, TB, KiB, MiB, GiB, and Mbps', 'Calc', ['bytes', 'mb', 'gb', 'mib', 'mbps']],
  ['dev', 'Dev Tools', 'Aspect Ratio Calculator', 'Calculate exact dimensions, GCD ratio, and crop targets', 'Calc', ['aspect', 'ratio', '16:9']],
  ['dev', 'Dev Tools', 'Download Time Calculator', 'Estimate transfer duration from file size and bandwidth', 'Calc', ['download time', 'eta', 'mbps']],
  ['dev', 'Dev Tools', 'Bitrate Calculator', 'Compute video/audio bitrate budgets for target file sizes', 'Calc', ['bitrate', 'budget', 'mb']],
  ['dev', 'Dev Tools', 'Percentage & Margin Calculator', 'Fast ratio, percent change, discount, and margin math', 'Calc', ['percent', 'margin', 'ratio']],
  ['dev', 'Dev Tools', 'Unit Converter (Length/Mass/Temp)', 'Offline conversions for distance, weight, volume, and temp', 'Calc', ['units', 'metric', 'imperial']],
  ['dev', 'Dev Tools', 'ASCII / Unicode Inspector', 'Inspect code points, hex, binary, and UTF-8 bytes per char', 'Char', ['ascii', 'unicode', 'utf8']],
  ['dev', 'Dev Tools', 'Morse Code Translator', 'Convert text to Morse code and back offline', 'Fun', ['morse', 'dot', 'dash']],
  ['dev', 'Dev Tools', 'Random Number / Dice / List Picker', 'Cryptographically seeded random integers and list shuffler', 'Gen', ['random', 'shuffle', 'picker']],
  ['dev', 'Dev Tools', 'Markdown Table Generator', 'Build aligned Markdown tables quickly from CSV or rows', 'MD', ['table', 'markdown']],
  ['dev', 'Dev Tools', 'CSS Gradient Builder', 'Generate linear/radial CSS gradients with copyable code', 'CSS', ['gradient', 'css']],
  ['dev', 'Dev Tools', 'Box Shadow Generator', 'Tune layered CSS shadows visually offline', 'CSS', ['shadow', 'css']],
  ['dev', 'Dev Tools', 'Keycode & Shortcut Inspector', 'Press any key combo to inspect event.code and modifiers', 'Keys', ['keycode', 'shortcut', 'hotkey']],
  ['dev', 'Dev Tools', 'Text Column Extractor', 'Extract specific delimited columns from TSV/CSV/log text', 'Text', ['column', 'awk', 'log']],

  // Security & Privacy (14)
  ['security', 'Security', 'AES-256-GCM File Encryptor', 'Encrypt any local file with AES-256-GCM + scrypt KDF', 'AES-256', ['encrypt', 'aes', 'file', 'lock']],
  ['security', 'Security', 'AES-256-GCM File Decryptor', 'Decrypt .omnibox encrypted files locally with passphrase', 'AES-256', ['decrypt', 'aes', 'unlock']],
  ['security', 'Security', 'AES-256 Text Vault', 'Encrypt and decrypt sensitive text notes offline', 'Cipher', ['text', 'encrypt', 'note', 'vault']],
  ['security', 'Security', 'File Hash Calculator', 'Compute MD5, SHA-1, SHA-256, and SHA-512 file checksums', 'Hash', ['checksum', 'sha256', 'md5', 'file']],
  ['security', 'Security', 'Checksum Verifier', 'Compare computed file hash against an expected digest', 'Verify', ['verify', 'checksum', 'integrity']],
  ['security', 'Security', 'Secure File Shredder', 'Overwrite file bytes multiple passes before unlinking', 'Shred', ['shred', 'wipe', 'delete', 'secure']],
  ['security', 'Security', 'Metadata Privacy Inspector', 'Inspect EXIF, PDF, and media metadata before sharing', 'Audit', ['exif', 'metadata', 'privacy']],
  ['security', 'Security', 'Metadata Privacy Cleaner', 'Scrub EXIF, GPS, and embedded tags from images/media', 'Clean', ['strip', 'scrub', 'gps', 'privacy']],
  ['security', 'Security', 'Cryptographic Password Generator', 'Generate strong random passwords with entropy meter', 'CSPRNG', ['password', 'generator', 'entropy']],
  ['security', 'Security', 'Diceware Passphrase Generator', 'Create memorable multi-word offline passphrases', 'Words', ['passphrase', 'diceware', 'words']],
  ['security', 'Security', 'Password Strength Analyzer', 'Calculate Shannon entropy, crack-time estimate, and tips', 'Local', ['strength', 'entropy', 'password']],
  ['security', 'Security', 'HMAC File Signer', 'Sign messages with secret key using HMAC-SHA256', 'HMAC', ['hmac', 'sign', 'verify']],
  ['security', 'Security', 'Random Secret Key Generator', 'Generate 128/256/512-bit hex and Base64 API secrets', 'Keys', ['secret', 'hex', 'api key']],
  ['security', 'Security', 'Checksum Compare (Two Files)', 'Verify whether two local files are bit-for-bit identical', 'Compare', ['compare', 'identical', 'hash']],

  // Network / QR / LAN (14)
  ['network', 'Network & QR', 'LAN File Share Server', 'Share any local folder over Wi-Fi/LAN with QR code link', 'LAN', ['lan', 'share', 'wifi', 'http']],
  ['network', 'Network & QR', 'LAN Upload Drop Box', 'Optional toggle allowing phones on LAN to send files to PC', 'Upload', ['upload', 'lan', 'phone']],
  ['network', 'Network & QR', 'PIN-Protected LAN Share', 'Gate local LAN sharing behind a rotating 6-digit PIN', 'PIN', ['pin', 'lan', 'auth']],
  ['network', 'Network & QR', 'QR Code Generator (Text/URL)', 'Generate high-res PNG or SVG QR codes 100% offline', 'QR', ['qr', 'qrcode', 'svg', 'png']],
  ['network', 'Network & QR', 'Wi-Fi QR Code Builder', 'Create scannable Wi-Fi join QR codes locally', 'Wi-Fi', ['wifi', 'qr', 'ssid']],
  ['network', 'Network & QR', 'vCard Contact QR Builder', 'Encode contact card details into a scannable QR code', 'vCard', ['vcard', 'contact', 'qr']],
  ['network', 'Network & QR', 'Email / SMS QR Builder', 'Generate mailto: or sms: quick-action QR codes', 'QR', ['email', 'sms', 'qr']],
  ['network', 'Network & QR', 'Custom Color QR Styler', 'Customize QR foreground/background colors and error correction', 'Style', ['qr', 'color', 'ecc']],
  ['network', 'Network & QR', 'Local Network Interfaces Viewer', 'Inspect LAN IPv4 addresses, netmasks, and MAC addresses', 'NIC', ['ip', 'lan', 'mac', 'interface']],
  ['network', 'Network & QR', 'TCP Port Checker', 'Test whether a host:port responds locally or on your LAN', 'TCP', ['port', 'tcp', 'ping', 'check']],
  ['network', 'Network & QR', 'IPv4 / CIDR Subnet Planner', 'Plan subnets, host counts, and broadcast ranges offline', 'CIDR', ['subnet', 'cidr', 'ip']],
  ['network', 'Network & QR', 'Download Speed Estimator', 'Estimate transfer times across Wi-Fi, Gigabit, and 5G', 'Calc', ['speed', 'bandwidth', 'eta']],
  ['network', 'Network & QR', 'HTTP Header Inspector Guide', 'Reference common request/response security headers', 'Ref', ['headers', 'cors', 'csp']],
  ['network', 'Network & QR', 'Localhost Port Directory', 'Track OmniBox local bridge (48291) and LAN server ports', 'Ports', ['localhost', '48291', 'port']],

  // Pipelines & Automation (12)
  ['pipelines', 'Pipelines', 'Visual Node Pipeline Builder', 'Connect deterministic offline processing steps on a canvas', 'Flow', ['pipeline', 'workflow', 'nodes', 'graph']],
  ['pipelines', 'Pipelines', 'Batch Image WebP Pipeline', 'Preset: Resize → Strip EXIF → Convert WebP → Output', 'Preset', ['webp', 'batch', 'pipeline']],
  ['pipelines', 'Pipelines', 'Video Social Export Pipeline', 'Preset: Trim → Scale 1080p → Compress H.264 → Output', 'Preset', ['video', '1080p', 'pipeline']],
  ['pipelines', 'Pipelines', 'Audio Podcast Chain Pipeline', 'Preset: Denoise → Normalize -16 LUFS → Export MP3', 'Preset', ['podcast', 'audio', 'pipeline']],
  ['pipelines', 'Pipelines', 'PDF Archive Bundle Pipeline', 'Preset: Merge PDFs → Page Numbers → Watermark', 'Preset', ['pdf', 'archive', 'pipeline']],
  ['pipelines', 'Pipelines', 'Secure Backup Pipeline', 'Preset: ZIP Archive → AES-256 Encrypt → SHA-256 Hash', 'Preset', ['backup', 'encrypt', 'pipeline']],
  ['pipelines', 'Pipelines', 'Watch Folder Trigger Node', 'Auto-run a pipeline whenever matching files land in a folder', 'Auto', ['watch', 'folder', 'trigger']],
  ['pipelines', 'Pipelines', 'Strip Metadata + Rename Flow', 'Preset: Strip EXIF → Bulk Rename → Move to Output', 'Preset', ['exif', 'rename', 'pipeline']],
  ['pipelines', 'Pipelines', 'Save & Reuse Pipeline JSON', 'Persist custom node graphs locally in OmniBox store', 'Local', ['save', 'template', 'json']],
  ['pipelines', 'Pipelines', 'Pipeline Step Runner & Logs', 'Inspect per-node duration, outputs, and error status', 'Logs', ['run', 'logs', 'steps']],
  ['pipelines', 'Pipelines', 'Thumbnail + GIF Preview Flow', 'Preset: Extract Frame + Generate GIF from Video', 'Preset', ['gif', 'thumbnail', 'pipeline']],
  ['pipelines', 'Pipelines', 'Checksum Verification Flow', 'Preset: Copy/Archive → Generate SHA-256 Manifest', 'Preset', ['checksum', 'manifest', 'pipeline']],

  // Queue & History (10)
  ['queue', 'Queue', 'Unified Job Queue', 'Monitor active downloads, conversions, and pipelines in one place', 'Live', ['queue', 'jobs', 'tasks']],
  ['queue', 'Queue', 'Pause / Resume Queue Jobs', 'Temporarily pause running tasks and resume cleanly', 'Control', ['pause', 'resume']],
  ['queue', 'Queue', 'Cancel & Retry Failed Jobs', 'Abort stuck operations or retry failed jobs with one click', 'Control', ['cancel', 'retry']],
  ['queue', 'Queue', 'Concurrency Limiter', 'Control how many parallel heavy jobs run simultaneously', 'Perf', ['concurrency', 'parallel', 'threads']],
  ['queue', 'Queue', 'Task Speed & ETA Telemetry', 'Track real-time MB/s throughput and remaining time', 'Stats', ['speed', 'eta', 'mb/s']],
  ['queue', 'Queue', 'Completed Job Quick Reveal', 'Open output folder or launch finished files instantly', 'Shell', ['reveal', 'open', 'folder']],
  ['queue', 'Queue', 'Clear Finished Tasks', 'Sweep completed and cancelled entries from the queue list', 'Clean', ['clear', 'sweep']],
  ['queue', 'Queue', 'Job Filter by Status', 'Filter queue by All, Active, Pending, Completed, or Failed', 'Filter', ['filter', 'status']],
  ['queue', 'Queue', 'Local Job History Log', 'Review previously completed downloads and conversions', 'History', ['history', 'log']],
  ['queue', 'Queue', 'Job Priority Ordering', 'Execute high-priority tasks ahead of background batches', 'Order', ['priority', 'order']],

  // Settings & System (16)
  ['settings', 'Settings', 'Appearance & 6 Themes', 'Switch Midnight Slate, AMOLED, Daylight, Neon, Nordic, Emerald', 'Themes', ['theme', 'dark', 'light', 'appearance']],
  ['settings', 'Settings', 'Accent Color Swatches', 'Customize primary accent across Indigo, Emerald, Cyan, Rose, Amber, Violet', 'Color', ['accent', 'swatch', 'color']],
  ['settings', 'Settings', 'Glassmorphism Blur Toggle', 'Toggle frosted mica/glass surface effects across panels', 'UI', ['glass', 'blur', 'mica']],
  ['settings', 'Settings', 'UI Density Control', 'Switch between Compact, Comfortable, and Spacious layouts', 'UI', ['density', 'compact', 'spacious']],
  ['settings', 'Settings', 'Follow System Light/Dark', 'Auto-adapt theme to OS appearance preference changes', 'UI', ['system', 'auto', 'schedule']],
  ['settings', 'Settings', 'Local Engine Auto-Detection', 'Inspect detected FFmpeg, yt-dlp, 7z, Python, and optional tools', 'Engine', ['ffmpeg', 'yt-dlp', '7z', 'engines']],
  ['settings', 'Settings', 'GPU Hardware Acceleration', 'Configure NVENC, Intel QSV, AMD AMF, or CPU fallback', 'GPU', ['gpu', 'nvenc', 'qsv', 'amf']],
  ['settings', 'Settings', 'Downloader Limits & Proxy', 'Set parallel connections, KB/s limit, proxy, and User-Agent', 'Net', ['proxy', 'speed limit', 'connections']],
  ['settings', 'Settings', 'Default Download Directory', 'Choose where finished downloads and converted files land', 'Path', ['folder', 'directory', 'output']],
  ['settings', 'Settings', 'Watch Folders Manager', 'Create, toggle, and configure automated local watch folders', 'Auto', ['watch', 'folder', 'automation']],
  ['settings', 'Settings', 'Disk Storage Monitor', 'Monitor free space on your active output drive locally', 'Disk', ['storage', 'disk', 'free']],
  ['settings', 'Settings', 'Temp File Auto-Cleaner', 'Scrub old OmniBox temporary scratch files safely', 'Clean', ['temp', 'clean', 'cache']],
  ['settings', 'Settings', 'Browser Extension Bridge Config', 'Configure localhost:48291 token, status, and MV3 export', 'Bridge', ['extension', 'token', 'port']],
  ['settings', 'Settings', 'Global Shortcuts & Tray Widget', 'Configure quick-open hotkey and minimize-to-tray behavior', 'Tray', ['shortcut', 'hotkey', 'tray']],
  ['settings', 'Settings', 'Reset Theme & Defaults', 'Restore Midnight Slate theme or factory settings safely', 'Reset', ['reset', 'default']],
  ['settings', 'Settings', 'Privacy & Zero-Telemetry Guarantee', 'Verify 100% local execution with zero analytics or uploads', 'Offline', ['privacy', 'offline', 'local']],
];

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const TOOLS_CATALOG: ToolCatalogItem[] = RAW_TOOLS.map(
  ([route, category, name, description, badge, keywords = []], index) => ({
    id: `${route}:${slugify(name)}:${index}`,
    name,
    category,
    route,
    subTool: slugify(name),
    description,
    keywords: [name.toLowerCase(), category.toLowerCase(), ...keywords],
    badge,
  }),
);

export const TOOL_COUNT = TOOLS_CATALOG.length;

export function searchTools(query: string, limit = 30): ToolCatalogItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return TOOLS_CATALOG.slice(0, limit);

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ item: ToolCatalogItem; score: number }> = [];

  for (const item of TOOLS_CATALOG) {
    const nameL = item.name.toLowerCase();
    const catL = item.category.toLowerCase();
    const descL = item.description.toLowerCase();
    const kwText = item.keywords.join(' ');
    const hay = `${nameL} ${catL} ${descL} ${kwText}`;

    let score = 0;
    let allMatch = true;
    for (const tok of tokens) {
      if (!hay.includes(tok)) {
        allMatch = false;
        break;
      }
      if (nameL === tok) score += 120;
      else if (nameL.startsWith(tok)) score += 60;
      else if (nameL.includes(tok)) score += 35;
      else if (catL.includes(tok)) score += 18;
      else if (kwText.includes(tok)) score += 15;
      else score += 5;
    }

    if (allMatch) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, limit).map((s) => s.item);
}

export function getToolsByRoute(route: ToolRouteId): ToolCatalogItem[] {
  return TOOLS_CATALOG.filter((t) => t.route === route);
}

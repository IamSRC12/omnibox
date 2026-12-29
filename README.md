# OmniBox

[![CI](https://github.com/IamSRC12/omnibox/actions/workflows/ci.yml/badge.svg)](https://github.com/IamSRC12/omnibox/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/IamSRC12/omnibox?style=flat-square)](https://github.com/IamSRC12/omnibox/releases/latest)
[![License](https://img.shields.io/github/license/IamSRC12/omnibox?style=flat-square)](LICENSE)

A 100% offline-first, cross-platform desktop toolkit & media downloader built with **Electron**, **React 18**, **TypeScript**, **Tailwind CSS**, **Sharp**, **FFmpeg**, **pdf-lib**, **7-Zip**, and **yt-dlp**.

- **[Download Latest Release (`v1.4.0`)](https://github.com/IamSRC12/omnibox/releases/latest)** · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)

## UI Design Previews

![OmniBox Home Dashboard](docs/screenshots/01_Home_Dashboard.jpg)

| Downloader & Preview | Visual Pipeline Builder |
| :---: | :---: |
| ![OmniBox Downloader](docs/screenshots/02_Downloader.jpg) | ![OmniBox Pipeline Builder](docs/screenshots/13_Visual_Pipeline_Builder.jpg) |

*(Additional design sheets are under [`docs/screenshots/`](docs/screenshots/).)*

## Toolkit Overview

| Module | Highlights |
| --- | --- |
| **Downloader** | `yt-dlp` format inspector, 4K/HDR & playlist batch downloads, MP3/FLAC extraction, clip ranges, SponsorBlock, subtitles, and `cookies.txt` |
| **Browser Sniffer** | Isolated `<webview>` sniffer for HLS/M3U8, DASH/MPD, MP4/WebM & subtitles + local MV3 companion extension bridge (`127.0.0.1:48291`) |
| **Universal Converters** | Batch video, audio, image, data (`JSON`/`CSV`/`YAML`), Markdown, and subtitle conversions |
| **PDF Studio** | Merge, split, compress, rotate, reorder, watermark, page numbers, images-to-PDF, metadata editing, and form flattening (`pdf-lib` / `qpdf`) |
| **Video & Audio Studios** | FFmpeg trim, compress (NVENC/QSV/AMF/CPU), GIF, burn-in subs, watermarks, 10-band EQ, EBU R128 loudness normalization, and live output previews |
| **Image Studio** | Sharp-powered batch resize, crop, compress, WebP/AVIF/ICO conversion, EXIF scrubbing, color palettes, and favicon packs |
| **Files & Archives** | `7z`/ZIP/TAR/RAR handling, bulk dry-run renamer, SHA-256 duplicate finder, file splitter/joiner, and **off-thread `worker_threads` disk-space analyzer** |
| **Dev & Text Tools** | 60+ offline utilities: JSON/XML/SQL/CSS formatters, JWT decoder, regex tester, diff checker, hashes, UUID/ULID, cron parser, calculators |
| **Security & Privacy** | AES-256-GCM + `scrypt` file/text encryption, SHA-256 verifier, secure shredder, CSPRNG password/passphrase generator |
| **Network, QR & LAN** | PIN-protected LAN file drop server, QR/Wi-Fi/vCard/Code 128B generator, TCP port check, and IPv4/CIDR subnet planner |
| **Pipelines & Watch Folders** | Visual `@xyflow/react` node workflows and automated chokidar watch folders with clean `before-quit` teardown |
| **Unified Job Queue** | Concurrency control, pause/resume/cancel/retry, speed/ETA telemetry, and **atomic crash/restart job recovery** |

## Architecture & Hardening

- **Sandboxed Electron Shell:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, hardened `<webview>` guest policy, and MIME-allowlisted `omnibox-file://` protocol handler supporting `206` HTTP Range streaming for local previews.
- **Off-Thread Disk Analysis:** `folder-size` and `empty-folders` scans run in a dedicated Node `worker_threads` bundle (`dist/main/disk-scan-worker.cjs`) with iterative BFS traversal, `lstat(..., { bigint: true })` NTFS junction/cycle protection, depth/file safety caps, throttled progress, and clean cancellation/termination.
- **Crash-Resilient Queue:** Job snapshots persist atomically via `AppStore`; interrupted active jobs are restored transparently on restart as failed with a clear recovery message instead of silently disappearing.

## Local Run & Build

### Prerequisites
- **Node.js** `>= 20`
- Optional local engines on `PATH` (auto-detected): `ffmpeg` / `ffprobe`, `yt-dlp`, `7z`, `qpdf`

### Commands
```bash
npm install
npm run typecheck   # Type-check renderer & main/worker TypeScript
npm run dev         # Launch Vite renderer + Electron desktop shell
npm run build       # Build dist/main/*, dist/preload/*, and dist/renderer/*
npm run dist:win    # Package Windows NSIS installer + portable exe (release/)
```

Cross-platform packaging targets: `npm run dist:mac` (DMG/ZIP) and `npm run dist:linux` (AppImage/deb).

## Companion Browser Extension

Load the Manifest V3 helper from [`extension/`](extension/) via `chrome://extensions` → **Developer mode** → **Load unpacked** to send sniffed media URLs to OmniBox over `127.0.0.1:48291`.

## License

Released under the [MIT License](LICENSE). © 2026 SRC ([@IamSRC12](https://github.com/IamSRC12)).

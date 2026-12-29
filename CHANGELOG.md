# Changelog

All notable changes to **OmniBox** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Vitest unit tests covering `JobQueue` concurrency/priority/abort lifecycle and `TOOLS_CATALOG` integrity.
- `SHA256SUMS.txt` checksum generation in release workflow and weekly Dependabot updates.

### Changed
- Moved UI preview screenshots from `_mockups/OmniBox_UI_Designs/` to `docs/screenshots/` and compressed from 22.19 MB to 2.08 MB (90.6% smaller).

## [1.4.0] - 2026-12-27

### Added
- Initial public release of OmniBox Windows x64 installer and portable executable: offline downloader, browser sniffer, universal converters, PDF/Video/Audio/Image studios, off-thread disk analyzer, and crash-resilient job queue.

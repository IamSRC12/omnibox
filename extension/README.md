# OmniBox Companion Extension (MV3)

One-click Manifest V3 browser extension for **Chrome**, **Microsoft Edge**, and **Brave**. Sends videos, audio tracks, and authenticated session cookies straight to your local OmniBox desktop app over `http://127.0.0.1:48291` — 100% local, zero cloud telemetry.

## Install (Load Unpacked)

1. Open your browser's extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this `extension/` folder.
4. Launch the **OmniBox** desktop app (bridge runs automatically on `127.0.0.1:48291`).
5. Copy the **Bridge Auth Token** from OmniBox **Settings → Browser Extension** and paste it into the extension popup (stored locally via `chrome.storage.local` and sent as `X-OmniBox-Token`).

## Features

- Injects a floating emerald **Download with OmniBox** button on YouTube, Instagram, Facebook, TikTok, X, and Reddit.
- Popup shows live OmniBox bridge status, current tab URL, and preferred quality selector (8K/4K/1440p/1080p/720p MP4, MP3 320k, FLAC, M4A, SRT).
- Safely forwards active-tab cookies and `Referer` header only to `127.0.0.1:48291` so authenticated/age-restricted downloads succeed locally via `yt-dlp`.

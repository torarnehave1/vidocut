# VidoCut

Browser-based multi-track video editor built with React 19, TypeScript, Vite 6, Tailwind CSS 4, and client-side `ffmpeg.wasm`.

**Live app:** https://vidocut.vegvisr.org/  
**Repository:** https://github.com/torarnehave1/vidocut

---

## Features

### Multi-Track Timeline & Clip Editing
- **Media support:** Upload or drag-and-drop video, image, and audio files (`mp4`, `mov`, `webm`, images, `wav`, `mp3`, `m4a`, `aac`, `ogg`, `flac`). Dropping audio onto an empty project creates a matching placeholder canvas clip.
- **Non-destructive trimming & splitting:** Drag left/right clip handles on the timeline, edit exact numeric Start/End times, capture Start/End from the playhead in local clip time, split clips at the playhead, duplicate selections, reorder clips, and delete clips.
- **Navigation & scrubbing:** Pointer/touch scrubbing across the ruler, playhead handle, and track lanes with edge auto-scroll; horizontal zoom from `1 px/s` to `1000 px/s` (slider, buttons, `Ctrl`/`Cmd` + scroll, presets `1x`/`3x`/`10x`/`MAX`, and **Fit Screen**).
- **Keyboard shortcuts:** `Space` (play/pause), `Esc` (stop & rewind to start), `Delete`/`Backspace` (delete selected audio clip when the Voice tab is active).

### Audio Lanes & Voiceovers
- **Multiple audio tracks:** Add, rename, mute (preview + export), and delete audio lanes; drag sound clips across time or between lanes.
- **Voice sources:**
  - **Microphone recording:** In-browser `MediaRecorder` capture (`audio/webm;codecs=opus` or `audio/ogg;codecs=opus` at 48 kHz / 128 kbps).
  - **Audio file upload:** Direct import onto the active audio lane.
  - **AI Voice (Gemini TTS):** Generate spoken voiceovers with 5 voices (`Kore`, `Puck`, `Charon`, `Fenrir`, `Zephyr`) via `gemini-2.5-flash-preview-tts`.
  - **Split Audio to Track:** Extract a video clip's soundtrack onto its own dedicated audio lane while muting the source video clip (restores clip audio if the extracted track is deleted).
- **Perceptual volume controls:** 0–100% sliders for both video clips and audio tracks using a perceptual curve (`gain = slider^1.661`, ≈ −10 dB per halving) applied identically in live preview and export.

### Text Layers & Watermark
- **Text / Subtitles:** Presets (**Heading**, **Lower Third**, **Caption**, **Custom**), draggable/trimmable timeline bars, configurable timing, font size (12–64 px), text color, background style, 9-point screen position grid, bold/italic/shadow toggles, and a global burn-in switch.
- **Watermark / Logo:** Upload a transparent PNG/image logo, configure 7-point position, scale (5–40%), opacity (10–100%), and a visible time range (`Start Time` / `End Time`) so uncovered timeline stretches skip re-encoding during export.

### Cloud Media Import & Upload
- **Vegvisr Photo Albums (`Load from album`):** Browse and search your Vegvisr albums, multi-select photos/videos/audio in pick order, download large files in resilient 4 MB HTTP Range chunks, and upload new media (up to 95 MB per file) directly to an album.
- **Google Photos (`Import from Google Photos`):** Runs a Google Photos Picker session using your Vegvisr-connected Google token and downloads selected photos/videos through the Vegvisr auth worker proxy.

### Offline MP4 Export (`ffmpeg.wasm`)
- **Segmented pipeline:** Splits each clip at subtitle and watermark boundaries. Stretches with no active overlay and matching resolution use fast `-c:v copy` stream-copy; only stretches needing overlays or scaling are re-encoded with `libx264` (`-preset ultrafast`, `yuv420p`).
- **Resolution policy:** Exports up to `1920px` when no logo or text layers are active (enabling fast stream-copy for 1080p footage), and caps at `1280px` when overlays require single-threaded WASM re-encoding.
- **Static overlay compositing:** Each active subtitle and watermark is rendered once to a transparent PNG and composited via ffmpeg's time-gated `overlay` filter (`between(t,start,end)`).
- **Audio muxing:** Probes clips for audio streams (`hasAudioStream`), trims and delays each non-muted clip soundtrack and voiceover track (`atrim`, `adelay`, `volume`), mixes multiple inputs with `amix=normalize=0`, and muxes into AAC (192k) MP4 with `-movflags +faststart`.

### Persistence & Responsive Layout
- **Auto-save:** Automatically persists project state (including media blobs) to browser IndexedDB (`idb-keyval`, key `vocalcut-project`) with a 1-second debounce.
- **Portable project files:** Save and reopen `.vidocut` JSON project files (embeds clip and voiceover files as base64 data URLs).
- **Desktop & mobile UI:** Adapts below `md` to a bottom tool tab bar, slide-up contextual sheet, header overflow menu, and 44 px touch targets.

---

## Architecture & Project Structure

```text
vidocut/
├── index.html                        # Entry HTML & Vegvisr favicons
├── package.json                      # Dependencies and npm scripts
├── vite.config.ts                    # Vite config, COOP/COEP headers, __APP_VERSION__ git SHA injection
├── tsconfig.json                     # TypeScript config (ES2022, bundler resolution, noEmit)
├── metadata.json                     # App metadata & microphone permission declaration
├── .env.example                      # Environment variable template (GEMINI_API_KEY, APP_URL)
└── src/
    ├── main.tsx                      # React 19 entry point
    ├── index.css                     # Tailwind CSS v4 theme tokens & glass/scrollbar utilities
    ├── types.ts                      # Core data structures (VideoState, VideoClip, AudioTrack, Voiceover, Subtitle)
    ├── vite-env.d.ts                 # Vite client & __APP_VERSION__ type declarations
    ├── App.tsx                       # AuthGate + VidoCutApp (timeline, preview, panels, persistence, export orchestration)
    ├── components/
    │   ├── Login.tsx                 # Vegvisr email magic-link sign-in screen
    │   ├── AlbumImport.tsx           # Vegvisr photo album browser, uploader, and multi-select import modal
    │   └── GooglePhotosImport.tsx    # Google Photos Picker session & download UI
    ├── lib/
    │   ├── auth.ts                   # Reads stored Vegvisr user & X-API-Token from localStorage
    │   ├── albums.ts                 # Vegvisr albums/R2 API client, 4 MB Range downloader, XHR uploader
    │   ├── googlePhotos.ts           # Google Photos Picker API client + Vegvisr auth proxy integration
    │   └── ffmpegExport.ts           # ffmpeg.wasm loader, segment trim/copy, concat, overlay pass, audio filter graph
    └── services/
        └── gemini.ts                 # Gemini TTS (generateAIVoice) and audio transcription (transcribeAudio)
```

### Core Data Model (`src/types.ts`)

| Type | Key Fields | Notes |
| --- | --- | --- |
| `VideoState` | `clips`, `subtitles`, `voiceovers`, `audioTracks?`, `watermarkUrl?`, `watermarkSize?`, `watermarkPosition?`, `watermarkOpacity?`, `watermarkStart?`, `watermarkEnd?` | Persisted to IndexedDB (`vocalcut-project`) and `.vidocut` files |
| `VideoClip` | `id`, `url`, `file?`, `duration`, `trimStart`, `trimEnd`, `type` (`'video' \| 'image'`), `muted?`, `volume?` | Rendered on stacked per-clip timeline lanes |
| `AudioTrack` | `id`, `name`, `muted?` | Timeline audio lanes; legacy projects auto-migrate via `normalizeAudioTracks` |
| `Voiceover` | `id`, `url`, `file?`, `clipId?`, `relativeStartTime`, `type` (`'recorded' \| 'ai' \| 'extracted'`), `text?`, `duration?`, `volume?`, `trackId?` | Anchored relative to a clip or timeline offset on an `AudioTrack` |
| `Subtitle` | `id`, `text`, `start`, `end`, `fontSize?`, `color?`, `backgroundColor?`, `positionY?`, `positionX?`, `fontWeight?`, `fontStyle?`, `hasShadow?` | Global timeline time (`start` / `end` in seconds) |

---

## External Services & Integrations

| Service / Endpoint | Purpose | Auth |
| --- | --- | --- |
| `https://cookie.vegvisr.org` | Magic-link login (`/login/magic/send`, `/login/magic/verify`) | Email / magic token |
| `https://dashboard.vegvisr.org` | User role & profile metadata (`/get-role`, `/userdata`) | Email lookup |
| `https://albums.vegvisr.org` | List user photo albums (`/photo-albums?includeMeta=1`) | `X-API-Token` |
| `https://photos-api.vegvisr.org` | List album media (`/list-r2-images`) & upload media (`/upload`, ≤ 95 MB) | `X-API-Token` |
| `https://auth.vegvisr.org` | Google Photos OAuth connect (`/picker/auth`), token lookup (`/picker/get-credentials`), media proxy (`/picker/proxy-image`) | `X-API-Token` |
| `https://photospicker.googleapis.com/v1` | Google Photos Picker session & item listing | Google OAuth Bearer token |
| `https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm` | `ffmpeg-core.js` and `ffmpeg-core.wasm` loaded on first export | Public CDN |
| Google Gemini API (`@google/genai`) | AI voiceover TTS (`gemini-2.5-flash-preview-tts`) & transcription helper (`gemini-3-flash-preview`) | `GEMINI_API_KEY` |

---

## Local Development

### Prerequisites
- Node.js 20+ and npm

### Setup & Run
1. Install dependencies:
   ```bash
   npm install
   ```
2. Optional: create `.env.local` from `.env.example` if you want Gemini AI Voice generation enabled:
   ```bash
   cp .env.example .env.local
   # Set GEMINI_API_KEY=...
   ```
3. Start the dev server (runs on `http://localhost:3000` with `COOP`/`COEP` headers):
   ```bash
   npm run dev
   ```

### Scripts
| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server on port `3000` (`0.0.0.0`) |
| `npm run lint` | Type-check the codebase (`tsc --noEmit`) |
| `npm run build` | Production build to `dist/` (embeds current git short SHA as `__APP_VERSION__`) |
| `npm run preview` | Preview the production `dist/` bundle locally |
| `npm run clean` | Remove `dist/` |

---

## Deployment

Pushing to `origin/main` triggers automatic Cloudflare Pages builds and deploys to https://vidocut.vegvisr.org/.

The header displays the short Git commit SHA (`__APP_VERSION__`) injected at build time in `vite.config.ts` so the deployed build can be verified directly in the UI.

---

## Technical Notes & Caveats

- **Authentication gate:** `App.tsx` wraps the editor in `AuthGate`, which requires a Vegvisr magic-link session stored in `localStorage` (`user`).
- **Stream-copy keyframe snapping:** Plain video trims on the fast stream-copy path (`-ss` before `-i` with `-c:v copy`) snap start points to the nearest keyframe in exchange for fast single-threaded WASM exports.
- **Client-side API key:** `GEMINI_API_KEY` is injected at build time via Vite `define` (`vite.config.ts`); if unset, core editing/export still works and only AI Voice calls fail.
- **No automated test runner:** Verification currently relies on `npm run lint`, `npm run build`, and manual/browser testing.
- **Single-component editor:** Most editor state and UI currently live in `src/App.tsx`.

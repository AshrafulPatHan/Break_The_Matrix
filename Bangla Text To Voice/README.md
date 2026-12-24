# বাংলা ভয়েস — Bangla Text To Voice

A Bangla text-to-speech studio built with **Bun.js**, **HTML**, **CSS**, and **vanilla JavaScript**.
Type or paste Bangla text, generate natural Bangla speech, listen at different speeds, and
download the result as an MP3 file.

## Features

- Bangla text-to-speech served by a Bun backend (`/api/tts`)
- Custom audio player: play/pause, seek bar, animated waveform and live progress
- Playback speed presets: `০.৭৫×`, `১×`, `১.২৫×`, `১.৫×`
- MP3 download
- Sample texts, character counter (up to 5,000 characters), and `Ctrl + Enter` shortcut
- One-click launcher (`start.sh`) that starts the server in the background and opens a new
  **Brave** tab
- Responsive Bangla UI, keyboard-friendly controls, reduced-motion support
- Automatic port selection (`3000`, then `3001`, …) if the default port is busy
- In-memory audio cache so repeating the same text is instant

## Requirements

- [Bun](https://bun.sh) 1.x
- Brave browser (`brave-browser`) for the one-click launcher
- `curl` (used by `start.sh` to check server health)
- Internet connection (speech is generated through an online text-to-speech service)

No npm dependencies are needed.

## Quick start

### One-click / launcher script

Make sure `start.sh` is executable (it already is in this repository):

```bash
chmod +x start.sh
```

Then run or double-click `start.sh`:

```bash
./start.sh
```

What happens:

1. If the server is already running, it simply opens a new Brave tab.
2. Otherwise it starts `bun run server.js` in the background with logs in `.run/server.log`.
3. It waits for `/api/health` to respond, then runs `brave-browser --new-tab <url>`.
4. The terminal (if any) can be closed; the server keeps running in the background.

To stop the background server:

```bash
./stop.sh
```

Useful environment variables:

```bash
PORT=4000 ./start.sh          # preferred starting port
BUN_BIN=/path/to/bun ./start.sh
BRAVE_BIN=/path/to/brave ./start.sh
```

> On some desktop file managers, clicking an executable `.sh` file may open it in a text
> editor depending on your file-manager settings. In that case choose **Run** / **Run with
> Bash**, or run `./start.sh` from a terminal.

### Manual start (development)

```bash
bun run server.js
# or, with auto-reload while editing:
bun run dev
```

Then open <http://localhost:3000> in Brave or any modern browser.

## Project structure

```text
Bangla Text To Voice/
├── server.js              # Bun server: static files, /api/health, /api/tts
├── start.sh               # Starts server in background + opens Brave new tab
├── stop.sh                # Stops the background server
├── package.json           # Bun scripts ("start", "dev")
├── .gitignore
├── README.md
├── public/
│   ├── index.html         # App markup (Bangla UI)
│   ├── styles.css         # Complete responsive design system
│   ├── app.js             # Frontend logic: TTS request, audio player, UI state
│   └── favicon.svg        # Site icon
└── .run/                  # Runtime files created automatically (git-ignored)
    ├── server.url
    ├── server.pid
    ├── server.json
    └── server.log
```

## How it works

```text
Browser (public/app.js)
   │  POST /api/tts { "text": "…" }
   ▼
Bun server (server.js)
   │  • validates + normalizes text (max 5,000 chars)
   │  • splits text into ≤180-character sentence/word chunks
   │  • fetches MP3 audio per chunk (up to 3 chunks in parallel, with retry)
   │  • joins MP3 chunks, caches the result in memory
   ▼
Browser
   │  • receives audio/mpeg blob
   │  • plays it through <audio> + custom controls
   │  • offers MP3 download via Blob URL
```

Speech is generated with Google Translate's public TTS endpoint (`tl=bn`). It requires
internet access and does not need an API key. That endpoint is unofficial and may change or
rate-limit requests; the server retries failed chunks and supports a second endpoint as a
fallback.

## API

### `GET /api/health`

```json
{
  "ok": true,
  "app": "bangla-text-to-voice",
  "name": "Bangla Text To Voice",
  "uptimeSeconds": 12,
  "maxTextLength": 5000
}
```

### `POST /api/tts`

Request:

```bash
curl -X POST http://localhost:3000/api/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"আমি বাংলায় গান গাই।"}' \
  --output bangla-voice.mp3
```

`GET /api/tts?text=...` is also supported. Limits:

- Text: 1–5,000 characters
- Request body: 64 KB
- Returns `audio/mpeg` on success, or JSON `{ "error": "…" }` with a suitable status code
- `X-TTS-Chunks` and `X-TTS-Cache` (`HIT` / `MISS`) response headers are included

## Notes

- The server binds to `127.0.0.1` only, so it is available locally and not exposed to your
  network.
- The app sends the submitted text to the online TTS service. Do not enter passwords,
  national ID numbers, or other sensitive personal information.
- Google Fonts (`Hind Siliguri`, `Tiro Bangla`, `Space Grotesk`) are loaded from the web;
  local Bangla fallback fonts (such as `Noto Sans Bengali`) are used if unavailable.
- If the server does not start, check `.run/server.log`. If Brave does not open, make sure
  `brave-browser` is installed or set `BRAVE_BIN=/path/to/brave`.

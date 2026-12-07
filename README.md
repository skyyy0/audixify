<div align="center">

<img src="./public/icon.svg" width="84" height="84" alt="Audixify Logo" />

# Audixify

**AI-Powered Adaptive Music Streaming, Synced Lyrics, Audio Studio & Real-Time Listen Together**

Built for **Devpost Hackathon** by **sky** (`@sekaynotdev`)

[![Live App](https://img.shields.io/badge/Live%20Demo-audixify.skydev.my.id-FF4D2E?style=for-the-badge)](https://audixify.skydev.my.id/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5%2B-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind-v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Vercel Ready](https://img.shields.io/badge/Deploy-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://vercel.com/)

</div>

---

## Inspiration & Problem

Music discovery across Indonesia, Asia, and global charts is often fragmented across platforms—while features people actually love (time-synced lyrics, lyric fragment search, customizable equalizers, music videos, collaborative rooms, and conversational AI playback control) are locked behind separate apps or paywalls.

**Audixify** brings everything into one cohesive, installable Progressive Web App (PWA): a full-length music streaming experience powered by live multi-source catalog discovery, resilient background audio playback, real-time **Listen Together** rooms, and **Dixy AI**—an integrated AI music concierge that talks naturally *and* controls the player directly.

---

## Key Features

### 1. Dixy AI — Conversational Music Concierge & Player Control
- **Natural-Language Playback**: Tell Dixy *"putarkan lagu Dewa 19 Kangen"*, *"setelin lagu chill buat kerja"*, or *"rekomendasi 4 lagu Indo indie malam ini"*. Dixy analyzes intent, outputs a structured JSON command (`play`, `queue`, `recommend`, `search`, `pause`, `resume`, `next`, `previous`), resolves tracks against the live Audixify catalog, and triggers playback automatically.
- **Multi-Model Switcher**: Switch seamlessly between **GLM 5.3 Flash** (default, fast), **DeepSeek v4.1 Flash** (context & recommendation depth), and **GPT-6 Luna** (expressive music conversation) backed by server-side OpenAI-compatible routing (`FREEMODEL_API_KEY`).
- **Context-Aware**: Dixy knows what track is currently loaded/playing and your recent listening history.

### 2. Multi-Source Live Catalog & Background-Resilient Playback Engine
- **Regional Feeds & Charts**: Dedicated curated feeds and top charts across **Indonesia** (Dewa 19, Tulus, Sheila On 7, Hindia, Bernadya, Slank, NOAH), **Asia** (K-Pop, J-Pop, Mandopop), and **Global** charts, plus 11+ genre filters.
- **Multi-Source Resolution**: Combines YouTube Music (`WEB_REMIX` + direct audio extraction), Spotify public charts/embeds, SoundCloud, iTunes, Piped, Dailymotion, and Bilibili resolution into a unified playable catalog.
- **Background & Screen-Off Continuity**: Uses native `<audio>`/`<video>` hardware offload when the EQ is flat, adaptive `Hls.js` buffering & recovery, queue prefetching, stall watchdogs, `visibilitychange` resume, and full `MediaSession` lock-screen controls (including seek & position state).

### 3. Synced Lyrics, Lyric Finder & Music Video Mode
- **Time-Synced Karaoke Lyrics**: Live scrolling lyrics synchronized to playback position with tap-to-seek and local caching.
- **Search by Lyrics**: Remember only one line of a chorus? Find the song directly from lyric fragments.
- **Shareable Lyric & Story Cards**: Generate clean lyric share cards and **3-Song Story Collages** with custom gallery photos.
- **Native Music Video Player**: Switch from audio to MV mode cleanly inside the player.

### 4. Audio Studio & Social Listening
- **5-Band Web Audio Equalizer & Live Spectrum Visualizer**: Tune 60Hz, 230Hz, 910Hz, 4kHz, and 14kHz bands with presets and real-time frequency bars.
- **Listen Together Rooms**: Create or join real-time synchronized listening rooms (`?room=CODE`) powered by Firebase Firestore.
- **Collaborative Playlists, Release Radar & Streak Vault**: Follow favorite artists for new releases, sync playlists across devices, and unlock listening streak badges.

### 5. Security & Anti-Abuse Architecture
- **Proof-of-Work Browser Shield (`/api/shield`)**: Lightweight SHA-256 PoW handshake + `X-Requested-With` validation protects public scraping & AI routes from automated bots.
- **HMAC-Signed Media Proxies**: Audio, HLS manifests, and artwork proxies enforce strict URL allowlists, SSRF protection, and time-limited HMAC signatures.
- **Safe Mode Interactive Captcha**: Automatic burst/reload-spam detection triggers a server-signed SVG captcha verification flow.
- **Hardened Firestore Rules**: Strict schema validation, immutable ownership fields, server-timestamp enforcement, and developer authority isolation (`firestore.rules`).

---

## System Architecture

```text
+-------------------------------------------------------------------+
|  Client SPA (React 19 + TypeScript + Vite + Tailwind v4 + PWA)    |
|  - Discover / Charts / Search / Dixy AI / Library / Listen Room   |
|  - Audio Engine (HTML5 Audio + Hls.js + Web Audio 5-Band EQ)      |
|  - PoW Shield Client (src/utils/apiFetch.ts)                      |
+---------------------------------+---------------------------------+
                                  | HTTPS + X-Audixify-Shield (PoW)
                                  v
+-------------------------------------------------------------------+
|  Express API / Vercel Serverless Entry (api/index.ts -> server/)  |
|  - Security Middleware (PoW guard, rate limits, HMAC media sign)  |
|  - Dixy AI Orchestrator (server/dixy.ts -> freemodel.in/v1)       |
|  - Multi-Source Music & Lyrics Scraper (server/scraper.ts)        |
|  - Audio / HLS / Artwork Streaming Proxies (server/app.ts)        |
+-------------------+-----------------------------+-----------------+
                    |                             |
                    v                             v
      +---------------------------+   +---------------------------+
      |  freemodel.in LLM API     |   |  Firebase Auth & Cloud    |
      |  - glm-5.3-flash          |   |  Firestore (Profiles,     |
      |  - deepseek-v4.1-flash    |   |  Playlists, Listen Rooms, |
      |  - gpt-6-luna             |   |  Support Threads)         |
      +---------------------------+   +---------------------------+
```

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Motion (`motion/react`), Lucide Icons |
| **Audio & Media** | HTML5 Media, `hls.js`, Web Audio API (5-Band BiquadFilter EQ + AnalyserNode), MediaSession API |
| **AI Integration** | OpenAI SDK (`openai`) routed server-side to `https://freemodel.in/v1` (`glm-5.3-flash`, `deepseek-v4.1-flash-1017`, `gpt-6-luna`) |
| **Backend** | Node.js, Express 4, TypeScript (`tsx` locally, `@vercel/node` via `api/index.ts` in production) |
| **Database & Auth** | Firebase Authentication (Google Sign-In) & Cloud Firestore |
| **PWA** | `vite-plugin-pwa` (Workbox offline asset caching & standalone mobile/desktop installability) |

---

## Local Development

### Prerequisites
- **Node.js 20+** and **npm**

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/skyyy0/audixify.git
cd audixify
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your credentials:
```bash
cp .env.example .env
```

```env
AUDIXIFY_SHIELD_SECRET=your-random-32-byte-hmac-secret
FREEMODEL_API_KEY=your-freemodel-api-key
```

> **Note:** `FREEMODEL_API_KEY` is strictly read on the server (`/api/ai/chat`) and is never exposed to the browser bundle.

### 3. Run the Full-Stack Dev Server
```bash
npm run dev
```
The Express + Vite middleware server runs on `http://localhost:3000`.

### 4. Type Check & Production Build
```bash
npm run lint
npm run build
```

---

## Deploying to Vercel

1. Import the repository into **Vercel** with the **Vite** framework preset (`npm run build` -> `dist`).
2. Add the following **Environment Variables** in **Vercel Project Settings -> Environment Variables**:
   - `FREEMODEL_API_KEY` — Your API key for Dixy AI (`https://freemodel.in/v1`)
   - `AUDIXIFY_SHIELD_SECRET` — A strong random secret string for consistent HMAC signing across serverless instances
3. Deploy! `vercel.json` automatically routes all `/api/*` endpoints (including nested routes like `/api/ai/chat` and `/api/ai/models`) to `api/index.ts` with `maxDuration: 30` and serves the SPA cleanly.

---

## Project Structure

```text
├── api/
│   └── index.ts              # Vercel serverless Express entry point & URL normalizer
├── server/
│   ├── app.ts                # Express API routes, audio/HLS/artwork proxies
│   ├── dixy.ts               # Dixy AI multi-model orchestration & command parser
│   ├── scraper.ts            # Multi-source catalog, lyrics & stream resolver
│   └── security.ts           # PoW browser shield, HMAC signer, rate limits & captcha
├── src/
│   ├── components/           # UI views (Discover, Charts, Search, DixyView, Library, ListenTogether, Profile)
│   ├── context/              # AuthContext, PlayerContext, SharedPlaylistsContext
│   ├── hooks/                # useListenRoom, usePWAInstall, useSharedPlaylists
│   ├── utils/                # apiFetch (PoW), audioEqualizer, lyricsCache, canvasImage
│   └── types/                # Shared TypeScript interfaces
├── firestore.rules           # Hardened Cloud Firestore security rules
├── vercel.json               # Vercel routing, function config & security headers
└── server.ts                 # Local Node/Express + Vite dev & production entrypoint
```

---

<div align="center">
  Made with care by <strong>sky</strong> (<a href="https://audixify.skydev.my.id/">audixify.skydev.my.id</a>)
</div>

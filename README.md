# Flow – Zero-cost personal RSS reader (PWA)

A minimal RSS reader you can add to your iPhone Home Screen (Safari → Share → Add to Home Screen). No login, no database, manual refresh only. Data stays on your device (sources and hidden IDs in `localStorage`). Feeds are fetched via a small serverless API to avoid CORS.

---

## Architecture (high level)

- **Frontend**: Single-page app (Vite + React + TypeScript). Mobile-first layout, works in Safari and when “installed” as a home-screen app.
- **Backend**: One Vercel Serverless Function, `GET /api/fetch?url=<encoded_url>`. Validates URL (http/https), fetches the feed server-side, parses Reddit JSON or RSS/Atom XML, returns a normalized JSON list of items.
- **No database**: Sources and hidden-item IDs are stored only in the browser (`localStorage` keys: `rss_sources_v1`, `rss_hidden_v1`). No sync across devices.
- **No auth**: The app is for personal use; there are no accounts or login.
- **Manual refresh only**: A “Refresh” button triggers fetching all configured sources; no background jobs or polling.
- **Feed parsing**: Reddit listings (`.json?raw_json=1`) are parsed in the API; RSS/Atom feeds are parsed with `rss-parser` in Node. Items are normalized to `id`, `title`, `link`, `publishedAt` (ISO8601).
- **Stable IDs**: Item `id` comes from RSS `<guid>` or Atom `<id>` when present; otherwise a hash of `(sourceUrl + link)` so the same item keeps the same ID across refreshes and can be hidden reliably.
- **Deduplication**: Merged list is deduplicated by `id` and sorted by `publishedAt` (newest first). One bad source does not block others (per-source errors shown in the UI).
- **Deployment**: Single Vercel project: frontend build output is served as the site, `/api/*` is handled by serverless functions. No VPS, no paid tier required (Hobby/free is enough).
- **PWA-style**: `manifest.json` and meta tags support “Add to Home Screen” on iPhone; the app runs in a standalone-like window and works with MDM devices as a normal web app (no special permissions).

---

## File tree

```
/
├── api/
│   └── fetch.ts              # GET /api/fetch?url=... — fetch and normalize feed
├── frontend/
│   ├── public/
│   │   └── manifest.json     # PWA manifest for Add to Home Screen
│   ├── src/
│   │   ├── App.tsx           # Main app state, refresh, sources UI toggle
│   │   ├── FeedList.tsx      # Merged feed list; hide; open link
│   │   ├── FeedList.css
│   │   ├── Header.tsx        # Title, Refresh, Sources buttons
│   │   ├── Header.css
│   │   ├── SourceManager.tsx # Add / edit / delete sources
│   │   ├── SourceManager.css
│   │   ├── api.ts            # Client: call /api/fetch
│   │   ├── storage.ts        # localStorage: sources, hidden IDs
│   │   ├── index.css         # Global styles
│   │   ├── main.tsx          # React entry
│   │   └── vite-env.d.ts     # Vite env types (VITE_API_BASE_URL)
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.node.json
│   └── vite.config.ts
├── .gitignore
├── package.json              # Root deps (rss-parser for API)
├── vercel.json               # Build output = frontend/dist, rewrites, install
└── README.md
```

---

## Commands

### Run locally

1. **Install dependencies (root + frontend)**  
   From the project root:

   ```bash
   npm install
   cd frontend && npm install && cd ..
   ```

2. **Option A – Full stack with Vercel CLI (recommended)**  
   So the frontend talks to the same-origin API:

   ```bash
   npx vercel dev
   ```

   Then open the URL it prints (e.g. `http://localhost:3000`). Refresh and Sources will hit `/api/fetch` on the same host.

3. **Option B – Frontend only (no API)**  
   If you only run the frontend, refresh will fail unless you point it at a deployed API:

   ```bash
   cd frontend && npm run dev
   ```

   To use a remote API (e.g. your Vercel deployment), create `frontend/.env`:

   ```env
   VITE_API_BASE_URL=https://your-project.vercel.app
   ```

   Then restart `npm run dev`. Leave `VITE_API_BASE_URL` unset when using `vercel dev` or production (same origin).

### Deploy to Vercel (use from any device)

1. **Sign in to Vercel** (free at [vercel.com](https://vercel.com)) if you haven’t.
2. **From the project root** (e.g. `~/Downloads/projects/Flow`), run:

   ```bash
   npx vercel
   ```

   - First time: log in when prompted (browser or token). Choose your scope (e.g. personal).
   - “Set up and deploy?” → **Y**.
   - “Which scope?” → your account.
   - “Link to existing project?” → **N** (or **Y** if you already created one).
   - “What’s your project’s name?” → e.g. **flow** (or leave default).
   - “In which directory is your code?” → **./** (Enter).
   - Vercel will install deps, build, and give you a URL like `https://flow-xxx.vercel.app`.

3. **Production URL (recommended):**

   ```bash
   npx vercel --prod
   ```

   That promotes the latest deploy to your main project URL (e.g. `https://flow.vercel.app` or your custom domain).

**No env vars needed** for basic use; the app and API run on the same domain. Use that URL on any phone, tablet, or computer. On iPhone: open the URL in Safari → Share → Add to Home Screen.

---

## iPhone checklist

### Add to Home Screen

1. Open the app in **Safari** (e.g. `https://your-app.vercel.app`).
2. Tap the **Share** button (square with arrow).
3. Scroll and tap **Add to Home Screen**.
4. Edit the name if you want, then tap **Add**.  
   The Flow icon will appear on your Home Screen. Opening it runs the app in a standalone-style window (no Safari UI). Works with normal MDM profiles; no special permissions.

### Test Refresh and Hide

1. **Refresh**  
   Tap **Refresh** in the header. The app will fetch all configured sources and show a single merged list (newest first). If a source fails, an error line appears for that source only; others still show.

2. **Hide (delete after reading)**  
   On any item, tap **Hide**. That item disappears and its ID is stored in `localStorage` under `rss_hidden_v1`; it will not show again on this device after future refreshes. This is device-only (no sync).

3. **Sources**  
   Tap **Sources** to add, edit, or delete feeds. Changes are saved in `localStorage` (`rss_sources_v1`). Defaults include a Reddit JSON feed and a couple of RSS/Atom feeds.

---

## Environment variables

- **`VITE_API_BASE_URL`**  
  Optional. Base URL for the API (e.g. `https://your-project.vercel.app`).  
  - **Omitted (or empty)** when the app is served from the same origin as the API (e.g. `vercel dev` or production on Vercel). The client then uses relative `/api/fetch?...`.  
  - **Set** only when the frontend runs on a different origin (e.g. local Vite dev against a deployed API). Example: `VITE_API_BASE_URL=https://flow-xxx.vercel.app` in `frontend/.env`.

- **`GEMINI_API_KEY`**  
  Optional. Used by backend AI features (e.g. Gemini). Get a key at [Google AI Studio](https://aistudio.google.com/api-keys).  
  - **Local:** Copy `.env.example` to `.env` and set `GEMINI_API_KEY=your_key`. Do not commit `.env`.  
  - **Vercel:** Project → Settings → Environment Variables → add `GEMINI_API_KEY` with your key.

No other environment variables are required for the MVP.

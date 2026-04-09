# Flow – Zero-cost personal RSS reader (PWA)

A minimal RSS reader you can add to your iPhone Home Screen (Safari → Share → Add to Home Screen). No login, no database, manual refresh only. Data stays on your device (`localStorage`). Feeds and AI helpers are served by Vercel serverless endpoints.

---

## Architecture (high level)

- **Frontend**: SPA built with Vite 5 + React 18 + TypeScript. Modern SaaS-style design system using plain CSS with custom properties (design tokens). **Dark mode** with manual toggle (persisted to `localStorage`); inline `<script>` in `index.html` applies the saved theme before first paint to prevent flash. Toast notifications via `sonner`. Reader/list/settings UX is optimized for mobile Safari and Home Screen mode.
- **Backend**: Multiple Vercel serverless functions under `/api/*`:
  - `GET /api/fetch` for source ingestion/normalization
  - `POST /api/ai/summarize`, `POST /api/ai/explain`, `POST /api/ai/macro-wrap`, `POST /api/ai/daily-question`, `POST /api/ai/hf-daily-paper`, `POST /api/ai/improve-answer`, `POST /api/ai/paper-deep-read`, `POST /api/ai/paper-assist`, `GET|POST /api/article-text` (allowlisted article HTML → `{ text, html }`: plain for AI, sanitized HTML for reader)
  - `GET /api/comments` (Reddit) and `GET /api/comments/hn` (Hacker News)
- **Shared libraries**: Reusable server-side code lives in `/lib/*` (outside `/api/` so Vercel does not count them as separate serverless functions — Hobby plan limit is 12).
- **Data model**: No database and no auth; all user-specific state is local (`localStorage`), including sources, hidden IDs, cached feed items, read stats, per-item like/dislike on feed cards (`rss_feed_item_votes_v1`, keyed by item id — not yet used for ranking), and AI caches.
- **Refresh model**: Manual refresh only. All sources are fetched **in parallel** (`Promise.allSettled`) so total refresh time equals the slowest source (~3-8s) rather than the sum of all sources (~20-40s). Per-source failures are isolated and shown in UI, so one bad source does not block other sources. When a source fails but a cached version exists (e.g. Daily HF Paper, Macro Wrap), the cached content is served silently without an error banner.
- **Special synthetic sources**:
  - Daily Macro Market Wrap: at most once per US/Eastern weekday, with cache fallback.
  - Daily Interview Question: deterministic per US/Eastern 12-hour slot (`AM` / `PM`) for up to ~2/day cadence.
  - **Daily HF Paper**: one pick per **same** US/Eastern 12-hour slot (`AM` / `PM`) as the interview question. The server loads [Hugging Face weekly papers](https://huggingface.co/papers) (`/papers/week/YYYY-Www`) in **page order**, skips papers already **opened in the reader** (`hf-paper-{id}` in read stats) and skips the sibling slot's paper for the same calendar day; title/abstract from the **arXiv API** (with up to 2 retries and linear backoff on transient failures); `link` is `arxiv.org/abs/...`. If nothing in the current week qualifies, the API returns an error (no older-week fallback). Read IDs expire with the same TTL as other seen items (~30 days).
- **Engineering blog sources** (e.g. Netflix Tech Blog): fetched as regular RSS but displayed through a **single-slot reservation** system. At most one blog item appears per refresh (the newest post across all blog sources). Only explicitly **deleted** (hidden) blog posts are excluded — read-but-not-deleted posts remain eligible and reappear until the user removes them. New blog sources (e.g. Uber, OpenAI) can be added by registering their source ID in `BLOG_SOURCE_IDS`.
- **Reader behavior**:
  - AI summary and **Evaluate** for regular items. Evaluate provides a structured critical assessment (strengths, weaknesses, bias, bottom line) with prompts tailored to the content type (Reddit, HN, paper, blog).
  - Daily question reader supports `Show reference answer` and `Generate better answer`.
  - Improved answers are generated as Markdown, sanitized, and cached locally (12h TTL, max 50 entries).
  - **Paper deep dive** (reader): for **Daily HF Paper** items or any feed item whose link is an **arXiv abstract** (`arxiv.org/abs/...`), the reader shows **Deep dive** (`contentMode: paper`) — structured analysis + next steps (`paper-deep-read`), presets, term-in-context, and chat (`paper-assist`). Uses title + feed abstract (and optional AI summary).
  - **Blog deep dive** (reader): for sources in **`BLOG_SOURCE_IDS`** (e.g. **Netflix Tech Blog**, **OpenAI News**) or links on **netflixtechblog.com** / **openai.com** / **medium.com**, the reader can **Summarize** even when the RSS item has no body (article loaded by URL on the server). **Deep dive** uses `contentMode: blog` with article excerpts from `/api/article-text` (cached in `rss_paper_dive_cache_v1` as `articleExcerptPlain` when fetched). Paper mode takes precedence when an item is also arXiv-eligible. Markdown + KaTeX; same cache key as paper dive.
  - **Thin blog RSS body** (e.g. OpenAI news): when the feed description is shorter than ~900 plain-text characters (or empty), the reader **automatically fetches** the article via `/api/article-text`, shows a **Full article** section as **sanitized HTML** (headings, lists) when available, and **reuses the plain `text`** as blog deep dive grounding (`articleExcerptPlain`).
  - External-link return scroll restoration is handled explicitly in reader view.
- **Comments behavior**:
  - Reddit comments: JSON-first (3 endpoints, each with a **6-second `AbortController` timeout**) with RSS fallback. Worst-case JSON phase is ~18s before falling back, preventing indefinite hangs on unresponsive Reddit endpoints.
  - HN comments: top-level threads fetched **in parallel** (`Promise.all`) from the official Firebase API; intra-thread child fetches remain sequential (depends on parent's `kids` array).
  - Both comment APIs are cached for up to 2 minutes (`Cache-Control: max-age=120`), and reader UX exposes refresh state.
- **Deployment**: Single Vercel project serves frontend and API together; no separate infrastructure required. Shared library code lives in `/lib/` (not `/api/`) to stay within the Vercel Hobby plan's 12 serverless function limit.

## Design system

The frontend uses a modern, minimal design inspired by Linear / Vercel / Stripe:

- **Typography**: Inter font family with a scalable type system (12px–24px).
- **Spacing**: Consistent 8px grid system via CSS custom properties (`--sp-1` through `--sp-12`).
- **Colors**: Neutral-forward palette with warm accent (`--accent`), semantic danger/success tokens. **Dark theme** via `[data-theme="dark"]` selector overriding all color tokens; toggled from Settings (source manager toolbar) alongside Add source / Reset read stats / Done.
- **Components**: Standardized `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.btn-icon`, `.input`, and `.card` utility classes.
- **Loading states**: Skeleton placeholders with pulse animation for feed cards.
- **Feedback**: Toast notifications (bottom-center) for actions like share, delete, and refresh cooldown.
- **Responsiveness**: Media queries for mobile (≤480px), tablet (481–768px), and desktop (769px+). Touch-device hover states disabled via `@media (hover: none)`.
- **Interactions**: Subtle hover/active states with `translateY` and shadow transitions; `focus-visible` outlines for keyboard navigation.

## Key implementation details

- **Feed normalization**:
  - Stable item IDs via RSS/Atom GUID/ID when available, else hash of `(sourceUrl + link)`.
  - Deduplication by `id`, merge sort by `publishedAt` (newest first), take the top 25, then **display** that slice oldest-first (so the same 25 newest items appear with older posts at the top for comment-rich reading).
  - Reddit RSS fallback includes normalization of bullet-heavy `<pre><code>` blocks into semantic lists.
  - **Team Blind** (`teamblind.com`): not RSS—homepage HTML is scanned for `/post/` links, then each post URL is fetched to build title/description. Homepage anchor text is often short or empty in the server-rendered HTML while the post page still parses well, so there is **no minimum length** on that list anchor; previews must still meet the API's short-text threshold after per-post extraction.
- **Error handling**:
  - API error responses include both `error` (human-readable) and `details` (debug info) fields. The frontend prefers `error` for display and falls back to `details`.
  - arXiv metadata fetch includes retry logic (up to 2 retries with 1s/2s linear backoff, 10s per-attempt timeout) to handle transient API flakiness. Worst-case is ~33s (3 × 10s + backoff) instead of ~48s with the previous 15s timeout.
  - When cached content is available for a failing source, the cache is served silently without surfacing an error banner.
- **Sanitization/rendering**:
  - HTML content is sanitized client-side before rendering.
  - Improved answers use Markdown -> HTML (`marked`) -> sanitize (`DOMPurify`).
  - Comment renderer preserves list and code/pre tags to better match original Reddit formatting.
- **Caching in `localStorage`**:
  - Sources, hidden items, merged feed cache, read stats.
  - Daily macro wrap cache, daily question cache/history, and daily HF paper cache (slot + ISO week + stable paper id).
  - Improved-answer cache with TTL + entry cap.
  - Paper/blog deep-dive cache (`rss_paper_dive_cache_v1`): per-item deep read, preset answers, chat transcript, optional blog **article excerpt** cache.

---

## File tree

```
/
├── api/
│   ├── fetch.ts                  # GET /api/fetch?url=... — fetch and normalize source items
│   ├── article-text.ts           # GET|POST /api/article-text — `{ text, html }` (allowlisted hosts)
│   ├── comments.ts               # GET /api/comments?url=... — Reddit comments (JSON first, RSS fallback)
│   ├── comments/
│   │   └── hn.ts                 # GET /api/comments/hn?id=... — HN comments
│   └── ai/
│       ├── summarize.ts          # POST /api/ai/summarize
│       ├── explain.ts            # POST /api/ai/explain
│       ├── macro-wrap.ts         # POST /api/ai/macro-wrap
│       ├── daily-question.ts     # POST /api/ai/daily-question
│       ├── hf-daily-paper.ts     # POST /api/ai/hf-daily-paper (HF weekly list + arXiv metadata w/ retry)
│       ├── improve-answer.ts     # POST /api/ai/improve-answer
│       ├── paper-deep-read.ts    # POST /api/ai/paper-deep-read (structured analysis + next steps)
│       └── paper-assist.ts       # POST /api/ai/paper-assist (presets | term | chat)
├── lib/
│   ├── models.ts                 # Gemini model list + base URL (shared by AI endpoints)
│   └── articlePlainText.ts       # Shared HTML fetch; plain strip + sanitize-html for reader (summarize, blog dive, article-text)
├── data/
│   └── daily_questions.csv       # Daily interview question bank
├── frontend/
│   ├── public/
│   │   └── manifest.json         # PWA manifest for Add to Home Screen
│   ├── src/
│   │   ├── App.tsx               # App orchestration, parallel source refresh, view switching
│   │   ├── ReaderView.tsx        # In-app reader, AI actions, comments, refresh UX
│   │   ├── PaperDeepDivePanel.tsx # Deep dive: paper (HF + arXiv) or blog (BLOG_SOURCE_IDS hosts)
│   │   ├── paperUtils.ts         # isPaperDeepDiveEligible, isBlogDeepDiveEligible, abstract extraction
│   │   ├── FeedList.tsx          # Merged feed list with skeleton loading and empty states
│   │   ├── feedBlog.ts           # Blog slot reservation logic (1 slot across all blog sources)
│   │   ├── Header.tsx
│   │   ├── BottomNav.tsx
│   │   ├── SourceManager.tsx     # Source CRUD, read analytics, optional custom backend URL
│   │   ├── api.ts                # Typed frontend API client
│   │   ├── storage.ts            # localStorage models/caches/migrations
│   │   ├── main.tsx              # React entry + Toaster (sonner)
│   │   ├── index.css             # Design tokens, base styles, utility classes, responsive rules
│   │   ├── *.css                 # Component styles
│   │   └── vite-env.d.ts
│   ├── index.html                # HTML entry (Inter font, theme-color)
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.node.json
│   └── vite.config.ts
├── .gitignore
├── package.json                  # Root deps (API-side: rss-parser)
├── vercel.json                   # Build + routing for frontend and /api/*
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

   **Blind diagnostics (optional):** to debug Team Blind scraping, run with `DEBUG_BLIND=1` (or `true` / `yes`). Server logs lines prefixed with `[blind-debug]` in this terminal; omit the variable in normal use.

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

1. **Sign in to Vercel** (free at [vercel.com](https://vercel.com)) if you haven't.
2. **From the project root** (e.g. `~/Downloads/projects/Flow`), run:

   ```bash
   npx vercel
   ```

   - First time: log in when prompted (browser or token). Choose your scope (e.g. personal).
   - "Set up and deploy?" → **Y**.
   - "Which scope?" → your account.
   - "Link to existing project?" → **N** (or **Y** if you already created one).
   - "What's your project's name?" → e.g. **flow** (or leave default).
   - "In which directory is your code?" → **./** (Enter).
   - Vercel will install deps, build, and give you a URL like `https://flow-xxx.vercel.app`.

3. **Production URL (recommended):**

   ```bash
   npx vercel --prod
   ```

   That promotes the latest deploy to your main project URL (e.g. `https://flow.vercel.app` or your custom domain).

**No env vars needed** for basic use; the app and API run on the same domain. Use that URL on any phone, tablet, or computer. On iPhone: open the URL in Safari → Share → Add to Home Screen.

> **Vercel Hobby plan note:** The project is structured to stay within the 12 serverless function limit. Shared server-side code (`models.ts`, `articlePlainText.ts`) lives in `/lib/` rather than `/api/` so Vercel does not count them as functions.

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
   Tap **Refresh** in the header. The app fetches all sources, merges and dedupes, keeps the **25 newest** items, then lists them **oldest-first** (newest at the bottom). If a source fails and no cache exists, an error line appears for that source only; others still show. Sources with cached fallbacks serve the cache silently.

2. **Hide (delete after reading)**
   On any item, tap **Hide**. That item disappears and its ID is stored in `localStorage` under `rss_hidden_v1`; it will not show again on this device after future refreshes. For blog sources, hiding is the only way to permanently remove a post from the feed slot. This is device-only (no sync).

3. **Sources**
   Tap **Sources** to add, edit, or delete feeds. Changes are saved in `localStorage` (`rss_sources_v1`). Defaults include Reddit JSON feeds, RSS/Atom feeds (e.g. CSS-Tricks, **Netflix Tech Blog** on `medium.com/feed/@NetflixTechBlog`, **OpenAI News** at `openai.com/news/rss.xml`), Hacker News, Team Blind, and synthetic daily sources (Macro Wrap, Interview Question, HF Paper).

---

## Environment variables

- **`VITE_API_BASE_URL`**
  Optional. Base URL for the API (e.g. `https://your-project.vercel.app`).
  - **Omitted (or empty)** when the app is served from the same origin as the API (e.g. `vercel dev` or production on Vercel). The client then uses relative `/api/fetch?...`.
  - **Set** only when the frontend runs on a different origin (e.g. local Vite dev against a deployed API). Example: `VITE_API_BASE_URL=https://flow-xxx.vercel.app` in `frontend/.env`.

- **`GEMINI_API_KEY`**
  Optional. Used by backend AI features (summarize, explain, daily question, HF daily paper, improve answer, **paper deep read**, **paper assist**, etc.). Get a key at [Google AI Studio](https://aistudio.google.com/api-keys).
  - **Local:** Copy `.env.example` to `.env` and set `GEMINI_API_KEY=your_key`. Do not commit `.env`.
  - **Vercel:** Project → Settings → Environment Variables → add `GEMINI_API_KEY` with your key.

No other environment variables are required for the current implementation.

---

## API surface

- **Feed ingestion**
  - `GET /api/fetch?url=<encoded_url>`
- **Article text (blog deep dive / grounding)**
  - `GET /api/article-text?url=<encoded_https_url>` or `POST /api/article-text` with body `{ url }`. Returns `{ text, html }` (**text** = plain for LLM grounding; **html** = `sanitize-html` allowlisted markup for the in-app reader) for **netflixtechblog.com**, **openai.com**, and **medium.com** only (**403** otherwise). Uses browser-like `User-Agent` when fetching HTML.
- **AI features**
  - `POST /api/ai/summarize` — `{ title?, content?, url?, scope?: "comment" | "evaluate", sourceType? }`; `scope: "comment"` summarizes a single comment (no URL fetch); `scope: "evaluate"` returns a structured critical evaluation (Key Strengths, Weaknesses & Red Flags, Perspective & Bias, Bottom Line) with content-type-aware prompts for Reddit, HN, papers, and blogs. In-reader **Summarize comment** on long Reddit/HN comments.
  - `POST /api/ai/explain` — `{ title?, summary }` for **Explain simply** after a summary. Uses generous `maxOutputTokens` (4k/8k per attempt). If output is still incomplete after retries, returns **503** with a clear "output limit" message instead of a half sentence.
  - `POST /api/ai/macro-wrap`
  - `POST /api/ai/daily-question`
  - `POST /api/ai/hf-daily-paper` — `{ slotKey?, weekKey, readPaperIds?, excludePaperIds? }`. `weekKey` is ISO `YYYY-Www` (same as client `getIsoWeekKey()`). Fetches `https://huggingface.co/papers/week/{weekKey}`, parses paper ids in **first-seen URL order**, picks the first id not in `readPaperIds` ∪ `excludePaperIds`. arXiv metadata fetch retries up to 2 times with linear backoff. Returns `{ title, arxivId, arxivAbsUrl, abstractPlain, generatedAt }` or **503** if no eligible paper. Client uses stable feed item ids `hf-paper-{arxivId}` and caches per `slotKey` + `weekKey`.
  - `POST /api/ai/improve-answer` — `{ question, referenceAnswer, category? }`. Default prompt targets system-style answers; **`category: "Probability"`** uses a probability/statistics prompt and asks for LaTeX math (`$...$`, `$$...$$`). The reader passes category from the daily question card and renders math with KaTeX after Markdown.
  - `POST /api/ai/paper-deep-read` — **Paper (default):** `{ title?, abstractPlain, summary?, link? }`. **Blog:** `{ contentMode: "blog", articleUrl, abstractPlain?, title?, summary? }` — `abstractPlain` may be a client-cached excerpt (≥100 chars); otherwise the server fetches HTML from `articleUrl` (allowlisted hosts). Returns `{ deepReadMarkdown, nextStepsMarkdown, model? }`. Blog prompts use engineering-post sections; both modes avoid invented citations in next steps.
  - `POST /api/ai/paper-assist` — discriminated by **`action`**; add **`contentMode?: "blog"`** and **`articleUrl`** (required for blog) with the same **abstract / excerpt** rules as `paper-deep-read`:
    - **`preset`** — `{ action: "preset", preset: "novelty" | "assumptions" | "reproduce", title?, abstractPlain, summary?, contentMode?, articleUrl? }` → `{ answer, model? }`.
    - **`term`** — `{ action: "term", term, context, title?, abstractPlain, summary?, contentMode?, articleUrl? }` → `{ answer, model? }`.
    - **`chat`** — `{ action: "chat", messages: { role, content }[], title?, abstractPlain, summary?, contentMode?, articleUrl? }` → `{ answer, model? }`.
- **Comments**
  - `GET /api/comments?url=<reddit_post_url>`
  - `GET /api/comments/hn?id=<hn_item_id>`

---

## LocalStorage keys (runtime)

- `rss_sources_v1`: source list.
- `rss_hidden_v1`: hidden/consumed item IDs.
- `rss_items_v1`: latest merged feed cache.
- `rss_read_stats_v1`: per-source read counters + seen item IDs.
- `rss_api_base_v1`: optional custom backend URL set in Settings.
- `rss_macro_wrap_cache_v1`: cached daily macro wrap.
- `rss_daily_question_cache_v1`: cached daily interview question item.
- `rss_daily_question_history_v1`: question show history.
- `rss_hf_paper_cache_v1`: cached Daily HF Paper (slot key, ISO week, day key, paper id, item). Legacy `rss_dair_paper_cache_v1` is ignored unless migrated.
- `rss_improved_answer_cache_v1`: improved-answer cache (12h TTL, max 50 entries).
- `rss_paper_dive_cache_v1`: paper/blog deep-dive cache (7-day TTL, max 40 entries): deep read + next steps, preset answers, chat messages, optional `articleExcerptPlain` for blog items.
- `rss_feed_item_votes_v1`: per-item like/dislike votes (max 3000 entries).
- `flow-theme`: dark mode preference (`"light"` or `"dark"`; defaults to light).

---

## Tech stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, TypeScript, Vite 5 |
| Styling | Plain CSS with custom properties (design tokens), Inter font |
| UI libraries | `sonner` (toasts), `marked` (Markdown), `DOMPurify` (sanitization), `KaTeX` (math) |
| Backend | Vercel serverless functions (Node.js 18+) |
| AI | Google Gemini API (gemini-3.1-flash-lite-preview → gemini-3-flash-preview → gemini-2.5-flash → gemini-2.5-flash-lite fallback chain) |
| RSS parsing | `rss-parser` |
| Deployment | Vercel (Hobby plan compatible, ≤12 serverless functions) |
| Data storage | Client-side `localStorage` only — no database, no auth |

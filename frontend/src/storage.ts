// FILE: frontend/src/storage.ts

const SOURCES_KEY = "rss_sources_v1";
const HIDDEN_KEY = "rss_hidden_v1";
const CACHED_ITEMS_KEY = "rss_items_v1";
const CACHED_ITEMS_MAX = 25;
const API_BASE_KEY = "rss_api_base_v1";
const READ_STATS_KEY = "rss_read_stats_v1";
const MACRO_WRAP_CACHE_KEY = "rss_macro_wrap_cache_v1";
const DAILY_QUESTION_CACHE_KEY = "rss_daily_question_cache_v1";
const DAILY_QUESTION_HISTORY_KEY = "rss_daily_question_history_v1";
/** HF weekly paper cache (slot + ISO week + stable paper id). */
const HF_PAPER_CACHE_KEY = "rss_hf_paper_cache_v1";
const NEWSLETTER_PAPER_CACHE_KEY = "rss_newsletter_paper_cache_v1";
const LEGACY_DAIR_PAPER_CACHE_KEY = "rss_dair_paper_cache_v1";
const IMPROVED_ANSWER_CACHE_KEY = "rss_improved_answer_cache_v1";
const PAPER_DIVE_CACHE_KEY = "rss_paper_dive_cache_v1";
const PAPER_DIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PAPER_DIVE_MAX_ENTRIES = 40;
const PAPER_DIVE_MAX_CHAT_MESSAGES = 24;
const THEME_KEY = "flow-theme";
const FEED_ITEM_VOTES_KEY = "rss_feed_item_votes_v1";
const FEED_ITEM_VOTES_MAX = 3000;
const READ_ITEM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const READ_ITEM_MAX = 5000;
const IMPROVED_ANSWER_TTL_MS = 12 * 60 * 60 * 1000;
const IMPROVED_ANSWER_MAX = 50;
const MACRO_WRAP_SOURCE_ID = "macro-market-wrap";
const DAILY_QUESTION_SOURCE_ID = "daily-interview-question";
/** Hardcoded source id: Hugging Face weekly papers list + arXiv metadata. */
export const HF_DAILY_PAPER_SOURCE_ID = "hf-daily-paper";
/** Default Netflix Tech Blog RSS source (Medium). */
export const NETFLIX_TECH_BLOG_SOURCE_ID = "netflix-tech-blog";
/** OpenAI official news RSS (broad newsroom feed; shares one feed slot with other `BLOG_SOURCE_IDS`). */
export const OPENAI_NEWS_SOURCE_ID = "openai-news";
/** Elvis Saravia's "Top AI Papers of the Week" newsletter — one paper per slot. */
export const NEWSLETTER_PAPER_SOURCE_ID = "newsletter-daily-paper";

/**
 * Engineering-blog RSS sources that share a single reserved slot in the main feed.
 * Add new ids here when subscribing (e.g. OpenAI, Uber engineering blogs).
 */
export const BLOG_SOURCE_IDS: ReadonlySet<string> = new Set<string>([
  NETFLIX_TECH_BLOG_SOURCE_ID,
  OPENAI_NEWS_SOURCE_ID,
]);

/** Max RSS items per blog source considered for the daily blog slot pick. */
export const MAX_BLOG_CANDIDATES_PER_SOURCE = 5;

export type RssSource = { id: string; name: string; url: string };

/** Per feed item (card); keyed by stable item id (v1: not used for ranking yet). */
export type FeedItemVoteValue = 1 | -1;
export type FeedItemVoteRecord = {
  vote: FeedItemVoteValue;
  updatedAt: number;
  sourceId?: string;
};

type FeedItemVotesStoreV1 = {
  version: 1;
  entries: Record<string, FeedItemVoteRecord>;
};

function sanitizeFeedItemVoteEntries(raw: unknown): Record<string, FeedItemVoteRecord> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, FeedItemVoteRecord> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const vote = o.vote === 1 ? 1 : o.vote === -1 ? -1 : null;
    if (vote == null) continue;
    const updatedAt =
      typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt) ? o.updatedAt : Date.now();
    const sourceId = typeof o.sourceId === "string" && o.sourceId.trim() ? o.sourceId.trim() : undefined;
    out[k] = { vote, updatedAt, sourceId };
  }
  return out;
}

function trimFeedItemVoteMap(map: Record<string, FeedItemVoteRecord>): Record<string, FeedItemVoteRecord> {
  const entries = Object.entries(map);
  if (entries.length <= FEED_ITEM_VOTES_MAX) return map;
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, FEED_ITEM_VOTES_MAX));
}

export function loadFeedItemVoteMap(): Record<string, FeedItemVoteRecord> {
  const raw = loadJson<FeedItemVotesStoreV1 | null>(FEED_ITEM_VOTES_KEY, null);
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !raw.entries || typeof raw.entries !== "object") {
    return {};
  }
  return sanitizeFeedItemVoteEntries(raw.entries);
}

/** Apply a like/dislike/clear and persist. Use with functional setState so prev stays consistent. */
export function updateFeedItemVoteInMap(
  prev: Record<string, FeedItemVoteRecord>,
  itemId: string,
  vote: FeedItemVoteValue | null,
  sourceId?: string
): Record<string, FeedItemVoteRecord> {
  const id = itemId.trim();
  if (!id) return prev;
  const map = { ...prev };
  if (vote == null) {
    delete map[id];
  } else {
    map[id] = {
      vote,
      updatedAt: Date.now(),
      sourceId: sourceId?.trim() || undefined,
    };
  }
  const trimmed = trimFeedItemVoteMap(map);
  saveJson(FEED_ITEM_VOTES_KEY, { version: 1, entries: trimmed } satisfies FeedItemVotesStoreV1);
  return trimmed;
}

/** Shape of a cached feed item (matches MergedItem from App). */
export type CachedFeedItem = {
  id: string;
  title: string;
  link: string;
  publishedAt: string;
  sourceName: string;
  sourceId?: string;
  description?: string;
  readMinutes?: number;
  commentCount?: number;
};

export type SourceReadStats = {
  today: number;
  week: number;
  total: number;
  lastReadAt?: string;
};

export type DayContext = {
  dayKey: string;
  slotKey: string;
  weekdayName: string;
  isWeekday: boolean;
};

export type MacroWrapCadenceContext = {
  dayKey: string;
  weekdayName: string;
  isWeekday: boolean;
  canGenerate: boolean;
};

export type MacroWrapCache = {
  dayKey: string;
  item: CachedFeedItem;
};

export type DailyQuestionCache = {
  dayKey: string;
  item: CachedFeedItem;
  questionId: string;
};

export type DailyPaperCache = {
  slotKey: string;
  /** ISO week key YYYY-Www; must match active HF weekly list. */
  weekKey: string;
  /** US/Eastern calendar day (same as DayContext.dayKey). */
  dayKey: string;
  /** HF / arXiv id e.g. 2603.16870 */
  paperId: string;
  item: CachedFeedItem;
};

export type NewsletterPaperCache = {
  slotKey: string;
  weekKey: string;
  dayKey: string;
  paperSlug: string;
  item: CachedFeedItem;
};

export type DailyQuestionHistoryEntry = {
  shownCount: number;
  lastShownAt?: string;
};

type ImprovedAnswerCacheEntry = {
  answer: string;
  cachedAt: string;
};

export type PaperPreset = "novelty" | "assumptions" | "reproduce";

export type PaperDiveChatMessage = { role: "user" | "assistant"; content: string };

export type PaperDiveCacheEntry = {
  cachedAt: string;
  deepReadMarkdown?: string;
  nextStepsMarkdown?: string;
  model?: string;
  presets?: Partial<Record<PaperPreset, { text: string; model?: string; cachedAt: string }>>;
  chatMessages?: PaperDiveChatMessage[];
  /** Blog mode: cached plain excerpt from /api/article-text (avoid repeat fetches). */
  articleExcerptPlain?: string;
  articleExcerptCachedAt?: string;
};

type PaperDiveStoreFile = Record<string, PaperDiveCacheEntry>;

type SourceReadStatsBucket = {
  dayKey: string;
  dayCount: number;
  weekKey: string;
  weekCount: number;
  total: number;
  lastReadAt?: string;
};

type ReadStatsStore = {
  version: 1;
  source: Record<string, SourceReadStatsBucket>;
  seenItemIds: Record<string, string>;
};

function createEmptyReadStats(): ReadStatsStore {
  return {
    version: 1,
    source: {},
    seenItemIds: {},
  };
}

const DEFAULT_SOURCES: RssSource[] = [
  { id: "reddit-cscareerquestions", name: "Reddit/cscareerquestions", url: "https://www.reddit.com/r/cscareerquestions" },
  { id: "reddit-experienceddevs", name: "Reddit/ExperiencedDevs", url: "https://www.reddit.com/r/ExperiencedDevs/" },
  { id: "reddit-quantfinance", name: "Reddit/quantfinance", url: "https://www.reddit.com/r/quantfinance" },
  { id: "reddit-quant", name: "Reddit/quant", url: "https://www.reddit.com/r/quant" },
  { id: "hn", name: "Hacker News", url: "https://hnrss.org/frontpage" },
  { id: "blind", name: "Blind", url: "https://www.teamblind.com" },
  { id: "css-tricks", name: "CSS-Tricks", url: "https://css-tricks.com/feed/" },
  /** Medium-hosted RSS; custom-domain `netflixtechblog.com/feed` often fails from server IPs (TLS/403). */
  { id: NETFLIX_TECH_BLOG_SOURCE_ID, name: "Netflix Tech Blog", url: "https://medium.com/feed/@NetflixTechBlog" },
  { id: OPENAI_NEWS_SOURCE_ID, name: "OpenAI News", url: "https://openai.com/news/rss.xml" },
  { id: MACRO_WRAP_SOURCE_ID, name: "Daily Macro Market Wrap", url: "https://flow.local/macro-market-wrap" },
  { id: DAILY_QUESTION_SOURCE_ID, name: "Daily Interview Question", url: "https://flow.local/daily-interview-question" },
  { id: HF_DAILY_PAPER_SOURCE_ID, name: "Daily HF Paper", url: "https://flow.local/hf-daily-paper" },
  { id: NEWSLETTER_PAPER_SOURCE_ID, name: "Daily AI Newsletter Paper", url: "https://flow.local/newsletter-daily-paper" },
];

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function usEasternDateParts(at: Date): {
  year: string;
  month: string;
  day: string;
  weekday: string;
  hour24: string;
} {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(at);
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    weekday: pick("weekday"),
    hour24: pick("hour"),
  };
}

export function getUsEasternDayContext(at: Date = new Date()): DayContext {
  const p = usEasternDateParts(at);
  const dayKey = `${p.year}-${p.month}-${p.day}`;
  const hour = Number.parseInt(p.hour24, 10);
  const slot = Number.isFinite(hour) && hour >= 12 ? "PM" : "AM";
  const slotKey = `${dayKey}-${slot}`;
  const weekdayName = p.weekday || "Weekday";
  const isWeekday = weekdayName !== "Saturday" && weekdayName !== "Sunday";
  return { dayKey, slotKey, weekdayName, isWeekday };
}

function previousUsEasternWeekdayContext(at: Date): { dayKey: string; weekdayName: string } {
  let probe = new Date(at);
  for (let i = 0; i < 7; i++) {
    probe = new Date(probe.getTime() - 24 * 60 * 60 * 1000);
    const p = usEasternDateParts(probe);
    const weekdayName = p.weekday || "Weekday";
    if (weekdayName !== "Saturday" && weekdayName !== "Sunday") {
      return { dayKey: `${p.year}-${p.month}-${p.day}`, weekdayName };
    }
  }
  const fallback = usEasternDateParts(at);
  return {
    dayKey: `${fallback.year}-${fallback.month}-${fallback.day}`,
    weekdayName: fallback.weekday || "Weekday",
  };
}

/**
 * Macro wrap cadence context:
 * - Weekdays before 08:00 US/Eastern: do not generate; reuse prior weekday key.
 * - Weekdays at/after 08:00 US/Eastern: generate for current weekday key if missing.
 * - Weekends: no generation.
 */
export function getMacroWrapCadenceContext(at: Date = new Date()): MacroWrapCadenceContext {
  const p = usEasternDateParts(at);
  const dayKey = `${p.year}-${p.month}-${p.day}`;
  const weekdayName = p.weekday || "Weekday";
  const hour = Number.parseInt(p.hour24, 10);
  const isWeekday = weekdayName !== "Saturday" && weekdayName !== "Sunday";
  if (!isWeekday) return { dayKey, weekdayName, isWeekday: false, canGenerate: false };
  if (Number.isFinite(hour) && hour < 8) {
    const prev = previousUsEasternWeekdayContext(at);
    return { dayKey: prev.dayKey, weekdayName: prev.weekdayName, isWeekday: true, canGenerate: false };
  }
  return { dayKey, weekdayName, isWeekday: true, canGenerate: true };
}

function todayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function weekKey(d: Date): string {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = (date.getDay() + 6) % 7; // Monday=0, Sunday=6
  date.setDate(date.getDate() - day + 3); // Thursday in current week
  const firstThursday = new Date(date.getFullYear(), 0, 4);
  const firstDay = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDay + 3);
  const weekNo = 1 + Math.round((date.getTime() - firstThursday.getTime()) / 604_800_000);
  return `${date.getFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/** ISO week string for Hugging Face `/papers/week/YYYY-Www` (aligned with server). */
export function getIsoWeekKey(at: Date = new Date()): string {
  return weekKey(at);
}

function normalizeBucket(bucket: SourceReadStatsBucket | undefined, now: Date): SourceReadStatsBucket {
  const day = todayKey(now);
  const week = weekKey(now);
  const next = bucket ?? {
    dayKey: day,
    dayCount: 0,
    weekKey: week,
    weekCount: 0,
    total: 0,
  };
  if (next.dayKey !== day) {
    next.dayKey = day;
    next.dayCount = 0;
  }
  if (next.weekKey !== week) {
    next.weekKey = week;
    next.weekCount = 0;
  }
  return next;
}

function loadReadStatsStore(): ReadStatsStore {
  const raw = loadJson<ReadStatsStore | null>(READ_STATS_KEY, null);
  if (!raw || raw.version !== 1 || typeof raw !== "object") return createEmptyReadStats();
  return {
    version: 1,
    source: raw.source && typeof raw.source === "object" ? raw.source : {},
    seenItemIds: raw.seenItemIds && typeof raw.seenItemIds === "object" ? raw.seenItemIds : {},
  };
}

function saveReadStatsStore(store: ReadStatsStore): void {
  saveJson(READ_STATS_KEY, store);
}

function cleanupSeenItems(store: ReadStatsStore, nowMs: number): void {
  const entries = Object.entries(store.seenItemIds)
    .filter(([, iso]) => {
      const ts = new Date(iso).getTime();
      return Number.isFinite(ts) && nowMs - ts <= READ_ITEM_TTL_MS;
    })
    .sort((a, b) => new Date(b[1]).getTime() - new Date(a[1]).getTime())
    .slice(0, READ_ITEM_MAX);
  store.seenItemIds = Object.fromEntries(entries);
}

export function loadSources(): RssSource[] {
  let stored = loadJson<RssSource[]>(SOURCES_KEY, []);
  if (stored.length > 0) {
    const mapped = stored.map((s) => {
      if (s.id === "dair-daily-paper") {
        return { id: HF_DAILY_PAPER_SOURCE_ID, name: "Daily HF Paper", url: "https://flow.local/hf-daily-paper" };
      }
      if (s.id === NETFLIX_TECH_BLOG_SOURCE_ID && /netflixtechblog\.com/i.test(s.url)) {
        return { ...s, url: "https://medium.com/feed/@NetflixTechBlog" };
      }
      return s;
    });
    const seenIds = new Set<string>();
    const deduped = mapped.filter((s) => {
      if (seenIds.has(s.id)) return false;
      seenIds.add(s.id);
      return true;
    });
    if (JSON.stringify(deduped) !== JSON.stringify(stored)) {
      saveJson(SOURCES_KEY, deduped);
      stored = deduped;
    }
    // Lightweight migration: add newly introduced defaults for existing users if missing.
    const missing: RssSource[] = [];
    if (!stored.some((s) => s.id === "blind")) {
      missing.push({ id: "blind", name: "Blind", url: "https://www.teamblind.com" });
    }
    if (!stored.some((s) => s.id === "reddit-experienceddevs")) {
      missing.push({
        id: "reddit-experienceddevs",
        name: "Reddit/ExperiencedDevs",
        url: "https://www.reddit.com/r/ExperiencedDevs/",
      });
    }
    if (!stored.some((s) => s.id === MACRO_WRAP_SOURCE_ID)) {
      missing.push({
        id: MACRO_WRAP_SOURCE_ID,
        name: "Daily Macro Market Wrap",
        url: "https://flow.local/macro-market-wrap",
      });
    }
    if (!stored.some((s) => s.id === DAILY_QUESTION_SOURCE_ID)) {
      missing.push({
        id: DAILY_QUESTION_SOURCE_ID,
        name: "Daily Interview Question",
        url: "https://flow.local/daily-interview-question",
      });
    }
    if (!stored.some((s) => s.id === HF_DAILY_PAPER_SOURCE_ID)) {
      missing.push({
        id: HF_DAILY_PAPER_SOURCE_ID,
        name: "Daily HF Paper",
        url: "https://flow.local/hf-daily-paper",
      });
    }
    if (!stored.some((s) => s.id === NETFLIX_TECH_BLOG_SOURCE_ID)) {
      missing.push({
        id: NETFLIX_TECH_BLOG_SOURCE_ID,
        name: "Netflix Tech Blog",
        url: "https://medium.com/feed/@NetflixTechBlog",
      });
    }
    if (!stored.some((s) => s.id === OPENAI_NEWS_SOURCE_ID)) {
      missing.push({
        id: OPENAI_NEWS_SOURCE_ID,
        name: "OpenAI News",
        url: "https://openai.com/news/rss.xml",
      });
    }
    if (!stored.some((s) => s.id === NEWSLETTER_PAPER_SOURCE_ID)) {
      missing.push({
        id: NEWSLETTER_PAPER_SOURCE_ID,
        name: "Daily AI Newsletter Paper",
        url: "https://flow.local/newsletter-daily-paper",
      });
    }
    if (missing.length > 0) {
      const next = [...stored, ...missing];
      saveJson(SOURCES_KEY, next);
      return next;
    }
    return stored;
  }
  saveJson(SOURCES_KEY, DEFAULT_SOURCES);
  return DEFAULT_SOURCES;
}

export function saveSources(sources: RssSource[]): void {
  saveJson(SOURCES_KEY, sources);
}

export function loadHiddenIds(): Set<string> {
  const list = loadJson<string[]>(HIDDEN_KEY, []);
  return new Set(list);
}

export function saveHiddenIds(ids: Set<string>): void {
  saveJson(HIDDEN_KEY, Array.from(ids));
}

export function addHiddenId(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids);
  next.add(id);
  return next;
}

export function removeHiddenId(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids);
  next.delete(id);
  return next;
}

export function loadCachedItems(): CachedFeedItem[] {
  return loadJson<CachedFeedItem[]>(CACHED_ITEMS_KEY, []);
}

export function saveCachedItems(items: CachedFeedItem[]): void {
  saveJson(CACHED_ITEMS_KEY, items.slice(0, CACHED_ITEMS_MAX));
}

/** Optional custom API base URL (e.g. ngrok tunnel to local backend). */
export function getApiBaseUrl(): string {
  try {
    const s = localStorage.getItem(API_BASE_KEY);
    return s != null ? s.trim() : "";
  } catch {
    return "";
  }
}

export function setApiBaseUrl(url: string | null): void {
  try {
    if (url == null || url.trim() === "") {
      localStorage.removeItem(API_BASE_KEY);
    } else {
      localStorage.setItem(API_BASE_KEY, url.trim().replace(/\/$/, ""));
    }
  } catch {
    /* ignore */
  }
}

/** Item ids the user has opened (read stats); used to exclude blog slot candidates. TTL applies via cleanupSeenItems. */
export function loadSeenItemIdsSnapshot(): Record<string, string> {
  const store = loadReadStatsStore();
  return store.seenItemIds && typeof store.seenItemIds === "object" ? { ...store.seenItemIds } : {};
}

export function recordItemRead(sourceId: string, itemId: string, atIso: string = new Date().toISOString()): boolean {
  const cleanSourceId = sourceId.trim();
  const cleanItemId = itemId.trim();
  if (!cleanSourceId || !cleanItemId) return false;
  const store = loadReadStatsStore();
  if (store.seenItemIds[cleanItemId]) return false;
  const now = new Date(atIso);
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const nowIso = safeNow.toISOString();
  store.seenItemIds[cleanItemId] = nowIso;
  cleanupSeenItems(store, safeNow.getTime());
  const bucket = normalizeBucket(store.source[cleanSourceId], safeNow);
  bucket.dayCount += 1;
  bucket.weekCount += 1;
  bucket.total += 1;
  bucket.lastReadAt = nowIso;
  store.source[cleanSourceId] = bucket;
  saveReadStatsStore(store);
  return true;
}

export function loadReadStatsBySource(sourceIds: string[]): Record<string, SourceReadStats> {
  const now = new Date();
  const store = loadReadStatsStore();
  const out: Record<string, SourceReadStats> = {};
  for (const id of sourceIds) {
    const bucket = normalizeBucket(store.source[id], now);
    store.source[id] = bucket;
    out[id] = {
      today: bucket.dayCount,
      week: bucket.weekCount,
      total: bucket.total,
      lastReadAt: bucket.lastReadAt,
    };
  }
  saveReadStatsStore(store);
  return out;
}

export function clearReadStats(): void {
  saveReadStatsStore(createEmptyReadStats());
}

export function loadMacroWrapCache(): MacroWrapCache | null {
  const cached = loadJson<MacroWrapCache | null>(MACRO_WRAP_CACHE_KEY, null);
  if (!cached || typeof cached !== "object") return null;
  if (typeof cached.dayKey !== "string" || !cached.dayKey.trim()) return null;
  if (!cached.item || typeof cached.item !== "object") return null;
  if (typeof cached.item.id !== "string" || typeof cached.item.title !== "string") return null;
  return cached;
}

export function saveMacroWrapCache(cache: MacroWrapCache): void {
  saveJson(MACRO_WRAP_CACHE_KEY, cache);
}

export function loadDailyQuestionCache(): DailyQuestionCache | null {
  const cached = loadJson<DailyQuestionCache | null>(DAILY_QUESTION_CACHE_KEY, null);
  if (!cached || typeof cached !== "object") return null;
  if (typeof cached.dayKey !== "string" || !cached.dayKey.trim()) return null;
  if (typeof cached.questionId !== "string" || !cached.questionId.trim()) return null;
  if (!cached.item || typeof cached.item !== "object") return null;
  if (typeof cached.item.id !== "string" || typeof cached.item.title !== "string") return null;
  return cached;
}

export function saveDailyQuestionCache(cache: DailyQuestionCache): void {
  saveJson(DAILY_QUESTION_CACHE_KEY, cache);
}

export function loadDailyQuestionHistory(): Record<string, DailyQuestionHistoryEntry> {
  const raw = loadJson<Record<string, DailyQuestionHistoryEntry> | null>(DAILY_QUESTION_HISTORY_KEY, null);
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, DailyQuestionHistoryEntry> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || !v || typeof v !== "object") continue;
    const shownCount = Number.isFinite(v.shownCount) ? Math.max(0, Math.floor(v.shownCount)) : 0;
    const lastShownAt = typeof v.lastShownAt === "string" ? v.lastShownAt : undefined;
    out[k] = { shownCount, lastShownAt };
  }
  return out;
}

export function saveDailyQuestionHistory(history: Record<string, DailyQuestionHistoryEntry>): void {
  saveJson(DAILY_QUESTION_HISTORY_KEY, history);
}

export function markDailyQuestionShown(questionId: string, atIso: string = new Date().toISOString()): void {
  const id = questionId.trim();
  if (!id) return;
  const history = loadDailyQuestionHistory();
  const prev = history[id] ?? { shownCount: 0 };
  history[id] = {
    shownCount: (prev.shownCount ?? 0) + 1,
    lastShownAt: atIso,
  };
  saveDailyQuestionHistory(history);
}

export function loadDailyPaperCache(): DailyPaperCache | null {
  const raw = loadJson<unknown>(HF_PAPER_CACHE_KEY, null);
  const normalized = normalizeDailyPaperCache(raw);
  if (normalized) return normalized;
  const legacy = loadJson<unknown>(LEGACY_DAIR_PAPER_CACHE_KEY, null);
  return normalizeDailyPaperCache(legacy);
}

function normalizeDailyPaperCache(raw: unknown): DailyPaperCache | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.slotKey !== "string" || !c.slotKey.trim()) return null;
  if (!c.item || typeof c.item !== "object") return null;
  const item = c.item as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.title !== "string") return null;
  const weekKey = typeof c.weekKey === "string" ? c.weekKey.trim() : "";
  const dayKey = typeof c.dayKey === "string" ? c.dayKey.trim() : "";
  const paperId =
    typeof c.paperId === "string"
      ? c.paperId.trim()
      : typeof c.arxivId === "string"
        ? c.arxivId.trim()
        : "";
  if (!weekKey || !dayKey || !paperId) return null;
  return {
    slotKey: c.slotKey.trim(),
    weekKey,
    dayKey,
    paperId,
    item: c.item as CachedFeedItem,
  };
}

export function saveDailyPaperCache(cache: DailyPaperCache): void {
  saveJson(HF_PAPER_CACHE_KEY, cache);
}

/** arXiv-style ids from read stats (`hf-paper-{id}` keys). */
export function loadReadHfPaperIds(): string[] {
  const store = loadReadStatsStore();
  const prefix = "hf-paper-";
  const out: string[] = [];
  for (const k of Object.keys(store.seenItemIds)) {
    if (!k.startsWith(prefix)) continue;
    const id = k.slice(prefix.length).trim();
    if (/^\d{4}\.\d{4,5}$/.test(id)) out.push(id);
  }
  return out;
}

/** Exclude the paper already shown in the sibling AM/PM slot on the same calendar day. */
export function getHfPaperExcludeIdsForSiblingSlot(day: DayContext, cached: DailyPaperCache | null): string[] {
  if (!cached) return [];
  if (cached.dayKey !== day.dayKey) return [];
  if (cached.slotKey === day.slotKey) return [];
  if (!cached.paperId) return [];
  return [cached.paperId];
}

export function loadNewsletterPaperCache(): NewsletterPaperCache | null {
  const raw = loadJson<unknown>(NEWSLETTER_PAPER_CACHE_KEY, null);
  return normalizeNewsletterPaperCache(raw);
}

function normalizeNewsletterPaperCache(raw: unknown): NewsletterPaperCache | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.slotKey !== "string" || !c.slotKey.trim()) return null;
  if (!c.item || typeof c.item !== "object") return null;
  const item = c.item as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.title !== "string") return null;
  const weekKey = typeof c.weekKey === "string" ? c.weekKey.trim() : "";
  const dayKey = typeof c.dayKey === "string" ? c.dayKey.trim() : "";
  const paperSlug = typeof c.paperSlug === "string" ? c.paperSlug.trim() : "";
  if (!weekKey || !dayKey || !paperSlug) return null;
  return {
    slotKey: c.slotKey.trim(),
    weekKey,
    dayKey,
    paperSlug,
    item: c.item as CachedFeedItem,
  };
}

export function saveNewsletterPaperCache(cache: NewsletterPaperCache): void {
  saveJson(NEWSLETTER_PAPER_CACHE_KEY, cache);
}

export function loadReadNewsletterPaperSlugs(): string[] {
  const store = loadReadStatsStore();
  const prefix = "newsletter-paper-";
  const out: string[] = [];
  for (const k of Object.keys(store.seenItemIds)) {
    if (!k.startsWith(prefix)) continue;
    const slug = k.slice(prefix.length).trim();
    if (slug) out.push(slug);
  }
  return out;
}

export function getNewsletterPaperExcludeSlugsForSiblingSlot(day: DayContext, cached: NewsletterPaperCache | null): string[] {
  if (!cached) return [];
  if (cached.dayKey !== day.dayKey) return [];
  if (cached.slotKey === day.slotKey) return [];
  if (!cached.paperSlug) return [];
  return [cached.paperSlug];
}

function loadImprovedAnswerStore(): Record<string, ImprovedAnswerCacheEntry> {
  const raw = loadJson<Record<string, ImprovedAnswerCacheEntry> | null>(IMPROVED_ANSWER_CACHE_KEY, null);
  if (!raw || typeof raw !== "object") return {};
  const now = Date.now();
  const out: Record<string, ImprovedAnswerCacheEntry> = {};
  for (const [itemId, entry] of Object.entries(raw)) {
    if (!itemId || !entry || typeof entry !== "object") continue;
    const answer = typeof entry.answer === "string" ? entry.answer.trim() : "";
    const cachedAt = typeof entry.cachedAt === "string" ? entry.cachedAt : "";
    const ts = new Date(cachedAt).getTime();
    if (!answer || !cachedAt || !Number.isFinite(ts)) continue;
    if (now - ts > IMPROVED_ANSWER_TTL_MS) continue;
    out[itemId] = { answer, cachedAt };
  }
  return out;
}

function saveImprovedAnswerStore(store: Record<string, ImprovedAnswerCacheEntry>): void {
  const sorted = Object.entries(store)
    .sort((a, b) => new Date(b[1].cachedAt).getTime() - new Date(a[1].cachedAt).getTime())
    .slice(0, IMPROVED_ANSWER_MAX);
  saveJson(IMPROVED_ANSWER_CACHE_KEY, Object.fromEntries(sorted));
}

export function loadImprovedAnswerCache(itemId: string): string | null {
  const id = itemId.trim();
  if (!id) return null;
  const store = loadImprovedAnswerStore();
  const hit = store[id];
  // Write back normalized/cleaned store (also drops expired entries).
  saveImprovedAnswerStore(store);
  return hit?.answer ?? null;
}

export function saveImprovedAnswerCache(itemId: string, answer: string): void {
  const id = itemId.trim();
  const text = answer.trim();
  if (!id || !text) return;
  const store = loadImprovedAnswerStore();
  store[id] = {
    answer: text,
    cachedAt: new Date().toISOString(),
  };
  saveImprovedAnswerStore(store);
}

function loadPaperDiveStore(): PaperDiveStoreFile {
  const raw = loadJson<PaperDiveStoreFile | null>(PAPER_DIVE_CACHE_KEY, null);
  if (!raw || typeof raw !== "object") return {};
  const now = Date.now();
  const out: PaperDiveStoreFile = {};
  for (const [itemId, entry] of Object.entries(raw)) {
    if (!itemId || !entry || typeof entry !== "object") continue;
    const cachedAt = typeof entry.cachedAt === "string" ? entry.cachedAt : "";
    const ts = new Date(cachedAt).getTime();
    if (!cachedAt || !Number.isFinite(ts) || now - ts > PAPER_DIVE_TTL_MS) continue;
    out[itemId] = sanitizePaperDiveEntry(entry);
  }
  return out;
}

function sanitizePaperDiveEntry(entry: PaperDiveCacheEntry): PaperDiveCacheEntry {
  const chat = Array.isArray(entry.chatMessages) ? entry.chatMessages.slice(-PAPER_DIVE_MAX_CHAT_MESSAGES) : undefined;
  const cleanedChat = chat?.filter(
    (m) =>
      m &&
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" &&
      m.content.trim()
  );
  return {
    ...entry,
    ...(cleanedChat && cleanedChat.length > 0 ? { chatMessages: cleanedChat } : {}),
  };
}

function savePaperDiveStore(store: PaperDiveStoreFile): void {
  const entries = Object.entries(store)
    .sort((a, b) => new Date(b[1].cachedAt).getTime() - new Date(a[1].cachedAt).getTime())
    .slice(0, PAPER_DIVE_MAX_ENTRIES);
  saveJson(PAPER_DIVE_CACHE_KEY, Object.fromEntries(entries));
}

export function loadPaperDiveEntry(itemId: string): PaperDiveCacheEntry | null {
  const id = itemId.trim();
  if (!id) return null;
  const store = loadPaperDiveStore();
  savePaperDiveStore(store);
  const hit = store[id];
  return hit ?? null;
}

export function mergePaperDiveCache(itemId: string, patch: Partial<PaperDiveCacheEntry>): void {
  const id = itemId.trim();
  if (!id) return;
  const store = loadPaperDiveStore();
  const prev = store[id] ?? { cachedAt: new Date().toISOString() };
  const next: PaperDiveCacheEntry = {
    ...prev,
    ...patch,
    cachedAt: new Date().toISOString(),
    presets:
      patch.presets != null ? { ...prev.presets, ...patch.presets } : prev.presets,
    chatMessages: patch.chatMessages ?? prev.chatMessages,
    articleExcerptPlain: patch.articleExcerptPlain ?? prev.articleExcerptPlain,
    articleExcerptCachedAt: patch.articleExcerptCachedAt ?? prev.articleExcerptCachedAt,
  };
  store[id] = sanitizePaperDiveEntry(next);
  savePaperDiveStore(store);
}

export function clearPaperDiveChat(itemId: string): void {
  const id = itemId.trim();
  if (!id) return;
  const store = loadPaperDiveStore();
  const prev = store[id];
  if (!prev) return;
  const { chatMessages: _, ...rest } = prev;
  store[id] = { ...rest, cachedAt: new Date().toISOString() };
  savePaperDiveStore(store);
}

/* ===== Theme ===== */

export type Theme = "light" | "dark";

export function loadTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "dark") return "dark";
  } catch { /* ignore */ }
  return "light";
}

export function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch { /* ignore */ }
}

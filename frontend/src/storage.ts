// FILE: frontend/src/storage.ts

const SOURCES_KEY = "rss_sources_v1";
const HIDDEN_KEY = "rss_hidden_v1";
const CACHED_ITEMS_KEY = "rss_items_v1";
const CACHED_ITEMS_MAX = 25;
const API_BASE_KEY = "rss_api_base_v1";

export type RssSource = { id: string; name: string; url: string };

/** Shape of a cached feed item (matches MergedItem from App). */
export type CachedFeedItem = {
  id: string;
  title: string;
  link: string;
  publishedAt: string;
  sourceName: string;
  description?: string;
  commentCount?: number;
};

const DEFAULT_SOURCES: RssSource[] = [
  { id: "reddit-cscareerquestions", name: "Reddit/cscareerquestions", url: "https://www.reddit.com/r/cscareerquestions" },
  { id: "reddit-experienceddevs", name: "Reddit/ExperiencedDevs", url: "https://www.reddit.com/r/ExperiencedDevs/" },
  { id: "reddit-quantfinance", name: "Reddit/quantfinance", url: "https://www.reddit.com/r/quantfinance" },
  { id: "reddit-quant", name: "Reddit/quant", url: "https://www.reddit.com/r/quant" },
  { id: "hn", name: "Hacker News", url: "https://hnrss.org/frontpage" },
  { id: "blind", name: "Blind", url: "https://www.teamblind.com" },
  { id: "css-tricks", name: "CSS-Tricks", url: "https://css-tricks.com/feed/" },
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

export function loadSources(): RssSource[] {
  const stored = loadJson<RssSource[]>(SOURCES_KEY, []);
  if (stored.length > 0) {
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

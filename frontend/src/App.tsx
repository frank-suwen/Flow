// FILE: frontend/src/App.tsx

import { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import type { FeedItem } from "./api";
import { fetchHfDailyPaper, fetchNewsletterDailyPaper, fetchDailyQuestion, fetchFeed, fetchMacroWrap } from "./api";
import {
  clearReadStats,
  getMacroWrapCadenceContext,
  getUsEasternDayContext,
  loadDailyQuestionCache,
  loadDailyQuestionHistory,
  loadDailyPaperCache,
  loadMacroWrapCache,
  markDailyQuestionShown,
  saveDailyQuestionCache,
  saveDailyPaperCache,
  getIsoWeekKey,
  loadReadHfPaperIds,
  getHfPaperExcludeIdsForSiblingSlot,
  saveMacroWrapCache,
  recordItemRead,
  loadReadStatsBySource,
  loadSources,
  saveSources,
  loadHiddenIds,
  saveHiddenIds,
  loadCachedItems,
  saveCachedItems,
  addHiddenId,
  loadFeedItemVoteMap,
  updateFeedItemVoteInMap,
  type SourceReadStats,
  type RssSource,
  type FeedItemVoteRecord,
  type Theme,
  HF_DAILY_PAPER_SOURCE_ID,
  NEWSLETTER_PAPER_SOURCE_ID,
  loadNewsletterPaperCache,
  saveNewsletterPaperCache,
  loadReadNewsletterPaperSlugs,
  getNewsletterPaperExcludeSlugsForSiblingSlot,
  loadTheme,
  saveTheme,
} from "./storage";
import { applySingleBlogSlot } from "./feedBlog";
import { FeedList } from "./FeedList";
import { ReaderView } from "./ReaderView";
import { SourceManager } from "./SourceManager";
import { Header } from "./Header";
import { BottomNav } from "./BottomNav";

export type MergedItem = FeedItem & { sourceName: string; sourceId: string };

/** Max feed items to show and cache; must match storage limit so display is consistent after refresh. */
const MAX_FEED_ITEMS = 25;
const MACRO_WRAP_SOURCE_ID = "macro-market-wrap";
const DAILY_QUESTION_SOURCE_ID = "daily-interview-question";
const REFRESH_COOLDOWN_MS = 20_000;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function mergeAndSort(
  results: { sourceId: string; sourceName: string; items: FeedItem[] }[],
  hiddenIds: Set<string>
): MergedItem[] {
  const byId = new Map<string, MergedItem>();
  for (const { sourceId, sourceName, items } of results) {
    for (const item of items) {
      if (hiddenIds.has(item.id)) continue;
      const existing = byId.get(item.id);
      const displaySourceName = item.sourceDetail?.trim()
        ? `${sourceName}/${item.sourceDetail.trim()}`
        : sourceName;
      if (!existing) byId.set(item.id, { ...item, sourceName: displaySourceName, sourceId });
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  );
}

/** Display order: oldest first within the given list (e.g. after taking top N newest). */
function sortFeedOldestFirst(items: MergedItem[]): MergedItem[] {
  return [...items].sort(
    (a, b) => new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime()
  );
}

function relativeTime(iso: string): string {
  const d = new Date(iso);
  const now = Date.now();
  const diff = now - d.getTime();
  if (Number.isNaN(d.getTime()) || diff < 0) return "just now";
  if (diff < 60_000) return "just now";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`;
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)}d ago`;
  if (diff < 2_592_000_000) return `${Math.floor(diff / 604_800_000)}w ago`;
  if (diff < 31_536_000_000) return `${Math.floor(diff / 2_592_000_000)}mo ago`;
  return `${Math.floor(diff / 31_536_000_000)}y ago`;
}

export function formatAbsolute(iso: string): string {
  return new Date(iso).toLocaleString();
}

export { relativeTime };

export default function App() {
  const [sources, setSources] = useState<RssSource[]>(() => loadSources());
  const [hiddenIds, setHiddenIdsState] = useState<Set<string>>(() => loadHiddenIds());
  const [items, setItems] = useState<MergedItem[]>(() => {
    const cached = loadCachedItems();
    const hidden = loadHiddenIds();
    const filtered = cached
      .filter((i) => !hidden.has(i.id))
      .map((i) => ({ ...i, sourceId: i.sourceId ?? "" }));
    return sortFeedOldestFirst(filtered);
  });
  const [readStatsBySource, setReadStatsBySource] = useState<Record<string, SourceReadStats>>(() =>
    loadReadStatsBySource(loadSources().map((s) => s.id))
  );
  const [loading, setLoading] = useState(false);
  const [perSourceErrors, setPerSourceErrors] = useState<Record<string, string>>({});
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [refreshSummary, setRefreshSummary] = useState<{
    updated: number;
    cached: number;
    skipped: number;
    failed: number;
  } | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [viewingItem, setViewingItem] = useState<MergedItem | null>(null);
  const [itemVoteMap, setItemVoteMap] = useState<Record<string, FeedItemVoteRecord>>(() =>
    loadFeedItemVoteMap()
  );
  const [theme, setTheme] = useState<Theme>(() => loadTheme());

  const onToggleTheme = useCallback(() => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    saveTheme(next);
    document.documentElement.dataset.theme = next;
    const metaEl = document.querySelector('meta[name="theme-color"]');
    if (metaEl) metaEl.setAttribute("content", next === "dark" ? "#0f1117" : "#f8f9fa");
  }, [theme]);

  const listScrollPositionRef = useRef(0);
  const lastViewedItemIdRef = useRef<string | null>(null);
  const readerExternalReturnPendingRef = useRef(false);
  const readerScrollPositionRef = useRef(0);
  const readerRestoreTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  /** Kept in sync with `hiddenIds` so refresh merge can use the latest set synchronously (e.g. after clearing hidden). */
  const hiddenIdsRef = useRef<Set<string>>(hiddenIds);
  /** When true, next `onRefresh` bypasses the inter-refresh cooldown (used when restoring removed items). */
  const skipRefreshCooldownOnceRef = useRef(false);

  useEffect(() => {
    hiddenIdsRef.current = hiddenIds;
  }, [hiddenIds]);

  const setHiddenIds = useCallback((next: Set<string>) => {
    setHiddenIdsState(next);
    saveHiddenIds(next);
  }, []);

  useEffect(() => {
    saveSources(sources);
  }, [sources]);

  useEffect(() => {
    setReadStatsBySource(loadReadStatsBySource(sources.map((s) => s.id)));
  }, [sources]);

  const onRefresh = useCallback(async () => {
    if (loading) {
      toast("Refresh in progress. Please wait…");
      return;
    }
    const bypassCooldown = skipRefreshCooldownOnceRef.current;
    skipRefreshCooldownOnceRef.current = false;
    if (lastRefreshedAt != null && !bypassCooldown) {
      const elapsed = Date.now() - lastRefreshedAt;
      if (elapsed < REFRESH_COOLDOWN_MS) {
        const remainingSec = Math.max(1, Math.ceil((REFRESH_COOLDOWN_MS - elapsed) / 1000));
        toast(`Please try again in ${remainingSec}s`);
        return;
      }
    }
    const shouldPinToTopAfterRefresh = window.scrollY < 140;
    setLoading(true);
    type SourceResult = {
      sourceId: string;
      sourceName: string;
      items: FeedItem[];
      status: "updated" | "cached" | "skipped" | "failed";
      error?: string;
    };

    async function refreshSource(src: RssSource): Promise<SourceResult> {
      const ok = (items: FeedItem[], status: "updated" | "cached" | "skipped"): SourceResult =>
        ({ sourceId: src.id, sourceName: src.name, items, status });

      try {
        if (src.id === MACRO_WRAP_SOURCE_ID) {
          const macro = getMacroWrapCadenceContext();
          if (!macro.isWeekday) return ok([], "skipped");
          const cached = loadMacroWrapCache();
          if (cached && cached.dayKey === macro.dayKey) {
            return ok([{
              id: cached.item.id, title: cached.item.title, link: cached.item.link,
              publishedAt: cached.item.publishedAt, description: cached.item.description,
            }], "cached");
          }
          if (!macro.canGenerate) {
            if (cached) {
              return ok([{
                id: cached.item.id, title: cached.item.title, link: cached.item.link,
                publishedAt: cached.item.publishedAt, description: cached.item.description,
              }], "cached");
            }
            return ok([], "skipped");
          }
          try {
            const wrapped = await fetchMacroWrap(macro.dayKey, macro.weekdayName);
            const item: FeedItem = {
              id: `macro-wrap-${macro.dayKey}`,
              title: wrapped.title,
              link: `https://flow.local/macro-market-wrap/${macro.dayKey}`,
              publishedAt: wrapped.generatedAt,
              description: wrapped.content,
            };
            saveMacroWrapCache({ dayKey: macro.dayKey, item: { ...item, sourceName: src.name, sourceId: src.id } });
            return ok([item], "updated");
          } catch {
            if (cached) {
              return ok([{
                id: cached.item.id, title: `${cached.item.title} (cached)`, link: cached.item.link,
                publishedAt: cached.item.publishedAt, description: cached.item.description,
              }], "cached");
            }
            throw new Error("Macro wrap generation failed");
          }
        }

        if (src.id === DAILY_QUESTION_SOURCE_ID) {
          const day = getUsEasternDayContext();
          const cached = loadDailyQuestionCache();
          if (cached && cached.dayKey === day.slotKey) {
            return ok([{
              id: cached.item.id, title: cached.item.title, link: cached.item.link,
              publishedAt: cached.item.publishedAt, description: cached.item.description,
            }], "cached");
          }
          const history = loadDailyQuestionHistory();
          const q = await fetchDailyQuestion(day.slotKey, day.weekdayName, history);
          const description = [
            `<p><strong>Category:</strong> ${escapeHtml(q.category)}</p>`,
            "<hr>", "<h3>Question</h3>", `<p>${escapeHtml(q.question)}</p>`,
            "<hr>", "<h3>Reference Answer</h3>", `<p>${escapeHtml(q.referenceAnswer)}</p>`,
          ].join("\n");
          const item: FeedItem = {
            id: `daily-question-${day.slotKey}`, title: q.title,
            link: `https://flow.local/daily-interview-question/${day.slotKey}`,
            publishedAt: q.generatedAt, description,
          };
          saveDailyQuestionCache({ dayKey: day.slotKey, questionId: q.id, item: { ...item, sourceName: src.name, sourceId: src.id } });
          markDailyQuestionShown(q.id, q.generatedAt);
          return ok([item], "updated");
        }

        if (src.id === HF_DAILY_PAPER_SOURCE_ID) {
          const day = getUsEasternDayContext();
          const weekKey = getIsoWeekKey();
          const paperCached = loadDailyPaperCache();
          if (paperCached && paperCached.slotKey === day.slotKey && paperCached.weekKey === weekKey) {
            return ok([{
              id: paperCached.item.id, title: paperCached.item.title, link: paperCached.item.link,
              publishedAt: paperCached.item.publishedAt, description: paperCached.item.description,
            }], "cached");
          }
          try {
            const readPaperIds = loadReadHfPaperIds();
            const excludePaperIds = getHfPaperExcludeIdsForSiblingSlot(day, paperCached);
            const paper = await fetchHfDailyPaper({ slotKey: day.slotKey, weekKey, readPaperIds, excludePaperIds });
            const description = [
              `<p><a href="${paper.arxivAbsUrl}" target="_blank" rel="noopener noreferrer">Open on arXiv</a></p>`,
              "<hr>", `<p>${escapeHtml(paper.abstractPlain)}</p>`,
            ].join("\n");
            const stableId = `hf-paper-${paper.arxivId}`;
            const item: FeedItem = {
              id: stableId, title: paper.title, link: paper.arxivAbsUrl,
              publishedAt: paper.generatedAt, description,
            };
            saveDailyPaperCache({
              slotKey: day.slotKey, weekKey, dayKey: day.dayKey, paperId: paper.arxivId,
              item: { ...item, sourceName: src.name, sourceId: src.id },
            });
            return ok([item], "updated");
          } catch (hfErr) {
            if (paperCached) {
              return ok([{
                id: paperCached.item.id, title: `${paperCached.item.title} (cached)`, link: paperCached.item.link,
                publishedAt: paperCached.item.publishedAt, description: paperCached.item.description,
              }], "cached");
            }
            throw hfErr;
          }
        }

        if (src.id === NEWSLETTER_PAPER_SOURCE_ID) {
          const day = getUsEasternDayContext();
          const weekKey = getIsoWeekKey();
          const nlCached = loadNewsletterPaperCache();
          if (nlCached && nlCached.slotKey === day.slotKey && nlCached.weekKey === weekKey) {
            return ok([{
              id: nlCached.item.id, title: nlCached.item.title, link: nlCached.item.link,
              publishedAt: nlCached.item.publishedAt, description: nlCached.item.description,
            }], "cached");
          }
          try {
            const readSlugs = loadReadNewsletterPaperSlugs();
            const excludeSlugs = getNewsletterPaperExcludeSlugsForSiblingSlot(day, nlCached);
            const paper = await fetchNewsletterDailyPaper({ slotKey: day.slotKey, weekKey, readPaperSlugs: readSlugs, excludePaperSlugs: excludeSlugs });
            const linkUrl = paper.paperUrl || paper.issueUrl;
            const summaryHtml = paper.summaryPlain
              .split(/\n{2,}/)
              .map((para) => para.trim())
              .filter(Boolean)
              .map((para) => `<p>${escapeHtml(para)}</p>`)
              .join("\n");
            const description = [
              linkUrl ? `<p><a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer">Open paper</a></p>` : "",
              "<hr>",
              summaryHtml,
            ].filter(Boolean).join("\n");
            const stableId = `newsletter-paper-${paper.slug}`;
            const item: FeedItem = {
              id: stableId, title: `AI Newsletter Paper — ${paper.title}`, link: linkUrl,
              publishedAt: paper.generatedAt, description,
            };
            saveNewsletterPaperCache({
              slotKey: day.slotKey, weekKey, dayKey: day.dayKey, paperSlug: paper.slug,
              item: { ...item, sourceName: src.name, sourceId: src.id },
            });
            return ok([item], "updated");
          } catch (nlErr) {
            if (nlCached) {
              return ok([{
                id: nlCached.item.id, title: `${nlCached.item.title} (cached)`, link: nlCached.item.link,
                publishedAt: nlCached.item.publishedAt, description: nlCached.item.description,
              }], "cached");
            }
            throw nlErr;
          }
        }

        const data = await fetchFeed(src.url);
        return ok(data.items, "updated");
      } catch (err) {
        return {
          sourceId: src.id, sourceName: src.name, items: [],
          status: "failed", error: err instanceof Error ? err.message : "Fetch failed",
        };
      }
    }

    const settled = await Promise.allSettled(sources.map((src) => refreshSource(src)));

    const nextErrors: Record<string, string> = {};
    const nextSummary = { updated: 0, cached: 0, skipped: 0, failed: 0 };
    const results: { sourceId: string; sourceName: string; items: FeedItem[] }[] = [];
    for (const outcome of settled) {
      const r = outcome.status === "fulfilled"
        ? outcome.value
        : { sourceId: "", sourceName: "", items: [] as FeedItem[], status: "failed" as const, error: "Unexpected error" };
      nextSummary[r.status] += 1;
      if (r.status === "failed" && r.error) {
        nextErrors[r.sourceId] = r.error;
      }
      if (r.items.length > 0) {
        results.push({ sourceId: r.sourceId, sourceName: r.sourceName, items: r.items });
      }
    }
    const merged = mergeAndSort(results, hiddenIdsRef.current);
    const displayItems = applySingleBlogSlot({
      mergedNewestFirst: merged,
      maxFeedItems: MAX_FEED_ITEMS,
    });
    setItems(displayItems);
    saveCachedItems(displayItems);
    setPerSourceErrors(nextErrors);
    setRefreshSummary(displayItems.length === 0 ? null : nextSummary);
    setLastRefreshedAt(Date.now());
    setLoading(false);
    if (shouldPinToTopAfterRefresh) {
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      });
      window.setTimeout(() => {
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      }, 120);
    }
  }, [sources, loading, lastRefreshedAt]);

  const restoreRemovedFromFeed = useCallback(() => {
    if (hiddenIdsRef.current.size === 0) return;
    const empty = new Set<string>();
    hiddenIdsRef.current = empty;
    setHiddenIds(empty);
    skipRefreshCooldownOnceRef.current = true;
    toast("Refreshing feed…");
    void onRefresh();
  }, [setHiddenIds, onRefresh]);

  const onHide = useCallback((id: string) => {
    setHiddenIds(addHiddenId(hiddenIds, id));
    setItems((prev) => prev.filter((i) => i.id !== id));
    toast("Removed from feed");
  }, [hiddenIds, setHiddenIds]);

  const onDeleteFromReader = useCallback(() => {
    if (!viewingItem) return;
    const deleteId = viewingItem.id;
    setHiddenIds(addHiddenId(hiddenIds, deleteId));
    setItems((prev) => {
      const idx = prev.findIndex((i) => i.id === deleteId);
      const next = prev.filter((i) => i.id !== deleteId);
      const anchorId =
        idx >= 0
          ? (next[idx]?.id ?? next[idx - 1]?.id ?? null)
          : null;
      lastViewedItemIdRef.current = anchorId;
      return next;
    });
    setViewingItem(null);
    toast("Removed from feed");
  }, [viewingItem, hiddenIds, setHiddenIds]);

  const onOpenOriginal = useCallback((url: string) => {
    const y = window.scrollY;
    // On iOS, small offsets can still appear even when visually at top.
    readerScrollPositionRef.current = y < 120 ? 0 : y;
    readerExternalReturnPendingRef.current = true;
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const onShare = useCallback(async (item: MergedItem) => {
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({
          title: item.title,
          url: item.link,
          text: item.title,
        });
      } else {
        await navigator.clipboard.writeText(item.link);
        toast("Link copied to clipboard");
      }
    } catch {
      window.open(item.link, "_blank", "noopener,noreferrer");
    }
  }, []);

  const onItemVote = useCallback((itemId: string, sourceId: string, kind: "like" | "dislike") => {
    setItemVoteMap((prev) => {
      const cur = prev[itemId]?.vote ?? null;
      const next =
        kind === "like" ? (cur === 1 ? null : 1) : cur === -1 ? null : -1;
      return updateFeedItemVoteInMap(prev, itemId, next, sourceId);
    });
  }, []);

  const onItemClick = useCallback((item: MergedItem) => {
    listScrollPositionRef.current = window.scrollY;
    lastViewedItemIdRef.current = item.id;
    setViewingItem(item);
  }, []);

  useEffect(() => {
    if (!viewingItem) return;
    const id = window.setTimeout(() => {
      if (!viewingItem.sourceId) return;
      const changed = recordItemRead(viewingItem.sourceId, viewingItem.id);
      if (!changed) return;
      setReadStatsBySource(loadReadStatsBySource(sources.map((s) => s.id)));
    }, 3000);
    return () => window.clearTimeout(id);
  }, [viewingItem, sources]);

  useEffect(() => {
    if (viewingItem !== null) return;
    const itemId = lastViewedItemIdRef.current;
    const savedPos = listScrollPositionRef.current;
    lastViewedItemIdRef.current = null;
    listScrollPositionRef.current = 0;

    const scrollTargetIntoView = () => {
      const el = document.querySelector(`[data-feed-item-id="${itemId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "auto", block: "start" });
        return true;
      }
      return false;
    };

    const restoreByPixel = () => {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const clampedPos = Math.min(savedPos, Math.max(0, maxScroll));
      window.scrollTo({ top: clampedPos, left: 0, behavior: "auto" });
    };

    const restore = () => {
      if (itemId && scrollTargetIntoView()) return;
      if (savedPos > 0) restoreByPixel();
    };

    // Prefer scrolling the opened item into view (stable across layout shifts).
    // Run at several delays so we catch the card once the list has laid out.
    const delays = [80, 220, 400];
    const timeouts: ReturnType<typeof setTimeout>[] = [];
    let cancelled = false;

    const rafId = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        delays.forEach((ms) => {
          const id = window.setTimeout(() => {
            if (cancelled) return;
            restore();
          }, ms);
          timeouts.push(id);
        });
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      timeouts.forEach((id) => window.clearTimeout(id));
    };
  }, [viewingItem]);

  useEffect(() => {
    if (viewingItem) {
      requestAnimationFrame(() => {
        window.scrollTo(0, 0);
      });
    }
  }, [viewingItem]);

  useEffect(() => {
    const clearReaderRestoreTimers = () => {
      readerRestoreTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
      readerRestoreTimeoutsRef.current = [];
    };

    const restoreReaderScrollIfNeeded = () => {
      if (!readerExternalReturnPendingRef.current) return;
      if (viewingItem == null) return;
      readerExternalReturnPendingRef.current = false;
      clearReaderRestoreTimers();
      const savedPos = readerScrollPositionRef.current;
      readerScrollPositionRef.current = 0;
      const restore = () => {
        const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
        const clampedPos = Math.min(savedPos, Math.max(0, maxScroll));
        window.scrollTo({ top: clampedPos, left: 0, behavior: "auto" });
      };
      const delays = [0, 120, 260, 420];
      delays.forEach((ms) => {
        const id = window.setTimeout(restore, ms);
        readerRestoreTimeoutsRef.current.push(id);
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      restoreReaderScrollIfNeeded();
    };
    const onPageShow = () => {
      restoreReaderScrollIfNeeded();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);

    // If reader is closed, drop pending restore state to avoid stale jumps later.
    if (viewingItem == null) {
      readerExternalReturnPendingRef.current = false;
      readerScrollPositionRef.current = 0;
      clearReaderRestoreTimers();
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      clearReaderRestoreTimers();
    };
  }, [viewingItem]);

  return (
    <div className="app">
      {viewingItem ? (
        <ReaderView
          item={viewingItem}
          onBack={() => setViewingItem(null)}
          onDelete={onDeleteFromReader}
          onOpenOriginal={onOpenOriginal}
        />
      ) : (
        <>
      <Header
        storyCount={items.length}
        onRefresh={onRefresh}
        loading={loading}
        lastRefreshedAt={lastRefreshedAt}
        refreshSummary={refreshSummary}
        refreshNotice={null}
      />
      {perSourceErrors && Object.keys(perSourceErrors).length > 0 && (
        <div className="errors" role="alert">
          {Object.entries(perSourceErrors).map(([id, msg]) => (
            <div key={id} className="error-item">
              <span>{sources.find((s) => s.id === id)?.name ?? id}: {msg}</span>
            </div>
          ))}
          <button
            type="button"
            className="btn-icon"
            style={{ marginLeft: "auto", color: "var(--danger)" }}
            onClick={() => setPerSourceErrors({})}
            aria-label="Dismiss errors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
          </button>
        </div>
      )}
      {showSources ? (
        <SourceManager
          sources={sources}
          readStatsBySource={readStatsBySource}
          setSources={setSources}
          onResetReadStats={() => {
            clearReadStats();
            setReadStatsBySource(loadReadStatsBySource(sources.map((s) => s.id)));
          }}
          removedFromFeedCount={hiddenIds.size}
          onRestoreRemovedFromFeed={restoreRemovedFromFeed}
          onClose={() => setShowSources(false)}
          theme={theme}
          onToggleTheme={onToggleTheme}
        />
      ) : (
        <FeedList
          items={items}
          loading={loading}
          itemVoteMap={itemVoteMap}
          onItemVote={onItemVote}
          onHide={onHide}
          onItemClick={onItemClick}
          onShare={onShare}
        />
      )}
      {!viewingItem && (
        <BottomNav
          activeTab={showSources ? "settings" : "feed"}
          onFeed={() => setShowSources(false)}
          onSettings={() => setShowSources(true)}
        />
      )}
        </>
      )}
    </div>
  );
}

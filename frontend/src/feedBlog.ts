// FILE: frontend/src/feedBlog.ts
// Reserve one main-feed slot for engineering blogs: cap per-source candidates, pick newest eligible.

import { BLOG_SOURCE_IDS, MAX_BLOG_CANDIDATES_PER_SOURCE } from "./storage";

export type BlogSlotItem = {
  id: string;
  sourceId: string;
  publishedAt: string;
};

function byPublishedAtDesc<T extends BlogSlotItem>(a: T, b: T): number {
  return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
}

function sortFeedOldestFirst<T extends BlogSlotItem>(items: T[]): T[] {
  return [...items].sort(
    (a, b) => new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime()
  );
}

export function isBlogFeedSource(sourceId: string): boolean {
  return BLOG_SOURCE_IDS.has(sourceId);
}

export type ApplySingleBlogSlotOptions<T extends BlogSlotItem> = {
  /** Full merge result, newest-first (same order as mergeAndSort). Items already excluded by hiddenIds. */
  mergedNewestFirst: T[];
  maxFeedItems: number;
};

/**
 * At most one blog item per refresh: per blog source take up to
 * MAX_BLOG_CANDIDATES_PER_SOURCE newest, pick the global newest winner,
 * and reserve one list slot (maxFeedItems-1 non-blog + 1 blog).
 *
 * Deleted (hidden) items are already excluded upstream by mergeAndSort,
 * so read-but-not-deleted blog posts remain eligible and will reappear
 * until the user explicitly deletes them.
 */
export function applySingleBlogSlot<T extends BlogSlotItem>(
  opts: ApplySingleBlogSlotOptions<T>
): T[] {
  const { mergedNewestFirst, maxFeedItems } = opts;
  const nonBlog = mergedNewestFirst.filter((i) => !isBlogFeedSource(i.sourceId));

  const pool: T[] = [];
  for (const sourceId of BLOG_SOURCE_IDS) {
    const fromSource = mergedNewestFirst
      .filter((i) => i.sourceId === sourceId)
      .sort(byPublishedAtDesc)
      .slice(0, MAX_BLOG_CANDIDATES_PER_SOURCE);
    pool.push(...fromSource);
  }

  const winner = pool.length > 0 ? [...pool].sort(byPublishedAtDesc)[0] : undefined;

  const nonBlogNewestFirst = [...nonBlog].sort(byPublishedAtDesc);
  const nonBlogTake = winner
    ? nonBlogNewestFirst.slice(0, Math.max(0, maxFeedItems - 1))
    : nonBlogNewestFirst.slice(0, maxFeedItems);

  const combined = winner ? [...nonBlogTake, winner] : nonBlogTake;
  return sortFeedOldestFirst(combined);
}

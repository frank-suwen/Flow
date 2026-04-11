// FILE: frontend/src/api.ts

import { getApiBaseUrl } from "./storage";

/** Base URL for API requests. Uses custom Backend URL from Settings if set, else same-origin. */
function getApiBase(): string {
  const custom = getApiBaseUrl();
  if (custom) return custom;
  return (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
}

export type FeedItem = {
  id: string;
  title: string;
  link: string;
  publishedAt: string;
  description?: string;
  readMinutes?: number;
  commentCount?: number;
  sourceDetail?: string;
};

export type FetchFeedResponse = {
  sourceUrl: string;
  items: FeedItem[];
};

export async function fetchFeed(url: string): Promise<FetchFeedResponse> {
  const endpoint = `${getApiBase()}/api/fetch?url=${encodeURIComponent(url)}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<FetchFeedResponse>;
}

export type SummarizeResponse = {
  summary: string;
  model?: string;
};

export type ExplainResponse = {
  explanation: string;
  model?: string;
};

export async function fetchSummarize(
  title: string,
  content: string,
  articleUrl?: string
): Promise<SummarizeResponse> {
  const endpoint = `${getApiBase()}/api/ai/summarize`;
  const body: { title: string; content: string; url?: string } = { title, content };
  if (articleUrl) body.url = articleUrl;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<SummarizeResponse>;
}

/** Summarize a single comment (same Gemini pipeline; no article fetch). */
export async function fetchSummarizeComment(
  postTitle: string,
  commentPlainText: string
): Promise<SummarizeResponse> {
  const endpoint = `${getApiBase()}/api/ai/summarize`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: postTitle || "(No title)",
      content: commentPlainText,
      scope: "comment",
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  return res.json() as Promise<SummarizeResponse>;
}

export type EvaluateResponse = {
  evaluation: string;
  model?: string;
};

export async function fetchEvaluate(
  title: string,
  content: string,
  sourceType?: string
): Promise<EvaluateResponse> {
  const endpoint = `${getApiBase()}/api/ai/summarize`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, content, scope: "evaluate", sourceType: sourceType ?? "" }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<EvaluateResponse>;
}

export async function fetchExplain(title: string, summary: string): Promise<ExplainResponse> {
  const endpoint = `${getApiBase()}/api/ai/explain`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, summary }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<ExplainResponse>;
}

export type MacroWrapResponse = {
  title: string;
  content: string;
  generatedAt: string;
  model?: string;
};

export async function fetchMacroWrap(dayKey: string, weekdayName: string): Promise<MacroWrapResponse> {
  const endpoint = `${getApiBase()}/api/ai/macro-wrap`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dayKey, weekdayName }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<MacroWrapResponse>;
}

export type DailyQuestionHistoryEntry = {
  shownCount: number;
  lastShownAt?: string;
};

export type DailyQuestionResponse = {
  id: string;
  title: string;
  category: string;
  question: string;
  referenceAnswer: string;
  generatedAt: string;
};

export async function fetchDailyQuestion(
  dayKey: string,
  weekdayName: string,
  history: Record<string, DailyQuestionHistoryEntry>
): Promise<DailyQuestionResponse> {
  const endpoint = `${getApiBase()}/api/ai/daily-question`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dayKey, weekdayName, history }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<DailyQuestionResponse>;
}

export type HfDailyPaperResponse = {
  title: string;
  arxivId: string;
  arxivAbsUrl: string;
  abstractPlain: string;
  generatedAt: string;
};

export async function fetchHfDailyPaper(params: {
  slotKey: string;
  weekKey: string;
  readPaperIds: string[];
  excludePaperIds: string[];
}): Promise<HfDailyPaperResponse> {
  const endpoint = `${getApiBase()}/api/ai/hf-daily-paper`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slotKey: params.slotKey,
      weekKey: params.weekKey,
      readPaperIds: params.readPaperIds,
      excludePaperIds: params.excludePaperIds,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<HfDailyPaperResponse>;
}

export type NewsletterDailyPaperResponse = {
  title: string;
  slug: string;
  paperUrl: string;
  summaryPlain: string;
  issueUrl: string;
  generatedAt: string;
};

export async function fetchNewsletterDailyPaper(params: {
  slotKey: string;
  weekKey: string;
  readPaperSlugs: string[];
  excludePaperSlugs: string[];
}): Promise<NewsletterDailyPaperResponse> {
  const endpoint = `${getApiBase()}/api/ai/newsletter-daily-paper`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slotKey: params.slotKey,
      weekKey: params.weekKey,
      readPaperSlugs: params.readPaperSlugs,
      excludePaperSlugs: params.excludePaperSlugs,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<NewsletterDailyPaperResponse>;
}

export type PaperDeepReadResponse = {
  deepReadMarkdown: string;
  nextStepsMarkdown: string;
  model?: string;
  groundingSource?: "paper_abstract" | "feed_excerpt" | "server_fetch";
  groundingChars?: number;
  evidenceNote?: string;
};

export type DeepDiveContentMode = "paper" | "blog";

/** Plain + sanitized HTML from one article fetch (allowlisted hosts on server). */
export async function fetchArticleTextAndHtml(articleUrl: string): Promise<{ text: string; html: string }> {
  const endpoint = `${getApiBase()}/api/article-text?url=${encodeURIComponent(articleUrl)}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  const data = (await res.json()) as { text?: string; html?: string };
  const text = typeof data.text === "string" ? data.text : "";
  const html = typeof data.html === "string" ? data.html : "";
  if (!text.trim()) {
    throw new Error("Invalid article-text response");
  }
  return { text, html };
}

/** Plain article text for blog deep-dive grounding (allowlisted hosts on server). */
export async function fetchArticleExcerpt(articleUrl: string): Promise<string> {
  const { text } = await fetchArticleTextAndHtml(articleUrl);
  return text;
}

export async function fetchPaperDeepRead(params: {
  title: string;
  abstractPlain: string;
  summary?: string;
  link?: string;
  contentMode?: DeepDiveContentMode;
  articleUrl?: string;
}): Promise<PaperDeepReadResponse> {
  const endpoint = `${getApiBase()}/api/ai/paper-deep-read`;
  const isBlog = params.contentMode === "blog";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: params.title,
      abstractPlain: params.abstractPlain,
      ...(params.summary?.trim() ? { summary: params.summary.trim() } : {}),
      ...(isBlog
        ? { contentMode: "blog", articleUrl: params.articleUrl?.trim() || params.link?.trim() || "" }
        : { ...(params.link?.trim() ? { link: params.link.trim() } : {}) }),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  return res.json() as Promise<PaperDeepReadResponse>;
}

export type PaperAssistPreset = "novelty" | "assumptions" | "reproduce";

export type PaperAssistChatMessage = { role: "user" | "assistant"; content: string };

export type PaperAssistResponse = {
  answer: string;
  model?: string;
  groundingSource?: "paper_abstract" | "feed_excerpt" | "server_fetch";
  groundingChars?: number;
  evidenceNote?: string;
  usedMessages?: number;
};

export async function fetchPaperAssistPreset(params: {
  title: string;
  abstractPlain: string;
  summary?: string;
  preset: PaperAssistPreset;
  contentMode?: DeepDiveContentMode;
  articleUrl?: string;
}): Promise<PaperAssistResponse> {
  const endpoint = `${getApiBase()}/api/ai/paper-assist`;
  const isBlog = params.contentMode === "blog";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "preset",
      title: params.title,
      abstractPlain: params.abstractPlain,
      preset: params.preset,
      ...(params.summary?.trim() ? { summary: params.summary.trim() } : {}),
      ...(isBlog ? { contentMode: "blog", articleUrl: params.articleUrl ?? "" } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  return res.json() as Promise<PaperAssistResponse>;
}

export async function fetchPaperAssistTerm(params: {
  title: string;
  abstractPlain: string;
  summary?: string;
  term: string;
  context: string;
  contentMode?: DeepDiveContentMode;
  articleUrl?: string;
}): Promise<PaperAssistResponse> {
  const endpoint = `${getApiBase()}/api/ai/paper-assist`;
  const isBlog = params.contentMode === "blog";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "term",
      title: params.title,
      abstractPlain: params.abstractPlain,
      term: params.term,
      context: params.context,
      ...(params.summary?.trim() ? { summary: params.summary.trim() } : {}),
      ...(isBlog ? { contentMode: "blog", articleUrl: params.articleUrl ?? "" } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  return res.json() as Promise<PaperAssistResponse>;
}

export async function fetchPaperAssistChat(params: {
  title: string;
  abstractPlain: string;
  summary?: string;
  messages: PaperAssistChatMessage[];
  contentMode?: DeepDiveContentMode;
  articleUrl?: string;
}): Promise<PaperAssistResponse> {
  const endpoint = `${getApiBase()}/api/ai/paper-assist`;
  const isBlog = params.contentMode === "blog";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "chat",
      title: params.title,
      abstractPlain: params.abstractPlain,
      messages: params.messages,
      ...(params.summary?.trim() ? { summary: params.summary.trim() } : {}),
      ...(isBlog ? { contentMode: "blog", articleUrl: params.articleUrl ?? "" } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { details?: string })?.details ??
        (body as { error?: string })?.error ??
        `HTTP ${res.status}`
    );
  }
  return res.json() as Promise<PaperAssistResponse>;
}

export type ImproveAnswerResponse = {
  answer: string;
  model?: string;
};

export async function fetchImprovedAnswer(
  question: string,
  referenceAnswer: string,
  category?: string
): Promise<ImproveAnswerResponse> {
  const endpoint = `${getApiBase()}/api/ai/improve-answer`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      referenceAnswer,
      ...(category?.trim() ? { category: category.trim() } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string })?.error ?? (body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<ImproveAnswerResponse>;
}

export type Comment = {
  body: string;
  author: string;
  score: number;
  depth?: number;
};

export type CommentThread = { comments: Comment[] };

export type FetchCommentsResponse = { threads: CommentThread[] };

export async function fetchComments(redditPostUrl: string): Promise<FetchCommentsResponse> {
  const endpoint = `${getApiBase()}/api/comments?url=${encodeURIComponent(redditPostUrl)}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { threads?: CommentThread[]; comments?: Comment[] };
  if (data.threads && data.threads.length >= 0) return { threads: data.threads };
  if (Array.isArray(data.comments)) {
    return { threads: data.comments.map((c) => ({ comments: [{ ...c, depth: 0 }] })) };
  }
  return { threads: [] };
}

export function isRedditPostUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.hostname.replace(/^www\./, "") === "reddit.com" &&
      /\/r\/[^/]+\/comments\/[^/]+/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/** Extract Hacker News discussion item id from feed item description (e.g. from hnrss.org metadata). */
export function getHnCommentItemId(description: string | undefined): string | null {
  if (!description || typeof description !== "string") return null;
  const match = description.match(/(?:news\.ycombinator\.com\/item\?id=|item\?id=)(\d+)/i);
  return match?.[1] ?? null;
}

export async function fetchHnComments(itemId: string): Promise<FetchCommentsResponse> {
  const endpoint = `${getApiBase()}/api/comments/hn?id=${encodeURIComponent(itemId)}`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { details?: string })?.details ?? `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { threads?: CommentThread[] };
  return { threads: data.threads ?? [] };
}

const TOP_THREADS = 5;
const MAX_COMMENTS_PER_THREAD = 5;

function redditCommentsJsonUrl(postUrl: string): string {
  const u = new URL(postUrl);
  const path = u.pathname.replace(/\/?$/, "");
  u.pathname = path + (path.endsWith(".json") ? "" : ".json");
  return u.toString();
}

type RedditThing = {
  kind?: string;
  data?: {
    body?: string;
    author?: string;
    score?: number;
    replies?: string | RedditListing;
  };
};

type RedditListing = {
  kind?: string;
  data?: { children?: RedditThing[] };
};

function collectThread(thing: RedditThing, depth: number, maxComments: number): Comment[] {
  const out: Comment[] = [];
  const queue: { thing: RedditThing; depth: number }[] = [{ thing, depth }];
  while (out.length < maxComments && queue.length > 0) {
    const { thing: t, depth: d } = queue.shift()!;
    const data = t?.data;
    if (!data || t?.kind === "more") continue;
    const body = typeof data.body === "string" ? data.body.trim() : "";
    if (!body || body === "[removed]" || body === "[deleted]") continue;
    out.push({
      body: data.body as string,
      author: typeof data.author === "string" ? data.author : "",
      score: typeof data.score === "number" ? data.score : -1,
      depth: d,
    });
    const replies = data.replies;
    if (out.length < maxComments && replies && typeof replies === "object") {
      const children = (replies as RedditListing)?.data?.children ?? [];
      for (const child of children) queue.push({ thing: child, depth: d + 1 });
    }
  }
  return out;
}

function parseRedditThreadsJson(data: unknown): CommentThread[] {
  if (!Array.isArray(data) || data.length < 2) return [];
  const commentsListing = data[1] as RedditListing;
  const children = commentsListing?.data?.children ?? [];
  const topLevel: RedditThing[] = children.filter(
    (c) => c?.kind === "t1" && c?.data?.body != null
  );
  topLevel.sort((a, b) => (b.data?.score ?? 0) - (a.data?.score ?? 0));
  const threads: CommentThread[] = [];
  for (let i = 0; i < TOP_THREADS && i < topLevel.length; i++) {
    const top = topLevel[i];
    if (!top) continue;
    const comments = collectThread(top, 0, MAX_COMMENTS_PER_THREAD);
    if (comments.length > 0) threads.push({ comments });
  }
  return threads;
}

export async function fetchRedditCommentsFromClient(
  postUrl: string
): Promise<FetchCommentsResponse> {
  const url = redditCommentsJsonUrl(postUrl);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return { threads: parseRedditThreadsJson(data) };
}

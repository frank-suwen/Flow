// FILE: api/fetch.ts
// Vercel Serverless Function: GET /api/fetch?url=<encoded_url>

import Parser from "rss-parser";
import { createHash } from "crypto";

const parser = new Parser();

/** Parser that keeps comment-related RSS/Atom elements (slash:comments, thr:total, etc.). */
type ItemWithComments = { "slash:comments"?: string; "thr:total"?: string; comments?: string };
const parserWithComments = new Parser<unknown, ItemWithComments>({
  customFields: { item: ["slash:comments", "thr:total", "comments"] },
});

type FeedItem = {
  id: string;
  title: string;
  link: string;
  publishedAt: string;
  description?: string;
  commentCount?: number;
};

type FetchResponse = {
  sourceUrl: string;
  items: FeedItem[];
};

function stableId(sourceUrl: string, link: string, guid?: string | null): string {
  if (guid && guid.trim()) return guid.trim();
  const input = `${sourceUrl}|${link}`;
  return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

function toISO8601(value: string | Date | undefined): string {
  if (!value) return new Date().toISOString();
  const d = typeof value === "string" ? new Date(value) : value;
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

async function fetchReddit(sourceUrl: string): Promise<FetchResponse> {
  const url = normalizeRedditUrl(sourceUrl);
  const res = await fetch(url, { headers: REDDIT_HEADERS });
  if (!res.ok) {
    if (res.status === 403) return fetchRedditRss(sourceUrl);
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  const items: FeedItem[] = [];
  const list = data?.data?.children ?? [];
  for (const child of list) {
    const post = child?.data;
    if (!post) continue;
    const link = post.url?.startsWith("http") ? post.url : `https://reddit.com${post.permalink || ""}`;
    const title = post.title ?? "";
    const publishedAt = post.created_utc
      ? new Date(post.created_utc * 1000).toISOString()
      : new Date().toISOString();
    const id = post.id ? `reddit-${post.id}` : stableId(sourceUrl, link);
    const description = typeof post.selftext === "string" ? post.selftext : undefined;
    const commentCount = typeof post.num_comments === "number" ? post.num_comments : undefined;
    items.push({ id, title, link, publishedAt, description, commentCount });
  }
  return { sourceUrl, items }; // keep original sourceUrl in response
}

const RSS_USER_AGENT = "Mozilla/5.0 (compatible; FlowRSSReader/1.0; +https://github.com/flow-rss)";

async function fetchRssOrAtom(sourceUrl: string): Promise<FetchResponse> {
  const res = await fetch(sourceUrl, {
    headers: { "User-Agent": RSS_USER_AGENT, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const feed = await parser.parseString(text);
  const items: FeedItem[] = (feed.items ?? []).map((item) => {
    const link = item.link ?? item.enclosure?.url ?? sourceUrl;
    const publishedAt = toISO8601(item.pubDate ?? item.isoDate);
    const id = stableId(sourceUrl, link, item.guid ?? item.id);
    const description =
      (item.content && String(item.content).trim()) ||
      (item.contentSnippet && String(item.contentSnippet).trim()) ||
      undefined;
    const commentCount = (item as { comments?: number }).comments != null ? Number((item as { comments?: number }).comments) : undefined;
    return {
      id,
      title: item.title?.trim() ?? "(No title)",
      link,
      publishedAt,
      description,
      commentCount: Number.isInteger(commentCount) && commentCount >= 0 ? commentCount : undefined,
    };
  });
  return { sourceUrl, items };
}

function isRedditUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") === "reddit.com";
  } catch {
    return false;
  }
}

/** Reddit blocks many server/datacenter requests. Use full browser-like headers. */
const REDDIT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  Referer: "https://www.reddit.com/",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "same-origin",
  "Upgrade-Insecure-Requests": "1",
};

/** Ensure Reddit URL returns JSON: add .json?raw_json=1 if missing. */
function normalizeRedditUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.replace(/^www\./, "") !== "reddit.com") return url;
    if (!u.pathname.endsWith(".json")) {
      u.pathname = u.pathname.replace(/\/?$/, "") + ".json";
      u.searchParams.set("raw_json", "1");
    } else if (!u.searchParams.has("raw_json")) {
      u.searchParams.set("raw_json", "1");
    }
    return u.toString();
  } catch {
    return url;
  }
}

/** Build Reddit RSS URL from any reddit.com URL (e.g. /r/cscareerquestions/ -> .rss). */
function redditRssUrl(sourceUrl: string): string {
  try {
    const u = new URL(sourceUrl);
    if (u.hostname.replace(/^www\./, "") !== "reddit.com") return sourceUrl;
    const match = u.pathname.match(/\/r\/([^/]+)/);
    const sub = match ? match[1] : "popular";
    return `https://www.reddit.com/r/${sub}/.rss`;
  } catch {
    return sourceUrl;
  }
}

function parseCommentCountFromItem(item: ItemWithComments & { content?: string; contentSnippet?: string }): number | undefined {
  // 1) Dedicated RSS/Atom comment count fields
  const raw =
    item["slash:comments"] ?? item["thr:total"] ?? item.comments;
  if (raw != null && raw !== "") {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  // 2) Parse from HTML content (Reddit RSS includes "[42 comments]")
  const content = (item.content ?? item.contentSnippet ?? "") as string;
  // Try specific [N comments] pattern first
  const bracketMatch = content.match(/\[(\d+)\s*comments?\]/i);
  if (bracketMatch) {
    const n = Number(bracketMatch[1]);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  // Broader pattern: "N comments" anywhere in the text
  const generalMatch = content.match(/(\d+)\s*comments?/i);
  if (generalMatch) {
    const n = Number(generalMatch[1]);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return undefined;
}

/** Fetch Reddit via RSS feed (fallback when JSON returns 403 from server IPs). */
async function fetchRedditRss(sourceUrl: string): Promise<FetchResponse> {
  const url = redditRssUrl(sourceUrl);
  const res = await fetch(url, { headers: REDDIT_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const feed = await parserWithComments.parseString(text);
  const items: FeedItem[] = (feed.items ?? []).map((item) => {
    const link = item.link ?? item.enclosure?.url ?? sourceUrl;
    const publishedAt = toISO8601(item.pubDate ?? item.isoDate);
    const id = stableId(sourceUrl, link, item.guid ?? item.id);
    const description =
      (item.content && String(item.content).trim()) ||
      (item.contentSnippet && String(item.contentSnippet).trim()) ||
      undefined;
    const commentCount = parseCommentCountFromItem(item);
    return {
      id,
      title: item.title?.trim() ?? "(No title)",
      link,
      publishedAt,
      description,
      commentCount,
    };
  });
  return { sourceUrl, items };
}

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const raw = searchParams.get("url");
    if (!raw || typeof raw !== "string") {
      return new Response(JSON.stringify({ error: "Missing url parameter" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    const url = decodeURIComponent(raw.trim());
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return new Response(JSON.stringify({ error: "Invalid URL" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return new Response(JSON.stringify({ error: "Only http and https URLs are allowed" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    const sourceUrl = parsed.toString();
    let result: FetchResponse;
    if (isRedditUrl(sourceUrl)) {
      result = await fetchReddit(sourceUrl);
    } else {
      result = await fetchRssOrAtom(sourceUrl);
    }
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Fetch failed", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }
}

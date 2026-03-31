// FILE: api/comments.ts
// GET /api/comments?url=<encoded_reddit_post_url>
// Returns top 5 comment threads, each with up to 5 comments (thread root + replies).
//
// Primary strategy: fetch the post's RSS/Atom feed ({post_url}.rss).
// Fallback: try Reddit JSON API (full thread tree).

import Parser from "rss-parser";

const TOP_THREADS = 5;
const MAX_COMMENTS_PER_THREAD = 5;

export type RedditComment = {
  body: string;
  author: string;
  score: number;
  depth?: number; // 0 = top-level, 1 = reply, etc.
};

export type CommentThread = {
  comments: RedditComment[];
};

/** Browser-like headers that work for Reddit RSS from server IPs. */
const REDDIT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  Referer: "https://www.reddit.com/",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "same-origin",
  "Upgrade-Insecure-Requests": "1",
};

// ──────────────────────────────────────────────
// Validation
// ──────────────────────────────────────────────

function isRedditPostUrl(url: string): boolean {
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

// ──────────────────────────────────────────────
// Strategy 1: RSS-based comments (primary)
// ──────────────────────────────────────────────

const rssParser = new Parser();

/** Strip HTML tags for plain-text display. */
function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x200B;/g, "")
    .replace(/&nbsp;/g, " ")
    .trim();
}

/**
 * Build the RSS URL for a Reddit post's comments.
 * e.g. https://www.reddit.com/r/sub/comments/id/title/.rss
 */
function postRssUrl(postUrl: string): string {
  const u = new URL(postUrl);
  const path = u.pathname.replace(/\/?$/, "/");
  return `https://www.reddit.com${path}.rss`;
}

/**
 * Extract author name from an rss-parser item.
 * Reddit Atom feeds use <author><name>/u/user</name></author>.
 * rss-parser may store this in various fields depending on feed type.
 */
function extractAuthor(item: Record<string, unknown>): string {
  // 1) item.creator (rss-parser maps dc:creator here for RSS 2.0)
  if (typeof item.creator === "string" && item.creator.trim()) {
    return item.creator.trim().replace(/^\/u\//, "");
  }
  // 2) item["dc:creator"]
  if (typeof item["dc:creator"] === "string" && (item["dc:creator"] as string).trim()) {
    return (item["dc:creator"] as string).trim().replace(/^\/u\//, "");
  }
  // 3) item.author — could be string or object {name: "..."} for Atom
  if (item.author) {
    if (typeof item.author === "string" && item.author.trim()) {
      return item.author.trim().replace(/^\/u\//, "");
    }
    if (typeof item.author === "object" && item.author !== null) {
      const authorObj = item.author as Record<string, unknown>;
      if (typeof authorObj.name === "string" && authorObj.name.trim()) {
        return authorObj.name.trim().replace(/^\/u\//, "");
      }
    }
  }
  return "";
}

/**
 * Parse author names directly from raw Atom XML.
 * Returns an array of author names in entry order.
 * This is a fallback when rss-parser doesn't extract authors.
 */
function parseAuthorsFromAtomXml(xml: string): string[] {
  const authors: string[] = [];
  // Match each <entry>...</entry> and extract <author><name>...</name></author>
  const entryRegex = /<entry[\s>][\s\S]*?<\/entry>/gi;
  let entryMatch: RegExpExecArray | null;
  while ((entryMatch = entryRegex.exec(xml)) !== null) {
    const entry = entryMatch[0];
    const nameMatch = entry.match(/<author>\s*<name>([^<]+)<\/name>/i);
    authors.push(
      nameMatch ? nameMatch[1].trim().replace(/^\/u\//, "") : ""
    );
  }
  return authors;
}

/**
 * Fetch comments via the post's RSS/Atom feed.
 * Reddit returns each comment as a feed entry (no nesting); we return one thread per comment.
 */
async function tryFetchCommentsViaRss(postUrl: string): Promise<CommentThread[]> {
  const url = postRssUrl(postUrl);
  const res = await fetch(url, { headers: REDDIT_HEADERS });
  if (!res.ok) throw new Error(`RSS HTTP ${res.status}`);
  const rawXml = await res.text();
  const feed = await rssParser.parseString(rawXml);
  const items = feed.items ?? [];
  if (items.length === 0) throw new Error("Empty RSS feed");

  // Parse authors directly from XML as fallback
  const xmlAuthors = parseAuthorsFromAtomXml(rawXml);

  const comments: RedditComment[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const rawBody = item.content || item.contentSnippet || "";
    if (!rawBody.trim()) continue;

    const body = stripHtml(rawBody).trim();
    if (!body || body === "[removed]" || body === "[deleted]") continue;

    // Try rss-parser fields first, then fall back to XML-parsed author
    let author = extractAuthor(item as unknown as Record<string, unknown>);
    if (!author && i < xmlAuthors.length) {
      author = xmlAuthors[i];
    }

    comments.push({
      body: rawBody.trim(), // keep HTML for display
      author: author || "",
      score: -1, // RSS doesn't provide scores; -1 means unavailable
    });
  }

  // Skip the first entry (the post itself). Each of the next TOP_THREADS becomes a single-comment "thread" (RSS has no nesting).
  const flat = comments.slice(1, TOP_THREADS + 1);
  if (flat.length === 0) throw new Error("No comments found in RSS");
  return flat.map((c) => ({ comments: [{ ...c, depth: 0 }] }));
}

// ──────────────────────────────────────────────
// Strategy 2: JSON API (fallback) — full thread tree
// ──────────────────────────────────────────────

function redditPath(postUrl: string): string {
  const u = new URL(postUrl);
  return u.pathname.replace(/\/?$/, "");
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

/** Collect up to maxComments from a comment and its reply tree (BFS). */
function collectThread(
  thing: RedditThing,
  depth: number,
  maxComments: number
): RedditComment[] {
  const out: RedditComment[] = [];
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
      const list = replies as RedditListing;
      const children = list?.data?.children ?? [];
      for (const child of children) {
        queue.push({ thing: child, depth: d + 1 });
      }
    }
  }

  return out;
}

function parseJsonThreads(data: unknown): CommentThread[] {
  if (!Array.isArray(data) || data.length < 2) return [];
  const commentsListing = data[1] as RedditListing;
  const children = commentsListing?.data?.children ?? [];
  const topLevel: RedditThing[] = [];
  for (const child of children) {
    if (child?.kind === "t1" && child?.data?.body != null) topLevel.push(child);
  }
  topLevel.sort((a, b) => (b.data?.score ?? 0) - (a.data?.score ?? 0));
  const threads: CommentThread[] = [];
  for (let i = 0; i < TOP_THREADS && i < topLevel.length; i++) {
    const threadComments = collectThread(
      topLevel[i],
      0,
      MAX_COMMENTS_PER_THREAD
    );
    if (threadComments.length > 0) threads.push({ comments: threadComments });
  }
  return threads;
}

const REDDIT_JSON_TIMEOUT_MS = 6_000;

async function tryFetchJson(
  url: string,
  headers: Record<string, string>
): Promise<CommentThread[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REDDIT_JSON_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return parseJsonThreads(data);
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
}

function buildJsonAttempts(
  postUrl: string
): { url: string; headers: Record<string, string> }[] {
  const path = redditPath(postUrl);
  const jsonPath = path.endsWith(".json") ? path : path + ".json";

  return [
    {
      url: `https://api.reddit.com${jsonPath}?raw_json=1`,
      headers: {
        "User-Agent": "FlowRSSReader/1.0 (Personal RSS reader; serverless)",
        Accept: "application/json",
      },
    },
    {
      url: `https://old.reddit.com${jsonPath}?raw_json=1`,
      headers: {
        "User-Agent": "FlowRSSReader/1.0 (Personal RSS reader; serverless)",
        Accept: "application/json",
      },
    },
    {
      url: `https://www.reddit.com${jsonPath}?raw_json=1`,
      headers: {
        ...REDDIT_HEADERS,
        Accept:
          "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      },
    },
  ];
}

// ──────────────────────────────────────────────
// Handler
// ──────────────────────────────────────────────

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const raw = searchParams.get("url");
    if (!raw || typeof raw !== "string") {
      return new Response(
        JSON.stringify({ error: "Missing url parameter" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    const url = decodeURIComponent(raw.trim());
    if (!isRedditPostUrl(url)) {
      return new Response(
        JSON.stringify({ error: "Only Reddit post URLs are supported" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const errors: string[] = [];

    // --- Attempt 1: JSON API first (returns full thread tree with nested replies when allowed) ---
    const jsonAttempts = buildJsonAttempts(url);
    for (const attempt of jsonAttempts) {
      try {
        const threads = await tryFetchJson(attempt.url, attempt.headers);
        return new Response(JSON.stringify({ threads, source: "json" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=120",
          },
        });
      } catch (err) {
        errors.push(
          `JSON(${new URL(attempt.url).hostname}): ${err instanceof Error ? err.message : "Unknown error"}`
        );
      }
    }

    // --- Attempt 2: RSS feed (flat comments only; no nesting) ---
    try {
      const threads = await tryFetchCommentsViaRss(url);
      return new Response(JSON.stringify({ threads, source: "rss" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=120",
        },
      });
    } catch (err) {
      errors.push(
        `RSS: ${err instanceof Error ? err.message : "Unknown error"}`
      );
    }

    return new Response(
      JSON.stringify({
        error: "Failed to fetch comments",
        details: errors.join("; "),
      }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Failed to load comments", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }
}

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
  readMinutes?: number;
  commentCount?: number;
  sourceDetail?: string;
};

type FetchResponse = {
  sourceUrl: string;
  items: FeedItem[];
};

/**
 * rss-parser puts RSS 2.0 &lt;content:encoded&gt; on item["content:encoded"].
 * item.content is only set from &lt;description&gt; (see parseItemRss), so Medium/Netflix
 * feeds often have full HTML in content:encoded while content is empty — we must use both.
 */
function rssItemDescription(item: {
  content?: string;
  contentSnippet?: string;
  "content:encoded"?: string;
  "content:encodedSnippet"?: string;
}): string | undefined {
  const full =
    (item["content:encoded"] && String(item["content:encoded"]).trim()) ||
    (item.content && String(item.content).trim()) ||
    (item.contentSnippet && String(item.contentSnippet).trim()) ||
    (item["content:encodedSnippet"] && String(item["content:encodedSnippet"]).trim()) ||
    "";
  return full || undefined;
}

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

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#35;|&#x23;/gi, "#")
    .replace(/&#64;|&#x40;/gi, "@")
    .replace(/\s+/g, " ")
    .trim();
}

const READ_MINUTES_WPM = 200;
const READ_MINUTES_MIN_WORDS = 120;

function isBlogLikeArticleLink(link: string): boolean {
  try {
    const u = new URL(link);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    return (
      host === "netflixtechblog.com" ||
      host === "openai.com" ||
      host === "medium.com" ||
      host.endsWith(".medium.com")
    );
  } catch {
    return false;
  }
}

function estimateReadMinutesFromHtml(html: string | undefined): number | undefined {
  if (!html) return undefined;
  const plain = stripHtml(html);
  if (!plain) return undefined;
  const words = plain.split(/\s+/).filter(Boolean).length;
  if (words < READ_MINUTES_MIN_WORDS) return undefined;
  return Math.max(1, Math.ceil(words / READ_MINUTES_WPM));
}

function stripHtmlPreserveParagraphs(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#35;|&#x23;/gi, "#")
    .replace(/&#64;|&#x40;/gi, "@")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeBulletItems(raw: string): string[] {
  const text = raw
    .replace(/&bull;|&#8226;|&#x2022;/gi, "•")
    .replace(/&nbsp;/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text.includes("•")) return [];
  const parts = text
    .split(/\s*•\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return [];
  return parts;
}

function normalizeRedditRssDescription(html: string | undefined): string | undefined {
  if (!html) return html;
  if (/<(ul|ol|li)\b/i.test(html)) return html;
  // Reddit RSS sometimes wraps bullets into a single code block; convert to semantic list for better rendering.
  return html.replace(/<pre>\s*<code>([\s\S]*?)<\/code>\s*<\/pre>/gi, (full, inner) => {
    const items = normalizeBulletItems(String(inner ?? ""));
    if (items.length === 0) return full;
    const list = items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
    return `<ul>${list}</ul>`;
  });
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

/**
 * Netflix Tech Blog is served from Medium; the custom-domain feed `netflixtechblog.com/feed` often fails
 * from serverless/datacenter fetch (TLS chain or 403). The same publication RSS works on `medium.com`.
 */
function normalizeRssFeedUrlForFetch(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "netflixtechblog.com" && /^\/feed\/?$/i.test(u.pathname)) {
      return "https://medium.com/feed/@NetflixTechBlog";
    }
  } catch {
    /* keep url */
  }
  return url;
}

/**
 * Headers for generic RSS/Atom fetches. Medium and many publication hosts return 403 when
 * User-Agent looks like a bot (e.g. "compatible; … Reader"); use a normal browser string.
 */
function rssFeedFetchHeaders(sourceUrl: string): Record<string, string> {
  let referer = "https://example.com/";
  try {
    referer = `${new URL(sourceUrl).origin}/`;
  } catch {
    /* keep default */
  }
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: referer,
  };
}

async function fetchRssOrAtom(sourceUrl: string): Promise<FetchResponse> {
  const fetchUrl = normalizeRssFeedUrlForFetch(sourceUrl);
  const res = await fetch(fetchUrl, {
    headers: rssFeedFetchHeaders(fetchUrl),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const feed = await parser.parseString(text);
  const items: FeedItem[] = (feed.items ?? []).map((item) => {
    const link = item.link ?? item.enclosure?.url ?? fetchUrl;
    const publishedAt = toISO8601(item.pubDate ?? item.isoDate);
    const id = stableId(fetchUrl, link, item.guid ?? item.id);
    const description = rssItemDescription(item);
    const readMinutes = isBlogLikeArticleLink(link)
      ? estimateReadMinutesFromHtml(description)
      : undefined;
    const commentCount = (item as { comments?: number }).comments != null ? Number((item as { comments?: number }).comments) : undefined;
    return {
      id,
      title: item.title?.trim() ?? "(No title)",
      link,
      publishedAt,
      description,
      readMinutes,
      commentCount: Number.isInteger(commentCount) && commentCount >= 0 ? commentCount : undefined,
    };
  });
  return { sourceUrl: fetchUrl, items };
}

function isBlindUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    return host === "teamblind.com";
  } catch {
    return false;
  }
}

const BLIND_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  Referer: "https://www.teamblind.com/",
};

const BLIND_CANDIDATE_SCAN_MAX = 60;
const BLIND_DEEP_FETCH_MAX = 40;
const BLIND_OUTPUT_MAX = 25;
const BLIND_DEEP_FETCH_CONCURRENCY = 5;
const BLIND_MIN_PREVIEW_CHARS = 35;
const BLIND_MIN_SHORT_BODY_CHARS = 10;
const BLIND_PREVIEW_MAX_CHARS = 5000;

/** Set `DEBUG_BLIND=1` (or `true` / `yes`) to log Blind fetch diagnostics to stderr (terminal / Vercel function logs). Off by default. */
function isBlindDebugEnabled(): boolean {
  const v = process.env.DEBUG_BLIND;
  return v === "1" || v === "true" || v === "yes";
}

function blindDebugPath(link: string): string {
  try {
    const u = new URL(link);
    return `${u.pathname}${u.search}`.slice(0, 140);
  } catch {
    return link.slice(0, 140);
  }
}

function blindDebug(...args: unknown[]): void {
  if (!isBlindDebugEnabled()) return;
  console.log("[blind-debug]", ...args);
}

function extractBlindCandidates(html: string, sourceUrl: string): { title: string; link: string }[] {
  const out: { title: string; link: string }[] = [];
  const seen = new Set<string>();
  let skippedBadHref = 0;
  const re = /<a[^>]+href="([^"]*\/post\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const hrefRaw = (m[1] ?? "").trim();
    if (!hrefRaw) {
      skippedBadHref += 1;
      continue;
    }
    const inner = m[2] ?? "";
    const title = stripHtml(inner).trim();
    let link: string;
    try {
      link = hrefRaw.startsWith("http")
        ? hrefRaw
        : new URL(hrefRaw.startsWith("/") ? hrefRaw : `/${hrefRaw}`, sourceUrl).toString();
    } catch {
      skippedBadHref += 1;
      continue;
    }
    if (seen.has(link)) continue;
    seen.add(link);
    out.push({ title, link });
    if (out.length >= BLIND_CANDIDATE_SCAN_MAX) break;
  }
  blindDebug(
    `extractCandidates links=${out.length} skippedBadHref=${skippedBadHref} pattern=/post/ maxScan=${BLIND_CANDIDATE_SCAN_MAX} (no min list title len)`
  );
  return out;
}

function seemsBlindLoginOrBlocked(html: string, finalUrl: string): boolean {
  if (/\/signin|\/login/i.test(finalUrl)) return true;
  const text = stripHtml(html).toLowerCase();
  // Heuristic for explicit auth pages
  return (
    text.includes("continue with google") ||
    text.includes("enter your work email") ||
    text.includes("forgot password")
  );
}

function blindTextWithSocialMarkers(html: string): string {
  const withAnchors = html.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_full, href: string, inner: string) => {
      const hrefRaw = String(href ?? "").trim();
      const hrefLc = hrefRaw.toLowerCase();
      const fallbackLinkText = (() => {
        if (!hrefRaw) return null;
        if (/^(?:#|javascript:|mailto:|tel:)/i.test(hrefRaw)) return null;
        try {
          const parsed = hrefRaw.startsWith("http")
            ? new URL(hrefRaw)
            : new URL(hrefRaw, "https://www.teamblind.com");
          const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
          const path = parsed.pathname || "/";
          const pathLc = path.toLowerCase();
          const isBlindHost = host === "teamblind.com";
          const isBlindPostLikePath = /^\/(?:[a-z]{2}\/)?s\/[a-z0-9_-]+/i.test(path) || /\/post\//i.test(pathLc);
          const isExternalContentLink = host !== "" && !isBlindHost;
          if (!isBlindPostLikePath && !isExternalContentLink) return null;
          if (isBlindHost && isBlindPostLikePath) {
            return `${parsed.host}${path}${parsed.search ?? ""}`.trim();
          }
          return parsed.toString();
        } catch {
          return null;
        }
      })();
      const visible = stripHtmlPreserveParagraphs(inner).replace(/\s+/g, " ").trim();
      if (!visible) return fallbackLinkText ? ` ${fallbackLinkText} ` : " ";
      if (/^[#@]/.test(visible)) return ` ${visible} `;
      const looksTagPath = /\/(?:tag|tags|topic|topics|hashtag|hashtags)\//.test(hrefLc);
      const looksMentionPath = /\/(?:@|u\/|user\/|users\/|profile\/|people\/)/.test(hrefLc);
      if (looksTagPath) return ` #${visible.replace(/^#+/, "")} `;
      if (looksMentionPath) return ` @${visible.replace(/^@+/, "")} `;
      return ` ${visible} `;
    }
  );
  return stripHtmlPreserveParagraphs(withAnchors);
}

function blindMetaDescription(html: string): string | undefined {
  const og = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["'][^>]*>/i);
  if (og?.[1]) return blindTextWithSocialMarkers(og[1]).trim();
  const desc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["'][^>]*>/i);
  if (desc?.[1]) return blindTextWithSocialMarkers(desc[1]).trim();
  return undefined;
}

function blindMetaTitle(html: string): string | undefined {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["'][^>]*>/i);
  const raw = og?.[1]?.trim();
  if (!raw) return undefined;
  const cleaned = stripHtml(raw)
    .replace(/\s+\|\s+[^|]*Blind$/i, "")
    .trim();
  return cleaned || undefined;
}

function blindMetaChannel(html: string): string | undefined {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["'][^>]*>/i);
  const raw = og?.[1]?.trim();
  if (!raw) return undefined;
  const m = raw.match(/\|\s*(.*?)\s*-\s*Blind\s*$/i);
  const channel = m?.[1]?.trim();
  return channel || undefined;
}

function tryIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function blindPublishedAtFromHtml(html: string): string | undefined {
  const jsonLd = html.match(/"datePublished"\s*:\s*"([^"]+)"/i)?.[1];
  const articleMeta = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["'][^>]*>/i)?.[1];
  const itemProp = html.match(/<meta[^>]+itemprop=["']datePublished["'][^>]+content=["']([^"']+)["'][^>]*>/i)?.[1];
  return tryIso(jsonLd) ?? tryIso(articleMeta) ?? tryIso(itemProp);
}

function blindChannelFromCandidateTitle(title: string): string | undefined {
  // Example noisy listing title:
  // "Health & Wellness 6d 5761 Living in Europe = upper class life style U.S."
  const cleaned = stripHtml(title);
  const m = cleaned.match(/^([A-Za-z&/\-\s]+?)\s+\d+\s*[smhdw]\b/i);
  const channel = m?.[1]?.trim();
  return channel && channel.length > 1 ? channel : undefined;
}

function blindPublishedAtFromCandidateTitle(title: string): string | undefined {
  // Example noisy listing title:
  // "Health & Wellness 6d 5761 Living in Europe = upper class life style U.S."
  const cleaned = stripHtml(title);
  const m = cleaned.match(/^[A-Za-z&/\-\s]+?\s+(\d+)\s*([smhdw])\b/i);
  if (!m) return undefined;
  const amount = Number(m[1]);
  const unit = m[2]?.toLowerCase();
  if (!Number.isFinite(amount) || amount < 0 || !unit) return undefined;
  const unitMs: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
  };
  const ms = unitMs[unit];
  if (!ms) return undefined;
  return new Date(Date.now() - amount * ms).toISOString();
}

/**
 * Blind pages often embed post body text in script payloads (Next.js flight data).
 * Extract and merge escaped "__linkify-el-*" children text blocks to better reconstruct full body.
 */
function extractBlindJsonLdBody(html: string): string | undefined {
  const scriptRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const candidates: string[] = [];
  let m: RegExpExecArray | null;

  const collect = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const [rawKey, value] of Object.entries(obj)) {
      const key = rawKey.toLowerCase();
      if (
        typeof value === "string" &&
        (key === "articlebody" || key === "text" || key === "description")
      ) {
        const cleaned = cleanBlindEmbeddedText(stripHtmlPreserveParagraphs(value));
        if (cleaned.length >= BLIND_MIN_PREVIEW_CHARS) candidates.push(cleaned);
      } else {
        collect(value);
      }
    }
  };

  while ((m = scriptRe.exec(html)) !== null) {
    const rawJson = (m[1] ?? "").trim();
    if (!rawJson) continue;
    try {
      collect(JSON.parse(rawJson));
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  if (candidates.length === 0) return undefined;
  const merged = mergeBlindCandidates(candidates);
  return merged || candidates[0];
}

function blindEmbeddedBody(html: string): string | undefined {
  const blockRes = [
    /\\"__linkify-el-\d+\\",\{[\s\S]*?\\"children\\":\[(.*?)\]\}/g,
  ];
  const chunks: string[] = [];
  const seenChunkKeys = new Set<string>();
  for (const blockRe of blockRes) {
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) !== null) {
      const raw = m[1] ?? "";
      if (!raw) continue;
      const parts: string[] = [];
      const strRe = /\\"((?:\\\\\\"|\\\\.|[^"\\])*)\\"/g;
      let sm: RegExpExecArray | null;
      while ((sm = strRe.exec(raw)) !== null) {
        const token = sm[1] ?? "";
        try {
          parts.push(JSON.parse(`"${token}"`) as string);
        } catch {
          parts.push(token);
        }
      }
      let text = parts.join("");
      text = text
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\n")
        .replace(/\\t/g, " ")
        .replace(/\\"/g, '"')
        .replace(/\r/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n[ \t]+/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      const score = text.replace(/\s+/g, " ").trim().length;
      if (score < BLIND_MIN_PREVIEW_CHARS) continue;
      const key = normalizeBlindParagraphKey(text);
      if (!key || seenChunkKeys.has(key)) continue;
      seenChunkKeys.add(key);
      chunks.push(text);
      // Bound work for very noisy payloads while still capturing multi-block posts.
      if (chunks.length >= 24) break;
    }
    if (chunks.length >= 24) break;
  }
  // Pass 2: capture children stored as a single string (non-linkify paragraphs).
  // RSC data includes <script> content and tree metadata as children strings too,
  // so we filter out anything that looks like code or framework plumbing.
  const childStrRe = /\\"children\\":\\"((?:\\\\\\"|\\\\.|[^"\\])+)\\"/g;
  let csm: RegExpExecArray | null;
  while ((csm = childStrRe.exec(html)) !== null) {
    if (chunks.length >= 24) break;
    const raw = csm[1] ?? "";
    if (!raw) continue;
    let text: string;
    try {
      text = JSON.parse(`"${raw}"`) as string;
    } catch {
      text = raw;
    }
    text = text
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\n")
      .replace(/\\t/g, " ")
      .replace(/\\"/g, '"')
      .replace(/\r/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    if (looksLikeCodeOrRscMeta(text)) continue;
    const score = text.replace(/\s+/g, " ").trim().length;
    if (score < BLIND_MIN_PREVIEW_CHARS) continue;
    const key = normalizeBlindParagraphKey(text);
    if (!key || seenChunkKeys.has(key)) continue;
    seenChunkKeys.add(key);
    chunks.push(text);
  }

  const jsonLdBody = extractBlindJsonLdBody(html);
  if (jsonLdBody) chunks.unshift(jsonLdBody);
  if (chunks.length === 0) return undefined;
  const merged = mergeBlindCandidates(chunks);
  return (merged || chunks[0] || "").trim() || undefined;
}

function isLikelyMoneyToken(token: string): boolean {
  return /^\$+\d+(?:\.\d+)?(?:[kmb])?$/i.test(token.trim());
}

function countPlaceholderDollarTokens(text: string): number {
  const tokens = text.match(/\$+[A-Za-z0-9_]+/g) ?? [];
  let count = 0;
  for (const token of tokens) {
    if (isLikelyMoneyToken(token)) continue;
    count += 1;
  }
  return count;
}

function cleanBlindEmbeddedText(text: string): string {
  return text
    // Strip placeholder-like "$token" artifacts, but keep real money values like "$260k", "$716B".
    .replace(/\$+\d+[a-z][a-z0-9_]*/gi, (token) => (isLikelyMoneyToken(token) ? token : " "))
    .replace(/\$+[a-z_][a-z0-9_]*/gi, " ")
    .replace(/\$+[a-z0-9_]+/gi, (token) => (isLikelyMoneyToken(token) ? token : " "))
    .replace(/\$+\d+\b/g, (token) => (isLikelyMoneyToken(token) ? token : " "))
    .replace(/\$L\d+\b/g, " ")
    .replace(/\b(?:classname|children|data-testid|onclick|fallback|animate-pulse|pulse|rounded-[\w-]+|bg-[\w-]+|text-[\w-]+|items-center|justify-center|gap-\d+|flex(?:-[\w-]+)?|border(?:-[\w-]+)?|w-\[[^\]]+\]|h-\[[^\]]+\]|max-w-\[[^\]]+\]|max-h-\[[^\]]+\]|min-w-\[[^\]]+\]|min-h-\[[^\]]+\]|w-full(?:children)?|h-full|aspect-video|object-cover|placeholder|modetfillsizes|max-width|min-width|100vw|viewbox)\b/gi, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function looksBlindPlaceholderHeavy(text: string): boolean {
  const refs = (text.match(/\$L\d+\b/g) ?? []).length;
  const dollarTokens = countPlaceholderDollarTokens(text);
  const uiNoiseTokens = (
    text.match(/\b(?:classname|children|data-testid|onclick|fallback|animate-pulse|pulse|rounded-[\w-]+|bg-[\w-]+|text-[\w-]+|items-center|justify-center|gap-\d+|flex(?:-[\w-]+)?|border(?:-[\w-]+)?|w-\[[^\]]+\]|w-\d+|h-\d+)\b/gi) ?? []
  ).length;
  const words = text.split(/\s+/).filter(Boolean).length || 1;
  return (
    refs >= 3 ||
    refs / words > 0.08 ||
    dollarTokens >= 6 ||
    dollarTokens / words > 0.12 ||
    uiNoiseTokens >= 6 ||
    uiNoiseTokens / words > 0.12
  );
}

function blindParagraphCount(text: string): number {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 20 || isMeaningfulBlindShortParagraph(p)).length;
}

function looksBlindEmbeddedRich(text: string): boolean {
  if (!text) return false;
  const paragraphCount = blindParagraphCount(text);
  const sentenceCount = (text.match(/[.!?](?:\s|$)/g) ?? []).length;
  const socialCount = countBlindSocialTokens(text);
  return (
    text.length >= 700 ||
    paragraphCount >= 4 ||
    sentenceCount >= 6 ||
    socialCount >= 2
  );
}

function looksBlindLinkDominatedPreview(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const paragraphs = t
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return true;
  const urlOnlyParagraphs = paragraphs.filter((p) => /^https?:\/\/\S+$/i.test(p)).length;
  const urlMatches = t.match(/https?:\/\/\S+/gi) ?? [];
  const urlChars = urlMatches.reduce((sum, u) => sum + u.length, 0);
  if (urlOnlyParagraphs >= 1 && paragraphs.length <= 2) return true;
  return blindParagraphCount(t) <= 1 && urlChars >= Math.max(40, Math.floor(t.length * 0.45));
}

function isBlindPreviewWeak(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return blindParagraphCount(t) < 2 || looksBlindLinkDominatedPreview(t);
}

function shouldUseBlindRescuePreview(current: string, rescue: string): boolean {
  const cur = current.trim();
  const nxt = rescue.trim();
  if (!nxt || nxt === cur) return false;

  const curLen = cur.length;
  const nxtLen = nxt.length;
  const curParagraphs = blindParagraphCount(cur);
  const nxtParagraphs = blindParagraphCount(nxt);
  const curWeak = isBlindPreviewWeak(cur);
  const nxtWeak = isBlindPreviewWeak(nxt);

  if (nxtWeak && !curWeak) return false;
  if (nxtParagraphs > curParagraphs) return true;
  if (nxtLen >= curLen + 60) return true;
  if (curWeak && !nxtWeak && nxtLen >= BLIND_MIN_PREVIEW_CHARS) return true;
  return false;
}

/**
 * Blind og:description often appends the channel description after the post
 * body (e.g. "Where the layoffs today?. Share layoff news, their stories…").
 * When we have a short but real body that appears as a prefix of the meta
 * text, trim the meta to just the body portion so channel metadata is dropped.
 */
function trimBlindMetaToBody(meta: string, body: string): string {
  if (
    !body ||
    body.length < BLIND_MIN_SHORT_BODY_CHARS ||
    body.length >= BLIND_MIN_PREVIEW_CHARS
  )
    return meta;
  const bodyLc = body.toLowerCase();
  const metaLc = meta.toLowerCase();
  if (metaLc.startsWith(bodyLc) && meta.length > body.length * 1.5) {
    return body;
  }
  return meta;
}

function buildBlindPreviewCandidates(html: string): { bodyCandidate: string; embeddedCandidate: string; metaCandidate: string } {
  const embeddedRaw = blindEmbeddedBody(html) ?? "";
  const embedded = cleanBlindEmbeddedText(embeddedRaw);
  const body = blindBodyPreview(html).trim();
  const embeddedRawHeavy = looksBlindPlaceholderHeavy(embeddedRaw);
  const embeddedCleanHeavy = looksBlindPlaceholderHeavy(embedded);
  const embeddedRich = looksBlindEmbeddedRich(embedded);
  const bodyRich = looksBlindEmbeddedRich(body);
  const embeddedDominatesBody = embedded.length >= Math.max(BLIND_MIN_PREVIEW_CHARS * 3, body.length + 180);
  const embeddedUsable =
    embedded.length >= BLIND_MIN_PREVIEW_CHARS &&
    (!embeddedRawHeavy || embeddedRich || embeddedDominatesBody) &&
    (!embeddedCleanHeavy || embeddedRich || embeddedDominatesBody || !bodyRich);

  const embeddedCandidate = embeddedUsable ? embedded : "";
  const bodyCandidate = body.length >= BLIND_MIN_PREVIEW_CHARS ? body : "";
  const meta = blindMetaDescription(html) ?? "";
  const trimmed = trimBlindMetaToBody(meta, body);
  const metaCandidate = trimmed.length >= BLIND_MIN_SHORT_BODY_CHARS ? trimmed : "";
  return { bodyCandidate, embeddedCandidate, metaCandidate };
}

function buildBlindPreviewCandidatesNoEmbedded(html: string): { bodyCandidate: string; embeddedCandidate: string; metaCandidate: string } {
  const body = blindBodyPreview(html).trim();
  const bodyCandidate = body.length >= BLIND_MIN_PREVIEW_CHARS ? body : "";
  const meta = blindMetaDescription(html) ?? "";
  const trimmed = trimBlindMetaToBody(meta, body);
  const metaCandidate = trimmed.length >= BLIND_MIN_SHORT_BODY_CHARS ? trimmed : "";
  return { bodyCandidate, embeddedCandidate: "", metaCandidate };
}

function countBlindSocialTokens(text: string): number {
  return (text.match(/(?:^|[\s(])([#@][a-z0-9_]{2,40})\b/gi) ?? []).length;
}

function normalizeBlindParagraphKey(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9#@ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function blindWordSet(text: string): Set<string> {
  const words = normalizeBlindParagraphKey(text)
    .split(" ")
    .filter((w) => w.length >= 3);
  return new Set(words);
}

function tokenOverlapRatio(a: string, b: string): number {
  const wa = blindWordSet(a);
  const wb = blindWordSet(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let overlap = 0;
  for (const w of wa) {
    if (wb.has(w)) overlap += 1;
  }
  return overlap / Math.min(wa.size, wb.size);
}

function isNearDuplicateBlindParagraph(a: string, b: string): boolean {
  const ka = normalizeBlindParagraphKey(a);
  const kb = normalizeBlindParagraphKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;

  const lenA = ka.length;
  const lenB = kb.length;
  const shorterLen = Math.min(lenA, lenB);
  const longerLen = Math.max(lenA, lenB);
  if (shorterLen === 0) return false;

  // If one paragraph is almost fully contained in the other, treat as duplicate.
  const contained =
    (lenA <= lenB ? kb.includes(ka) : ka.includes(kb));
  if (contained && shorterLen / longerLen >= 0.85) return true;

  // Fallback to token overlap for punctuation/line-break variants.
  return tokenOverlapRatio(ka, kb) >= 0.9;
}

function isMeaningfulBlindShortParagraph(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  if (countBlindSocialTokens(t) > 0) return true;
  if (/\d/.test(t)) return true;
  if (/[.!?]$/.test(t)) return true;
  return (
    /\b(?:tc|comp|base|bonus|rsu|stock|salary|yoe|faang)\b/i.test(lower) ||
    /\b(?:year|years|yr|yrs|month|months|mo|week|weeks|day|days)\b/i.test(lower) ||
    /\b(?:k|m)\b/.test(lower)
  );
}

function looksLikeCodeOrRscMeta(text: string): boolean {
  if (/:(?:\d+:)?props:/i.test(text)) return true;
  const codeHits = (
    text.match(
      /(?:window\.\w|document\.\w|function\s*\(|=>\s*\{|\.push\(|\.call\(|\.apply\(|\.prototype\b|\.createElement\(|\.getElementById\(|\.querySelector\()/g,
    ) || []
  ).length;
  if (codeHits >= 2) return true;
  const semiCount = (text.match(/;/g) || []).length;
  if (semiCount >= 3 && semiCount / text.length > 0.015) return true;
  return false;
}

function looksBlindUiNoiseParagraph(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  let score = 0;

  if (/\bpoll\b/.test(lower)) score += 1;
  if (/\bparticipants?\b/.test(lower)) score += 1;
  if (/select only one answer/.test(lower)) score += 2;
  if (/^add a comment$/.test(lower)) score += 2;
  if (/^post$/.test(lower)) score += 2;
  if (/_next\/static\/chunks\//.test(lower)) score += 3;
  if (/cloudfront\.net\/link\//.test(lower)) score += 2;
  if (/next-error-h1|next-error/.test(lower)) score += 2;
  if (/page could not be found/.test(lower)) score += 3;
  if (/childrenpostchildrenslug|childrenslug/.test(lower)) score += 3;
  if (/^\{.*(?:color|background|margin|rgba|@media).*}$/.test(lower)) score += 3;
  if (/(?:^|\s)(?:max-w-\[[^\]]+\]|max-h-\[[^\]]+\]|min-w-\[[^\]]+\]|min-h-\[[^\]]+\]|w-full(?:children)?|h-full|aspect-video|object-cover|items-center|justify-center|gap-\d+|rounded-[\w-]+|placeholder|classname|viewbox|100vw)(?:\s|$)/.test(lower)) score += 2;
  if (/class(?:name)?|modetfillsizes|max-width|min-width/.test(lower)) score += 2;

  // Common poll option rows such as "4k", "5k", "$6k".
  if (/^\$?\d+(?:\.\d+)?k$/.test(lower)) score += 1;

  return score >= 2;
}

function looksBlindCommentParagraph(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  let score = 0;

  if (/(^|\n)\s*sort by\s*:?\s*(?:top|new|best|old)\b/i.test(lower)) score += 3;
  if (/(^|\n)\s*add a comment\b/i.test(lower)) score += 3;
  if (/(^|\n)\s*hide company name\b/i.test(lower)) score += 2;
  if (/(^|\n)\s*0 credits left\b/i.test(lower)) score += 2;
  if (/(^|\n)\s*reply\b/i.test(lower)) score += 2;
  if (/(^|\n)\s*post\b/i.test(lower)) score += 2;

  // Typical comment card meta: "Company • user • 3d"
  if (/\b[\w& .-]+\s*•\s*[\w_.-]{2,}\s*•\s*\d+\s*[smhdw]\b/i.test(t)) score += 3;
  // Like/reply action row patterns.
  if (/(^|\n)\s*\d+\s*(?:pts?|likes?|upvotes?)\b/i.test(lower)) score += 2;

  return score >= 3;
}

function hasBlindCommentSectionMarkers(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /(^|\n)\s*sort by\s*:?\s*(?:top|new|best|old)\b/i.test(lower) ||
    /(^|\n)\s*add a comment\b/i.test(lower) ||
    /(^|\n)\s*hide company name\b/i.test(lower) ||
    /(^|\n)\s*0 credits left\b/i.test(lower) ||
    /(^|\n)\s*reply\b/i.test(lower)
  );
}

function isSafeBlindEmbeddedRescue(text: string): boolean {
  const input = text.trim();
  if (!input) return false;
  if (blindParagraphCount(input) < 2) return false;
  if (hasBlindCommentSectionMarkers(input)) return false;
  const paragraphs = input
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.some((p) => looksBlindCommentParagraph(p))) return false;
  return true;
}

function stripBlindCommentSection(text: string): string {
  const input = text.trim();
  if (!input) return input;

  const markerPatterns: RegExp[] = [
    /(^|\n)\s*sort by\s*:?\s*(?:top|new|best|old)\b/i,
    /(^|\n)\s*add a comment\b/i,
    /(^|\n)\s*hide company name\b/i,
    /(^|\n)\s*0 credits left\b/i,
    /(^|\n)\s*select only one answer\b/i,
    /(^|\n)\s*\d[\d,]*\s+\d[\d,]*\s+\d[\d,]*(?:\.\d+)?[kmb]?\b/i,
    /(^|\n)\s*post\b/i,
  ];

  let cutAt = input.length;
  for (const pattern of markerPatterns) {
    const idx = input.search(pattern);
    if (idx >= 0 && idx < cutAt) cutAt = idx;
  }

  // Fallback: if repeated "Reply" tokens appear deep in the content,
  // they usually indicate that comments were embedded into the extraction.
  if (cutAt === input.length) {
    const lower = input.toLowerCase();
    const replyMatches = Array.from(lower.matchAll(/\breply\b/g));
    if (replyMatches.length >= 3) {
      const firstReply = replyMatches[0]?.index ?? -1;
      if (firstReply > Math.floor(input.length * 0.35)) {
        cutAt = firstReply;
      }
    }
  }

  if (cutAt < input.length) {
    const trimmed = input.slice(0, cutAt).trim();
    if (trimmed.length >= 20) return trimmed;
  }
  return input;
}

function mergeBlindCandidates(candidatesInPriorityOrder: string[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidatesInPriorityOrder) {
    let reachedCommentSection = false;
    const parts = candidate
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(
        (p) =>
          (p.length >= 20 || isMeaningfulBlindShortParagraph(p)) &&
          !looksBlindUiNoiseParagraph(p)
      );
    for (const p of parts) {
      if (looksBlindCommentParagraph(p)) {
        reachedCommentSection = true;
        break;
      }
      const key = normalizeBlindParagraphKey(p);
      if (!key || seen.has(key)) continue;
      const dupIdx = out.findIndex((existing) => isNearDuplicateBlindParagraph(existing, p));
      if (dupIdx >= 0) {
        const existing = out[dupIdx] ?? "";
        // If a lower-priority candidate provides a meaningfully fuller paragraph,
        // prefer it over the shorter/partial version.
        if (p.length > existing.length * 1.12) {
          out[dupIdx] = p;
          seen.add(key);
        }
        continue;
      }
      seen.add(key);
      out.push(p);
    }
    if (reachedCommentSection) break;
  }
  // Guard against trailing duplicate introduced by lower-priority candidates.
  if (out.length >= 2) {
    const last = out[out.length - 1];
    const hasEarlierDuplicate = out
      .slice(0, -1)
      .some((p) => isNearDuplicateBlindParagraph(p, last));
    if (hasEarlierDuplicate) out.pop();
  }
  return out.join("\n\n").trim();
}

function blindBodyPreview(html: string): string {
  const noScriptStyle = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");
  const articleMatch = noScriptStyle.match(/<article[\s>][\s\S]*?<\/article>/i);
  const mainMatch = noScriptStyle.match(/<main[\s>][\s\S]*?<\/main>/i);
  const chunk = articleMatch?.[0] ?? mainMatch?.[0] ?? noScriptStyle;
  return blindTextWithSocialMarkers(chunk);
}

function blindFallbackPreviewFromCandidateTitle(title: string): string {
  const cleaned = stripHtml(title)
    .replace(/^[A-Za-z&/\-\s]+?\s+\d+\s*[smhdw]\s+\d+\s+/i, "")
    .replace(/^[A-Za-z&/\-\s]+?\s+\d+\s*[smhdw]\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

function cutBlindHtmlBeforeComments(html: string): string {
  const markerPatterns: RegExp[] = [
    /sort by\s*:?\s*(?:top|new|best|old)\b/i,
    /add a comment\b/i,
    /hide company name\b/i,
    /0 credits left\b/i,
    /select only one answer\b/i,
  ];

  // Only match markers on script/style-stripped HTML.
  // Raw HTML can contain comment-ui strings inside embedded payloads very early,
  // which causes false-positive truncation of the post body.
  const noScriptStyle = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  let strippedCut = noScriptStyle.length;
  for (const marker of markerPatterns) {
    const m = marker.exec(noScriptStyle);
    if (m?.index != null && m.index >= 0 && m.index < strippedCut) strippedCut = m.index;
  }

  let cutAt = html.length;
  // Cut when a marker is found and there is at least some pre-marker HTML.
  // Previously 700; lowered to 100 so short-body posts still get comments truncated.
  if (strippedCut < noScriptStyle.length && strippedCut > 100) {
    const anchorStart = Math.max(0, strippedCut - 220);
    const anchorText = noScriptStyle
      .slice(anchorStart, strippedCut)
      .replace(/\s+/g, " ")
      .trim()
      .slice(-140);
    if (anchorText) {
      // Prefer the last match to avoid cutting at an earlier repeated snippet.
      const mapped = html.toLowerCase().lastIndexOf(anchorText.toLowerCase());
      if (mapped >= 0) cutAt = Math.min(cutAt, mapped + anchorText.length);
    }
  }

  if (cutAt >= html.length) return html;
  const trimmed = html.slice(0, cutAt);
  // Safety: do not accept a cutoff that would leave almost no readable content.
  const readable = stripHtmlPreserveParagraphs(trimmed).trim();
  if (readable.length < BLIND_MIN_PREVIEW_CHARS) return html;
  return trimmed;
}

async function fetchBlindPostPreview(link: string): Promise<{ preview: string; title?: string; channel?: string; publishedAt?: string } | null> {
  const pathLog = blindDebugPath(link);
  try {
    const res = await fetch(link, { headers: BLIND_HEADERS, redirect: "follow" });
    if (!res.ok) {
      blindDebug(`postPreview skip http_not_ok path=${pathLog} status=${res.status}`);
      return null;
    }
    const htmlRaw = await res.text();
    if (seemsBlindLoginOrBlocked(htmlRaw, res.url)) {
      blindDebug(`postPreview skip login_or_blocked path=${pathLog} finalUrl=${res.url.slice(0, 120)}`);
      return null;
    }
    const html = cutBlindHtmlBeforeComments(htmlRaw);
    const title = blindMetaTitle(html);
    const channel = blindMetaChannel(html);
    const publishedAt = blindPublishedAtFromHtml(html);
    const { bodyCandidate, embeddedCandidate, metaCandidate } = buildBlindPreviewCandidates(html);
    const primaryCandidates = [bodyCandidate, embeddedCandidate].filter(Boolean);
    const primaryText = mergeBlindCandidates(primaryCandidates);
    const primaryParagraphs = primaryText
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean).length;
    const primaryRich = primaryText.length >= 120 || primaryParagraphs >= 2;
    const candidates = primaryRich
      ? primaryCandidates
      : [...primaryCandidates, metaCandidate].filter(Boolean);
    let text = mergeBlindCandidates(candidates);
    if (!text) text = (primaryText || bodyCandidate || embeddedCandidate || metaCandidate).trim();
    text = stripBlindCommentSection(text);

    // Short-post safety: if meta description is short and the extracted text is
    // much longer without containing the meta text, the extraction likely picked
    // up comments instead of the actual post body.  Fall back to meta.
    if (
      metaCandidate &&
      metaCandidate.length < BLIND_MIN_PREVIEW_CHARS * 4 &&
      text.length > metaCandidate.length * 3 &&
      !text.toLowerCase().includes(metaCandidate.toLowerCase().slice(0, Math.min(30, metaCandidate.length)))
    ) {
      blindDebug(
        `postPreview meta_rescue path=${pathLog} metaLen=${metaCandidate.length} textLen=${text.length}`
      );
      text = metaCandidate;
    }

    if (looksBlindLinkDominatedPreview(text)) {
      const rescue = buildBlindPreviewCandidatesNoEmbedded(htmlRaw);
      const rescuePrimaryCandidates = [rescue.bodyCandidate].filter(Boolean);
      const rescuePrimaryText = mergeBlindCandidates(rescuePrimaryCandidates);
      const rescuePrimaryParagraphs = rescuePrimaryText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean).length;
      const rescuePrimaryRich = rescuePrimaryText.length >= 120 || rescuePrimaryParagraphs >= 2;
      const rescueCandidates = rescuePrimaryRich
        ? rescuePrimaryCandidates
        : [...rescuePrimaryCandidates, rescue.metaCandidate].filter(Boolean);
      let rescueText = mergeBlindCandidates(rescueCandidates);
      if (!rescueText) {
        rescueText = (
          rescuePrimaryText ||
          rescue.bodyCandidate ||
          rescue.embeddedCandidate ||
          rescue.metaCandidate
        ).trim();
      }
      rescueText = stripBlindCommentSection(rescueText);
      if (shouldUseBlindRescuePreview(text, rescueText)) {
        text = rescueText;
      }

      // If link-only still remains, perform a second-stage rescue that allows raw embedded
      // candidates, but only accept if strict anti-comment checks pass.
      if (looksBlindLinkDominatedPreview(text)) {
        const embeddedRescue = buildBlindPreviewCandidates(htmlRaw);
        const embeddedRescuePrimaryCandidates = [embeddedRescue.bodyCandidate, embeddedRescue.embeddedCandidate].filter(Boolean);
        const embeddedRescuePrimaryText = mergeBlindCandidates(embeddedRescuePrimaryCandidates);
        const embeddedRescuePrimaryParagraphs = embeddedRescuePrimaryText
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean).length;
        const embeddedRescuePrimaryRich =
          embeddedRescuePrimaryText.length >= 120 || embeddedRescuePrimaryParagraphs >= 2;
        const embeddedRescueCandidates = embeddedRescuePrimaryRich
          ? embeddedRescuePrimaryCandidates
          : [...embeddedRescuePrimaryCandidates, embeddedRescue.metaCandidate].filter(Boolean);
        let embeddedRescueText = mergeBlindCandidates(embeddedRescueCandidates);
        if (!embeddedRescueText) {
          embeddedRescueText = (
            embeddedRescuePrimaryText ||
            embeddedRescue.bodyCandidate ||
            embeddedRescue.embeddedCandidate ||
            embeddedRescue.metaCandidate
          ).trim();
        }
        embeddedRescueText = stripBlindCommentSection(embeddedRescueText);
        if (
          isSafeBlindEmbeddedRescue(embeddedRescueText) &&
          shouldUseBlindRescuePreview(text, embeddedRescueText)
        ) {
          text = embeddedRescueText;
        }
      }
    }

    // When the text comes from meta rescue it can be legitimately short;
    // use the lower threshold so valid short posts are not over-filtered.
    const minChars =
      metaCandidate && text === metaCandidate
        ? BLIND_MIN_SHORT_BODY_CHARS
        : BLIND_MIN_PREVIEW_CHARS;
    if (text.length < minChars) {
      blindDebug(
        `postPreview skip preview_too_short path=${pathLog} textLen=${text.length} min=${minChars}`
      );
      return null;
    }
    blindDebug(`postPreview ok path=${pathLog} previewLen=${Math.min(text.length, BLIND_PREVIEW_MAX_CHARS)}`);
    return { preview: text.slice(0, BLIND_PREVIEW_MAX_CHARS), title, channel, publishedAt };
  } catch (err) {
    blindDebug(
      `postPreview skip exception path=${pathLog} err=${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

async function fetchBlind(sourceUrl: string): Promise<FetchResponse> {
  blindDebug(`fetchBlind start sourceUrl=${sourceUrl}`);
  const res = await fetch(sourceUrl, { headers: BLIND_HEADERS, redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  if (seemsBlindLoginOrBlocked(html, res.url)) {
    blindDebug(`fetchBlind abort homepage login_or_blocked finalUrl=${res.url.slice(0, 120)}`);
    throw new Error("Blind page requires login or is not publicly readable");
  }

  const candidates = extractBlindCandidates(html, sourceUrl);
  const scan = candidates.slice(0, BLIND_DEEP_FETCH_MAX);
  blindDebug(
    `fetchBlind deepFetch queue=${scan.length} (candidates=${candidates.length} deepMax=${BLIND_DEEP_FETCH_MAX} concurrency=${BLIND_DEEP_FETCH_CONCURRENCY})`
  );
  const collected: Array<{ idx: number; item: FeedItem }> = [];
  let nextIdx = 0;
  const workerCount = Math.min(BLIND_DEEP_FETCH_CONCURRENCY, scan.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= scan.length) break;
      const c = scan[idx];
      if (!c) continue;
      const extracted = await fetchBlindPostPreview(c.link);
      const fallbackPreview = blindFallbackPreviewFromCandidateTitle(c.title);
      const preview = extracted?.preview ?? fallbackPreview;
      if (!preview || preview.length < BLIND_MIN_PREVIEW_CHARS) {
        blindDebug(
          `fetchBlind idx=${idx} skip_list_filter path=${blindDebugPath(c.link)} hadExtracted=${Boolean(extracted?.preview)} previewLen=${preview?.length ?? 0} min=${BLIND_MIN_PREVIEW_CHARS} listTitleLen=${c.title.length}`
        );
        continue;
      }
      blindDebug(
        `fetchBlind idx=${idx} included path=${blindDebugPath(c.link)} previewLen=${preview.length} usedParsedBody=${Boolean(extracted?.preview)}`
      );
      collected.push({
        idx,
        item: {
          id: stableId(sourceUrl, c.link),
          title: extracted?.title ?? c.title,
          link: c.link,
          publishedAt:
            extracted?.publishedAt ??
            blindPublishedAtFromCandidateTitle(c.title) ??
            new Date().toISOString(),
          description: preview.slice(0, BLIND_PREVIEW_MAX_CHARS),
          sourceDetail: extracted?.channel ?? blindChannelFromCandidateTitle(c.title),
        },
      });
    }
  });
  await Promise.all(workers);
  const items = collected
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.item)
    .slice(0, BLIND_OUTPUT_MAX);
  blindDebug(
    `fetchBlind done included=${items.length} rawCollected=${collected.length} outputCap=${BLIND_OUTPUT_MAX}`
  );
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
  const content = (rssItemDescription(item) ?? "") as string;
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
    const rawDescription = rssItemDescription(item);
    const description = normalizeRedditRssDescription(rawDescription);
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
    } else if (isBlindUrl(sourceUrl)) {
      result = await fetchBlind(sourceUrl);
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

// Shared HTML fetch + plain-text extraction for summarize, blog deep dive, and /api/article-text.

import sanitizeHtml from "sanitize-html";

export const MAX_ARTICLE_PLAIN_CHARS = 30_000;
/** Cap for JSON payload of sanitized reader HTML. */
export const MAX_ARTICLE_HTML_CHARS = 400_000;
export const FETCH_ARTICLE_TIMEOUT_MS = 12_000;
const MIN_EXTRACT_CHARS = 80;

export type ArticleTextAndHtml = {
  text: string;
  /** Sanitized HTML for in-app reader (headings, lists). */
  html: string;
};

/**
 * Strip HTML to plain text for LLM prompts and reader display.
 * Preserves paragraph breaks (newlines); only horizontal whitespace is collapsed.
 */
export function stripHtmlForArticle(html: string): string {
  let s = html
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/h[1-6]>/gi, "\n")
    .replace(/<\/blockquote>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/section>/gi, "\n")
    .replace(/<[^>]*>/g, " ");

  s = s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  // Collapse spaces/tabs on each line only — do not join paragraphs (newlines stay).
  s = s.replace(/[^\S\n]+/g, " ");
  s = s
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

/** Remove accessibility link noise and site-specific footer blocks from extracted plain text. */
function postProcessArticlePlainText(articleUrl: string, plain: string): string {
  let t = plain.replace(/\s*\(opens in a new window\)\s*/gi, " ");
  t = t.replace(/[^\S\n]+/g, " ");
  t = t
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
  t = t.replace(/\n{3,}/g, "\n\n");

  try {
    const host = new URL(articleUrl).hostname.replace(/^www\./, "").toLowerCase();
    if (host === "openai.com") {
      const cut = t.search(/\n\s*Keep reading\b/i);
      if (cut >= 0) t = t.slice(0, cut).trim();
    }
  } catch {
    /* keep t */
  }

  return t.trim();
}

function articleFetchHeaders(articleUrl: string): Record<string, string> {
  let referer = "https://example.com/";
  try {
    referer = `${new URL(articleUrl).origin}/`;
  } catch {
    /* keep default */
  }
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: referer,
  };
}

/** Hosts allowed for blog-mode article fetch (deep dive + /api/article-text). */
export function isBlogArticleUrlAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.replace(/^www\./, "").toLowerCase();
    if (h === "netflixtechblog.com") return true;
    if (h === "openai.com") return true;
    if (h === "medium.com" || h.endsWith(".medium.com")) return true;
    return false;
  } catch {
    return false;
  }
}

function pickArticleBodyChunk(noScriptStyle: string): string {
  const articleMatch = noScriptStyle.match(/<article[\s>][\s\S]*?<\/article>/i);
  if (articleMatch) return articleMatch[0];
  const mainMatch = noScriptStyle.match(/<main[\s>][\s\S]*?<\/main>/i);
  if (mainMatch) return mainMatch[0];
  return noScriptStyle;
}

/** Server-side allowlist for article HTML shown in the reader. */
function sanitizeArticleReaderHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "address",
      "article",
      "aside",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "br",
      "hr",
      "pre",
      "blockquote",
      "ol",
      "ul",
      "li",
      "dl",
      "dt",
      "dd",
      "div",
      "span",
      "strong",
      "em",
      "b",
      "i",
      "u",
      "s",
      "sub",
      "sup",
      "small",
      "a",
      "img",
      "figure",
      "figcaption",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "caption",
      "colgroup",
      "col",
      "code",
      "kbd",
      "samp",
      "var",
    ],
    allowedAttributes: {
      a: ["href", "title", "name"],
      img: ["src", "alt", "title", "width", "height", "loading", "decoding"],
      th: ["colspan", "rowspan", "scope"],
      td: ["colspan", "rowspan"],
      col: ["span"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowVulnerableTags: false,
  });
}

function trimOpenAiArticleHtml(articleUrl: string, html: string): string {
  try {
    const host = new URL(articleUrl).hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "openai.com") return html;
  } catch {
    return html;
  }
  const idx = html.search(/<h[1-6][^>]*>\s*Keep reading\s*<\/h[1-6]>/i);
  if (idx >= 0) return html.slice(0, idx).trim();
  return html;
}

/**
 * Fetch once; return plain text (for AI) and sanitized HTML (for reader).
 */
export async function fetchArticleTextAndHtml(articleUrl: string): Promise<ArticleTextAndHtml> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_ARTICLE_TIMEOUT_MS);
  const res = await fetch(articleUrl, {
    signal: controller.signal,
    headers: articleFetchHeaders(articleUrl),
    redirect: "follow",
  });
  clearTimeout(timeoutId);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error("This article may require a subscription or login and couldn't be accessed.");
    }
    if (res.status === 404) throw new Error("Article not found.");
    throw new Error(`HTTP ${res.status}`);
  }
  const rawHtml = await res.text();

  const noScriptStyle = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  let workingChunk = pickArticleBodyChunk(noScriptStyle);
  let plain = stripHtmlForArticle(workingChunk);
  if (plain.length < MIN_EXTRACT_CHARS) {
    workingChunk = noScriptStyle;
    plain = stripHtmlForArticle(workingChunk);
  }
  plain = postProcessArticlePlainText(articleUrl, plain).slice(0, MAX_ARTICLE_PLAIN_CHARS);

  let html = sanitizeArticleReaderHtml(workingChunk);
  html = trimOpenAiArticleHtml(articleUrl, html);
  html = html.slice(0, MAX_ARTICLE_HTML_CHARS);

  if (plain.length < MIN_EXTRACT_CHARS) {
    throw new Error("Could not extract enough text from article");
  }

  return { text: plain, html };
}

/**
 * Fetch article HTML and extract main plain text (article/main regions preferred).
 * Prefer `fetchArticleTextAndHtml` when you also need reader HTML.
 */
export async function fetchArticlePlainText(articleUrl: string): Promise<string> {
  const { text } = await fetchArticleTextAndHtml(articleUrl);
  return text;
}

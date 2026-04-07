// Shared HTML fetch + plain-text extraction for summarize, blog deep dive, and /api/article-text.

export const MAX_ARTICLE_PLAIN_CHARS = 30_000;
export const FETCH_ARTICLE_TIMEOUT_MS = 12_000;
const MIN_EXTRACT_CHARS = 80;

/** Strip HTML to plain text for LLM prompts and extraction. */
export function stripHtmlForArticle(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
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

/**
 * Fetch article HTML and extract main plain text (article/main regions preferred).
 */
export async function fetchArticlePlainText(articleUrl: string): Promise<string> {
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
  const html = await res.text();

  const noScriptStyle = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  let chunk = noScriptStyle;
  const articleMatch = noScriptStyle.match(/<article[\s>][\s\S]*?<\/article>/i);
  if (articleMatch) chunk = articleMatch[0];
  else {
    const mainMatch = noScriptStyle.match(/<main[\s>][\s\S]*?<\/main>/i);
    if (mainMatch) chunk = mainMatch[0];
  }
  let text = stripHtmlForArticle(chunk).slice(0, MAX_ARTICLE_PLAIN_CHARS);

  if (text.length < MIN_EXTRACT_CHARS) {
    text = stripHtmlForArticle(noScriptStyle).slice(0, MAX_ARTICLE_PLAIN_CHARS);
  }
  if (text.length < MIN_EXTRACT_CHARS) {
    throw new Error("Could not extract enough text from article");
  }
  return text;
}

// FILE: frontend/src/paperUtils.ts
// Helpers for arXiv / Daily HF paper deep-dive features.

import { isBlogFeedSource } from "./feedBlog";
import { HF_DAILY_PAPER_SOURCE_ID, NEWSLETTER_PAPER_SOURCE_ID } from "./storage";

/** RSS bodies shorter than this (plain text, tags stripped) trigger a full-article fetch in the reader. */
export const THIN_BLOG_FEED_PLAIN_MAX = 900;

function plainLengthFromFeedHtml(html: string): number {
  const t = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&\w+;|&#\d+;|&#x[\da-f]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t.length;
}

/** True when the feed only has a short blurb (e.g. OpenAI news RSS) so we should load the page for full text. */
export function isThinBlogFeedDescription(feedHtmlOrPlain: string): boolean {
  if (!feedHtmlOrPlain.trim()) return true;
  return plainLengthFromFeedHtml(feedHtmlOrPlain) < THIN_BLOG_FEED_PLAIN_MAX;
}

export function isPaperDeepDiveEligible(item: { sourceId: string; link: string }): boolean {
  if (item.sourceId === HF_DAILY_PAPER_SOURCE_ID) return true;
  if (item.sourceId === NEWSLETTER_PAPER_SOURCE_ID) return true;
  try {
    const u = new URL(item.link);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "arxiv.org") return false;
    return u.pathname.toLowerCase().includes("/abs/");
  } catch {
    return false;
  }
}

/**
 * Engineering-blog deep dive (any `BLOG_SOURCE_IDS` source; plus netflix/medium/openai hosts for link-based checks).
 * Paper mode takes precedence when both could apply.
 */
export function isBlogDeepDiveEligible(item: { sourceId: string; link: string }): boolean {
  if (isPaperDeepDiveEligible(item)) return false;
  if (isBlogFeedSource(item.sourceId)) return true;
  try {
    const u = new URL(item.link);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "netflixtechblog.com") return true;
    if (host === "openai.com") return true;
    if (host === "medium.com" || host.endsWith(".medium.com")) return true;
  } catch {
    return false;
  }
  return false;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Prefer text after first <hr> (HF daily paper layout); else use full body. */
export function extractAbstractPlainFromDescription(html: string): string {
  if (!html.trim()) return "";
  const parts = html.split(/<hr\s*\/?>/i);
  const body = parts.length > 1 ? parts.slice(1).join(" ") : html;
  return stripTags(body).replace(/\s+/g, " ").trim();
}

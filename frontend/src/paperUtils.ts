// FILE: frontend/src/paperUtils.ts
// Helpers for arXiv / Daily HF paper deep-dive features.

import { HF_DAILY_PAPER_SOURCE_ID } from "./storage";

export function isPaperDeepDiveEligible(item: { sourceId: string; link: string }): boolean {
  if (item.sourceId === HF_DAILY_PAPER_SOURCE_ID) return true;
  try {
    const u = new URL(item.link);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "arxiv.org") return false;
    return u.pathname.toLowerCase().includes("/abs/");
  } catch {
    return false;
  }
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

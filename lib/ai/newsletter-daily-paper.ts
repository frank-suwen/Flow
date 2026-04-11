// FILE: api/ai/newsletter-daily-paper.ts
// POST /api/ai/newsletter-daily-paper
// Body: { slotKey?, weekKey, readPaperSlugs?: string[], excludePaperSlugs?: string[] }
// Returns: { title, slug, paperUrl, summaryPlain, issueUrl, generatedAt }

import Parser from "rss-parser";

const RSS_FETCH_TIMEOUT_MS = 20_000;
const NEWSLETTER_FEED_URL = "https://nlp.elvissaravia.com/feed";

const TITLE_FILTER_RE = /top ai papers of the week/i;

export const NEWSLETTER_PAPER_EXHAUSTED_MESSAGE =
  "All papers in this week's AI Newsletter issue have been read or used in the other half of the day. Try again after a new issue appears, or clear older read stats in Settings.";

type ParsedPaper = {
  title: string;
  slug: string;
  summaryPlain: string;
  paperUrl: string;
};

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** Strip HTML to flat single-line text (for titles, slug generation, etc.). */
function stripHtml(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip HTML while preserving paragraph structure as newline-separated plain text. */
function stripHtmlPreserveParagraphs(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/li>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\u2022 ")
      .replace(/<\/(?:div|h[1-6]|blockquote)>/gi, "\n\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractPaperLink(sectionHtml: string): string {
  const m = sectionHtml.match(/<a[^>]+href=["']([^"']+)["'][^>]*>\s*\**Paper\**/i);
  return m?.[1]?.trim() ?? "";
}

/**
 * Split the HTML body of a "Top AI Papers of the Week" issue into individual
 * paper sections. The newsletter uses `<h2>` headings like "1. Title" or
 * "**1. Title**" for each paper, separated by `<hr>` rules.
 */
function parsePapersFromHtml(html: string): ParsedPaper[] {
  const sections = html.split(/<hr\s*\/?>/i);
  const papers: ParsedPaper[] = [];

  for (const section of sections) {
    const headingMatch = section.match(
      /<h2[^>]*>\s*(?:<\w+[^>]*>\s*)*(\d{1,2})\.\s*([\s\S]*?)(?:\s*<\/\w+>\s*)*<\/h2>/i,
    );
    if (!headingMatch) continue;

    const rawTitle = stripHtml(headingMatch[2] ?? "").trim();
    if (!rawTitle) continue;

    const slug = slugify(rawTitle);
    if (!slug) continue;

    const paperUrl = extractPaperLink(section);
    const summaryPlain = stripHtmlPreserveParagraphs(section)
      .replace(/^\d{1,2}\.\s*/, "")
      .replace(new RegExp(`^${rawTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i"), "")
      .replace(/\s*Paper\s*\|\s*Tweet\s*$/i, "")
      .replace(/\s*Paper\s*$/i, "")
      .trim();

    papers.push({ title: rawTitle, slug, summaryPlain, paperUrl });
  }

  return papers;
}

function normalizeSlugList(raw: unknown): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(raw)) return set;
  for (const x of raw) {
    if (typeof x !== "string") continue;
    const t = x.trim();
    if (t) set.add(t);
  }
  return set;
}

async function fetchNewsletterRss(): Promise<{ issueUrl: string; issueHtml: string } | null> {
  const parser = new Parser();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), RSS_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(NEWSLETTER_FEED_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FlowRSSReader/1.0; +https://github.com/flow-rss)",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
      },
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    const xml = await res.text();
    const feed = await parser.parseString(xml);

    for (const item of feed.items ?? []) {
      const title = item.title ?? "";
      if (!TITLE_FILTER_RE.test(title)) continue;
      const html =
        (item as Record<string, unknown>)["content:encoded"] as string | undefined ??
        item.content ??
        "";
      const issueUrl = item.link ?? "";
      if (!html.trim()) continue;
      return { issueUrl, issueHtml: html };
    }
    return null;
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    let body: {
      slotKey?: string;
      weekKey?: string;
      readPaperSlugs?: unknown;
      excludePaperSlugs?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const readSet = normalizeSlugList(body.readPaperSlugs);
    const excludeSet = normalizeSlugList(body.excludePaperSlugs);

    const issue = await fetchNewsletterRss();
    if (!issue) {
      return new Response(
        JSON.stringify({
          error: "Could not load AI Newsletter feed",
          details: "The newsletter feed may be unavailable or the layout may have changed.",
        }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }

    const papers = parsePapersFromHtml(issue.issueHtml);
    if (papers.length === 0) {
      return new Response(
        JSON.stringify({
          error: "No papers found in the latest newsletter issue",
          details: "The newsletter HTML structure may have changed.",
        }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }

    let chosen: ParsedPaper | null = null;
    for (const p of papers) {
      if (readSet.has(p.slug)) continue;
      if (excludeSet.has(p.slug)) continue;
      chosen = p;
      break;
    }

    if (!chosen) {
      return new Response(
        JSON.stringify({
          error: "No eligible paper",
          details: NEWSLETTER_PAPER_EXHAUSTED_MESSAGE,
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(
      JSON.stringify({
        title: chosen.title,
        slug: chosen.slug,
        paperUrl: chosen.paperUrl,
        summaryPlain: chosen.summaryPlain,
        issueUrl: issue.issueUrl,
        generatedAt: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Newsletter daily paper failed", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } },
    );
  }
}

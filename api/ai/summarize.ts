// FILE: api/ai/summarize.ts
// POST /api/ai/summarize
// Body: { title?: string, content?: string, url?: string, scope?: "comment" }
// scope "comment": summarize comment text only; url is ignored (no article fetch).
// When content is empty or metadata-only (e.g. HN "Article URL: ...") and url is provided, fetches the article and summarizes it.
// Returns: { summary: string }

import { GEMINI_BASE, GEMINI_MODELS } from "./models";
const FETCH_TIMEOUT_MS = 12_000;
const MAX_ARTICLE_CHARS = 30_000;
declare const process: { env: Record<string, string | undefined> };

/** Strip HTML to plain text for the prompt. */
function stripHtml(html: string): string {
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

/** True if content looks like feed metadata (e.g. "Article URL: ... Comments URL: ... Points: 61") rather than article body. */
function looksLikeMetadata(content: string): boolean {
  const t = content.trim();
  if (t.length > 800) return false;
  return (
    /Article\s+URL\s*:/i.test(t) ||
    /Comments\s+URL\s*:/i.test(t) ||
    (/Points\s*:\s*\d+/i.test(t) && /Comments\s*:\s*\d+/i.test(t))
  );
}

const MIN_EXTRACT_CHARS = 80;

/** Fetch URL and extract main text from HTML (no external deps). */
async function fetchArticleText(articleUrl: string): Promise<string> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const res = await fetch(articleUrl, {
    signal: controller.signal,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; FlowRSSReader/1.0; +https://github.com/flow-rss)",
      Accept: "text/html",
    },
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

  // Prefer <article> or <main>
  let chunk = noScriptStyle;
  const articleMatch = noScriptStyle.match(/<article[\s>][\s\S]*?<\/article>/i);
  if (articleMatch) chunk = articleMatch[0];
  else {
    const mainMatch = noScriptStyle.match(/<main[\s>][\s\S]*?<\/main>/i);
    if (mainMatch) chunk = mainMatch[0];
  }
  let text = stripHtml(chunk).slice(0, MAX_ARTICLE_CHARS);

  // If semantic regions yielded too little (e.g. JS-rendered or no article/main), use full body
  if (text.length < MIN_EXTRACT_CHARS) {
    text = stripHtml(noScriptStyle).slice(0, MAX_ARTICLE_CHARS);
  }
  if (text.length < MIN_EXTRACT_CHARS) {
    throw new Error("Could not extract enough text from article");
  }
  return text;
}

function looksLikeQuotaError(status: number, details: string): boolean {
  if (status === 429) return true;
  const d = details.toLowerCase();
  return (
    d.includes("resource_exhausted") ||
    d.includes("quota") ||
    d.includes("rate limit") ||
    d.includes("free_tier_requests")
  );
}

function looksLikeModelUnavailableError(status: number, details: string): boolean {
  if (status === 404) return true;
  const d = details.toLowerCase();
  return (
    d.includes("not_found") ||
    d.includes("is not found") ||
    d.includes("not supported for generatecontent") ||
    d.includes("listmodels")
  );
}

function looksLikeTemporaryServiceError(status: number, details: string): boolean {
  if (status === 500 || status === 502 || status === 503 || status === 504) return true;
  const d = details.toLowerCase();
  return (
    d.includes("unavailable") ||
    d.includes("status\":\"unavailable\"") ||
    d.includes("high demand") ||
    d.includes("temporarily unavailable") ||
    d.includes("try again later") ||
    d.includes("backend error") ||
    d.includes("internal error")
  );
}

export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "GEMINI_API_KEY not configured" }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }

    let body: { title?: string; content?: string; url?: string; scope?: string };
    try {
      body = (await request.json()) as { title?: string; content?: string; url?: string; scope?: string };
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON body" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    let rawContent = typeof body.content === "string" ? body.content : "";
    const isCommentScope = body.scope === "comment";
    let articleUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (isCommentScope) articleUrl = "";
    try {
      if (articleUrl) {
        const u = new URL(articleUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") articleUrl = "";
      }
    } catch {
      articleUrl = "";
    }

    // When feed only has metadata (e.g. HN "Article URL: ..."), fetch the article and summarize it.
    if (!isCommentScope && articleUrl && (!rawContent.trim() || looksLikeMetadata(stripHtml(rawContent).trim()))) {
      try {
        rawContent = await fetchArticleText(articleUrl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not fetch article";
        return new Response(
          JSON.stringify({ error: msg, details: msg }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }
    }

    const content = stripHtml(rawContent).trim();

    if (!content && !title) {
      return new Response(
        JSON.stringify({ error: "Nothing to summarize (provide title, content, or url)" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (isCommentScope && !content) {
      return new Response(
        JSON.stringify({ error: "No comment text to summarize" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const prompt = isCommentScope
      ? [
          "Summarize the following single comment in 2–4 clear, concise sentences. Stay faithful to the comment only—do not invent facts or opinions not stated in the text. Do not add intros like \"Here is a summary\"—just the summary.",
          title ? `Post title (context only): ${title}` : "",
          `Comment:\n${content.slice(0, 15000)}`,
        ]
          .filter(Boolean)
          .join("\n\n")
      : [
          "Summarize the following in 2–4 clear, concise sentences. Do not add intros like \"Here is a summary\"—just the summary.",
          title ? `Title: ${title}` : "",
          content ? `Content:\n${content.slice(0, 30000)}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");

    const errors: string[] = [];
    for (const model of GEMINI_MODELS) {
      const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 1024, temperature: 0.3 },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        const details = errText.slice(0, 500);
        errors.push(`${model}: ${details}`);
        // Fallback on quota/rate-limit, model-availability, and temporary service failures.
        if (
          looksLikeQuotaError(res.status, details) ||
          looksLikeModelUnavailableError(res.status, details) ||
          looksLikeTemporaryServiceError(res.status, details)
        ) continue;
        return new Response(
          JSON.stringify({
            error: "Gemini API error",
            details,
          }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const text =
        data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";

      if (!text) {
        errors.push(`${model}: Empty response from Gemini`);
        continue;
      }

      return new Response(JSON.stringify({ summary: text, model }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
        },
      });
    }

    return new Response(
      JSON.stringify({
        error: "Gemini API error",
        details: errors.join(" | ").slice(0, 1000) || "All configured models failed",
      }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Summarize failed", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }
}

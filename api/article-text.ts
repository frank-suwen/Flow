// FILE: api/article-text.ts
// GET /api/article-text?url=<encoded>  or  POST /api/article-text { "url": "https://..." }
// Returns { text, html } — plain for AI grounding; sanitized HTML for in-app reader (allowlisted hosts only).

import {
  fetchArticleTextAndHtml,
  isBlogArticleUrlAllowed,
  MAX_ARTICLE_PLAIN_CHARS,
} from "../lib/articlePlainText";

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
    if (!isBlogArticleUrlAllowed(url)) {
      return new Response(JSON.stringify({ error: "URL host not allowed for article fetch" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    const { text, html } = await fetchArticleTextAndHtml(url);
    return new Response(
      JSON.stringify({
        text: text.slice(0, MAX_ARTICLE_PLAIN_CHARS),
        html,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, max-age=300",
        },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Article fetch failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    let body: { url?: string };
    try {
      body = (await request.json()) as { url?: string };
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) {
      return new Response(JSON.stringify({ error: "Missing url" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (!isBlogArticleUrlAllowed(url)) {
      return new Response(JSON.stringify({ error: "URL host not allowed for article fetch" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    const { text, html } = await fetchArticleTextAndHtml(url);
    return new Response(
      JSON.stringify({
        text: text.slice(0, MAX_ARTICLE_PLAIN_CHARS),
        html,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, max-age=300",
        },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Article fetch failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

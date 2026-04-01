// FILE: api/ai/summarize.ts
// POST /api/ai/summarize
// Body: { title?: string, content?: string, url?: string, scope?: "comment" | "evaluate", sourceType?: string }
// scope "comment": summarize comment text only; url is ignored (no article fetch).
// scope "evaluate": critical evaluation of content quality (strengths, weaknesses, red flags).
// When content is empty or metadata-only (e.g. HN "Article URL: ...") and url is provided, fetches the article and summarizes it.
// Returns: { summary: string } (or { evaluation: string } for scope "evaluate")

import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";
import { fetchArticlePlainText, stripHtmlForArticle } from "../../lib/articlePlainText";

declare const process: { env: Record<string, string | undefined> };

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

function buildEvaluatePrompt(title: string, content: string, sourceType: string): string {
  const truncated = content.slice(0, 30000);
  let contextHint = "";
  if (sourceType === "reddit") {
    contextHint = "This is a Reddit post/discussion. Consider: argument quality, whether claims are backed by evidence or anecdotal, consensus vs. outlier opinions, and potential biases.";
  } else if (sourceType === "hackernews") {
    contextHint = "This is a Hacker News post. Consider: technical accuracy, whether the content is substantive or surface-level, and the strength of any technical claims made.";
  } else if (sourceType === "paper") {
    contextHint = "This is a research paper abstract. Consider: methodology soundness, strength of claims relative to evidence, limitations acknowledged or missing, and reproducibility concerns.";
  } else if (sourceType === "blog") {
    contextHint = "This is a technical blog post. Consider: technical depth and accuracy, whether conclusions are well-supported, production readiness of any advice given, and what context or caveats might be missing.";
  }

  return [
    "You are a critical reader providing an objective evaluation of the following content. Be fair, concise, and constructive. Use this exact structure with markdown headers:",
    "## Key Strengths\n2-3 bullet points on what is solid, valuable, or well-argued.",
    "## Weaknesses & Red Flags\n2-3 bullet points on logical gaps, unsupported claims, missing context, or misleading framing. Say \"None identified\" if the content is sound.",
    "## Perspective & Bias\nOne sentence on whose viewpoint is represented and what is left out.",
    "## Bottom Line\nOne sentence verdict: is this worth reading carefully, skimming, or treating with skepticism?",
    "Do not add any introduction or preamble — start directly with ## Key Strengths.",
    contextHint,
    title ? `Title: ${title}` : "",
    truncated ? `Content:\n${truncated}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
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

    let body: { title?: string; content?: string; url?: string; scope?: string; sourceType?: string };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON body" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    let rawContent = typeof body.content === "string" ? body.content : "";
    const isCommentScope = body.scope === "comment";
    const isEvaluateScope = body.scope === "evaluate";
    const sourceType = typeof body.sourceType === "string" ? body.sourceType.trim() : "";
    let articleUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (isCommentScope || isEvaluateScope) articleUrl = "";
    try {
      if (articleUrl) {
        const u = new URL(articleUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") articleUrl = "";
      }
    } catch {
      articleUrl = "";
    }

    // When feed only has metadata (e.g. HN "Article URL: ..."), fetch the article and summarize it.
    if (!isCommentScope && articleUrl && (!rawContent.trim() || looksLikeMetadata(stripHtmlForArticle(rawContent).trim()))) {
      try {
        rawContent = await fetchArticlePlainText(articleUrl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not fetch article";
        return new Response(
          JSON.stringify({ error: msg, details: msg }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }
    }

    const content = stripHtmlForArticle(rawContent).trim();

    if (!content && !title) {
      const label = isEvaluateScope ? "evaluate" : "summarize";
      return new Response(
        JSON.stringify({ error: `Nothing to ${label} (provide title, content, or url)` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (isCommentScope && !content) {
      return new Response(
        JSON.stringify({ error: "No comment text to summarize" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    let prompt: string;
    if (isEvaluateScope) {
      prompt = buildEvaluatePrompt(title, content, sourceType);
    } else if (isCommentScope) {
      prompt = [
        "Summarize the following single comment in 2–4 clear, concise sentences. Stay faithful to the comment only—do not invent facts or opinions not stated in the text. Do not add intros like \"Here is a summary\"—just the summary.",
        title ? `Post title (context only): ${title}` : "",
        `Comment:\n${content.slice(0, 15000)}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    } else {
      prompt = [
        "Summarize the following in 2–4 clear, concise sentences. Do not add intros like \"Here is a summary\"—just the summary.",
        title ? `Title: ${title}` : "",
        content ? `Content:\n${content.slice(0, 30000)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
    }

    const errors: string[] = [];
    for (const model of GEMINI_MODELS) {
      const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: isEvaluateScope ? 2048 : 1024, temperature: 0.3 },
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

      const resultKey = isEvaluateScope ? "evaluation" : "summary";
      return new Response(JSON.stringify({ [resultKey]: text, model }), {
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
      JSON.stringify({ error: isEvaluateScope ? "Evaluation failed" : "Summarize failed", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }
}

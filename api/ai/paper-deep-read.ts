// FILE: api/ai/paper-deep-read.ts
// POST /api/ai/paper-deep-read
// Body: { title?, abstractPlain?: string, summary?, link?, contentMode?: "paper"|"blog", articleUrl?: string }
// Returns: { deepReadMarkdown, nextStepsMarkdown, model }

import { fetchArticlePlainText, isBlogArticleUrlAllowed } from "../../lib/articlePlainText";
import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";

declare const process: { env: Record<string, string | undefined> };
const MAX_ATTEMPTS_PER_MODEL = 2;
const MAX_OUTPUT_TOKENS_BY_ATTEMPT: [number, number] = [8192, 12_288];
const MAX_ABSTRACT_CHARS = 12_000;
const MAX_SUMMARY_CHARS = 8000;
const MIN_CLIENT_GROUNDING_CHARS = 100;
const MIN_REQUIRED_GROUNDING_CHARS = 120;
type GroundingSource = "paper_abstract" | "feed_excerpt" | "server_fetch";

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
    d.includes("high demand") ||
    d.includes("temporarily unavailable") ||
    d.includes("try again later") ||
    d.includes("backend error") ||
    d.includes("internal error")
  );
}

function extractJsonObject(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) return raw.slice(first, last + 1).trim();
  return raw.trim();
}

function parseDeepReadResponse(raw: string): { deepRead: string; nextSteps: string } | null {
  try {
    const parsed = JSON.parse(extractJsonObject(raw)) as { deepRead?: string; nextSteps?: string };
    const deepRead = typeof parsed.deepRead === "string" ? parsed.deepRead.trim() : "";
    const nextSteps = typeof parsed.nextSteps === "string" ? parsed.nextSteps.trim() : "";
    if (!deepRead || !nextSteps) return null;
    return { deepRead, nextSteps };
  } catch {
    return null;
  }
}

function buildPrompt(title: string, abstractPlain: string, summary: string): string {
  return [
    "You are helping a reader understand a research paper using ONLY the title and abstract provided below.",
    "Do not invent authors, citations, URLs, or results not implied by the text.",
    "If something is unclear from the abstract, say it is unclear rather than guessing.",
    "",
    "Output ONLY valid JSON (no markdown fences outside the JSON). Shape:",
    '{ "deepRead": "<string>", "nextSteps": "<string>" }',
    "",
    "Both values MUST be GitHub-flavored Markdown strings.",
    "",
    "deepRead must use EXACTLY these section headings in order (### level):",
    "### Problem and motivation",
    "### Method and approach (as far as the abstract allows)",
    "### Main results and claims",
    "### Limitations and caveats",
    "### Who should read this",
    "Optional short ### Notation (only if the abstract uses symbols worth defining).",
    "",
    "nextSteps must use EXACTLY:",
    "### Prerequisites to understand this work",
    "### Suggested order to read further",
    "### Keywords and search terms",
    "Do NOT name specific external papers unless they appear in the abstract or title. Prefer generic guidance (e.g. 'textbooks on probability' rather than invented titles).",
    "",
    title ? `Title: ${title}` : "",
    `Abstract:\n${abstractPlain}`,
    summary ? `\nOptional prior summary (may help consistency):\n${summary}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildBlogPrompt(title: string, articlePlain: string, summary: string): string {
  return [
    "You are helping a reader understand a technical engineering blog post using ONLY the article excerpt below (and optional summary).",
    "Do not invent quotes, benchmarks, or names not supported by the excerpt.",
    "If something is not in the excerpt, say it is unclear from the available text.",
    "",
    "Output ONLY valid JSON (no markdown fences outside the JSON). Shape:",
    '{ "deepRead": "<string>", "nextSteps": "<string>" }',
    "",
    "Both values MUST be GitHub-flavored Markdown strings.",
    "",
    "deepRead must use EXACTLY these section headings in order (### level):",
    "### Context and problem",
    "### Technical approach",
    "### Key outcomes and takeaways",
    "### Tradeoffs and limitations",
    "### Who should read this",
    "Optional short ### Notation (only if the excerpt uses symbols or acronyms worth defining).",
    "",
    "nextSteps must use EXACTLY:",
    "### Prerequisites to understand this post",
    "### Suggested order to learn more",
    "### Keywords and search terms",
    "Do NOT name specific external articles or papers unless they appear in the excerpt or title. Prefer generic guidance (e.g. 'official docs for framework X') not invented URLs or titles.",
    "",
    title ? `Title: ${title}` : "",
    `Article excerpt:\n${articlePlain}`,
    summary ? `\nOptional prior summary (may help consistency):\n${summary}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "GEMINI_API_KEY not configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }

    let body: {
      title?: string;
      abstractPlain?: string;
      summary?: string;
      link?: string;
      contentMode?: string;
      articleUrl?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const abstractPlain =
      typeof body.abstractPlain === "string" ? body.abstractPlain.trim().slice(0, MAX_ABSTRACT_CHARS) : "";
    const summary =
      typeof body.summary === "string" ? body.summary.trim().slice(0, MAX_SUMMARY_CHARS) : "";
    const contentMode = body.contentMode === "blog" ? "blog" : "paper";
    let articleUrl = typeof body.articleUrl === "string" ? body.articleUrl.trim() : "";
    try {
      if (articleUrl) {
        const u = new URL(articleUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") articleUrl = "";
      }
    } catch {
      articleUrl = "";
    }

    let groundingPlain = "";
    let groundingSource: GroundingSource = "paper_abstract";
    if (contentMode === "blog") {
      if (!articleUrl) {
        return new Response(JSON.stringify({ error: "blog mode requires articleUrl" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (!isBlogArticleUrlAllowed(articleUrl)) {
        return new Response(JSON.stringify({ error: "articleUrl host not allowed" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (abstractPlain.length >= MIN_CLIENT_GROUNDING_CHARS) {
        groundingPlain = abstractPlain;
        groundingSource = "feed_excerpt";
      } else {
        try {
          groundingPlain = (await fetchArticlePlainText(articleUrl)).slice(0, MAX_ABSTRACT_CHARS);
          groundingSource = "server_fetch";
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Could not fetch article";
          return new Response(JSON.stringify({ error: msg, details: msg }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }
      }
    } else {
      groundingPlain = abstractPlain;
      if (!groundingPlain) {
        return new Response(JSON.stringify({ error: "Missing abstractPlain" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      groundingSource = "paper_abstract";
    }

    if (groundingPlain.trim().length < MIN_REQUIRED_GROUNDING_CHARS) {
      const details =
        contentMode === "blog"
          ? "Not enough article text to generate a reliable deep read. Open the post or try a different item."
          : "Abstract is too short to generate a reliable deep read.";
      return new Response(JSON.stringify({ error: "Insufficient grounding text", details }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      });
    }

    const prompt =
      contentMode === "blog"
        ? buildBlogPrompt(title, groundingPlain, summary)
        : buildPrompt(title, groundingPlain, summary);
    const errors: string[] = [];

    outer: for (const model of GEMINI_MODELS) {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
        const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: MAX_OUTPUT_TOKENS_BY_ATTEMPT[attempt - 1],
              temperature: attempt === 1 ? 0.25 : 0.15,
            },
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          const details = errText.slice(0, 500);
          errors.push(`${model} (attempt ${attempt}): ${details}`);
          if (looksLikeQuotaError(res.status, details)) break outer;
          if (looksLikeModelUnavailableError(res.status, details)) break;
          if (looksLikeTemporaryServiceError(res.status, details)) break;
          continue;
        }

        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
        if (!raw) {
          errors.push(`${model} (attempt ${attempt}): Empty response`);
          continue;
        }

        const parsed = parseDeepReadResponse(raw);
        if (parsed) {
          const evidenceNote =
            contentMode === "blog"
              ? groundingSource === "server_fetch"
                ? "Evidence basis: generated from server-fetched article excerpt."
                : "Evidence basis: generated from feed excerpt text."
              : "Evidence basis: generated from the paper abstract.";
          return new Response(
            JSON.stringify({
              deepReadMarkdown: parsed.deepRead,
              nextStepsMarkdown: parsed.nextSteps,
              model,
              groundingSource,
              groundingChars: groundingPlain.length,
              evidenceNote,
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "private, no-store",
              },
            }
          );
        }
        errors.push(`${model} (attempt ${attempt}): Invalid JSON shape`);
      }
    }

    return new Response(
      JSON.stringify({
        error: "Paper deep read failed",
        details: errors.join(" | ").slice(0, 1000) || "Could not parse structured response",
      }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Paper deep read failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

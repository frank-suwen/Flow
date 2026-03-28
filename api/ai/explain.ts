// FILE: api/ai/explain.ts
// POST /api/ai/explain
// Body: { title?: string, summary: string }
// Returns: { explanation: string, model: string }

import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";
declare const process: { env: Record<string, string | undefined> };
const MAX_ATTEMPTS_PER_MODEL = 2;
/** Higher caps reduce cut-off mid-sentence; attempt 2 bumps further if needed. */
const MAX_OUTPUT_TOKENS_BY_ATTEMPT: [number, number] = [4096, 8192];

/** Shown when finishReason is MAX_TOKENS or output still looks incomplete after all retries. */
export const EXPLAIN_OUTPUT_LIMIT_USER_MESSAGE =
  "The explanation reached the model's output limit before finishing. Tap Explain simply to try again, or use a shorter summary first.";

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

function looksTruncated(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (!/[.!?]"?$/.test(t)) return true;
  const opens = (t.match(/\(/g) ?? []).length;
  const closes = (t.match(/\)/g) ?? []).length;
  return opens !== closes;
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

    let body: { title?: string; summary?: string };
    try {
      body = (await request.json()) as { title?: string; summary?: string };
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const summary = typeof body.summary === "string" ? body.summary.trim() : "";
    if (!summary) {
      return new Response(JSON.stringify({ error: "Missing summary" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const prompt = [
      "Explain the following topic in simple language for a complete beginner.",
      "Write in a calm, friendly tone.",
      "Do NOT use bullet points or numbered lists.",
      "Use 1-2 short paragraphs, with connected sentences.",
      "Avoid jargon where possible; if a technical word appears, define it immediately in plain words.",
      "Include one simple analogy to make the concept intuitive.",
      "Keep it accurate and avoid making up details not supported by the input.",
      "Length target: about 120-220 words.",
      "End with one sentence starting with: 'The main thing to remember is ...'",
      "",
      title ? `Title: ${title}` : "",
      `Summary:\n${summary.slice(0, 3000)}`,
    ]
      .filter(Boolean)
      .join("\n");

    const errors: string[] = [];
    for (const model of GEMINI_MODELS) {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
        const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: MAX_OUTPUT_TOKENS_BY_ATTEMPT[attempt - 1],
              temperature: attempt === 1 ? 0.35 : 0.25,
            },
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          const details = errText.slice(0, 500);
          errors.push(`${model} (attempt ${attempt}): ${details}`);
          if (
            looksLikeQuotaError(res.status, details) ||
            looksLikeModelUnavailableError(res.status, details) ||
            looksLikeTemporaryServiceError(res.status, details)
          ) break;
          return new Response(JSON.stringify({ error: "Gemini API error", details }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }

        const data = (await res.json()) as {
          candidates?: Array<{
            finishReason?: string;
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };
        const parts = data.candidates?.[0]?.content?.parts ?? [];
        const explanation = parts
          .map((p) => (typeof p.text === "string" ? p.text : ""))
          .join("")
          .trim();
        if (!explanation) {
          errors.push(`${model} (attempt ${attempt}): Empty response from Gemini`);
          continue;
        }

        const finishReason = (data.candidates?.[0]?.finishReason ?? "").toUpperCase();
        const likelyCutByTokens = finishReason.includes("MAX_TOKENS");
        if (likelyCutByTokens || looksTruncated(explanation)) {
          errors.push(
            `${model} (attempt ${attempt}): Truncated output detected${finishReason ? ` (${finishReason})` : ""}`
          );
          if (attempt < MAX_ATTEMPTS_PER_MODEL) continue;
          break;
        }

        return new Response(JSON.stringify({ explanation, model }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "private, no-store",
          },
        });
      }
    }

    const hadTruncationFailure = errors.some((e) => e.includes("Truncated output"));
    return new Response(
      JSON.stringify({
        error: hadTruncationFailure ? "Output limit reached" : "Gemini API error",
        details: hadTruncationFailure
          ? EXPLAIN_OUTPUT_LIMIT_USER_MESSAGE
          : errors.join(" | ").slice(0, 1000) || "All configured models failed",
      }),
      {
        status: hadTruncationFailure ? 503 : 502,
        headers: { "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Explain failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

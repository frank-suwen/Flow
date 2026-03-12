// FILE: api/ai/explain.ts
// POST /api/ai/explain
// Body: { title?: string, summary: string }
// Returns: { explanation: string, model: string }

import { GEMINI_BASE, GEMINI_MODELS } from "./models";
declare const process: { env: Record<string, string | undefined> };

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
      const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 1200, temperature: 0.35 },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        const details = errText.slice(0, 500);
        errors.push(`${model}: ${details}`);
        if (
          looksLikeQuotaError(res.status, details) ||
          looksLikeModelUnavailableError(res.status, details) ||
          looksLikeTemporaryServiceError(res.status, details)
        ) continue;
        return new Response(JSON.stringify({ error: "Gemini API error", details }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const explanation = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
      if (!explanation) {
        errors.push(`${model}: Empty response from Gemini`);
        continue;
      }

      return new Response(JSON.stringify({ explanation, model }), {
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
    return new Response(JSON.stringify({ error: "Explain failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

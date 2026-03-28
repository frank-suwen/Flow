// FILE: api/ai/macro-wrap.ts
// POST /api/ai/macro-wrap
// Body: { dayKey?: string, weekdayName?: string }
// Returns: { title: string, content: string, generatedAt: string, model: string }

import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";
declare const process: { env: Record<string, string | undefined> };
const MAX_MODEL_ATTEMPTS = 2;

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

function cleanLine(s: string): string {
  return s
    .replace(/\r/g, "")
    .replace(/\t/g, " ")
    .replace(/[ \u00a0]{2,}/g, " ")
    .trim();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type MacroWrapStructured = {
  usClose: string[];
  overnight: string[];
  watchlist: string[];
  conceptTitle?: string;
  conceptBody?: string;
};

function toStringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const cleaned = cleanLine(item.replace(/^[*-]\s*/, ""));
    if (!cleaned) continue;
    out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

function extractJsonText(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) return raw.slice(first, last + 1).trim();
  return raw.trim();
}

function parseStructured(raw: string): MacroWrapStructured | null {
  try {
    const parsed = JSON.parse(extractJsonText(raw)) as Record<string, unknown>;
    const usClose = toStringList(parsed.usClose, 3);
    const overnight = toStringList(parsed.overnight, 3);
    const watchlist = toStringList(parsed.watchlist, 5);
    const conceptTitle = typeof parsed.conceptTitle === "string" ? cleanLine(parsed.conceptTitle) : "";
    const conceptBody = typeof parsed.conceptBody === "string" ? cleanLine(parsed.conceptBody) : "";
    if (usClose.length === 0 && overnight.length === 0 && watchlist.length === 0) return null;
    return {
      usClose,
      overnight,
      watchlist,
      conceptTitle: conceptTitle || undefined,
      conceptBody: conceptBody || undefined,
    };
  } catch {
    return null;
  }
}

function listHtml(items: string[]): string {
  if (items.length === 0) return "<p>No major updates.</p>";
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function renderStructuredHtml(data: MacroWrapStructured): string {
  const parts: string[] = [];
  parts.push("<p>Here is your weekday morning macro-market wrap (~1min):</p>");
  parts.push("<hr>");
  parts.push("<h3>U.S. Close (Yesterday)</h3>");
  parts.push(listHtml(data.usClose));
  parts.push("<hr>");
  parts.push("<h3>Overnight - Asia / Europe</h3>");
  parts.push(listHtml(data.overnight));
  parts.push("<hr>");
  parts.push("<h3>Today's Watchlist</h3>");
  parts.push(listHtml(data.watchlist));
  if (data.conceptTitle && data.conceptBody) {
    parts.push("<hr>");
    parts.push(`<h3>Quick Concept: ${escapeHtml(data.conceptTitle)}</h3>`);
    parts.push(`<p>${escapeHtml(data.conceptBody)}</p>`);
  }
  return parts.join("\n");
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

    let body: { dayKey?: string; weekdayName?: string };
    try {
      body = (await request.json()) as { dayKey?: string; weekdayName?: string };
    } catch {
      body = {};
    }

    const dayKey = typeof body.dayKey === "string" && body.dayKey.trim() ? body.dayKey.trim() : "today";
    const weekdayName =
      typeof body.weekdayName === "string" && body.weekdayName.trim()
        ? body.weekdayName.trim()
        : "weekday";

    const prompt = [
      "You are writing a concise, beginner-friendly daily macro market wrap.",
      "Give me a weekday morning macro market wrap (~1 min) with U.S. close, overnight Asia/Europe, and today's watchlist.",
      "Add a quick explanation of 1 concept occasionally (random, not daily). Keep it concise and beginner-friendly.",
      "",
      "Rules:",
      "- Output ONLY valid JSON (no markdown, no prose outside JSON).",
      "- Use exactly this JSON shape:",
      '{ "usClose": ["...", "..."], "overnight": ["...", "..."], "watchlist": ["...", "...", "..."], "conceptTitle": "...optional...", "conceptBody": "...optional..." }',
      "- Keep usClose and overnight to 1-3 bullets each.",
      "- Keep watchlist to 3-5 short bullets.",
      "- Include conceptTitle + conceptBody only occasionally (not daily).",
      "- Keep language beginner-friendly and concise.",
      "- Avoid fake precision; if uncertain, use cautious wording.",
      "",
      `Context day: ${dayKey} (${weekdayName}, US/Eastern)`,
    ].join("\n");

    const errors: string[] = [];
    let allFailuresAreQuota = true;
    for (const model of GEMINI_MODELS) {
      for (let attempt = 1; attempt <= MAX_MODEL_ATTEMPTS; attempt++) {
        const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: 900,
              // Retry with slightly lower temperature to reduce malformed/empty JSON.
              temperature: attempt === 1 ? 0.4 : 0.2,
            },
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          const details = errText.slice(0, 500);
          errors.push(`${model} (attempt ${attempt}): ${details}`);
          if (looksLikeQuotaError(res.status, details)) break;
          if (looksLikeModelUnavailableError(res.status, details)) break;
          if (looksLikeTemporaryServiceError(res.status, details)) break;
          allFailuresAreQuota = false;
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
          promptFeedback?: { blockReason?: string };
        };
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
        const structured = parseStructured(raw);
        const content = structured ? renderStructuredHtml(structured) : "";
        if (content) {
          const generatedAt = new Date().toISOString();
          const title = `Daily Macro Market Wrap (${dayKey})`;
          return new Response(JSON.stringify({ title, content, generatedAt, model }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "private, no-store",
            },
          });
        }

        allFailuresAreQuota = false;
        const blockReason = data.promptFeedback?.blockReason ?? "";
        const finishReason = data.candidates?.[0]?.finishReason ?? "";
        const reason = [blockReason, finishReason].filter(Boolean).join(", ");
        errors.push(
          `${model} (attempt ${attempt}): Empty or invalid JSON output${reason ? ` (${reason})` : ""}`
        );
      }
    }

    if (allFailuresAreQuota && errors.length > 0) {
      return new Response(
        JSON.stringify({
          error: "Daily Macro Market Wrap is temporarily unavailable due to Gemini quota limits.",
          details: "Please try again later.",
        }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        error: "Gemini API error",
        details: "Could not generate Daily Macro Market Wrap right now. Please retry later.",
      }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Macro wrap failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

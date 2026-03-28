// FILE: api/ai/improve-answer.ts
// POST /api/ai/improve-answer
// Body: { question: string, referenceAnswer: string, category?: string }
// Returns: { answer: string, model: string }

import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";
declare const process: { env: Record<string, string | undefined> };
const MAX_ATTEMPTS_PER_MODEL = 2;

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

function looksTruncated(text: string, category?: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // Probability answers often end with math delimiters or parentheses, not always ".?!"
  if (category?.trim().toLowerCase() === "probability") {
    if (t.length < 40) return true;
    return false;
  }
  if (!/[.!?]"?$/.test(t)) return true;
  const opens = (t.match(/\(/g) ?? []).length;
  const closes = (t.match(/\)/g) ?? []).length;
  return opens !== closes;
}

function buildImproveAnswerPrompt(question: string, referenceAnswer: string, category: string | undefined): string {
  const cat = (category ?? "").trim().toLowerCase();
  if (cat === "probability") {
    return [
      "You are helping a candidate prepare for a technical interview.",
      "Improve the following reference answer for a PROBABILITY / RANDOMNESS style question.",
      "Do not frame it as systems design, software architecture, or implementation.",
      "Be explicit: events, sample space, conditioning, and assumptions when relevant.",
      "Output in GitHub-flavored Markdown.",
      "",
      "Format:",
      "- Aim for about 220-380 words total.",
      "- Include these sections in order (### headings):",
      "  1) Problem setup — restate the question, notation, and assumptions.",
      "  2) Approach — definitions, formulas, or structure (e.g. Bayes, conditional probability, counting, independence).",
      "  3) Step-by-step reasoning — clear logical or algebraic steps.",
      "  4) Final result — numeric answer or final expression.",
      "  5) Sanity checks — common mistakes, bounds (e.g. probabilities in [0,1]), quick intuition.",
      "- Under each section, use short bullets or short paragraphs.",
      "- Use LaTeX-style math in Markdown:",
      "  - Inline: $...$ (e.g. $P(A\\mid B)$, $\\binom{n}{k}$).",
      "  - Display on its own line: $$ ... $$",
      "  - Use standard LaTeX commands (\\frac, \\cdot, \\sum, etc.).",
      "  - IMPORTANT: do NOT escape dollar delimiters. Use $ and $$ directly (not \\$ or \\$\\$).",
      "- Keep language interview-friendly and clear.",
      "- Ensure the output is complete.",
      "",
      `Question: ${question}`,
      `Current reference answer: ${referenceAnswer}`,
    ].join("\n");
  }

  return [
    "Improve the following interview reference answer.",
    "Make it significantly more detailed than the original reference answer.",
    "Use practical reasoning, trade-offs, and concrete implementation details where relevant.",
    "Output in GitHub-flavored Markdown.",
    "",
    "Format:",
    "- Aim for about 220-380 words total.",
    "- Include these sections in order:",
    "  1) Core Idea",
    "  2) Better Answer",
    "  3) Trade-offs and Edge Cases",
    "  4) Pitfall to Avoid",
    "- Use a level-3 heading for each section (###).",
    "- Under each section, use short bullet points.",
    "- Keep language interview-friendly and clear.",
    "- Do not be overly terse.",
    "- Ensure the output is complete and ends with a full sentence.",
    "",
    `Question: ${question}`,
    `Current reference answer: ${referenceAnswer}`,
  ].join("\n");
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

    let body: { question?: string; referenceAnswer?: string; category?: string };
    try {
      body = (await request.json()) as { question?: string; referenceAnswer?: string; category?: string };
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const question = typeof body.question === "string" ? body.question.trim() : "";
    const referenceAnswer = typeof body.referenceAnswer === "string" ? body.referenceAnswer.trim() : "";
    const category =
      typeof body.category === "string" && body.category.trim() ? body.category.trim() : undefined;
    if (!question || !referenceAnswer) {
      return new Response(JSON.stringify({ error: "Missing question or referenceAnswer" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const prompt = buildImproveAnswerPrompt(question, referenceAnswer, category);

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
              maxOutputTokens: 2200,
              temperature: attempt === 1 ? 0.3 : 0.2,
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
          return new Response(JSON.stringify({ error: "Gemini API error", details }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }

        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const answer = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
        if (!answer) {
          errors.push(`${model} (attempt ${attempt}): Empty response from Gemini`);
          continue;
        }
        if (looksTruncated(answer, category)) {
          errors.push(`${model} (attempt ${attempt}): Truncated output detected`);
          continue;
        }

        return new Response(JSON.stringify({ answer, model }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "private, no-store",
          },
        });
      }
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
    return new Response(JSON.stringify({ error: "Improve answer failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

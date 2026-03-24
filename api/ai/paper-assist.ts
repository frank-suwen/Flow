// FILE: api/ai/paper-assist.ts
// POST /api/ai/paper-assist
// Body discriminated by action:
//   { action: "preset", title?, abstractPlain, summary?, preset: "novelty"|"assumptions"|"reproduce" }
//   { action: "term", title?, abstractPlain, summary?, term, context }
//   { action: "chat", title?, abstractPlain, summary?, messages: {role,content}[] }

import { GEMINI_BASE, GEMINI_MODELS } from "./models";

declare const process: { env: Record<string, string | undefined> };
const MAX_ATTEMPTS_PER_MODEL = 2;
const MAX_OUTPUT_TOKENS_PRESET = 2048;
const MAX_OUTPUT_TOKENS_TERM = 1536;
const MAX_OUTPUT_TOKENS_CHAT = 3072;
const MAX_ABSTRACT_CHARS = 12_000;
const MAX_SUMMARY_CHARS = 8000;
const MAX_TERM_LEN = 120;
const MAX_CONTEXT_LEN = 2000;
const MAX_CHAT_MESSAGES = 14;
const MAX_MESSAGE_CHARS = 4000;

type Preset = "novelty" | "assumptions" | "reproduce";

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

function presetInstruction(preset: Preset): string {
  switch (preset) {
    case "novelty":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: what is novel or non-obvious compared to typical prior work, as far as one can tell from the abstract.",
        "If the abstract does not support a claim, say the abstract does not specify.",
      ].join("\n");
    case "assumptions":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: key assumptions, settings, data, or constraints implied by the abstract.",
        "If none are clear, say so briefly.",
      ].join("\n");
    case "reproduce":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: what a reader would need to reproduce or build on this work (datasets, compute, components) — only what is reasonable to infer from the abstract.",
        "Do not invent specific hyperparameters or URLs.",
      ].join("\n");
    default:
      return "";
  }
}

async function callGemini(
  apiKey: string,
  prompt: string,
  maxTokens: number,
  temperature: number
): Promise<{ text: string; model: string } | null> {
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
            maxOutputTokens: maxTokens,
            temperature: attempt === 1 ? temperature : temperature * 0.7,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        const details = errText.slice(0, 500);
        errors.push(`${model}: ${details}`);
        if (looksLikeQuotaError(res.status, details)) break outer;
        if (looksLikeModelUnavailableError(res.status, details)) break;
        if (looksLikeTemporaryServiceError(res.status, details)) break;
        continue;
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
      if (text) return { text, model };
      errors.push(`${model}: empty`);
    }
  }
  return null;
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

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const action = typeof body.action === "string" ? body.action.trim() : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const abstractPlain =
      typeof body.abstractPlain === "string" ? body.abstractPlain.trim().slice(0, MAX_ABSTRACT_CHARS) : "";
    const summary =
      typeof body.summary === "string" ? body.summary.trim().slice(0, MAX_SUMMARY_CHARS) : "";

    if (!abstractPlain) {
      return new Response(JSON.stringify({ error: "Missing abstractPlain" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const baseContext = [
      title ? `Title: ${title}` : "",
      `Abstract:\n${abstractPlain}`,
      summary ? `\nOptional summary:\n${summary}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    if (action === "preset") {
      const preset = body.preset as string;
      if (preset !== "novelty" && preset !== "assumptions" && preset !== "reproduce") {
        return new Response(JSON.stringify({ error: "Invalid preset" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      const prompt = [
        "You help readers interrogate a research paper using ONLY the title and abstract below.",
        "Stay grounded; do not invent citations or results.",
        "",
        presetInstruction(preset as Preset),
        "",
        baseContext,
      ].join("\n");

      const result = await callGemini(apiKey, prompt, MAX_OUTPUT_TOKENS_PRESET, 0.28);
      if (!result) {
        return new Response(JSON.stringify({ error: "Paper assist failed" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ answer: result.text, model: result.model }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
      });
    }

    if (action === "term") {
      const term = typeof body.term === "string" ? body.term.trim().slice(0, MAX_TERM_LEN) : "";
      const context = typeof body.context === "string" ? body.context.trim().slice(0, MAX_CONTEXT_LEN) : "";
      if (!term || term.length < 2) {
        return new Response(JSON.stringify({ error: "Missing or too-short term" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      const prompt = [
        "Explain the following term or phrase IN CONTEXT of the paper abstract below.",
        "2-4 short paragraphs, plain prose, no JSON.",
        "If the abstract does not use the term meaningfully, say so.",
        "",
        `Term or phrase: ${term}`,
        context ? `Nearby context: ${context}` : "",
        "",
        baseContext,
      ].join("\n");

      const result = await callGemini(apiKey, prompt, MAX_OUTPUT_TOKENS_TERM, 0.25);
      if (!result) {
        return new Response(JSON.stringify({ error: "Paper assist failed" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ answer: result.text, model: result.model }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
      });
    }

    if (action === "chat") {
      const rawMessages = body.messages;
      if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
        return new Response(JSON.stringify({ error: "Missing messages" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      const sliced = rawMessages.slice(-MAX_CHAT_MESSAGES);
      const lines: string[] = [
        "You answer follow-up questions about a paper using ONLY the title and abstract (and optional summary) below.",
        "If the answer is not in the abstract, say you cannot tell from the abstract and suggest opening the full paper.",
        "Be concise (a few short paragraphs). No JSON.",
        "",
        baseContext,
        "",
        "Conversation:",
      ];
      for (const m of sliced) {
        if (!m || typeof m !== "object") continue;
        const role = (m as { role?: string }).role === "assistant" ? "assistant" : "user";
        const content =
          typeof (m as { content?: string }).content === "string"
            ? (m as { content: string }).content.slice(0, MAX_MESSAGE_CHARS).trim()
            : "";
        if (!content) continue;
        lines.push(`${role === "user" ? "User" : "Assistant"}: ${content}`);
      }
      const prompt = lines.join("\n");

      const result = await callGemini(apiKey, prompt, MAX_OUTPUT_TOKENS_CHAT, 0.22);
      if (!result) {
        return new Response(JSON.stringify({ error: "Paper assist failed" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ answer: result.text, model: result.model }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
      });
    }

    return new Response(JSON.stringify({ error: "Invalid action" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Paper assist failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

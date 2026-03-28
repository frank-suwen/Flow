// FILE: api/ai/paper-assist.ts
// POST /api/ai/paper-assist
// Body discriminated by action:
//   { action: "preset", title?, abstractPlain, summary?, preset: "novelty"|"assumptions"|"reproduce" }
//   { action: "term", title?, abstractPlain, summary?, term, context }
//   { action: "chat", title?, abstractPlain, summary?, messages: {role,content}[] }

import { fetchArticlePlainText, isBlogArticleUrlAllowed } from "../../lib/articlePlainText";
import { GEMINI_BASE, GEMINI_MODELS } from "../../lib/models";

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
const MIN_CLIENT_GROUNDING_CHARS = 100;
const MIN_REQUIRED_GROUNDING_CHARS = 120;
const MAX_CHAT_CONTEXT_TOKENS = 2400;
type GroundingSource = "paper_abstract" | "feed_excerpt" | "server_fetch";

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

function presetInstructionBlog(preset: Preset): string {
  switch (preset) {
    case "novelty":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: what is new, notable, or non-obvious in this post compared with typical practice, as far as the excerpt supports.",
        "If the excerpt does not support a claim, say the excerpt does not specify.",
      ].join("\n");
    case "assumptions":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: context, constraints, dependencies, or prior knowledge the post assumes.",
        "If none are clear, say so briefly.",
      ].join("\n");
    case "reproduce":
      return [
        "Answer in 2-4 short paragraphs of plain prose (no JSON).",
        "Focus on: practical or operational takeaways—what a reader might try, measure, or adopt—only what is reasonable to infer from the excerpt.",
        "Do not invent specific URLs, version numbers, or internal tools not mentioned.",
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

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function trimMessagesToBudget(
  rawMessages: unknown[],
  maxMessages: number,
  maxTokens: number
): Array<{ role: "user" | "assistant"; content: string }> {
  const normalized: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const m of rawMessages) {
    if (!m || typeof m !== "object") continue;
    const role = (m as { role?: string }).role === "assistant" ? "assistant" : "user";
    const content =
      typeof (m as { content?: string }).content === "string"
        ? (m as { content: string }).content.slice(0, MAX_MESSAGE_CHARS).trim()
        : "";
    if (!content) continue;
    normalized.push({ role, content });
  }
  const newestFirst = normalized.slice(-maxMessages).reverse();
  const keptNewestFirst: Array<{ role: "user" | "assistant"; content: string }> = [];
  let used = 0;
  for (const m of newestFirst) {
    const t = estimateTokens(m.content);
    if (keptNewestFirst.length > 0 && used + t > maxTokens) break;
    if (keptNewestFirst.length === 0 && t > maxTokens) {
      const maxChars = Math.max(120, Math.floor(maxTokens * 4));
      keptNewestFirst.push({ role: m.role, content: m.content.slice(0, maxChars).trim() });
      used = estimateTokens(keptNewestFirst[0].content);
      break;
    }
    keptNewestFirst.push(m);
    used += t;
  }
  return keptNewestFirst.reverse();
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
          ? "Not enough article text to answer reliably. Open the post or try a different item."
          : "Abstract is too short to answer reliably.";
      return new Response(JSON.stringify({ error: "Insufficient grounding text", details }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      });
    }

    const evidenceNote =
      contentMode === "blog"
        ? groundingSource === "server_fetch"
          ? "Evidence basis: answer is grounded in server-fetched article excerpt."
          : "Evidence basis: answer is grounded in feed excerpt text."
        : "Evidence basis: answer is grounded in the paper abstract.";

    const bodyLabel = contentMode === "blog" ? "Article excerpt" : "Abstract";
    const baseContext = [
      title ? `Title: ${title}` : "",
      `${bodyLabel}:\n${groundingPlain}`,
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
      const preamble =
        contentMode === "blog"
          ? [
              "You help readers understand a technical blog post using ONLY the title and article excerpt below.",
              "Stay grounded; do not invent quotes, metrics, or citations.",
            ].join("\n")
          : [
              "You help readers interrogate a research paper using ONLY the title and abstract below.",
              "Stay grounded; do not invent citations or results.",
            ].join("\n");
      const instr =
        contentMode === "blog"
          ? presetInstructionBlog(preset as Preset)
          : presetInstruction(preset as Preset);
      const prompt = [preamble, "", instr, "", baseContext].join("\n");

      const result = await callGemini(
        apiKey,
        prompt,
        MAX_OUTPUT_TOKENS_PRESET,
        contentMode === "blog" ? 0.26 : 0.28
      );
      if (!result) {
        return new Response(JSON.stringify({ error: "Paper assist failed" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        answer: result.text,
        model: result.model,
        groundingSource,
        groundingChars: groundingPlain.length,
        evidenceNote,
      }), {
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
      const ctxPhrase =
        contentMode === "blog"
          ? "IN CONTEXT of the article excerpt below."
          : "IN CONTEXT of the paper abstract below.";
      const prompt = [
        `Explain the following term or phrase ${ctxPhrase}`,
        "2-4 short paragraphs, plain prose, no JSON.",
        contentMode === "blog"
          ? "If the excerpt does not use the term meaningfully, say so."
          : "If the abstract does not use the term meaningfully, say so.",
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
      return new Response(JSON.stringify({
        answer: result.text,
        model: result.model,
        groundingSource,
        groundingChars: groundingPlain.length,
        evidenceNote,
      }), {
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
      const sliced = trimMessagesToBudget(rawMessages, MAX_CHAT_MESSAGES, MAX_CHAT_CONTEXT_TOKENS);
      const lines: string[] =
        contentMode === "blog"
          ? [
              "You answer follow-up questions about a blog post using ONLY the title and article excerpt (and optional summary) below.",
              "If the answer is not in the excerpt, say you cannot tell from the available text and suggest opening the full post.",
              "Be concise (a few short paragraphs). No JSON.",
              "",
              baseContext,
              "",
              "Conversation:",
            ]
          : [
              "You answer follow-up questions about a paper using ONLY the title and abstract (and optional summary) below.",
              "If the answer is not in the abstract, say you cannot tell from the abstract and suggest opening the full paper.",
              "Be concise (a few short paragraphs). No JSON.",
              "",
              baseContext,
              "",
              "Conversation:",
            ];
      for (const m of sliced) {
        lines.push(`${m.role === "user" ? "User" : "Assistant"}: ${m.content}`);
      }
      const prompt = lines.join("\n");

      const result = await callGemini(apiKey, prompt, MAX_OUTPUT_TOKENS_CHAT, 0.22);
      if (!result) {
        return new Response(JSON.stringify({ error: "Paper assist failed" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        answer: result.text,
        model: result.model,
        groundingSource,
        groundingChars: groundingPlain.length,
        evidenceNote,
        usedMessages: sliced.length,
      }), {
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

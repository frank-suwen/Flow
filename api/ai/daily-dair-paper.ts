// FILE: api/ai/daily-dair-paper.ts
// POST /api/ai/daily-dair-paper
// Body: { slotKey?: string, history?: Record<string, { shownCount?: number; lastShownAt?: string }> }
// Returns: { title, arxivId, arxivAbsUrl, abstractPlain, generatedAt, model?, selection }

import { readFileSync } from "fs";
import { join } from "path";
import { GEMINI_BASE, GEMINI_MODELS } from "./models";

declare const process: { env: Record<string, string | undefined> };
const MAX_MODEL_ATTEMPTS = 2;
const ARXIV_FETCH_TIMEOUT_MS = 15_000;

type HistoryEntry = { shownCount?: number; lastShownAt?: string };

type DairCandidate = {
  arxivId: string;
  note?: string;
};

function makeSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function daysSince(iso: string | undefined): number {
  if (!iso) return 10_000;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return 10_000;
  return Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
}

function pickPaperFallback(
  candidates: DairCandidate[],
  history: Record<string, HistoryEntry>,
  slotKey: string
): DairCandidate {
  const rng = seededRng(makeSeed(`dair-paper|${slotKey}`));
  const ids = candidates.map((c) => c.arxivId);
  const seen = ids.filter((id) => (history[id]?.shownCount ?? 0) > 0);
  const unseen = ids.filter((id) => (history[id]?.shownCount ?? 0) === 0);
  const reviewMode = rng() < 0.2;

  if (reviewMode && seen.length > 0) {
    const sorted = [...seen].sort((a, b) => {
      const da = daysSince(history[a]?.lastShownAt);
      const db = daysSince(history[b]?.lastShownAt);
      return db - da;
    });
    const top = sorted.slice(0, Math.max(5, Math.ceil(sorted.length * 0.4)));
    const pickId = top[Math.floor(rng() * top.length)] ?? sorted[0];
    return candidates.find((c) => c.arxivId === pickId) ?? candidates[0]!;
  }

  if (unseen.length > 0) {
    const pickId = unseen[Math.floor(rng() * unseen.length)] ?? unseen[0];
    return candidates.find((c) => c.arxivId === pickId) ?? candidates[0]!;
  }

  const sorted = [...candidates].sort((a, b) => {
    const ac = history[a.arxivId]?.shownCount ?? 0;
    const bc = history[b.arxivId]?.shownCount ?? 0;
    if (ac !== bc) return ac - bc;
    const da = daysSince(history[a.arxivId]?.lastShownAt);
    const db = daysSince(history[b.arxivId]?.lastShownAt);
    return db - da;
  });
  const top = sorted.slice(0, Math.max(8, Math.ceil(sorted.length * 0.35)));
  return top[Math.floor(rng() * top.length)] ?? sorted[0]!;
}

function loadCandidates(): DairCandidate[] {
  const jsonPath = join(process.cwd(), "data", "dair_papers.json");
  const raw = readFileSync(jsonPath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  const out: DairCandidate[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const arxivId = typeof (row as { arxivId?: string }).arxivId === "string" ? (row as { arxivId: string }).arxivId.trim() : "";
    if (!arxivId) continue;
    const note = typeof (row as { note?: string }).note === "string" ? (row as { note: string }).note.trim() : undefined;
    out.push({ arxivId, ...(note ? { note } : {}) });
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

function parseGeminiChoice(raw: string, allowed: Set<string>): string | null {
  try {
    const parsed = JSON.parse(extractJsonText(raw)) as { arxivId?: string };
    const id = typeof parsed.arxivId === "string" ? parsed.arxivId.trim() : "";
    if (id && allowed.has(id)) return id;
  } catch {
    /* ignore */
  }
  return null;
}

function looksLikeQuotaError(status: number, details: string): boolean {
  if (status === 429) return true;
  const d = details.toLowerCase();
  return d.includes("resource_exhausted") || d.includes("quota") || d.includes("rate limit");
}

function looksLikeModelUnavailableError(status: number, details: string): boolean {
  if (status === 404) return true;
  const d = details.toLowerCase();
  return d.includes("not_found") || d.includes("is not found") || d.includes("not supported for generatecontent");
}

function looksLikeTemporaryServiceError(status: number, details: string): boolean {
  if (status === 500 || status === 502 || status === 503 || status === 504) return true;
  const d = details.toLowerCase();
  return (
    d.includes("unavailable") ||
    d.includes("high demand") ||
    d.includes("temporarily unavailable") ||
    d.includes("try again later")
  );
}

async function fetchArxivMetadata(arxivId: string): Promise<{ title: string; abstract: string } | null> {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ARXIV_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FlowRSSReader/1.0; +https://github.com/flow-rss)",
        Accept: "application/atom+xml,application/xml,text/xml,*/*",
      },
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    const xml = await res.text();
    const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/);
    if (!entryMatch) return null;
    const entry = entryMatch[1];
    const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/);
    const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/);
    if (!titleMatch || !summaryMatch) return null;
    const title = titleMatch[1].replace(/\s+/g, " ").trim();
    const abstract = summaryMatch[1].replace(/\s+/g, " ").trim();
    if (!title || !abstract) return null;
    return { title, abstract };
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    let body: { slotKey?: string; history?: Record<string, HistoryEntry> };
    try {
      body = (await request.json()) as { slotKey?: string; history?: Record<string, HistoryEntry> };
    } catch {
      body = {};
    }

    const slotKey = typeof body.slotKey === "string" && body.slotKey.trim() ? body.slotKey.trim() : "today";
    const history = body.history && typeof body.history === "object" ? body.history : {};

    const candidates = loadCandidates();
    if (candidates.length === 0) {
      return new Response(JSON.stringify({ error: "No DAIR paper candidates configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }

    const allowedIds = new Set(candidates.map((c) => c.arxivId));
    let chosenArxivId: string | null = null;
    let selection: "gemini" | "fallback" = "fallback";
    let modelUsed: string | undefined;

    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      const listLines = candidates.map((c) => {
        const note = c.note ? ` — ${c.note}` : "";
        return `- ${c.arxivId}${note}`;
      });
      const historyLines = candidates
        .map((c) => {
          const h = history[c.arxivId];
          if (!h || (h.shownCount ?? 0) <= 0) return null;
          return `${c.arxivId}: shown ${h.shownCount}x${h.lastShownAt ? `, last ${h.lastShownAt}` : ""}`;
        })
        .filter((x): x is string => x != null);
      const prompt = [
        "You are curating a daily machine-learning paper pick in the spirit of DAIR.AI (Distill / accessible research).",
        "Choose exactly ONE arXiv id from the list below. Prefer papers with lower shown counts or older lastShownAt when present.",
        "",
        "Output ONLY valid JSON (no markdown):",
        '{ "arxivId": "<must be exactly one id from the list>" }',
        "",
        `Cadence slot (US/Eastern): ${slotKey}`,
        ...(historyLines.length > 0
          ? ["", "Past exposure (prefer variety):", ...historyLines.map((l) => `- ${l}`)]
          : []),
        "",
        "Candidates:",
        ...listLines,
      ].join("\n");

      outer: for (const model of GEMINI_MODELS) {
        for (let attempt = 1; attempt <= MAX_MODEL_ATTEMPTS; attempt++) {
          const url = `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                maxOutputTokens: 256,
                temperature: attempt === 1 ? 0.35 : 0.15,
              },
            }),
          });

          if (!res.ok) {
            const errText = await res.text();
            const details = errText.slice(0, 500);
            if (looksLikeQuotaError(res.status, details)) break outer;
            if (looksLikeModelUnavailableError(res.status, details)) break;
            if (looksLikeTemporaryServiceError(res.status, details)) break;
            break outer;
          }

          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const raw = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
          const picked = parseGeminiChoice(raw, allowedIds);
          if (picked) {
            chosenArxivId = picked;
            selection = "gemini";
            modelUsed = model;
            break outer;
          }
        }
      }
    }

    if (!chosenArxivId) {
      const fb = pickPaperFallback(candidates, history, slotKey);
      chosenArxivId = fb.arxivId;
      selection = "fallback";
    }

    const meta = await fetchArxivMetadata(chosenArxivId);
    if (!meta) {
      return new Response(
        JSON.stringify({
          error: "Could not fetch paper metadata from arXiv",
          details: `id_list=${chosenArxivId}`,
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    const arxivAbsUrl = `https://arxiv.org/abs/${chosenArxivId}`;
    const feedTitle = `Daily DAIR Paper — ${meta.title}`;

    return new Response(
      JSON.stringify({
        title: feedTitle,
        arxivId: chosenArxivId,
        arxivAbsUrl,
        abstractPlain: meta.abstract,
        generatedAt: new Date().toISOString(),
        ...(modelUsed ? { model: modelUsed } : {}),
        selection,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
        },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: "Daily DAIR paper failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// FILE: api/ai/daily-question.ts
// POST /api/ai/daily-question
// Body: { dayKey?: string, weekdayName?: string, history?: Record<string, { shownCount?: number; lastShownAt?: string }> }
// Note: dayKey is treated as a cadence key and may be date-only (YYYY-MM-DD) or slot-based (e.g. YYYY-MM-DD-AM/PM).
// Returns: { id, title, category, question, referenceAnswer, generatedAt }

import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";

type HistoryEntry = { shownCount?: number; lastShownAt?: string };

type DailyQuestion = {
  id: string;
  category: string;
  question: string;
  referenceAnswer: string;
};

type ParsedCsvRow = {
  Category?: string;
  Question?: string;
  Answer?: string;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
        continue;
      }
      field += ch;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function loadQuestionsFromCsv(): DailyQuestion[] {
  const csvPath = join(process.cwd(), "data", "daily_questions.csv");
  const raw = readFileSync(csvPath, "utf8");
  const rows = parseCsv(raw);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const hIndex = new Map<string, number>();
  headers.forEach((h, idx) => hIndex.set(h, idx));

  const questions: DailyQuestion[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;
    const obj: ParsedCsvRow = {
      Category: row[hIndex.get("Category") ?? -1] ?? "",
      Question: row[hIndex.get("Question") ?? -1] ?? "",
      Answer: row[hIndex.get("Answer") ?? -1] ?? "",
    };
    const category = (obj.Category ?? "").trim();
    const question = (obj.Question ?? "").trim();
    const referenceAnswer = (obj.Answer ?? "").trim();
    if (!category || !question || !referenceAnswer) continue;

    const id = createHash("sha256")
      .update(`${category}|${question}`)
      .digest("hex")
      .slice(0, 16);

    questions.push({ id, category, question, referenceAnswer });
  }
  return questions;
}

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

function pickQuestion(
  questions: DailyQuestion[],
  history: Record<string, HistoryEntry>,
  dayKey: string
): DailyQuestion {
  const rng = seededRng(makeSeed(`daily-question|${dayKey}`));
  const reviewMode = rng() < 0.2;

  const seen = questions.filter((q) => (history[q.id]?.shownCount ?? 0) > 0);
  const unseen = questions.filter((q) => (history[q.id]?.shownCount ?? 0) === 0);

  // Review pool: previously seen items, prefer older-last-seen.
  if (reviewMode && seen.length > 0) {
    const sorted = [...seen].sort((a, b) => {
      const da = daysSince(history[a.id]?.lastShownAt);
      const db = daysSince(history[b.id]?.lastShownAt);
      return db - da;
    });
    const top = sorted.slice(0, Math.max(5, Math.ceil(sorted.length * 0.4)));
    return top[Math.floor(rng() * top.length)] ?? sorted[0];
  }

  // Explore pool: prefer never-seen, else least-seen and least-recent.
  if (unseen.length > 0) {
    return unseen[Math.floor(rng() * unseen.length)] ?? unseen[0];
  }

  const sorted = [...questions].sort((a, b) => {
    const ac = history[a.id]?.shownCount ?? 0;
    const bc = history[b.id]?.shownCount ?? 0;
    if (ac !== bc) return ac - bc;
    const da = daysSince(history[a.id]?.lastShownAt);
    const db = daysSince(history[b.id]?.lastShownAt);
    return db - da;
  });
  const top = sorted.slice(0, Math.max(8, Math.ceil(sorted.length * 0.35)));
  return top[Math.floor(rng() * top.length)] ?? sorted[0];
}

export async function POST(request: Request): Promise<Response> {
  try {
    let body: { dayKey?: string; weekdayName?: string; history?: Record<string, HistoryEntry> };
    try {
      body = (await request.json()) as { dayKey?: string; weekdayName?: string; history?: Record<string, HistoryEntry> };
    } catch {
      body = {};
    }

    // Keep "dayKey" field name for backward compatibility; clients may send either daily or 12-hour slot keys.
    const cadenceKey =
      typeof body.dayKey === "string" && body.dayKey.trim() ? body.dayKey.trim() : "today";
    const history = body.history && typeof body.history === "object" ? body.history : {};

    const questions = loadQuestionsFromCsv();
    if (questions.length === 0) {
      return new Response(JSON.stringify({ error: "No daily questions available" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }

    const q = pickQuestion(questions, history, cadenceKey);
    const title = `Daily Interview Question - ${q.category}`;
    return new Response(
      JSON.stringify({
        id: q.id,
        title,
        category: q.category,
        question: q.question,
        referenceAnswer: q.referenceAnswer,
        generatedAt: new Date().toISOString(),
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
    return new Response(JSON.stringify({ error: "Daily question failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

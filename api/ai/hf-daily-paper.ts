// FILE: api/ai/hf-daily-paper.ts
// POST /api/ai/hf-daily-paper
// Body: { slotKey?, weekKey, readPaperIds?: string[], excludePaperIds?: string[] }
// Returns: { title, arxivId, arxivAbsUrl, abstractPlain, generatedAt }

declare const process: { env: Record<string, string | undefined> };

const HF_FETCH_TIMEOUT_MS = 20_000;
const ARXIV_FETCH_TIMEOUT_MS = 10_000;

const WEEK_KEY_RE = /^\d{4}-W\d{2}$/;

export const HF_PAPER_EXHAUSTED_MESSAGE =
  "All papers in this week’s Hugging Face list are already read or already used in the other half of the day. Try again after new papers appear, or clear older read stats in Settings.";

/** HF HTML uses relative `/papers/{id}` links; some responses include full `huggingface.co` URLs. */
function parseOrderedPaperIds(html: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const re =
    /(?:https?:\/\/(?:www\.)?huggingface\.co)?\/papers\/(\d{4}\.\d{4,5})/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

const ARXIV_MAX_RETRIES = 2;
const ARXIV_RETRY_BASE_MS = 1000;

async function fetchArxivMetadataOnce(arxivId: string): Promise<{ title: string; abstract: string } | null> {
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

async function fetchArxivMetadata(arxivId: string): Promise<{ title: string; abstract: string } | null> {
  for (let attempt = 0; attempt <= ARXIV_MAX_RETRIES; attempt++) {
    const result = await fetchArxivMetadataOnce(arxivId);
    if (result) return result;
    if (attempt < ARXIV_MAX_RETRIES) {
      await new Promise((r) => setTimeout(r, ARXIV_RETRY_BASE_MS * (attempt + 1)));
    }
  }
  return null;
}

async function fetchHfWeeklyHtml(weekKey: string): Promise<string | null> {
  const url = `https://huggingface.co/papers/week/${encodeURIComponent(weekKey)}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HF_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FlowRSSReader/1.0; +https://github.com/flow-rss)",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

function normalizeIdList(raw: unknown): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(raw)) return set;
  for (const x of raw) {
    if (typeof x !== "string") continue;
    const t = x.trim();
    if (/^\d{4}\.\d{4,5}$/.test(t)) set.add(t);
  }
  return set;
}

export async function POST(request: Request): Promise<Response> {
  try {
    let body: {
      slotKey?: string;
      weekKey?: string;
      readPaperIds?: unknown;
      excludePaperIds?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const weekKey = typeof body.weekKey === "string" ? body.weekKey.trim() : "";
    if (!weekKey || !WEEK_KEY_RE.test(weekKey)) {
      return new Response(JSON.stringify({ error: "Missing or invalid weekKey (expected YYYY-Www)" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const readSet = normalizeIdList(body.readPaperIds);
    const excludeSet = normalizeIdList(body.excludePaperIds);

    const html = await fetchHfWeeklyHtml(weekKey);
    if (!html) {
      return new Response(
        JSON.stringify({
          error: "Could not load Hugging Face weekly papers",
          details: `Could not load papers for week ${weekKey}`,
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    const ordered = parseOrderedPaperIds(html);
    if (ordered.length === 0) {
      return new Response(
        JSON.stringify({
          error: "No papers found on Hugging Face weekly page",
          details: "The page layout may have changed.",
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    let chosen: string | null = null;
    for (const id of ordered) {
      if (readSet.has(id)) continue;
      if (excludeSet.has(id)) continue;
      chosen = id;
      break;
    }

    if (!chosen) {
      return new Response(
        JSON.stringify({
          error: "No eligible paper",
          details: HF_PAPER_EXHAUSTED_MESSAGE,
        }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }

    const meta = await fetchArxivMetadata(chosen);
    if (!meta) {
      return new Response(
        JSON.stringify({
          error: "Could not fetch paper metadata from arXiv",
          details: `arXiv metadata unavailable for ${chosen}`,
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    const arxivAbsUrl = `https://arxiv.org/abs/${chosen}`;
    const feedTitle = `Daily HF Paper — ${meta.title}`;

    return new Response(
      JSON.stringify({
        title: feedTitle,
        arxivId: chosen,
        arxivAbsUrl,
        abstractPlain: meta.abstract,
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
    return new Response(JSON.stringify({ error: "HF daily paper failed", details: message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}

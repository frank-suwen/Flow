// FILE: api/comments/hn.ts
// GET /api/comments/hn?id=<hn_item_id>
// Fetches Hacker News discussion by item id (from comments URL news.ycombinator.com/item?id=...).
// Returns top 5 comment threads, each with up to 5 comments (thread root + nested replies, max depth 5).
// Uses the public HN Firebase API (no auth required).

const HN_API = "https://hacker-news.firebaseio.com/v0";
const TOP_THREADS = 5;
const MAX_COMMENTS_PER_THREAD = 5;
const MAX_DEPTH = 5;

export type HnComment = {
  body: string;
  author: string;
  score: number;
  depth?: number;
};

export type CommentThread = { comments: HnComment[] };

type HnItem = {
  id?: number;
  type?: string;
  by?: string;
  text?: string;
  kids?: number[];
  deleted?: boolean;
};

async function fetchHnItem(id: number): Promise<HnItem | null> {
  const res = await fetch(`${HN_API}/item/${id}.json`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data as HnItem;
}

/** Recursively collect up to maxComments from a comment and its kids, respecting maxDepth. */
function collectThread(
  itemId: number,
  depth: number,
  maxComments: number,
  maxDepth: number,
  seen: Set<number>
): Promise<HnComment[]> {
  if (depth > maxDepth || maxComments <= 0) return Promise.resolve([]);
  return fetchHnItem(itemId).then(async (item) => {
    if (!item || item.deleted || seen.has(itemId)) return [];
    seen.add(itemId);
    const body = typeof item.text === "string" ? item.text.trim() : "";
    if (!body) return [];
    const comment: HnComment = {
      body: item.text as string,
      author: typeof item.by === "string" ? item.by : "",
      score: 0, // HN API doesn't expose comment scores
      depth,
    };
    const out: HnComment[] = [comment];
    let remaining = maxComments - 1;
    const kids = Array.isArray(item.kids) ? item.kids : [];
    for (const kidId of kids) {
      if (remaining <= 0) break;
      const childComments = await collectThread(
        kidId,
        depth + 1,
        remaining,
        maxDepth,
        seen
      );
      for (const c of childComments) {
        out.push(c);
        remaining--;
      }
    }
    return out;
  });
}

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const rawId = searchParams.get("id");
    if (!rawId || !/^\d+$/.test(rawId.trim())) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid id parameter (expected numeric HN item id)" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    const id = parseInt(rawId.trim(), 10);
    const story = await fetchHnItem(id);
    if (!story) {
      return new Response(
        JSON.stringify({ error: "Item not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    const kidIds = Array.isArray(story.kids) ? story.kids : [];
    const topLevelIds = kidIds.slice(0, TOP_THREADS);

    const threadResults = await Promise.all(
      topLevelIds.map((kidId) => {
        const threadSeen = new Set<number>();
        return collectThread(kidId, 0, MAX_COMMENTS_PER_THREAD, MAX_DEPTH, threadSeen);
      })
    );
    const threads: CommentThread[] = threadResults
      .filter((comments) => comments.length > 0)
      .map((comments) => ({ comments }));

    return new Response(JSON.stringify({ threads }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=120",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Failed to load HN comments", details: message }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }
}

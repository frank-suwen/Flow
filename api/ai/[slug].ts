// Single Vercel Serverless Function for all POST /api/ai/:slug routes (stays within Hobby 12-function limit).
import { POST as postSummarize } from "../../lib/ai/summarize";
import { POST as postExplain } from "../../lib/ai/explain";
import { POST as postMacroWrap } from "../../lib/ai/macro-wrap";
import { POST as postDailyQuestion } from "../../lib/ai/daily-question";
import { POST as postHfDailyPaper } from "../../lib/ai/hf-daily-paper";
import { POST as postNewsletterDailyPaper } from "../../lib/ai/newsletter-daily-paper";
import { POST as postPaperDeepRead } from "../../lib/ai/paper-deep-read";
import { POST as postPaperAssist } from "../../lib/ai/paper-assist";
import { POST as postImproveAnswer } from "../../lib/ai/improve-answer";

const HANDLERS: Record<string, (request: Request) => Promise<Response>> = {
  summarize: postSummarize,
  explain: postExplain,
  "macro-wrap": postMacroWrap,
  "daily-question": postDailyQuestion,
  "hf-daily-paper": postHfDailyPaper,
  "newsletter-daily-paper": postNewsletterDailyPaper,
  "paper-deep-read": postPaperDeepRead,
  "paper-assist": postPaperAssist,
  "improve-answer": postImproveAnswer,
};

function slugFromPathname(pathname: string): string | null {
  const base = "/api/ai/";
  if (!pathname.startsWith(base)) return null;
  const rest = pathname.slice(base.length).replace(/\/+$/, "");
  if (!rest || rest.includes("/")) return null;
  return rest;
}

export async function POST(request: Request): Promise<Response> {
  const slug = slugFromPathname(new URL(request.url).pathname);
  if (!slug) {
    return new Response(JSON.stringify({ error: "Invalid AI path" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  const handler = HANDLERS[slug];
  if (!handler) {
    return new Response(JSON.stringify({ error: "Unknown AI route", slug }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  return handler(request);
}

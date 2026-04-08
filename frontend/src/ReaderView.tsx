// FILE: frontend/src/ReaderView.tsx

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import renderMathInElement from "katex/contrib/auto-render";
import "katex/dist/katex.min.css";
import type { MergedItem } from "./App";
import { formatAbsolute, relativeTime } from "./App";
import {
  fetchComments,
  fetchEvaluate,
  fetchExplain,
  fetchHnComments,
  fetchImprovedAnswer,
  fetchRedditCommentsFromClient,
  fetchArticleTextAndHtml,
  fetchSummarize,
  fetchSummarizeComment,
  getHnCommentItemId,
  isRedditPostUrl,
  type CommentThread,
} from "./api";
import {
  loadImprovedAnswerCache,
  loadPaperDiveEntry,
  mergePaperDiveCache,
  saveImprovedAnswerCache,
} from "./storage";
import {
  extractAbstractPlainFromDescription,
  isBlogDeepDiveEligible,
  isPaperDeepDiveEligible,
  isThinBlogFeedDescription,
} from "./paperUtils";
import { PaperDeepDivePanel } from "./PaperDeepDivePanel";
import "./ReaderView.css";

type Props = {
  item: MergedItem;
  onBack: () => void;
  onDelete: () => void;
  onOpenOriginal: (url: string) => void;
};

/** Detect if string looks like HTML (has tags). */
function looksLikeHtml(s: string): boolean {
  return /<[a-z][\s\S]*>/i.test(s);
}

/** DOMPurify allowlist for RSS/article HTML (Medium/Netflix use figure, figcaption, h4). */
const readerArticleSanitizeConfig = {
  ALLOWED_TAGS: [
    "p",
    "br",
    "a",
    "ul",
    "ol",
    "li",
    "strong",
    "em",
    "b",
    "i",
    "blockquote",
    "code",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "img",
    "hr",
    "figure",
    "figcaption",
  ],
  ALLOWED_ATTR: ["href", "src", "alt"],
};

/** Sanitize server-returned article HTML (tables, divs, lists) for Full article block. */
const readerFullArticleSanitizeConfig = {
  ALLOWED_TAGS: [
    "p",
    "br",
    "a",
    "ul",
    "ol",
    "li",
    "strong",
    "em",
    "b",
    "i",
    "u",
    "blockquote",
    "code",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "img",
    "hr",
    "figure",
    "figcaption",
    "div",
    "span",
    "section",
    "article",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "caption",
    "colgroup",
    "col",
    "sub",
    "sup",
    "small",
  ],
  ALLOWED_ATTR: [
    "href",
    "src",
    "alt",
    "title",
    "name",
    "colspan",
    "rowspan",
    "scope",
    "width",
    "height",
    "loading",
  ],
};

/** Reddit escapes hyphens as \\- in markdown; show as plain -. */
function unescapeRedditHyphens(s: string): string {
  return s.replace(/\\-/g, "-");
}

/** Sanitize comment body for display (plain text or simple HTML). */
function sanitizeCommentBody(body: string): string {
  const unescaped = unescapeRedditHyphens(body);
  const withBr = unescaped.replace(/\n/g, "<br>");
  return DOMPurify.sanitize(withBr, {
    ALLOWED_TAGS: ["br", "p", "strong", "em", "a", "code", "pre", "blockquote", "ul", "ol", "li"],
    ALLOWED_ATTR: ["href"],
  });
}

/**
 * Strip the Reddit RSS footer from content.
 * Reddit RSS items end with: "submitted by /u/... [link] [comments]"
 * This appears as HTML with <a> tags, or as plain text.
 */
function stripRedditRssFooter(html: string): string {
  // Remove HTML version: "submitted by <a ...>/u/user</a> ... [link] ... [comments]"
  // The pattern starts with "submitted by" and ends with "[comments]" (or end of string)
  let cleaned = html.replace(
    /\s*submitted\s+by\s+.*?\[comments\]\s*(<\/a>)?\s*/gis,
    ""
  );
  // Also remove trailing &#32; (space entities) and leftover <br> tags at the end
  cleaned = cleaned.replace(/(\s|&#32;|<br\s*\/?>)*$/gi, "");
  return cleaned.trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

const MIN_COMMENT_CHARS_FOR_SUMMARIZE = 100;

function commentHtmlToPlainText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

type CommentSummaryState = {
  summary?: string;
  model?: string;
  loading?: boolean;
  error?: string | null;
};

function extractDailyQuestionFields(html: string): {
  category?: string;
  question: string;
  referenceAnswer: string;
} | null {
  const catMatch = html.match(/<p>\s*<strong>Category:\s*<\/strong>\s*([^<]+)<\/p>/i);
  const category = catMatch?.[1] ? stripTags(catMatch[1]).trim() : undefined;
  const qMatch = html.match(/<h3>\s*Question\s*<\/h3>\s*<p>([\s\S]*?)<\/p>/i);
  const aMatch = html.match(/<h3>\s*Reference Answer\s*<\/h3>\s*<p>([\s\S]*?)<\/p>/i);
  const question = qMatch?.[1] ? stripTags(qMatch[1]) : "";
  const referenceAnswer = aMatch?.[1] ? stripTags(aMatch[1]) : "";
  if (!question || !referenceAnswer) return null;
  return { category, question, referenceAnswer };
}

function renderMarkdownToHtml(markdown: string): string {
  const normalized = markdown
    // Some LLM outputs escape math delimiters; unescape before markdown parse so KaTeX can detect.
    .replace(/\\\$/g, "$")
    // Normalize over-escaped LaTeX commands often emitted in markdown.
    .replace(/\\\\([A-Za-z]+)/g, "\\$1");
  const parsed = marked.parse(normalized, { gfm: true, breaks: true });
  const html = typeof parsed === "string" ? parsed : "";
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "a",
      "ul",
      "ol",
      "li",
      "strong",
      "em",
      "b",
      "i",
      "blockquote",
      "code",
      "pre",
      "h1",
      "h2",
      "h3",
      "h4",
    ],
    ALLOWED_ATTR: ["href", "title"],
  });
}

export function ReaderView({ item, onBack, onDelete, onOpenOriginal }: Props) {
  const articleRef = useRef<HTMLElement | null>(null);
  const improvedAnswerRef = useRef<HTMLDivElement | null>(null);
  const [threads, setThreads] = useState<CommentThread[] | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentsRefreshTick, setCommentsRefreshTick] = useState(0);
  const [commentsRefreshedAt, setCommentsRefreshedAt] = useState<number | null>(null);
  const [showCommentsCacheHint, setShowCommentsCacheHint] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [summaryModel, setSummaryModel] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explanationModel, setExplanationModel] = useState<string | null>(null);
  const [explanationLoading, setExplanationLoading] = useState(false);
  const [explanationError, setExplanationError] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<string | null>(null);
  const [evaluationModel, setEvaluationModel] = useState<string | null>(null);
  const [evaluationLoading, setEvaluationLoading] = useState(false);
  const [evaluationError, setEvaluationError] = useState<string | null>(null);
  const [dailyAnswerVisible, setDailyAnswerVisible] = useState(false);
  const [improvedAnswer, setImprovedAnswer] = useState<string | null>(null);
  const [improvedAnswerModel, setImprovedAnswerModel] = useState<string | null>(null);
  const [improvedAnswerVisible, setImprovedAnswerVisible] = useState(false);
  const [improvedLoading, setImprovedLoading] = useState(false);
  const [improvedError, setImprovedError] = useState<string | null>(null);
  const [commentSummaries, setCommentSummaries] = useState<Record<string, CommentSummaryState>>({});
  const [blogInlineArticle, setBlogInlineArticle] = useState<
    | null
    | { status: "loading" }
    | { status: "ready"; text: string; html?: string }
    | { status: "error"; message: string }
  >(null);
  const [blogArticleFetchKey, setBlogArticleFetchKey] = useState(0);

  const isReddit = isRedditPostUrl(item.link);
  const isDailyQuestion = item.sourceId === "daily-interview-question";
  const hnCommentId = getHnCommentItemId(item.description);
  const isHackerNews = item.sourceName === "Hacker News" && hnCommentId != null;
  const canRefreshComments = isReddit || isHackerNews;

  const refreshComments = useCallback(() => {
    const now = Date.now();
    setShowCommentsCacheHint(
      commentsRefreshedAt != null && now - commentsRefreshedAt < 2 * 60 * 1000
    );
    setCommentsRefreshedAt(now);
    setCommentsRefreshTick((n) => n + 1);
  }, [commentsRefreshedAt]);

  useEffect(() => {
    if (!commentsRefreshedAt) return;
    const timer = window.setTimeout(() => {
      setCommentsRefreshedAt(null);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [commentsRefreshedAt]);

  useEffect(() => {
    setSummary(null);
    setSummaryModel(null);
    setSummaryError(null);
    setExplanation(null);
    setExplanationModel(null);
    setExplanationLoading(false);
    setExplanationError(null);
    setEvaluation(null);
    setEvaluationModel(null);
    setEvaluationLoading(false);
    setEvaluationError(null);
    setDailyAnswerVisible(false);
    setImprovedAnswer(null);
    setImprovedAnswerModel(null);
    setImprovedAnswerVisible(false);
    setImprovedLoading(false);
    setImprovedError(null);

    if (item.sourceId === "daily-interview-question") {
      const cached = loadImprovedAnswerCache(item.id);
      if (cached) setImprovedAnswer(cached);
    }
    setBlogInlineArticle(null);
    setBlogArticleFetchKey(0);
  }, [item.id]);

  useEffect(() => {
    setCommentSummaries({});
  }, [item.id, commentsRefreshTick]);

  useEffect(() => {
    if (isReddit) {
      let cancelled = false;
      setThreads(null);
      setCommentsLoading(true);
      setCommentsError(null);

      fetchComments(item.link)
        .then((res) => {
          if (!cancelled) {
            setThreads(res.threads ?? []);
            setCommentsLoading(false);
          }
        })
        .catch(() => {
          if (cancelled) return;
          fetchRedditCommentsFromClient(item.link)
            .then((res) => {
              if (!cancelled) {
                setThreads(res.threads ?? []);
                setCommentsLoading(false);
              }
            })
            .catch((err) => {
              if (!cancelled) {
                setCommentsError(
                  err instanceof Error ? err.message : "Could not load comments"
                );
                setThreads([]);
                setCommentsLoading(false);
              }
            });
        });

      return () => {
        cancelled = true;
      };
    }

    if (isHackerNews && hnCommentId) {
      let cancelled = false;
      setThreads(null);
      setCommentsLoading(true);
      setCommentsError(null);

      fetchHnComments(hnCommentId)
        .then((res) => {
          if (!cancelled) {
            setThreads(res.threads ?? []);
            setCommentsLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setCommentsError(
              err instanceof Error ? err.message : "Could not load comments"
            );
            setThreads([]);
            setCommentsLoading(false);
          }
        });

      return () => {
        cancelled = true;
      };
    }
  }, [isReddit, isHackerNews, hnCommentId, item.link, commentsRefreshTick]);

  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const target = event.target as Element | null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;

      const href = anchor.getAttribute("href")?.trim();
      if (!href || href.startsWith("#")) return;
      if (anchor.getAttribute("download") != null) return;

      event.preventDefault();
      onOpenOriginal(anchor.href);
    };

    root.addEventListener("click", onClick);
    return () => {
      root.removeEventListener("click", onClick);
    };
  }, [onOpenOriginal, item.id]);

  // Strip Reddit RSS footer and unescape \- so list bullets show as -
  const rawDescription = item.description
    ? (isReddit
        ? unescapeRedditHyphens(stripRedditRssFooter(item.description))
        : item.description)
    : "";
  const hasContent = rawDescription.trim().length > 0;
  const isHtml = hasContent && looksLikeHtml(rawDescription);
  const referenceMarker = /<hr>\s*<h3>\s*Reference Answer\s*<\/h3>/i;
  const markerMatch = isDailyQuestion && isHtml ? rawDescription.match(referenceMarker) : null;
  const hasDailyReferenceSection =
    Boolean(markerMatch?.index != null) &&
    (markerMatch?.index ?? -1) >= 0 &&
    (markerMatch?.index ?? -1) < rawDescription.length;
  const visibleRawDescription =
    hasDailyReferenceSection && markerMatch?.index != null
      ? rawDescription.slice(0, markerMatch.index)
      : rawDescription;
  const revealedRawDescription =
    hasDailyReferenceSection && markerMatch?.index != null
      ? rawDescription.slice(markerMatch.index)
      : rawDescription;
  const dailyFields = isDailyQuestion ? extractDailyQuestionFields(rawDescription) : null;

  const abstractPlainForDive = useMemo(
    () => extractAbstractPlainFromDescription(rawDescription),
    [rawDescription]
  );

  const blogDeepDiveEligible = !isDailyQuestion && isBlogDeepDiveEligible(item);
  const paperDeepDiveEligible = !isDailyQuestion && isPaperDeepDiveEligible(item) && hasContent;

  const wantsBlogFullArticle =
    blogDeepDiveEligible && (!hasContent || isThinBlogFeedDescription(rawDescription));

  useEffect(() => {
    if (!wantsBlogFullArticle) {
      setBlogInlineArticle(null);
      return;
    }
    let cancelled = false;
    const cached = loadPaperDiveEntry(item.id)?.articleExcerptPlain?.trim() ?? "";
    if (cached.length >= 80) {
      setBlogInlineArticle({ status: "ready", text: cached, html: undefined });
      return () => {
        cancelled = true;
      };
    }
    setBlogInlineArticle({ status: "loading" });
    fetchArticleTextAndHtml(item.link)
      .then(({ text, html }) => {
        if (cancelled) return;
        mergePaperDiveCache(item.id, {
          articleExcerptPlain: text,
          articleExcerptCachedAt: new Date().toISOString(),
        });
        setBlogInlineArticle({ status: "ready", text, html });
      })
      .catch((err) => {
        if (cancelled) return;
        setBlogInlineArticle({
          status: "error",
          message: err instanceof Error ? err.message : "Could not load article text",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [wantsBlogFullArticle, item.id, item.link, rawDescription, blogArticleFetchKey]);

  const sanitized = hasContent && isHtml
    ? DOMPurify.sanitize(visibleRawDescription, readerArticleSanitizeConfig)
    : hasContent
      ? visibleRawDescription.replace(/\n/g, "<br>")
      : "";

  const fullSanitized = hasContent && isHtml
    ? DOMPurify.sanitize(revealedRawDescription, readerArticleSanitizeConfig)
    : sanitized;
  const improvedAnswerHtml =
    improvedAnswer && improvedAnswerVisible && !improvedLoading
      ? renderMarkdownToHtml(improvedAnswer)
      : "";
  const evaluationHtml =
    evaluation && !evaluationLoading
      ? renderMarkdownToHtml(evaluation)
      : "";

  const evaluateSourceType = useMemo(() => {
    if (isReddit) return "reddit";
    if (isHackerNews) return "hackernews";
    if (paperDeepDiveEligible) return "paper";
    if (blogDeepDiveEligible) return "blog";
    return "";
  }, [isReddit, isHackerNews, paperDeepDiveEligible, blogDeepDiveEligible]);

  useLayoutEffect(() => {
    if (!improvedAnswer || !improvedAnswerVisible || improvedLoading || !improvedAnswerHtml) return;
    const el = improvedAnswerRef.current;
    if (!el) return;
    try {
      renderMathInElement(el, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
          { left: "\\[", right: "\\]", display: true },
        ],
        throwOnError: false,
        strict: false,
      });
    } catch {
      /* ignore KaTeX edge cases */
    }
  }, [improvedAnswer, improvedAnswerVisible, improvedLoading, improvedAnswerHtml]);

  return (
    <div className="reader">
      <article ref={articleRef} className="reader-article">
        <h1 className="reader-title">{item.title}</h1>
        <div className="reader-meta">
          <span>{item.sourceName}</span>
          {item.readMinutes != null && item.readMinutes > 0 && (
            <span>{item.readMinutes} min read</span>
          )}
          <time dateTime={item.publishedAt} title={formatAbsolute(item.publishedAt)}>
            {relativeTime(item.publishedAt)} · {formatAbsolute(item.publishedAt)}
          </time>
        </div>
        {hasContent && (
          <div
            className="reader-content"
            dangerouslySetInnerHTML={{ __html: sanitized }}
          />
        )}
        {!hasContent && blogDeepDiveEligible && (
          <p className="reader-blog-hint">
            No feed preview — Summarize loads the article from the link.
          </p>
        )}
        {wantsBlogFullArticle && blogInlineArticle?.status === "loading" && (
          <p className="reader-blog-hint" aria-live="polite">
            Loading full article…
          </p>
        )}
        {wantsBlogFullArticle && blogInlineArticle?.status === "error" && (
          <p className="reader-summarize-error" role="alert">
            {blogInlineArticle.message}{" "}
            <button
              type="button"
              className="reader-link-button"
              onClick={() => setBlogArticleFetchKey((k) => k + 1)}
            >
              Retry
            </button>
          </p>
        )}
        {wantsBlogFullArticle &&
          blogInlineArticle?.status === "ready" &&
          blogInlineArticle.text.trim().length > 0 && (
            <>
              <hr className="reader-full-article-sep" />
              <h2 className="reader-full-article-heading">Full article</h2>
              {blogInlineArticle.html?.trim() ? (
                <div
                  className="reader-content reader-full-article reader-full-article--html"
                  dangerouslySetInnerHTML={{
                    __html: DOMPurify.sanitize(blogInlineArticle.html, readerFullArticleSanitizeConfig),
                  }}
                />
              ) : (
                <div className="reader-content reader-full-article reader-full-article--plain">
                  {blogInlineArticle.text}
                </div>
              )}
            </>
          )}
        {hasContent && (
          <div className="reader-summarize-wrap">
            {isDailyQuestion && hasDailyReferenceSection ? (
              <>
                {!dailyAnswerVisible ? (
                  <button
                    type="button"
                    className="reader-summarize-btn"
                    onClick={() => setDailyAnswerVisible(true)}
                  >
                    Show reference answer
                  </button>
                ) : (
                  <div
                    className="reader-content"
                    dangerouslySetInnerHTML={{ __html: fullSanitized }}
                  />
                )}
                <button
                  type="button"
                  className="reader-summarize-btn"
                  onClick={() => {
                    if (improvedAnswer && !improvedAnswerVisible) {
                      setImprovedAnswerVisible(true);
                      return;
                    }
                    if (!dailyFields) {
                      setImprovedError("Could not parse question/answer payload.");
                      return;
                    }
                    setImprovedError(null);
                    setImprovedAnswer(null);
                    setImprovedAnswerModel(null);
                    setImprovedAnswerVisible(false);
                    setImprovedLoading(true);
                    fetchImprovedAnswer(
                      dailyFields.question,
                      dailyFields.referenceAnswer,
                      dailyFields.category
                    )
                      .then((res) => {
                        setImprovedAnswer(res.answer);
                        setImprovedAnswerModel(res.model ?? null);
                        setImprovedAnswerVisible(true);
                        saveImprovedAnswerCache(item.id, res.answer);
                        setImprovedLoading(false);
                      })
                      .catch((err) => {
                        setImprovedError(err instanceof Error ? err.message : "Could not generate improved answer");
                        setImprovedLoading(false);
                      });
                  }}
                  disabled={improvedLoading}
                  aria-busy={improvedLoading}
                >
                  {improvedLoading
                    ? "Generating…"
                    : improvedAnswer && !improvedAnswerVisible
                      ? "Show better answer"
                      : "Generate better answer"}
                </button>
                {improvedError && (
                  <p className="reader-summarize-error" role="alert">
                    {improvedError}
                  </p>
                )}
                {improvedAnswer && improvedAnswerVisible && !improvedLoading && (
                  <div className="reader-summary" aria-label="Improved answer">
                    <h3 className="reader-summary-title">Improved Answer</h3>
                    {improvedAnswerModel && (
                      <p className="reader-summary-model">Generated by {improvedAnswerModel}</p>
                    )}
                    <div
                      ref={improvedAnswerRef}
                      className="reader-summary-rich reader-summary-rich--math"
                      dangerouslySetInnerHTML={{ __html: improvedAnswerHtml }}
                    />
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="reader-action-row">
                  <button
                    type="button"
                    className="reader-summarize-btn"
                    onClick={() => {
                      setSummaryError(null);
                      setSummary(null);
                      setSummaryModel(null);
                      setExplanation(null);
                      setExplanationModel(null);
                      setExplanationError(null);
                      setExplanationLoading(false);
                      setSummaryLoading(true);
                      fetchSummarize(item.title, rawDescription, item.link)
                        .then((res) => {
                          setSummary(res.summary);
                          setSummaryModel(res.model ?? null);
                          setSummaryLoading(false);
                        })
                        .catch((err) => {
                          setSummaryError(err instanceof Error ? err.message : "Could not summarize");
                          setSummaryLoading(false);
                        });
                    }}
                    disabled={summaryLoading}
                    aria-busy={summaryLoading}
                  >
                    {summaryLoading ? "Summarizing…" : "Summarize"}
                  </button>
                  <button
                    type="button"
                    className="reader-summarize-btn"
                    onClick={() => {
                      setEvaluationError(null);
                      setEvaluation(null);
                      setEvaluationModel(null);
                      setEvaluationLoading(true);
                      fetchEvaluate(item.title, rawDescription, evaluateSourceType)
                        .then((res) => {
                          setEvaluation(res.evaluation);
                          setEvaluationModel(res.model ?? null);
                          setEvaluationLoading(false);
                        })
                        .catch((err) => {
                          setEvaluationError(err instanceof Error ? err.message : "Could not evaluate");
                          setEvaluationLoading(false);
                        });
                    }}
                    disabled={evaluationLoading}
                    aria-busy={evaluationLoading}
                  >
                    {evaluationLoading ? "Evaluating…" : "Evaluate"}
                  </button>
                </div>
                {summaryError && (
                  <p className="reader-summarize-error" role="alert">
                    {summaryError}
                  </p>
                )}
                {evaluationError && (
                  <p className="reader-summarize-error" role="alert">
                    {evaluationError}
                  </p>
                )}
                {summary && !summaryLoading && (
                  <>
                    <div className="reader-summary" aria-label="AI summary">
                      <h3 className="reader-summary-title">Summary</h3>
                      {summaryModel && (
                        <p className="reader-summary-model">Generated by {summaryModel}</p>
                      )}
                      <p className="reader-summary-text">{summary}</p>
                    </div>
                    <button
                      type="button"
                      className="reader-summarize-btn"
                      onClick={() => {
                        if (!summary) return;
                        setExplanationError(null);
                        setExplanation(null);
                        setExplanationModel(null);
                        setExplanationLoading(true);
                        fetchExplain(item.title, summary)
                          .then((res) => {
                            setExplanation(res.explanation);
                            setExplanationModel(res.model ?? null);
                            setExplanationLoading(false);
                          })
                          .catch((err) => {
                            setExplanationError(err instanceof Error ? err.message : "Could not explain");
                            setExplanationLoading(false);
                          });
                      }}
                      disabled={explanationLoading}
                      aria-busy={explanationLoading}
                    >
                      {explanationLoading ? "Explaining…" : "Explain simply"}
                    </button>
                    {explanationError && (
                      <p className="reader-summarize-error" role="alert">
                        {explanationError}
                      </p>
                    )}
                    {explanation && !explanationLoading && (
                      <div className="reader-summary" aria-label="Simple explanation">
                        <h3 className="reader-summary-title">Simple Explanation</h3>
                        {explanationModel && (
                          <p className="reader-summary-model">Generated by {explanationModel}</p>
                        )}
                        <p className="reader-summary-text">{explanation}</p>
                      </div>
                    )}
                  </>
                )}
                {evaluation && !evaluationLoading && (
                  <div className="reader-summary" aria-label="AI evaluation">
                    <h3 className="reader-summary-title">Evaluation</h3>
                    {evaluationModel && (
                      <p className="reader-summary-model">Generated by {evaluationModel}</p>
                    )}
                    <div
                      className="reader-summary-rich"
                      dangerouslySetInnerHTML={{ __html: evaluationHtml }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {!hasContent && blogDeepDiveEligible && (
          <div className="reader-summarize-wrap">
            <div className="reader-action-row">
              <button
                type="button"
                className="reader-summarize-btn"
                onClick={() => {
                  setSummaryError(null);
                  setSummary(null);
                  setSummaryModel(null);
                  setExplanation(null);
                  setExplanationModel(null);
                  setExplanationError(null);
                  setExplanationLoading(false);
                  setSummaryLoading(true);
                  fetchSummarize(item.title, rawDescription, item.link)
                    .then((res) => {
                      setSummary(res.summary);
                      setSummaryModel(res.model ?? null);
                      setSummaryLoading(false);
                    })
                    .catch((err) => {
                      setSummaryError(err instanceof Error ? err.message : "Could not summarize");
                      setSummaryLoading(false);
                    });
                }}
                disabled={summaryLoading}
                aria-busy={summaryLoading}
              >
                {summaryLoading ? "Summarizing…" : "Summarize"}
              </button>
              <button
                type="button"
                className="reader-summarize-btn"
                onClick={() => {
                  setEvaluationError(null);
                  setEvaluation(null);
                  setEvaluationModel(null);
                  setEvaluationLoading(true);
                  fetchEvaluate(item.title, rawDescription, evaluateSourceType)
                    .then((res) => {
                      setEvaluation(res.evaluation);
                      setEvaluationModel(res.model ?? null);
                      setEvaluationLoading(false);
                    })
                    .catch((err) => {
                      setEvaluationError(err instanceof Error ? err.message : "Could not evaluate");
                      setEvaluationLoading(false);
                    });
                }}
                disabled={evaluationLoading}
                aria-busy={evaluationLoading}
              >
                {evaluationLoading ? "Evaluating…" : "Evaluate"}
              </button>
            </div>
            {summaryError && (
              <p className="reader-summarize-error" role="alert">
                {summaryError}
              </p>
            )}
            {evaluationError && (
              <p className="reader-summarize-error" role="alert">
                {evaluationError}
              </p>
            )}
            {summary && !summaryLoading && (
              <>
                <div className="reader-summary" aria-label="AI summary">
                  <h3 className="reader-summary-title">Summary</h3>
                  {summaryModel && (
                    <p className="reader-summary-model">Generated by {summaryModel}</p>
                  )}
                  <p className="reader-summary-text">{summary}</p>
                </div>
                <button
                  type="button"
                  className="reader-summarize-btn"
                  onClick={() => {
                    if (!summary) return;
                    setExplanationError(null);
                    setExplanation(null);
                    setExplanationModel(null);
                    setExplanationLoading(true);
                    fetchExplain(item.title, summary)
                      .then((res) => {
                        setExplanation(res.explanation);
                        setExplanationModel(res.model ?? null);
                        setExplanationLoading(false);
                      })
                      .catch((err) => {
                        setExplanationError(err instanceof Error ? err.message : "Could not explain");
                        setExplanationLoading(false);
                      });
                  }}
                  disabled={explanationLoading}
                  aria-busy={explanationLoading}
                >
                  {explanationLoading ? "Explaining…" : "Explain simply"}
                </button>
                {explanationError && (
                  <p className="reader-summarize-error" role="alert">
                    {explanationError}
                  </p>
                )}
                {explanation && !explanationLoading && (
                  <div className="reader-summary" aria-label="Simple explanation">
                    <h3 className="reader-summary-title">Simple Explanation</h3>
                    {explanationModel && (
                      <p className="reader-summary-model">Generated by {explanationModel}</p>
                    )}
                    <p className="reader-summary-text">{explanation}</p>
                  </div>
                )}
              </>
            )}
            {evaluation && !evaluationLoading && (
              <div className="reader-summary" aria-label="AI evaluation">
                <h3 className="reader-summary-title">Evaluation</h3>
                {evaluationModel && (
                  <p className="reader-summary-model">Generated by {evaluationModel}</p>
                )}
                <div
                  className="reader-summary-rich"
                  dangerouslySetInnerHTML={{ __html: evaluationHtml }}
                />
              </div>
            )}
          </div>
        )}
        {!hasContent && !blogDeepDiveEligible && (
          <p className="reader-no-content">
            No preview.{" "}
            <button
              type="button"
              className="reader-link-button"
              onClick={() => onOpenOriginal(item.link)}
            >
              Open original article
            </button>
          </p>
        )}
        {paperDeepDiveEligible && (
          <PaperDeepDivePanel
            item={item}
            abstractPlain={abstractPlainForDive}
            summary={summary}
            variant="paper"
          />
        )}
        {blogDeepDiveEligible && (
          <PaperDeepDivePanel
            item={item}
            abstractPlain={abstractPlainForDive}
            summary={summary}
            variant="blog"
          />
        )}
        {(isReddit || isHackerNews) && (
          <section className="reader-comments" aria-label="Top comments">
            <div className="reader-comments-head">
              <h2 className="reader-comments-title">Top comments</h2>
              {canRefreshComments && (
                <button
                  type="button"
                  className="reader-comments-refresh"
                  onClick={refreshComments}
                  disabled={commentsLoading}
                  aria-busy={commentsLoading}
                >
                  {commentsLoading ? "Refreshing…" : "Refresh comments"}
                </button>
              )}
            </div>
            {(showCommentsCacheHint || commentsRefreshedAt) && (
              <p className="reader-comments-note">
                {showCommentsCacheHint
                  ? "Comments are cached for up to 2 minutes, so refresh may show the same result during that window."
                  : ""}
                {commentsRefreshedAt
                  ? showCommentsCacheHint
                    ? " Refreshed just now."
                    : "Refreshed just now."
                  : ""}
              </p>
            )}
            {commentsLoading && <p className="reader-comments-loading">Loading comments…</p>}
            {commentsError && !commentsLoading && (
              <div className="reader-comments-error">
                <p>
                  {isReddit
                    ? "Comments aren’t available here. Reddit often blocks in-app comment loading when you’re using the app from a browser."
                    : "Could not load Hacker News comments."}
                </p>
                <button
                  type="button"
                  className="reader-link-button"
                  onClick={() =>
                    onOpenOriginal(
                      isHackerNews && hnCommentId
                        ? `https://news.ycombinator.com/item?id=${hnCommentId}`
                        : item.link
                    )
                  }
                >
                  {isReddit ? "Open on Reddit to view comments" : "Open on Hacker News to view comments"}
                </button>
              </div>
            )}
            {!commentsLoading && !commentsError && threads && threads.length === 0 && (
              <p className="reader-comments-empty">
                No comments yet, or cache still shows the previous state. Try again in ~2 minutes.
              </p>
            )}
            {!commentsLoading && threads && threads.length > 0 && (() => {
              const hasNestedReplies = threads.some(
                (t) => t.comments.length > 1 || t.comments.some((c) => (c.depth ?? 0) > 0)
              );
              return (
                <>
                  {isReddit && !hasNestedReplies && (
                    <p className="reader-comments-flat-hint">
                      Top-level comments only. Nested replies aren’t available from this server—open on Reddit for full threads.
                    </p>
                  )}
                  <div className="reader-threads">
                {threads.map((thread, threadIdx) => (
                  <section key={threadIdx} className="reader-thread" aria-label={`Thread ${threadIdx + 1}`}>
                    {thread.comments.map((c, i) => (
                      <div
                        key={i}
                        className={`reader-comment reader-comment--depth-${c.depth ?? 0}`}
                        data-depth={c.depth ?? 0}
                        style={{ marginLeft: (c.depth ?? 0) * 24 }}
                      >
                        {(c.author || c.score > 0) && (
                          <div className="reader-comment-meta">
                            {c.author && (
                              <span className="reader-comment-author">{c.author}</span>
                            )}
                            {c.score > 0 && (
                              <span className="reader-comment-score">{c.score} pts</span>
                            )}
                          </div>
                        )}
                        <div
                          className="reader-comment-body"
                          dangerouslySetInnerHTML={{ __html: sanitizeCommentBody(c.body) }}
                        />
                        {(() => {
                          const plain = commentHtmlToPlainText(c.body);
                          const commentKey = `t${threadIdx}-c${i}`;
                          const cs = commentSummaries[commentKey];
                          if (plain.length < MIN_COMMENT_CHARS_FOR_SUMMARIZE) return null;
                          return (
                            <div className="reader-comment-summarize-wrap">
                              <button
                                type="button"
                                className="reader-comment-summarize-btn"
                                disabled={Boolean(cs?.loading)}
                                aria-busy={Boolean(cs?.loading)}
                                onClick={() => {
                                  setCommentSummaries((prev) => ({
                                    ...prev,
                                    [commentKey]: { ...prev[commentKey], loading: true, error: null },
                                  }));
                                  fetchSummarizeComment(item.title, plain)
                                    .then((res) => {
                                      setCommentSummaries((prev) => ({
                                        ...prev,
                                        [commentKey]: {
                                          summary: res.summary,
                                          model: res.model,
                                          loading: false,
                                          error: null,
                                        },
                                      }));
                                    })
                                    .catch((err) => {
                                      setCommentSummaries((prev) => ({
                                        ...prev,
                                        [commentKey]: {
                                          loading: false,
                                          error:
                                            err instanceof Error ? err.message : "Could not summarize",
                                        },
                                      }));
                                    });
                                }}
                              >
                                {cs?.loading ? "Summarizing…" : "Summarize comment"}
                              </button>
                              {cs?.error && (
                                <p className="reader-comment-summary-error" role="alert">
                                  {cs.error}
                                </p>
                              )}
                              {cs?.summary && !cs.loading && (
                                <div className="reader-comment-summary" aria-label="Comment summary">
                                  <p className="reader-comment-summary-title">Summary</p>
                                  {cs.model && (
                                    <p className="reader-summary-model">Generated by {cs.model}</p>
                                  )}
                                  <p className="reader-comment-summary-text">{cs.summary}</p>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    ))}
                  </section>
                ))}
                  </div>
                </>
              );
            })()}
          </section>
        )}
      </article>
      <div className="reader-bottom-actions" role="toolbar" aria-label="Reader actions">
        <div className="reader-bottom-actions-inner">
          <button type="button" className="reader-bottom-btn reader-bottom-btn--ghost" onClick={onBack}>
            Back
          </button>
          <button
            type="button"
            className="reader-bottom-btn reader-bottom-btn--primary"
            onClick={() => onOpenOriginal(item.link)}
          >
            Open original
          </button>
          <button
            type="button"
            className="reader-bottom-btn reader-bottom-btn--danger"
            onClick={onDelete}
            aria-label="Remove this feed item"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

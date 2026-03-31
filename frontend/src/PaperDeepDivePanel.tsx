// FILE: frontend/src/PaperDeepDivePanel.tsx

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import renderMathInElement from "katex/contrib/auto-render";
import type { MergedItem } from "./App";
import {
  fetchArticleExcerpt,
  fetchPaperAssistChat,
  fetchPaperAssistPreset,
  fetchPaperAssistTerm,
  fetchPaperDeepRead,
  type DeepDiveContentMode,
  type PaperAssistChatMessage,
  type PaperAssistPreset,
} from "./api";
import {
  clearPaperDiveChat,
  loadPaperDiveEntry,
  mergePaperDiveCache,
  type PaperDiveChatMessage,
} from "./storage";
import "./PaperDeepDivePanel.css";

type Props = {
  item: MergedItem;
  abstractPlain: string;
  summary: string | null;
  variant?: DeepDiveContentMode;
};

function renderMarkdownToHtml(markdown: string): string {
  const parsed = marked.parse(markdown, { gfm: true, breaks: true });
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

const PRESETS_PAPER: { id: PaperAssistPreset; label: string }[] = [
  { id: "novelty", label: "What’s novel?" },
  { id: "assumptions", label: "Key assumptions" },
  { id: "reproduce", label: "What’s needed to reproduce?" },
];

const PRESETS_BLOG: { id: PaperAssistPreset; label: string }[] = [
  { id: "novelty", label: "What’s new?" },
  { id: "assumptions", label: "Prerequisites / constraints" },
  { id: "reproduce", label: "Operational takeaway" },
];

const MIN_GROUNDING_CHARS = 100;

export function PaperDeepDivePanel({ item, abstractPlain, summary, variant = "paper" }: Props) {
  const deepReadRef = useRef<HTMLDivElement | null>(null);
  const nextStepsRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<HTMLDivElement | null>(null);

  const [deepReadMd, setDeepReadMd] = useState<string | null>(null);
  const [nextStepsMd, setNextStepsMd] = useState<string | null>(null);
  const [deepModel, setDeepModel] = useState<string | null>(null);
  const [deepEvidenceNote, setDeepEvidenceNote] = useState<string | null>(null);
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState<string | null>(null);

  const [presetAnswers, setPresetAnswers] = useState<Partial<Record<PaperAssistPreset, string>>>({});
  const [presetModels, setPresetModels] = useState<Partial<Record<PaperAssistPreset, string>>>({});
  const [presetEvidenceNotes, setPresetEvidenceNotes] = useState<Partial<Record<PaperAssistPreset, string>>>({});
  const [presetLoading, setPresetLoading] = useState<PaperAssistPreset | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);

  const [termAnswer, setTermAnswer] = useState<string | null>(null);
  const [termModel, setTermModel] = useState<string | null>(null);
  const [termEvidenceNote, setTermEvidenceNote] = useState<string | null>(null);
  const [termLoading, setTermLoading] = useState(false);
  const [termError, setTermError] = useState<string | null>(null);
  const [capturedTerm, setCapturedTerm] = useState("");

  const [chatMessages, setChatMessages] = useState<PaperDiveChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatEvidenceNote, setChatEvidenceNote] = useState<string | null>(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [excerptPlain, setExcerptPlain] = useState("");
  const [excerptLoading, setExcerptLoading] = useState(false);
  const [excerptError, setExcerptError] = useState<string | null>(null);

  const effectiveAbstract =
    variant === "paper"
      ? abstractPlain
      : abstractPlain.trim().length >= MIN_GROUNDING_CHARS
        ? abstractPlain
        : excerptPlain;

  const PRESETS = variant === "blog" ? PRESETS_BLOG : PRESETS_PAPER;

  const baseParams = useCallback(() => {
    const b = {
      title: item.title,
      abstractPlain: effectiveAbstract,
      ...(summary?.trim() ? { summary: summary.trim() } : {}),
    };
    if (variant === "blog") {
      return { ...b, contentMode: "blog" as const, articleUrl: item.link };
    }
    return b;
  }, [item.title, item.link, effectiveAbstract, summary, variant]);

  useEffect(() => {
    setDeepReadMd(null);
    setNextStepsMd(null);
    setDeepModel(null);
    setDeepEvidenceNote(null);
    setDeepError(null);
    setPresetAnswers({});
    setPresetModels({});
    setPresetEvidenceNotes({});
    setPresetError(null);
    setTermAnswer(null);
    setTermModel(null);
    setTermEvidenceNote(null);
    setTermError(null);
    setCapturedTerm("");
    setChatEvidenceNote(null);
    setChatError(null);
    setChatInput("");

    const cached = loadPaperDiveEntry(item.id);
    if (cached) {
      if (cached.deepReadMarkdown) setDeepReadMd(cached.deepReadMarkdown);
      if (cached.nextStepsMarkdown) setNextStepsMd(cached.nextStepsMarkdown);
      if (cached.model) setDeepModel(cached.model);
      if (cached.presets) {
        const ans: Partial<Record<PaperAssistPreset, string>> = {};
        const mods: Partial<Record<PaperAssistPreset, string>> = {};
        for (const p of PRESETS) {
          const e = cached.presets?.[p.id];
          if (e?.text) ans[p.id] = e.text;
          if (e?.model) mods[p.id] = e.model;
        }
        setPresetAnswers(ans);
        setPresetModels(mods);
      }
      if (cached.chatMessages?.length) setChatMessages(cached.chatMessages);
      else setChatMessages([]);
    } else {
      setChatMessages([]);
    }
  }, [item.id]);

  useEffect(() => {
    if (variant !== "blog") {
      setExcerptPlain("");
      setExcerptLoading(false);
      setExcerptError(null);
      return;
    }
    let cancelled = false;
    const fromFeed = abstractPlain.trim().length >= MIN_GROUNDING_CHARS;
    if (fromFeed) {
      setExcerptPlain("");
      setExcerptLoading(false);
      setExcerptError(null);
      return () => {
        cancelled = true;
      };
    }
    const cached = loadPaperDiveEntry(item.id);
    const cachedEx = cached?.articleExcerptPlain?.trim() ?? "";
    if (cachedEx) {
      setExcerptPlain(cachedEx);
      setExcerptLoading(false);
      setExcerptError(null);
      return () => {
        cancelled = true;
      };
    }
    setExcerptLoading(true);
    setExcerptError(null);
    fetchArticleExcerpt(item.link)
      .then((text) => {
        if (cancelled) return;
        setExcerptPlain(text);
        setExcerptLoading(false);
        mergePaperDiveCache(item.id, {
          articleExcerptPlain: text,
          articleExcerptCachedAt: new Date().toISOString(),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setExcerptError(err instanceof Error ? err.message : "Could not load article text");
        setExcerptLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [variant, item.id, item.link, abstractPlain]);

  useEffect(() => {
    const onSelectionChange = () => {
      const text = window.getSelection()?.toString().trim() ?? "";
      if (text.length >= 2 && text.length <= 120) {
        setCapturedTerm(text);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  const deepHtml = deepReadMd ? renderMarkdownToHtml(deepReadMd) : "";
  const nextHtml = nextStepsMd ? renderMarkdownToHtml(nextStepsMd) : "";
  const termHtml = termAnswer ? renderMarkdownToHtml(termAnswer) : "";

  useLayoutEffect(() => {
    if (!deepHtml || !deepReadRef.current) return;
    try {
      renderMathInElement(deepReadRef.current, {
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
      /* ignore */
    }
  }, [deepHtml, deepReadMd]);

  useLayoutEffect(() => {
    if (!nextHtml || !nextStepsRef.current) return;
    try {
      renderMathInElement(nextStepsRef.current, {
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
      /* ignore */
    }
  }, [nextHtml, nextStepsMd]);

  useLayoutEffect(() => {
    if (!termHtml || !termRef.current) return;
    try {
      renderMathInElement(termRef.current, {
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
      /* ignore */
    }
  }, [termHtml, termAnswer]);

  const runDeepRead = () => {
    setDeepError(null);
    setDeepLoading(true);
    fetchPaperDeepRead({
      ...baseParams(),
      ...(variant === "paper" ? { link: item.link } : {}),
    })
      .then((res) => {
        setDeepReadMd(res.deepReadMarkdown);
        setNextStepsMd(res.nextStepsMarkdown);
        setDeepModel(res.model ?? null);
        setDeepEvidenceNote(res.evidenceNote ?? null);
        mergePaperDiveCache(item.id, {
          deepReadMarkdown: res.deepReadMarkdown,
          nextStepsMarkdown: res.nextStepsMarkdown,
          model: res.model,
        });
        setDeepLoading(false);
      })
      .catch((err) => {
        setDeepError(err instanceof Error ? err.message : "Deep read failed");
        setDeepLoading(false);
      });
  };

  const runPreset = (preset: PaperAssistPreset) => {
    setPresetError(null);
    setPresetLoading(preset);
    fetchPaperAssistPreset({ ...baseParams(), preset })
      .then((res) => {
        setPresetAnswers((prev) => ({ ...prev, [preset]: res.answer }));
        setPresetModels((prev) => ({ ...prev, [preset]: res.model ?? "" }));
        setPresetEvidenceNotes((prev) => ({ ...prev, [preset]: res.evidenceNote ?? "" }));
        const cached = loadPaperDiveEntry(item.id);
        mergePaperDiveCache(item.id, {
          presets: {
            ...cached?.presets,
            [preset]: { text: res.answer, model: res.model, cachedAt: new Date().toISOString() },
          },
        });
        setPresetLoading(null);
      })
      .catch((err) => {
        setPresetError(err instanceof Error ? err.message : "Request failed");
        setPresetLoading(null);
      });
  };

  const explainSelection = () => {
    const live = window.getSelection()?.toString().trim() ?? "";
    const text = (live.length >= 2 && live.length <= 120) ? live : capturedTerm;
    if (text.length < 2 || text.length > 120) {
      setTermError(
        variant === "blog"
          ? "Select 2–120 characters in the preview or summary above, then try again."
          : "Select 2–120 characters in the article text, then try again."
      );
      return;
    }
    setTermError(null);
    setTermLoading(true);
    setCapturedTerm("");
    const context = effectiveAbstract.slice(0, 2000);
    fetchPaperAssistTerm({
      ...baseParams(),
      term: text,
      context,
    })
      .then((res) => {
        setTermAnswer(res.answer);
        setTermModel(res.model ?? null);
        setTermEvidenceNote(res.evidenceNote ?? null);
        setTermLoading(false);
      })
      .catch((err) => {
        setTermError(err instanceof Error ? err.message : "Request failed");
        setTermLoading(false);
      });
  };

  const sendChat = () => {
    const q = chatInput.trim();
    if (!q || chatLoading) return;
    setChatError(null);
    const prevMsgs = chatMessages;
    const nextMsgs: PaperAssistChatMessage[] = [...prevMsgs, { role: "user", content: q }];
    setChatMessages(nextMsgs);
    setChatInput("");
    setChatLoading(true);
    fetchPaperAssistChat({ ...baseParams(), messages: nextMsgs })
      .then((res) => {
        const withAssistant: PaperAssistChatMessage[] = [
          ...nextMsgs,
          { role: "assistant", content: res.answer },
        ];
        setChatMessages(withAssistant);
        setChatEvidenceNote(res.evidenceNote ?? null);
        mergePaperDiveCache(item.id, { chatMessages: withAssistant });
        setChatLoading(false);
      })
      .catch((err) => {
        setChatError(err instanceof Error ? err.message : "Chat failed");
        setChatMessages(prevMsgs);
        setChatLoading(false);
      });
  };

  const clearChat = () => {
    clearPaperDiveChat(item.id);
    setChatMessages([]);
    setChatEvidenceNote(null);
    setChatError(null);
  };

  if (variant === "paper" && !abstractPlain.trim()) {
    return (
      <section className="reader-paper-dive" aria-label="Deep dive">
        <h2 className="reader-paper-dive-title">Deep dive</h2>
        <p className="reader-paper-dive-empty">No abstract text is available for this item.</p>
      </section>
    );
  }

  if (variant === "blog" && excerptLoading && !effectiveAbstract.trim()) {
    return (
      <section className="reader-paper-dive" aria-label="Deep dive">
        <h2 className="reader-paper-dive-title">Deep dive</h2>
        <p className="reader-paper-dive-hint">Loading article text for AI tools…</p>
      </section>
    );
  }

  if (variant === "blog" && excerptError && !effectiveAbstract.trim()) {
    return (
      <section className="reader-paper-dive" aria-label="Deep dive">
        <h2 className="reader-paper-dive-title">Deep dive</h2>
        <p className="reader-summarize-error" role="alert">
          {excerptError}
        </p>
      </section>
    );
  }

  return (
    <section className="reader-paper-dive" aria-label="Deep dive">
      <h2 className="reader-paper-dive-title">Deep dive</h2>

      <div className="reader-paper-dive-block">
        <button
          type="button"
          className="reader-summarize-btn reader-paper-dive-primary"
          onClick={runDeepRead}
          disabled={deepLoading}
          aria-busy={deepLoading}
        >
          {deepLoading ? "Generating…" : "Generate deep read"}
        </button>
        {deepError && (
          <p className="reader-summarize-error" role="alert">
            {deepError}
          </p>
        )}
        {deepReadMd && (
          <div className="reader-summary reader-paper-dive-section" aria-label="Deep read analysis">
            <h3 className="reader-summary-title">Analysis</h3>
            {deepModel && <p className="reader-summary-model">Generated by {deepModel}</p>}
            {deepEvidenceNote && <p className="reader-summary-model">{deepEvidenceNote}</p>}
            <div
              ref={deepReadRef}
              className="reader-summary-rich reader-summary-rich--math"
              dangerouslySetInnerHTML={{ __html: deepHtml }}
            />
          </div>
        )}
        {nextStepsMd && (
          <div className="reader-summary reader-paper-dive-section" aria-label="Next steps">
            <h3 className="reader-summary-title">Next steps for learning</h3>
            {deepModel && <p className="reader-summary-model">Generated by {deepModel}</p>}
            <div
              ref={nextStepsRef}
              className="reader-summary-rich reader-summary-rich--math"
              dangerouslySetInnerHTML={{ __html: nextHtml }}
            />
          </div>
        )}
      </div>

      <div className="reader-paper-dive-block">
        <h3 className="reader-paper-dive-subtitle">Quick questions</h3>
        <div className="reader-paper-dive-chips">
          {PRESETS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="reader-paper-dive-chip"
              onClick={() => runPreset(id)}
              disabled={presetLoading !== null}
              aria-busy={presetLoading === id}
            >
              {presetLoading === id ? "…" : label}
            </button>
          ))}
        </div>
        {presetError && (
          <p className="reader-summarize-error" role="alert">
            {presetError}
          </p>
        )}
        {PRESETS.map(({ id }) =>
          presetAnswers[id] ? (
            <div key={id} className="reader-summary reader-paper-dive-preset-out" aria-label={id}>
              <h4 className="reader-paper-dive-preset-title">{PRESETS.find((p) => p.id === id)?.label}</h4>
              {presetModels[id] && <p className="reader-summary-model">Generated by {presetModels[id]}</p>}
              {presetEvidenceNotes[id] && <p className="reader-summary-model">{presetEvidenceNotes[id]}</p>}
              <p className="reader-summary-text">{presetAnswers[id]}</p>
            </div>
          ) : null
        )}
      </div>

      <div className="reader-paper-dive-block">
        <h3 className="reader-paper-dive-subtitle">Term in context</h3>
        <p className="reader-paper-dive-hint">
          {variant === "blog"
            ? "Select a phrase in the preview or summary above, then tap the button."
            : "Select a phrase in the article above, then tap the button."}
        </p>
        {capturedTerm && !termLoading && (
          <div className="reader-paper-dive-captured-term">
            <span className="reader-paper-dive-captured-term-text">"{capturedTerm}"</span>
            <button
              type="button"
              className="reader-paper-dive-captured-term-clear"
              onClick={() => setCapturedTerm("")}
              aria-label="Clear selection"
            >
              ×
            </button>
          </div>
        )}
        <button
          type="button"
          className="reader-summarize-btn"
          onClick={explainSelection}
          disabled={termLoading}
          aria-busy={termLoading}
        >
          {termLoading ? "Explaining…" : capturedTerm ? `Explain "${capturedTerm.length > 24 ? capturedTerm.slice(0, 22) + "…" : capturedTerm}"` : "Explain selection"}
        </button>
        {termError && (
          <p className="reader-summarize-error" role="alert">
            {termError}
          </p>
        )}
        {termAnswer && (
          <div className="reader-summary" aria-label="Term explanation">
            {termModel && <p className="reader-summary-model">Generated by {termModel}</p>}
            {termEvidenceNote && <p className="reader-summary-model">{termEvidenceNote}</p>}
            <div
              ref={termRef}
              className="reader-summary-rich reader-summary-rich--math"
              dangerouslySetInnerHTML={{ __html: termHtml }}
            />
          </div>
        )}
      </div>

      <div className="reader-paper-dive-block reader-paper-dive-chat-block">
        <div className="reader-paper-dive-chat-head">
          <h3 className="reader-paper-dive-subtitle">
            {variant === "blog" ? "Ask about this article" : "Ask about this paper"}
          </h3>
          <button type="button" className="reader-paper-dive-clear-chat" onClick={clearChat}>
            Clear chat
          </button>
        </div>
        <div className="reader-paper-dive-chat-log" role="log" aria-live="polite">
          {chatMessages.map((m, i) => (
            <div
              key={`${i}-${m.role}`}
              className={`reader-paper-dive-chat-bubble reader-paper-dive-chat-bubble--${m.role}`}
            >
              {m.content}
            </div>
          ))}
          {chatLoading && <div className="reader-paper-dive-chat-loading">Thinking…</div>}
        </div>
        {chatError && (
          <p className="reader-summarize-error" role="alert">
            {chatError}
          </p>
        )}
        {chatEvidenceNote && <p className="reader-summary-model">{chatEvidenceNote}</p>}
        <div className="reader-paper-dive-chat-input-row">
          <input
            type="text"
            className="reader-paper-dive-chat-input"
            placeholder="Ask a follow-up question…"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") sendChat();
            }}
            disabled={chatLoading}
            aria-label="Follow-up question"
          />
          <button
            type="button"
            className="reader-summarize-btn"
            onClick={sendChat}
            disabled={chatLoading || !chatInput.trim()}
          >
            Send
          </button>
        </div>
      </div>
    </section>
  );
}

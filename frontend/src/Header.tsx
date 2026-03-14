// FILE: frontend/src/Header.tsx

import "./Header.css";

function RefreshIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M23 4v6h-6" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  );
}

type Props = {
  storyCount: number;
  onRefresh: () => void;
  loading: boolean;
  lastRefreshedAt: number | null;
  refreshNotice: string | null;
  refreshSummary: {
    updated: number;
    cached: number;
    skipped: number;
    failed: number;
  } | null;
};

function relativeSince(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

export function Header({ storyCount, onRefresh, loading, lastRefreshedAt, refreshNotice, refreshSummary }: Props) {
  const refreshText = loading
    ? "Refreshing sources..."
    : lastRefreshedAt
      ? `Last refreshed ${relativeSince(lastRefreshedAt)}`
      : "Not refreshed yet";
  const summaryParts = refreshSummary
    ? [
        `Updated ${refreshSummary.updated}`,
        `Cached ${refreshSummary.cached}`,
        `Skipped ${refreshSummary.skipped}`,
        `Failed ${refreshSummary.failed}`,
      ]
    : [];

  return (
    <header className="header">
      <div className="header-text">
        <h1 className="header-title">Your Feed</h1>
        <p className="header-subtitle">
          {storyCount === 0 ? "No stories yet" : `${storyCount} ${storyCount === 1 ? "story" : "stories"} for you`}
        </p>
        <p className="header-refresh-meta">{refreshText}</p>
        {refreshNotice && (
          <p className="header-refresh-notice" aria-live="polite">
            {refreshNotice}
          </p>
        )}
        {summaryParts.length > 0 && (
          <p className="header-refresh-summary">{summaryParts.join(" · ")}</p>
        )}
      </div>
      <button
        type="button"
        className="header-refresh"
        onClick={onRefresh}
        disabled={loading}
        aria-label="Refresh feeds"
      >
        <RefreshIcon className={loading ? "header-refresh-spin" : undefined} />
      </button>
    </header>
  );
}

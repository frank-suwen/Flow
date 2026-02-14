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
};

export function Header({ storyCount, onRefresh, loading }: Props) {
  return (
    <header className="header">
      <div className="header-text">
        <h1 className="header-title">Your Feed</h1>
        <p className="header-subtitle">
          {storyCount === 0 ? "No stories yet" : `${storyCount} ${storyCount === 1 ? "story" : "stories"} for you`}
        </p>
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

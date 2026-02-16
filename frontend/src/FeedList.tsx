// FILE: frontend/src/FeedList.tsx

import type { MergedItem } from "./App";
import { relativeTime, formatAbsolute } from "./App";
import "./FeedList.css";

type Props = {
  items: MergedItem[];
  loading: boolean;
  onHide: (id: string) => void;
  onItemClick: (item: MergedItem) => void;
  onShare: (item: MergedItem) => void;
};

function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  );
}

export function FeedList({ items, loading, onHide, onItemClick, onShare }: Props) {
  if (loading && items.length === 0) {
    return (
      <div className="feed-list feed-list--loading">
        <p>Loading feeds…</p>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="feed-list feed-list--empty">
        <p>No items. Add sources in Settings and tap refresh.</p>
      </div>
    );
  }

  return (
    <div className="feed-list-wrap">
      <ul className="feed-list" role="feed">
        {items.map((item) => (
          <li key={item.id} className="feed-card" data-feed-item-id={item.id}>
            <article className="feed-card-inner">
              <div className="feed-card-top">
                <span className="feed-card-tag">{item.sourceName}</span>
                <span className="feed-card-dot" aria-hidden>·</span>
                <time className="feed-card-time" dateTime={item.publishedAt} title={formatAbsolute(item.publishedAt)}>
                  {relativeTime(item.publishedAt)}
                </time>
                <button
                  type="button"
                  className="feed-card-delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    onHide(item.id);
                  }}
                  aria-label="Remove from feed"
                >
                  <TrashIcon />
                </button>
              </div>
              <button
                type="button"
                className="feed-card-title-wrap"
                onClick={() => onItemClick(item)}
              >
                <h2 className="feed-card-title">{item.title}</h2>
              </button>
              <div className="feed-card-actions">
                <span className="feed-card-comments" aria-hidden>
                  <CommentIcon />
                  {item.commentCount != null
                    ? `${item.commentCount}`
                    : ""}
                </span>
                <button
                  type="button"
                  className="feed-card-share"
                  onClick={(e) => {
                    e.stopPropagation();
                    onShare(item);
                  }}
                  aria-label="Share"
                >
                  <ShareIcon />
                  Share
                </button>
              </div>
            </article>
          </li>
        ))}
      </ul>
    </div>
  );
}

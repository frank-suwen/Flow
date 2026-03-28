import type { MergedItem } from "./App";
import type { FeedItemVoteRecord } from "./storage";
import { relativeTime, formatAbsolute } from "./App";
import "./FeedList.css";

type Props = {
  items: MergedItem[];
  loading: boolean;
  itemVoteMap: Record<string, FeedItemVoteRecord>;
  onItemVote: (itemId: string, sourceId: string, kind: "like" | "dislike") => void;
  onHide: (id: string) => void;
  onItemClick: (item: MergedItem) => void;
  onShare: (item: MergedItem) => void;
};

function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  );
}

function ThumbUpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

function ThumbDownIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17" />
    </svg>
  );
}

function FeedEmptyIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 11a9 9 0 0 1 9 9" />
      <path d="M4 4a16 16 0 0 1 16 16" />
      <circle cx="5" cy="19" r="1" />
    </svg>
  );
}

function FeedCardSkeleton() {
  return (
    <div className="feed-skeleton-card" aria-hidden>
      <div className="feed-skeleton-top">
        <div className="skeleton feed-skeleton-tag" />
        <div className="skeleton feed-skeleton-time" />
      </div>
      <div className="skeleton skeleton-line feed-skeleton-title" />
      <div className="skeleton skeleton-line feed-skeleton-title-short" />
      <div className="feed-skeleton-actions">
        <div className="skeleton feed-skeleton-action" />
        <div className="feed-skeleton-action-group">
          <div className="skeleton feed-skeleton-action" />
          <div className="skeleton feed-skeleton-action" />
          <div className="skeleton feed-skeleton-action" />
        </div>
      </div>
    </div>
  );
}

export function FeedList({
  items,
  loading,
  itemVoteMap,
  onItemVote,
  onHide,
  onItemClick,
  onShare,
}: Props) {
  if (loading && items.length === 0) {
    return (
      <div className="feed-list--loading" role="status" aria-label="Loading feeds">
        <FeedCardSkeleton />
        <FeedCardSkeleton />
        <FeedCardSkeleton />
        <FeedCardSkeleton />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="feed-list--empty">
        <div className="feed-empty-icon">
          <FeedEmptyIcon />
        </div>
        <h2 className="feed-empty-title">No stories yet</h2>
        <p className="feed-empty-desc">
          Add sources in Settings and tap refresh to start reading.
        </p>
      </div>
    );
  }

  return (
    <div className="feed-list-wrap">
      <ul className="feed-list" role="feed">
        {items.map((item) => {
          const vote = itemVoteMap[item.id]?.vote ?? null;
          return (
            <li key={item.id} className="feed-card" data-feed-item-id={item.id}>
              <article className="feed-card-inner">
                <div className="feed-card-top">
                  <span className="feed-card-tag">{item.sourceName}</span>
                  <span className="feed-card-dot" aria-hidden>·</span>
                  {item.readMinutes != null && item.readMinutes > 0 && (
                    <>
                      <span className="feed-card-time">{item.readMinutes} min read</span>
                      <span className="feed-card-dot" aria-hidden>·</span>
                    </>
                  )}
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
                <button type="button" className="feed-card-title-wrap" onClick={() => onItemClick(item)}>
                  <h2 className="feed-card-title">{item.title}</h2>
                </button>
                <div className="feed-card-actions">
                  <span className="feed-card-comments" aria-hidden>
                    <CommentIcon />
                    {item.commentCount != null ? `${item.commentCount}` : ""}
                  </span>
                  <div className="feed-card-actions-right">
                    <button
                      type="button"
                      className={`feed-card-vote feed-card-vote--like${vote === 1 ? " feed-card-vote--active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onItemVote(item.id, item.sourceId, "like");
                      }}
                      aria-pressed={vote === 1}
                      aria-label={vote === 1 ? "Remove like" : "Like this item"}
                      title="Like"
                    >
                      <ThumbUpIcon />
                    </button>
                    <button
                      type="button"
                      className={`feed-card-vote feed-card-vote--dislike${vote === -1 ? " feed-card-vote--active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onItemVote(item.id, item.sourceId, "dislike");
                      }}
                      aria-pressed={vote === -1}
                      aria-label={vote === -1 ? "Remove dislike" : "Dislike this item"}
                      title="Dislike"
                    >
                      <ThumbDownIcon />
                    </button>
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
                </div>
              </article>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

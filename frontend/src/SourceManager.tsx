// FILE: frontend/src/SourceManager.tsx

import { useState, useEffect } from "react";
import type { RssSource, SourceReadStats } from "./storage";
import { getApiBaseUrl, setApiBaseUrl } from "./storage";
import "./SourceManager.css";

const newId = () => `src-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const CHART_COLORS = ["#e07c54", "#5b8def", "#6abf69", "#b47dd8", "#f2b84b", "#8a8f98"];
const MAX_CHART_SOURCES = 5;

type Props = {
  sources: RssSource[];
  readStatsBySource: Record<string, SourceReadStats>;
  setSources: (s: RssSource[] | ((prev: RssSource[]) => RssSource[])) => void;
  onResetReadStats: () => void;
  onClose: () => void;
};

type StatKey = "today" | "week" | "total";
type ChartSlice = { label: string; value: number; color: string };

function buildChartSlices(
  sources: RssSource[],
  readStatsBySource: Record<string, SourceReadStats>,
  key: StatKey
): ChartSlice[] {
  const rows = sources
    .map((s) => ({ label: s.name, value: readStatsBySource[s.id]?.[key] ?? 0 }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const top = rows.slice(0, MAX_CHART_SOURCES).map((r, i) => ({
    label: r.label,
    value: r.value,
    color: CHART_COLORS[i % CHART_COLORS.length]!,
  }));
  const other = rows.slice(MAX_CHART_SOURCES).reduce((acc, r) => acc + r.value, 0);
  if (other > 0) top.push({ label: "Other", value: other, color: CHART_COLORS[CHART_COLORS.length - 1]! });
  return top;
}

function DonutChart({ title, slices }: { title: string; slices: ChartSlice[] }) {
  const total = slices.reduce((acc, s) => acc + s.value, 0);
  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <section className="source-chart" aria-label={`${title} reads`}>
      <h3 className="source-chart-title">{title}</h3>
      {total <= 0 ? (
        <p className="source-chart-empty">No reads yet.</p>
      ) : (
        <>
          <div className="source-chart-visual-wrap">
            <svg className="source-chart-svg" width="96" height="96" viewBox="0 0 96 96" role="img" aria-label={`${title}: ${total} total reads`}>
              <circle cx="48" cy="48" r={radius} className="source-chart-track" />
              {slices.map((slice, i) => {
                const length = (slice.value / total) * circumference;
                const strokeDasharray = `${length} ${circumference - length}`;
                const strokeDashoffset = -offset;
                offset += length;
                return (
                  <circle
                    key={`${slice.label}-${i}`}
                    cx="48"
                    cy="48"
                    r={radius}
                    className="source-chart-segment"
                    style={{
                      stroke: slice.color,
                      strokeDasharray,
                      strokeDashoffset,
                    }}
                  />
                );
              })}
            </svg>
            <div className="source-chart-center">
              <span className="source-chart-total">{total}</span>
              <span className="source-chart-total-label">reads</span>
            </div>
          </div>
          <ul className="source-chart-legend">
            {slices.map((slice, i) => (
              <li key={`${slice.label}-${i}`} className="source-chart-legend-item">
                <span className="source-chart-dot" style={{ backgroundColor: slice.color }} />
                <span className="source-chart-label">{slice.label}</span>
                <span className="source-chart-value">{slice.value}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function SourceManager({ sources, readStatsBySource, setSources, onResetReadStats, onClose }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);
  const [addNew, setAddNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [backendUrl, setBackendUrlState] = useState(getApiBaseUrl);
  const [backendSaved, setBackendSaved] = useState(false);
  const [backendSectionExpanded, setBackendSectionExpanded] = useState(false);

  useEffect(() => {
    setBackendUrlState(getApiBaseUrl());
  }, []);

  /** Scroll Settings to top (when entering page or after list changes). */
  const scrollToTop = () => {
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
    });
  };

  useEffect(() => {
    scrollToTop();
  }, []);

  const saveBackendUrl = () => {
    setApiBaseUrl(backendUrl || null);
    setBackendSaved(true);
    setTimeout(() => setBackendSaved(false), 2000);
  };

  const startAdd = () => {
    setAddNew(true);
    setNewName("");
    setNewUrl("");
    setEditingId(null);
    setExpandedSourceId(null);
  };

  const saveNew = () => {
    const name = newName.trim();
    const url = newUrl.trim();
    if (!name || !url) return;
    setSources((prev) => [...prev, { id: newId(), name, url }]);
    setAddNew(false);
    setNewName("");
    setNewUrl("");
    scrollToTop();
  };

  const cancelNew = () => {
    setAddNew(false);
    setNewName("");
    setNewUrl("");
  };

  const deleteSource = (id: string) => {
    setSources((prev) => prev.filter((s) => s.id !== id));
    if (editingId === id) setEditingId(null);
    if (expandedSourceId === id) setExpandedSourceId(null);
    scrollToTop();
  };

  const startEdit = (s: RssSource) => {
    setEditingId(s.id);
    setExpandedSourceId(null);
    setAddNew(false);
  };

  const updateSource = (id: string, name: string, url: string) => {
    setSources((prev) =>
      prev.map((s) => (s.id === id ? { ...s, name: name.trim(), url: url.trim() } : s))
    );
    setEditingId(null);
    scrollToTop();
  };

  const todaySlices = buildChartSlices(sources, readStatsBySource, "today");
  const weekSlices = buildChartSlices(sources, readStatsBySource, "week");
  const totalSlices = buildChartSlices(sources, readStatsBySource, "total");

  return (
    <div className="source-manager">
      <div className="source-manager-toolbar">
        <button type="button" className="source-btn source-btn--primary" onClick={startAdd}>
          Add source
        </button>
        <button type="button" className="source-btn" onClick={onResetReadStats}>
          Reset read stats
        </button>
        <button type="button" className="source-btn" onClick={onClose}>
          Done
        </button>
      </div>

      <section
        className={`source-manager-section ${backendSectionExpanded ? "source-manager-section--expanded" : "source-manager-section--collapsed"}`}
        aria-label="Backend URL"
      >
        <button
          type="button"
          className="source-manager-section-header"
          onClick={() => setBackendSectionExpanded((e) => !e)}
          aria-expanded={backendSectionExpanded}
        >
          <span className="source-manager-section-title">Backend URL (optional)</span>
          <span className="source-manager-section-chevron" aria-hidden>
            {backendSectionExpanded ? "▼" : "▶"}
          </span>
        </button>
        {backendSectionExpanded && (
          <div className="source-manager-section-content">
            <p className="source-manager-hint">
              Use your own backend (e.g. tunnel to your computer) to get nested Reddit comments on
              iPhone. Leave empty to use the default server.
            </p>
            <div className="source-form source-form--inline">
              <input
                type="url"
                placeholder="https://xxxx.ngrok.io"
                value={backendUrl}
                onChange={(e) => setBackendUrlState(e.target.value)}
                className="source-input"
                aria-label="Backend URL"
              />
              <button type="button" className="source-btn source-btn--primary" onClick={saveBackendUrl}>
                {backendSaved ? "Saved" : "Save"}
              </button>
            </div>
          </div>
        )}
      </section>

      {addNew && (
        <div className="source-form">
          <input
            type="text"
            placeholder="Name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="source-input"
          />
          <input
            type="url"
            placeholder="Feed URL"
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            className="source-input"
          />
          <div className="source-form-actions">
            <button type="button" className="source-btn" onClick={cancelNew}>
              Cancel
            </button>
            <button type="button" className="source-btn source-btn--primary" onClick={saveNew}>
              Save
            </button>
          </div>
        </div>
      )}

      <section className="source-analytics" aria-label="Read analytics">
        <h2 className="source-analytics-title">Read Analytics</h2>
        <div className="source-analytics-grid">
          <DonutChart title="Today" slices={todaySlices} />
          <DonutChart title="This week" slices={weekSlices} />
          <DonutChart title="All-time" slices={totalSlices} />
        </div>
      </section>

      <ul className="source-list">
        {sources.map((s) =>
          editingId === s.id ? (
            <SourceEditRow
              key={s.id}
              source={s}
              onSave={(name, url) => updateSource(s.id, name, url)}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            (() => {
              const stats = readStatsBySource[s.id] ?? { today: 0, week: 0, total: 0 };
              return (
            <li
              key={s.id}
              className={`source-row ${expandedSourceId === s.id ? "source-row--expanded" : "source-row--collapsed"}`}
            >
              <button
                type="button"
                className="source-row-header"
                onClick={() => setExpandedSourceId((prev) => (prev === s.id ? null : s.id))}
                aria-expanded={expandedSourceId === s.id}
              >
                <span className="source-row-heading">
                  <span className="source-row-name">{s.name}</span>
                  <span className="source-row-stats">Read: {stats.today} today · {stats.week} this week</span>
                </span>
                <span className="source-row-chevron" aria-hidden>
                  {expandedSourceId === s.id ? "▼" : "▶"}
                </span>
              </button>
              {expandedSourceId === s.id && (
                <div className="source-row-content">
                  <div className="source-row-info">
                    <span className="source-row-url">{s.url}</span>
                    <span className="source-row-total">Total reads: {stats.total}</span>
                  </div>
                  <div className="source-row-actions">
                    <button type="button" className="source-btn" onClick={() => startEdit(s)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="source-btn source-btn--danger"
                      onClick={() => deleteSource(s.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </li>
              );
            })()
          )
        )}
      </ul>
    </div>
  );
}

function SourceEditRow({
  source,
  onSave,
  onCancel,
}: {
  source: RssSource;
  onSave: (name: string, url: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(source.name);
  const [url, setUrl] = useState(source.url);
  return (
    <li className="source-row source-row--edit">
      <div className="source-form">
        <input
          type="text"
          placeholder="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="source-input"
        />
        <input
          type="url"
          placeholder="Feed URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="source-input"
        />
        <div className="source-form-actions">
          <button type="button" className="source-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="source-btn source-btn--primary"
            onClick={() => onSave(name, url)}
          >
            Save
          </button>
        </div>
      </div>
    </li>
  );
}

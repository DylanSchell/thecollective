import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SearchResultsDto } from "./api.js";

// Issue #278: cross-project global search in the shared top nav. A single box
// that searches across every project (issues, projects, releases, PRs) via the
// read-only GET /api/search endpoint and renders grouped, ranked results. The
// "/" shortcut focuses it; Esc clears and returns focus; empty/no-match queries
// degrade gracefully. Complementary to the per-project board search — it never
// replaces it (on the board view the board's own "/" keeps focusing its local
// search, which is why `disabledShortcut` is passed in).
const KIND_LABELS: Record<string, string> = {
  issue: "Issues", project: "Projects", release: "Releases", pr: "Pull requests",
};
const KIND_ORDER = ["issue", "project", "release", "pr"] as const;

const isTypingTarget = (t: EventTarget | null): boolean => {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  return t.isContentEditable;
};

const groupBox: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 };
const badge: React.CSSProperties = { background: "var(--accent-soft)", color: "var(--accent-text)", borderRadius: 4, fontSize: 10, padding: "1px 5px", fontWeight: 600, whiteSpace: "nowrap" };

export function GlobalSearch({ disabledShortcut, onNavigate }: { disabledShortcut?: boolean; onNavigate: (to: string) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<SearchResultsDto | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    setQ(""); setResults(null); setOpen(false);
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  // Debounced search against /api/search; empty query clears (graceful empty state).
  useEffect(() => {
    if (!q.trim()) { setResults(null); return; }
    setLoading(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      api.search(q.trim())
        .then(setResults)
        .catch(() => setResults(null))
        .finally(() => setLoading(false));
    }, 200);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [q]);

  // "/" focuses the box (unless the board owns that shortcut); Esc clears and
  // returns focus. Only fires when not typing in another field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !disabledShortcut) {
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
        return;
      }
      if (e.key === "Escape" && document.activeElement === inputRef.current) {
        e.preventDefault();
        clear();
        inputRef.current?.blur();
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [disabledShortcut, clear]);

  // Close the dropdown on outside click.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const hasResults = results != null && KIND_ORDER.some((k) => (results?.results[k].length ?? 0) > 0);

  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder="Search everything… (/)"
        title="Search across every project (issues, projects, releases, PRs). Press / to focus."
        style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", fontSize: 13, minWidth: 230, background: "var(--bg-elevated)", color: "var(--text)" }}
      />
      {open && q.trim() && (
        <div style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, width: 380, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 8, boxShadow: "0 10px 30px rgba(0,0,0,0.25)", zIndex: 90, maxHeight: 440, overflowY: "auto", padding: 8 }}>
          {loading && !results ? (
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 4 }}>Searching…</p>
          ) : !hasResults ? (
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 4 }}>No matches for “{q.trim()}”.</p>
          ) : (
            KIND_ORDER.map((k) => {
              const items = results?.results[k] ?? [];
              if (items.length === 0) return null;
              return (
                <div key={k} style={{ marginBottom: 6 }}>
                  <div style={groupBox}>{KIND_LABELS[k]}</div>
                  {items.map((r) => {
                    const external = r.url.startsWith("http");
                    return (
                      <a
                        key={k + r.id}
                        href={external ? r.url : undefined}
                        target={external ? "_blank" : undefined}
                        rel={external ? "noreferrer" : undefined}
                        onClick={(e) => {
                          if (external) return; // open PR in a new tab
                          e.preventDefault();
                          clear();
                          onNavigate(r.url);
                        }}
                        style={{ display: "block", padding: "6px 8px", borderRadius: 6, textDecoration: "none", color: "inherit", cursor: "pointer" }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                          <span style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</span>
                          <span style={badge}>{r.match === "id" ? "#" + (r.prNumber ?? r.id) : r.match}</span>
                        </div>
                        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          {r.projectName ? r.projectName + (r.status ? " · " + r.status : "") : (r.status ?? "")}
                        </div>
                      </a>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

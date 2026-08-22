import { useEffect, useState } from "react";
import { api } from "./api.js";

// Minimal shape of a session row the trace modal needs to render its header.
export interface TraceSession {
  id: number;
  identity: string;
  role: string;
  started_at: number;
  ended_at: number | null;
}

const fmt = (t: number) => new Date(t).toLocaleString();

/**
 * Renders a session trace inside a modal overlay. Extracted so the trace can be
 * viewed from ANY page (board card / board detail view / dashboard) without
 * navigating away and silently switching the active tab (issue #101). Live
 * session traces are re-exported by the worker once a minute, so while a
 * session is running the trace refreshes on an interval.
 */
export function TraceModal({ session, onClose }: { session: TraceSession; onClose: () => void }) {
  const [traceHtml, setTraceHtml] = useState<string | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => {
      setTraceLoading(true);
      setTraceError(null);
      api.sessionTrace(session.id)
        .then((t) => { setTraceHtml(t.trace); if (!t.trace) setTraceError("No trace recorded for this session."); })
        .catch((e) => setTraceError("Could not load trace: " + (e?.message ?? e)))
        .finally(() => setTraceLoading(false));
    };
    load();
    // LIVE session traces: the worker re-exports its HTML once a minute, so
    // refresh while the modal is open to follow a running session.
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [session.id]);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 24 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg-elevated)", borderRadius: 12, maxWidth: 860, width: "100%", maxHeight: "86vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 50px rgba(0,0,0,.3)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--border-soft)" }}>
          <div>
            <strong style={{ fontSize: 14 }}>Session trace</strong>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{session.identity} ({session.role}) · id #{session.id}{session.ended_at ? " · completed " + fmt(session.ended_at) : ""}</div>
          </div>
          <button onClick={onClose} style={{ background: "var(--bg-muted)", border: "none", borderRadius: 8, padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>✕ Close</button>
        </div>
        <div style={{ padding: "8px 18px 18px", overflowY: "auto" }}>
          {traceLoading && <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading trace…</p>}
          {!traceLoading && traceError && !traceHtml && <p style={{ color: "#b45309", fontSize: 13 }}>{traceError}</p>}
          {!traceLoading && traceHtml && (
            <iframe title="Session trace" srcDoc={traceHtml} style={{ width: "100%", height: "62vh", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-elevated)" }} />
          )}
        </div>
      </div>
    </div>
  );
}

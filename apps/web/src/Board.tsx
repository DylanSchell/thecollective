import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import type { IssueDto } from "@collective/contracts";
import { api, type BoardDto, type BoardQuery } from "./api.js";

const PRIORITY_COLORS: Record<string, string> = { low: "#64748b", medium: "#d97706", high: "#dc2626", urgent: "#7f1d1d" };
const COLUMNS: { status: string; title: string }[] = [
  { status: "todo", title: "To do" },
  { status: "in_progress", title: "In progress" },
  { status: "review", title: "In review" },
  { status: "deploy", title: "Deploy" },
  { status: "done", title: "Done" },
];
// WIP limits per column; 0 = no limit.
// in_progress is 1 because the local LLM can only sustain one generation at a time.
const WIP_LIMITS: Record<string, number> = { todo: 0, in_progress: 1, review: 2, deploy: 0, done: 0 };

interface User { id: number; name: string; role: string; email: string | null; }
interface SessionRow { id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null; }

const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const isOverdue = (i: IssueDto) => i.due_date != null && i.due_date < Date.now() && i.status !== "done";

export function Board() {
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [all, setAll] = useState<BoardDto | null>(null); // unfiltered, for label/assignee options
  const [users, setUsers] = useState<User[]>([]);
  const [filters, setFilters] = useState<BoardQuery>({});
  const [dragId, setDragId] = useState<number | null>(null);
  const [overStatus, setOverStatus] = useState<string | null>(null);
  // In-lane drop target: which column + which index the dragged card would land at.
  const [dropPos, setDropPos] = useState<{ status: string; index: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback((q: BoardQuery) => {
    api.board(q).then(setBoard).catch(console.error);
  }, []);

  useEffect(() => { load(filters); }, [filters, load]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  useEffect(() => {
    api.board().then(setAll).catch(console.error);
    api.agents().then(setUsers).catch(console.error);
    const loadSessions = () => api.sessions(20, true).then(setSessions).catch(console.error);
    loadSessions();
    const id = setInterval(loadSessions, 5000);
    return () => clearInterval(id);
  }, []);

  const labelOptions = useMemo(() => {
    const s = new Set<string>();
    all?.columns.flatMap((c) => c.issues).forEach((i) => i.labels.forEach((l) => s.add(l)));
    return [...s].sort();
  }, [all]);

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const liveUserIds = useMemo(() => {
    const byEmail = new Map(users.filter((u) => u.email).map((u) => [u.email, u.id]));
    const ids = new Set<number>();
    for (const s of sessions) {
      const id = byEmail.get(s.identity);
      if (id != null) ids.add(id);
    }
    return ids;
  }, [sessions, users]);

  const flash = (msg: string) => { setNotice(msg); setTimeout(() => setNotice(null), 4000); };

  const moveIssue = useCallback((id: number, toStatus: string) => {
    if (!board) return;
    const from = board.columns.find((c) => c.issues.some((i) => i.id === id));
    const target = board.columns.find((c) => c.status === toStatus);
    if (!target) return;
    const issue = from?.issues.find((i) => i.id === id);
    if (!issue) return;
    if (issue.status === toStatus) return;
    const limit = WIP_LIMITS[toStatus] ?? 0;
    if (limit > 0 && target.issues.length >= limit) {
      flash("WIP limit reached for " + target.title + " (" + limit + ")");
      return;
    }
    const prev = board;
    setBoard({
      ...prev,
      columns: prev.columns.map((c) => ({
        ...c,
        issues: c.status === toStatus
          ? [...c.issues, { ...issue, status: toStatus as IssueDto["status"] }]
          : c.status === issue.status
            ? c.issues.filter((i) => i.id !== id)
            : c.issues,
      })),
    });
    api.updateIssue(id, { status: toStatus as IssueDto["status"] }).catch(() => {
      flash("Failed to move issue; reverting");
      load(filters);
    });
  }, [board, filters, load]);

  // In-lane reorder: move a card to a new position WITHIN the same column (prioritization).
  const reorderInLane = useCallback((id: number, status: string, toIndex: number) => {
    if (!board) return;
    const col = board.columns.find((c) => c.status === status);
    if (!col) return;
    const issue = col.issues.find((i) => i.id === id);
    if (!issue) return;
    const rest = col.issues.filter((i) => i.id !== id);
    const clamped = Math.max(0, Math.min(toIndex, rest.length));
    rest.splice(clamped, 0, issue);
    const prev = board;
    setBoard({
      ...prev,
      columns: prev.columns.map((c) => c.status === status ? { ...c, issues: rest } : c),
    });
    api.reorderIssues(status, rest.map((i) => i.id)).catch(() => {
      flash("Failed to reorder; reverting");
      load(filters);
    });
  }, [board, filters, load]);

  const toggleLabel = (label: string) => {
    setFilters((f) => ({ ...f, label: f.label === label ? undefined : label }));
  };

  const cardStyle = (i: IssueDto, dragging: boolean): CSSProperties => ({
    background: "#fff", border: "1px solid " + (dragging ? "#4f46e5" : "#e2e8f0"),
    borderRadius: 8, padding: "8px 10px", marginBottom: 8, cursor: "grab",
    boxShadow: dragging ? "0 4px 12px rgba(79,70,229,.25)" : "0 1px 2px rgba(0,0,0,.06)",
    opacity: dragging ? 0.6 : 1,
  });

  // Drop indicator: a 2px line rendered above the card at the drop index.
  const dropLine = { height: 2, background: "#4f46e5", borderRadius: 2, marginBottom: 8 } as CSSProperties;
  const showDropLine = (status: string, index: number) =>
    dragId != null && dropPos != null && dropPos.status === status && dropPos.index === index;

  return (
    <div style={{ padding: 20, overflowY: "auto", height: "100%", fontFamily: "system-ui, sans-serif" }}>
      <h2 style={{ marginTop: 0 }}>Board</h2>

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <label style={{ fontSize: 13 }}>Priority
          <select value={filters.priority ?? ""} onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value || undefined }))}
            style={{ marginLeft: 6, padding: "5px 8px", borderRadius: 6, border: "1px solid #ccc" }}>
            <option value="">all</option>
            {["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label style={{ fontSize: 13 }}>Assignee
          <select value={filters.assigneeId ?? ""} onChange={(e) => setFilters((f) => ({ ...f, assigneeId: e.target.value ? Number(e.target.value) : undefined }))}
            style={{ marginLeft: 6, padding: "5px 8px", borderRadius: 6, border: "1px solid #ccc" }}>
            <option value="">anyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
          </select>
        </label>
        {labelOptions.length > 0 && (
          <span style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
            Labels
            {labelOptions.map((l) => (
              <button key={l} onClick={() => toggleLabel(l)}
                style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, border: "1px solid #cbd5e1",
                  background: filters.label === l ? "#4f46e5" : "#fff", color: filters.label === l ? "#fff" : "#334155", cursor: "pointer" }}>
                {l}
              </button>
            ))}
          </span>
        )}
        {Object.keys(filters).length > 0 && (
          <button onClick={() => setFilters({})} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>Clear filters</button>
        )}
        <span style={{ marginLeft: "auto", fontSize: 12, color: "#888" }}>WIP limits: in_progress ≤ 1 · review ≤ 2 · deploy = pending deployment · drag within a lane to reorder</span>
      </div>
      {notice && <div style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 6, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", fontSize: 13 }}>{notice}</div>}
      <style>{"@keyframes livepulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }"}</style>

      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        {board?.columns.map((col) => {
          const limit = WIP_LIMITS[col.status] ?? 0;
          const full = limit > 0 && col.issues.length >= limit;
          const isOver = overStatus === col.status;
          return (
            <div key={col.status}
              onDragOver={(e) => { e.preventDefault(); setOverStatus(col.status); setDropPos({ status: col.status, index: col.issues.length }); }}
              onDragLeave={() => setOverStatus((s) => (s === col.status ? null : s))}
              onDrop={() => {
                setOverStatus(null);
                if (dragId == null) return;
                const pos = dropPos;
                setDropPos(null);
                // Same lane -> reorder (prioritize); different lane -> move across columns.
                const fromCol = board?.columns.find((c) => c.issues.some((i) => i.id === dragId));
                if (pos && fromCol?.status === col.status) reorderInLane(dragId, col.status, pos.index);
                else moveIssue(dragId, col.status);
              }}
              style={{
                flex: 1, minWidth: 220, background: isOver ? "#eef2ff" : "#f8fafc",
                border: "1px solid " + (isOver ? "#4f46e5" : "#e2e8f0"), borderRadius: 10, padding: 10,
                minHeight: 200,
              }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <strong style={{ fontSize: 14 }}>{col.title}</strong>
                <span style={{ fontSize: 12, padding: "2px 8px", borderRadius: 999, background: full ? "#fee2e2" : "#e2e8f0", color: full ? "#b91c1c" : "#475569", fontWeight: 600 }}>
                  {limit > 0 ? col.issues.length + "/" + limit : col.issues.length}
                </span>
              </div>
              {col.issues.length === 0 && <div style={{ color: "#94a3b8", fontSize: 12, textAlign: "center", padding: "20px 0" }}>Drop issues here</div>}
              {col.issues.map((i, idx) => {
                const u = i.assignee_id != null ? userById.get(i.assignee_id) : undefined;
                const beingWorked = i.assignee_id != null && liveUserIds.has(i.assignee_id) && (col.status === "in_progress" || col.status === "review");
                return (
                  <div key={i.id}>
                    {showDropLine(col.status, idx) && <div style={dropLine} />}
                    <div draggable
                      onDragStart={() => { setDragId(i.id); setDropPos(null); }}
                      onDragEnd={() => { setDragId(null); setDropPos(null); }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setOverStatus(col.status);
                        // Split the card in half: top half -> insert before, bottom half -> insert after.
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const before = e.clientY < rect.top + rect.height / 2;
                        setDropPos({ status: col.status, index: before ? idx : idx + 1 });
                      }}
                      style={{ ...cardStyle(i, dragId === i.id), borderColor: beingWorked ? "#22c55e" : undefined }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 8, background: PRIORITY_COLORS[i.priority] ?? "#94a3b8", flexShrink: 0 }} />
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{i.title}</span>
                        {beingWorked && (
                          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, color: "#16a34a", fontWeight: 700 }}>
                            <span style={{ width: 7, height: 7, borderRadius: 7, background: "#22c55e", animation: "livepulse 1.5s infinite" }} />
                            working
                          </span>
                        )}
                      </div>
                      {i.labels.length > 0 && (
                        <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
                          {i.labels.map((l) => (
                            <span key={l} style={{ fontSize: 11, padding: "1px 8px", borderRadius: 999, background: "#e0e7ff", color: "#4338ca" }}>{l}</span>
                          ))}
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontSize: 11, color: "#64748b" }}>
                        <span>{u ? u.name : "unassigned"}</span>
                        {i.due_date != null && (
                          <span style={{ color: isOverdue(i) ? "#dc2626" : "#64748b", fontWeight: isOverdue(i) ? 700 : 400 }}>
                            {isOverdue(i) ? "overdue " : "due "}{fmtDate(i.due_date)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {showDropLine(col.status, col.issues.length) && <div style={dropLine} />}
            </div>
          );
        })}
      </div>
      {!board && <p style={{ color: "#888" }}>Loading board…</p>}
    </div>
  );
}

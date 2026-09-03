import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ImportIssuesResult, IssueDto, ProjectDto, RecurrenceDto, ViewDto } from "@collective/contracts";
import { api, type BoardDto, type BoardQuery } from "./api.js";
import { TraceModal, type TraceSession } from "./TraceModal.js";
// Issue #243: keyboard shortcuts — pure keymap + help-table builder, unit-tested
// in keymap.test.ts. The board wires these into its keydown handler below.
import { buildHelpTable, isLaneJumpPrefix, laneKeyToLane, type LaneKey } from "./keymap.js";
// Issue #249: board/issues export — pure CSV/JSON serializer + client-side
// download helper, unit-tested in export.test.ts.
import { downloadText, issuesToCsv, issuesToJson } from "./export.js";
// Reusable issue templates (architect feature): a pure helper that resolves a
// template id into pre-filled issue fields. Imported as a subpath so only this
// tiny module (no DB backend) lands in the web bundle.
import { applyTemplate, listTemplates } from "@collective/issues/src/templates.js";
// Recurring scheduled issues (issue #321): pure next-occurrence helper for the
// recurring-template next-run preview in the management modal.
import { nextOccurrence, cadenceLabel, type Cadence } from "@collective/issues/src/recurrence.js";
// Issue #302: shared color-coded label catalog (stable key -> name + color),
// used to render colored chips and the multi-select board label filter.
import { LABEL_CATALOG, labelColor, labelMeta, matchesAllLabels, sanitizeLabels } from "@collective/issues/src/labels.js";
// Saved named board views (issue #344): pure view-spec serializer shared by the
// board. buildView turns the current filter set into a stable, URL-encodable
// spec; parseView restores it. Imported as a subpath so only this tiny module
// (no DB backend) lands in the web bundle.
import { buildView, parseView, type ViewSpec } from "@collective/issues/src/view.js";
// Guarded import of issues from CSV/JSON (issue #367): the pure parser/validator
// (parseImport) lives in @collective/issues; this thin web wrapper detects the
// file format and produces the preview the operator reviews before confirming.
import { parseImportFile } from "./import.js";
import type { ImportParseResult } from "@collective/issues/src/import.js";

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
interface SessionRow { id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null; last_seen_at: number | null; }

// Avatar palette: deterministic color per identity (stable across renders).
const AVATAR_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6"];
const avatarColor = (identity: string) => {
  let h = 0;
  for (let i = 0; i < identity.length; i++) h = (h * 31 + identity.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
};
const avatarInitials = (identity: string) =>
  identity.split("@")[0].replace(/[^a-zA-Z]/g, "").slice(0, 2).toUpperCase() || "?";

// LIVE WORKERS ONLY: the board avatar shows the agent that is running RIGHT NOW
// on the item — the issue's claimed_by identity, gated on that identity having
// an active session with a FRESH heartbeat (bridge heartbeats every 45s). A
// finished or dead worker stops heartbeating -> its session goes stale -> the
// avatar disappears. This is NOT the assignee (an escalated rework can sit
// assigned to devon while nobody runs it; a review item stays assigned to its
// dev while archi reviews it).
const LIVE_HEARTBEAT_MS = 120_000; // ~2x the 45s bridge heartbeat
const liveClaimersFrom = (sessions: SessionRow[]): Set<string> => {
  const now = Date.now();
  return new Set(
    sessions
      .filter((s) => s.status === "active" && s.last_seen_at != null && now - s.last_seen_at < LIVE_HEARTBEAT_MS)
      .map((s) => s.identity),
  );
};

// Issue #103: the architect's spec rank (junior/senior) is already stored on every
// issue (spec_rank), but it was never rendered anywhere — it was invisible on the
// board. This badge makes it visible, in parallel with the assignee and the "spec"
// badge: a card is badged "junior" or "senior" as soon as the rank is assigned.
function RankBadge({ rank }: { rank: string | null | undefined }) {
  if (rank !== "junior" && rank !== "senior") return null;
  const style: CSSProperties = rank === "junior"
    ? { background: "var(--success-bg)", color: "var(--success-text)" }
    : { background: "var(--accent-soft)", color: "#6d28d9" };
  return (
    <span title={"Ranked " + rank} style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, fontWeight: 600, ...style }}>
      {rank}
    </span>
  );
}

// Issue #186: issues on the collective board had no visual indicator which
// project they belong to. Each card now shows a small project label — a
// deterministic color per project so items from the same project are easy to
// group at a glance (stable across renders). Only renders when the issue is
// actually attached to a project.
const PROJECT_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#84cc16", "#f97316"];
const projectColor = (name: string) => {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return PROJECT_COLORS[h % PROJECT_COLORS.length];
};
function ProjectBadge({ name }: { name: string }) {
  if (!name) return null;
  const color = projectColor(name);
  return (
    <span
      title={"Project: " + name}
      style={{ fontSize: 10, padding: "1px 8px", borderRadius: 999, fontWeight: 600, whiteSpace: "nowrap", color: "#fff", background: color }}
    >
      {name}
    </span>
  );
}

const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const isOverdue = (i: IssueDto) => i.due_date != null && i.due_date < Date.now() && i.status !== "done";

// Issue #243: shortcuts must never fire while the operator is typing in an
// editable field (input, textarea, select, contenteditable) — otherwise j/k/n
// would collide with normal text entry. Returns true when the keydown target is
// an editable field, so the board's global handler can skip those keystrokes.
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target.isContentEditable;
};

// Issue #360: the command palette (in App) asks the board to perform actions
// it owns — open the new-issue form (optionally pre-filled from a template),
// open the recurring-templates modal, apply a saved named view, or filter to a
// project. The App increments `seq` each time it wants the board to act; the
// board watches for the change and performs the action.
export interface PaletteRequest {
  seq: number;
  kind: "newIssue" | "recurring" | "view" | "project";
  templateId?: string;
  viewId?: number;
  projectId?: number;
}

export function Board({ paletteOpen, paletteRequest }: { paletteOpen?: boolean; paletteRequest?: PaletteRequest | null }) {
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [all, setAll] = useState<BoardDto | null>(null); // unfiltered, for label/assignee options
  const [users, setUsers] = useState<User[]>([]);
  // Issue #186: project name per project_id, so every card can render a label
  // showing which project it belongs to.
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [filters, setFilters] = useState<BoardQuery>({});
  // Issue #302: client-side multi-select label filter (AND semantics). Applied
  // locally on the live board payload (like search / lane toggles), so it composes
  // with the server-side priority/assignee filters and resets with Clear.
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  // Issue #174: client-side free-text search (title/description/id) and
  // status-lane column visibility. These are applied locally on the already-
  // loaded live board payload (issue #168) rather than round-tripping the
  // server, so they re-apply to freshly polled data for free and need no
  // API/contract change.
  const [query, setQuery] = useState("");
  // Issue #360: client-side project filter — the command palette's "Open
  // project X" command jumps to the board filtered to that project. Purely a
  // local view filter (like search/labels); it never mutates issues.
  const [projectFilter, setProjectFilter] = useState<number | null>(null);
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<number | null>(null);
  const [overStatus, setOverStatus] = useState<string | null>(null);
  // In-lane drop target: which column + which index the dragged card would land at.
  const [dropPos, setDropPos] = useState<{ status: string; index: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Detail view popup: which issue is being viewed.
  const [detailIssue, setDetailIssue] = useState<IssueDto | null>(null);
  // Issue #389: issue watchers. The web UI is sessionless, so the current user
  // is persisted in localStorage (shared with the Following view) and defaults
  // to the first human user. `watching` is the set of issue ids the current
  // user watches, so the detail popup's Watch/Unwatch button reflects reality.
  const [currentUserId, setCurrentUserId] = useState<number>(() => Number(localStorage.getItem("collective.followingUser")) || 1);
  const [watching, setWatching] = useState<Set<number>>(new Set());
  const [watchBusy, setWatchBusy] = useState<number | null>(null);
  // Session trace popup: which session's trace is being viewed. Opened in place
  // (a modal) instead of navigating to /dashboard?trace=... so the board tab
  // does not silently switch away (issue #101).
  const [traceSession, setTraceSession] = useState<TraceSession | null>(null);
  // Label editor (issue #102): the board can FILTER by label but had no way to
  // APPLY labels. The detail popup edits them via the PATCH issues/:id route
  // (labels are persisted server-side as a string[]).

  // Issue #243: keyboard shortcuts. `selectedId` is the card the operator is
  // navigating with j/k/g+[lane]; `pendingG` arms the g+[lane] chord; `showHelp`
  // and `createOpen` drive the help overlay and new-issue form.
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [pendingG, setPendingG] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  // Selected issue template id ("" = blank). Choosing one pre-fills the fields
  // below via applySelectedTemplate; every field stays editable before saving.
  const [createTemplateId, setCreateTemplateId] = useState<string>("");
  const searchRef = useRef<HTMLInputElement>(null);
  // New-issue form fields (opened by the n shortcut).
  const [createTitle, setCreateTitle] = useState("");
  const [createDesc, setCreateDesc] = useState("");
  const [createPriority, setCreatePriority] = useState<IssueDto["priority"]>("medium");
  const [createProjectId, setCreateProjectId] = useState<number | "">("");
  const [createBusy, setCreateBusy] = useState(false);

  // Guarded import of issues from CSV/JSON (issue #367): modal state for the
  // file picker, the parsed preview (per-row validation), and the import result.
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<{ name: string; content: string } | null>(null);
  const [importTarget, setImportTarget] = useState<number | "">("");
  const [importPreview, setImportPreview] = useState<ImportParseResult | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<ImportIssuesResult | null>(null);

  // Recurring scheduled issues (issue #321): management modal state.
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [recurrences, setRecurrences] = useState<RecurrenceDto[]>([]);
  const [recurringTemplate, setRecurringTemplate] = useState("feature");
  const [recurringCadence, setRecurringCadence] = useState<Cadence>("weekly");
  const [recurringProject, setRecurringProject] = useState<number | "">("");
  // Saved named board views (issue #344): a filter combination persisted as a
  // named, per-project preset. Additive metadata — saving/applying/renaming/
  // deleting a view never mutates issues or board state.
  const [savedViews, setSavedViews] = useState<ViewDto[]>([]);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const loadRecurrences = useCallback(() => {
    api.recurrences().then(setRecurrences).catch(console.error);
  }, []);
  useEffect(() => {
    if (recurringOpen) loadRecurrences();
  }, [recurringOpen, loadRecurrences]);

  // Applying a template pre-fills title/description/priority from its skeleton.
  // The operator can still edit every field before saving. An unknown/empty id
  // falls back to a blank issue (applyTemplate returns blanks), so selecting
  // "(blank)" clears the fields back to the empty form.
  const applySelectedTemplate = useCallback((id: string) => {
    const filled = applyTemplate(id);
    setCreateTemplateId(id);
    setCreateTitle(filled.title);
    setCreateDesc(filled.description);
    setCreatePriority(filled.priority);
  }, []);
  const createTitleRef = useRef<HTMLInputElement>(null);

  const load = useCallback((q: BoardQuery) => {
    api.board(q).then(setBoard).catch(console.error);
  }, []);

  useEffect(() => { load(filters); }, [filters, load]);

  // Issue #168: the board was only fetched once (on mount / when filters
  // changed), so state changes made by agents — ticket moves, priority edits,
  // newly seeded cards, status transitions — stayed invisible until the user
  // manually refreshed the browser. Poll the board on a short timer so the
  // view stays live. Skip the poll while the user is mid-drag: a reload in the
  // middle of a drag would yank the card out from under the cursor and break
  // the drop. The timer simply restarts on the next tick after the drag ends.
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      if (dragId == null) {
        load(filters);
        setLastUpdated(Date.now());
      }
    }, 4000);
    return () => clearInterval(id);
  }, [load, filters, dragId]);

  const [sessions, setSessions] = useState<SessionRow[]>([]);
  useEffect(() => {
    api.board().then(setAll).catch(console.error);
    api.agents().then((u) => {
      setUsers(u);
      // Issue #389: resolve the current user. The web UI is sessionless, so we
      // default to the first HUMAN user (the operator) and otherwise keep the
      // persisted selection from localStorage (shared with the Following view).
      const humans = u.filter((x) => x.kind === "human");
      const def = humans[0]?.id ?? u[0]?.id;
      if (def != null) setCurrentUserId((cur) => Number(localStorage.getItem("collective.followingUser")) || def);
    }).catch(console.error);
    api.projects().then(setProjects).catch(console.error);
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

  // Issue #389: load the set of issue ids the current user watches, so the
  // detail popup's Watch/Unwatch button reflects reality. Reloads when the
  // user changes.
  useEffect(() => {
    if (!currentUserId || currentUserId < 1) return;
    api.following(currentUserId)
      .then((d) => setWatching(new Set(d.entries.map((e) => e.issue.id))))
      .catch(() => setWatching(new Set()));
  }, [currentUserId]);

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  // Issue #186: map project_id -> project name so cards can render their project label.
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  // LIVE claimers: identities with an active session + fresh heartbeat. An
  // avatar shows on a card only while that agent is actually running.
  const liveClaimers = useMemo(() => liveClaimersFrom(sessions), [sessions]);

  // Issue #174: the view the board renders. Server-side filters (priority /
  // assignee / label) narrow `board` via the polled query; on top of that we
  // apply the client-side free-text search (matches id, title, description)
  // and drop hidden status-lanes entirely. This is pure derivation — the
  // underlying `board` stays the full polled payload, so drag/reorder/lifecycle
  // are unaffected and the live refresh keeps feeding it.
  const filteredBoard = useMemo(() => {
    if (!board) return null;
    const q = query.trim().toLowerCase();
    const hasLabelFilter = selectedLabels.length > 0;
    return {
      ...board,
      columns: board.columns
        .filter((c) => !hiddenStatuses.has(c.status))
        .map((c) => ({
          ...c,
          issues: c.issues.filter((i) => {
            // Issue #360: project filter — keep only issues of the target
            // project (from the command palette's "Open project X").
            if (projectFilter != null && i.project_id !== projectFilter) return false;
            // Issue #302: multi-select label filter — keep only issues carrying
            // ALL selected labels (AND), composed with search + hidden lanes.
            if (hasLabelFilter && !matchesAllLabels(i.labels, selectedLabels)) return false;
            if (!q) return true;
            return String(i.id).includes(q)
              || i.title.toLowerCase().includes(q)
              || (i.description ?? "").toLowerCase().includes(q);
          }),
        })),
    };
  }, [board, query, hiddenStatuses, selectedLabels, projectFilter]);

  // Issue #174: show/hide a column by status-lane. Hiding a whole column does
  // not disturb the relative order of the cards in the other lanes, so in-lane
  // reorder and cross-lane move keep working on the visible subset.
  const toggleStatus = (status: string) => {
    setHiddenStatuses((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status); else next.add(status);
      return next;
    });
  };

  // Issue #243: a flat, lane-ordered view of the VISIBLE issues (after search
  // + hidden-lane filtering) for keyboard selection traversal. Each entry
  // carries its lane so g+[lane] can jump the selection to a lane's first card.
  const visibleIssues = useMemo(() => {
    if (!filteredBoard) return [];
    return filteredBoard.columns.flatMap((c) => c.issues.map((i) => ({ ...i, _lane: c.status as LaneKey })));
  }, [filteredBoard]);

  // Issue #243: global keydown handler for the board shortcuts. Skips while
  // typing in a field; Esc closes overlays; ? opens help; / focuses search; n
  // opens the new-issue form; Enter opens the selected issue; j/k move the
  // selection; g+[lane] jumps the selection to a lane.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Issue #360: while the command palette is open (Ctrl/Cmd-K), the board's
      // own shortcuts are suspended so they never collide with the palette's
      // up/down/Enter/Esc handling. The palette is complementary, not a
      // replacement — once it closes, the board shortcuts work exactly as before.
      if (paletteOpen) return;
      // Esc always works — even while typing in a field — to close the topmost
      // overlay (help, new-issue, detail) and return focus to the board, or to
      // clear the selection when nothing is open.
      if (e.key === "Escape") {
        if (showHelp) { setShowHelp(false); return; }
        if (createOpen) { setCreateOpen(false); return; }
        if (detailIssue) { setDetailIssue(null); return; }
        setSelectedId(null);
        return;
      }
      // Every other shortcut is disabled while typing in an editable field, so
      // j/k/n// etc. never collide with normal editing (issue #243).
      if (isTypingTarget(e.target)) return;

      if (e.key === "?") { e.preventDefault(); setShowHelp(true); return; }

      // g + [lane] chord: the first g arms it, the next lane key jumps.
      if (pendingG) {
        const lane = laneKeyToLane(e.key);
        setPendingG(false);
        if (lane) {
          e.preventDefault();
          const idx = visibleIssues.findIndex((i) => i._lane === lane);
          if (idx !== -1) setSelectedId(visibleIssues[idx].id);
          return;
        }
        if (isLaneJumpPrefix(e.key)) { setPendingG(true); return; }
      } else if (isLaneJumpPrefix(e.key)) {
        e.preventDefault();
        setPendingG(true);
        return;
      }

      if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); return; }
      if (e.key === "n" || e.key === "N") { e.preventDefault(); setCreateOpen(true); return; }
      if (e.key === "Enter") {
        // Let Enter inside open overlays/forms do its own thing.
        if (detailIssue || createOpen || showHelp) return;
        e.preventDefault();
        const issue = visibleIssues.find((i) => i.id === selectedId);
        if (issue) setDetailIssue(issue);
        return;
      }
      if (e.key === "j") {
        e.preventDefault();
        if (visibleIssues.length === 0) return;
        const cur = visibleIssues.findIndex((i) => i.id === selectedId);
        const next = cur === -1 ? 0 : Math.min(visibleIssues.length - 1, cur + 1);
        setSelectedId(visibleIssues[next].id);
        return;
      }
      if (e.key === "k") {
        e.preventDefault();
        if (visibleIssues.length === 0) return;
        const cur = visibleIssues.findIndex((i) => i.id === selectedId);
        const next = cur === -1 ? visibleIssues.length - 1 : Math.max(0, cur - 1);
        setSelectedId(visibleIssues[next].id);
        return;
      }
      // h/l move between lanes (wrapping at the ends), selecting the target
      // lane's first issue. Only considers lanes present in the visible board.
      if (e.key === "h" || e.key === "l") {
        e.preventDefault();
        const visibleLanes = [...new Set(visibleIssues.map((i) => i._lane))];
        if (visibleLanes.length === 0) return;
        const curIdx = visibleIssues.findIndex((i) => i.id === selectedId);
        const curLane = curIdx !== -1 ? visibleIssues[curIdx]._lane : null;
        let targetLane: LaneKey;
        if (curLane == null || !visibleLanes.includes(curLane)) {
          targetLane = visibleLanes[0];
        } else {
          const i = visibleLanes.indexOf(curLane);
          const delta = e.key === "l" ? 1 : -1;
          targetLane = visibleLanes[(i + delta + visibleLanes.length) % visibleLanes.length];
        }
        const target = visibleIssues.find((it) => it._lane === targetLane);
        if (target) setSelectedId(target.id);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visibleIssues, selectedId, detailIssue, createOpen, showHelp, pendingG, paletteOpen]);

  // Issue #243: keep the selected card in view as the selection moves (j/k/g).
  useEffect(() => {
    if (selectedId == null) return;
    const el = document.getElementById("board-card-" + selectedId);
    if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedId]);

  // Issue #243: focus the new-issue title when the form opens via the n key.
  useEffect(() => {
    if (createOpen) createTitleRef.current?.focus();
  }, [createOpen]);

  const hasActiveFilters = Object.keys(filters).length > 0
    || query.trim() !== ""
    || hiddenStatuses.size > 0
    || selectedLabels.length > 0;

  const flash = (msg: string) => { setNotice(msg); setTimeout(() => setNotice(null), 4000); };

  // Issue #249: export the currently-filtered issue set to CSV or JSON. The
  // serializer is pure and dependency-free (export.ts); here we resolve the
  // human-readable project/assignee names from the loaded lookup maps, then
  // trigger a client-side Blob download of the file. Both formats are built
  // from the same flattened rows, so they always agree — and both honor the
  // active filters ("export what I'm seeing"), with a clear/full board being
  // the default when no filters are applied.
  const exportContext = useMemo(() => ({
    projectName: (id: number | null) => (id != null ? projectById.get(id) ?? "" : ""),
    assigneeName: (id: number | null) => (id != null ? userById.get(id)?.name ?? "" : ""),
  }), [projectById, userById]);

  const exportVisible = useCallback((kind: "csv" | "json") => {
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === "csv") {
      downloadText(`board-${stamp}.csv`, issuesToCsv(visibleIssues, exportContext), "text/csv;charset=utf-8");
    } else {
      downloadText(`board-${stamp}.json`, issuesToJson(visibleIssues, exportContext), "application/json;charset=utf-8");
    }
    flash("Exported " + visibleIssues.length + " issue" + (visibleIssues.length === 1 ? "" : "s"));
  }, [visibleIssues, exportContext, flash]);

  // Guarded import (issue #367): read the selected file, parse/validate it via
  // the pure parseImport, and show the per-row preview. Nothing is created yet
  // — the operator reviews and confirms. Resolvers let the preview validate
  // assignee/project names against what the board already knows (the server
  // resolves authoritatively on import).
  const importCtx = useMemo(() => ({
    targetProjectId: importTarget === "" ? undefined : Number(importTarget),
    projectIdByName: (name: string) => projects.find((p) => p.name.toLowerCase() === name.toLowerCase())?.id ?? null,
    assigneeIdByName: (name: string) => users.find((u) => u.name.toLowerCase() === name.toLowerCase())?.id ?? null,
  }), [importTarget, projects, users]);

  const onImportFile = useCallback((file: File) => {
    file.text()
      .then((content) => {
        setImportFile({ name: file.name, content });
        setImportResult(null);
        try {
          const { result } = parseImportFile(content, file.name, importCtx);
          setImportPreview(result);
        } catch (e) {
          setImportPreview(null);
          flash("Import error: " + ((e as Error).message ?? e));
        }
      })
      .catch(() => flash("Could not read file"));
  }, [importCtx, flash]);

  // Confirm: POST the raw content to the server, which re-parses and creates
  // each valid row via the normal create path, then reload the board so the
  // new cards appear.
  const submitImport = useCallback(() => {
    if (!importFile || !importPreview || importPreview.validCount === 0 || importBusy) return;
    setImportBusy(true);
    api.importIssues({
      format: importPreview.format,
      content: importFile.content,
      projectId: importTarget === "" ? undefined : Number(importTarget),
    })
      .then((res) => { setImportResult(res); load(filters); })
      .catch((e) => flash("Import failed: " + ((e as Error).message ?? e)))
      .finally(() => setImportBusy(false));
  }, [importFile, importPreview, importTarget, importBusy, load, filters, flash]);

  // Create a new issue from the keyboard-opened form, then reload the board so
  // the new card appears immediately.
  const submitNewIssue = useCallback(() => {
    if (!createTitle.trim() || createBusy) return;
    setCreateBusy(true);
    api.createIssue({
      title: createTitle.trim(),
      description: createDesc.trim() || undefined,
      priority: createPriority,
      projectId: createProjectId === "" ? undefined : Number(createProjectId),
    })
      .then(() => { setCreateOpen(false); setCreateTemplateId(""); setCreateTitle(""); setCreateDesc(""); setCreateProjectId(""); setCreatePriority("medium"); load(filters); })
      .catch((e) => flash("Failed to create issue: " + ((e as Error).message ?? e)))
      .finally(() => setCreateBusy(false));
  }, [createTitle, createDesc, createPriority, createProjectId, createBusy, flash, load, filters]);

  // Recurring scheduled issues (issue #321): create a recurrence from a template
  // + cadence, then refresh the list. Pause/resume/delete only manage the
  // schedule — already-created issues stay on the board.
  const createRecurrence = useCallback(() => {
    api.createRecurrence({
      templateId: recurringTemplate,
      cadence: recurringCadence,
      projectId: recurringProject === "" ? undefined : Number(recurringProject),
    })
      .then(() => { loadRecurrences(); flash("Recurring template scheduled"); })
      .catch((e) => flash("Failed to schedule: " + ((e as Error).message ?? e)));
  }, [recurringTemplate, recurringCadence, recurringProject, loadRecurrences, flash]);
  const pauseRecurrence = useCallback((id: number) => {
    api.pauseRecurrence(id).then(loadRecurrences).catch((e) => flash("Failed to pause: " + ((e as Error).message ?? e)));
  }, [loadRecurrences, flash]);
  const resumeRecurrence = useCallback((id: number) => {
    api.resumeRecurrence(id).then(loadRecurrences).catch((e) => flash("Failed to resume: " + ((e as Error).message ?? e)));
  }, [loadRecurrences, flash]);
  const deleteRecurrence = useCallback((id: number) => {
    if (!confirm("Delete this recurrence? Already-created issues are kept.")) return;
    api.deleteRecurrence(id).then(loadRecurrences).catch((e) => flash("Failed to delete: " + ((e as Error).message ?? e)));
  }, [loadRecurrences, flash]);

  // Saved named board views (issue #344). The board is global (all projects),
  // so views are saved/loaded with no project scope here; the store supports
  // per-project scoping for callers that need it.
  const loadViews = useCallback(() => {
    api.views().then(setSavedViews).catch(console.error);
  }, []);
  useEffect(() => { loadViews(); }, [loadViews]);

  // Capture the CURRENT filter set into a ViewSpec (lanes shown, priority,
  // assignee, labels, search). Only lanes are serialized when some are hidden,
  // so the default (all shown) stays a neutral spec.
  const currentViewSpec = useCallback((): ViewSpec => ({
    lanes: hiddenStatuses.size > 0
      ? COLUMNS.filter((c) => !hiddenStatuses.has(c.status)).map((c) => c.status)
      : undefined,
    priority: filters.priority,
    assigneeId: filters.assigneeId,
    labels: selectedLabels.length > 0 ? selectedLabels : undefined,
    search: query.trim() ? query : undefined,
  }), [hiddenStatuses, filters, selectedLabels, query]);

  // Persist the current filter set as a named view.
  const saveCurrentView = useCallback(() => {
    const name = window.prompt("Name this saved view:");
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    api.createView({ name: trimmed, viewSpec: buildView(currentViewSpec()) })
      .then(() => { loadViews(); flash("Saved view \"" + trimmed + "\""); })
      .catch((e) => flash("Failed to save view: " + ((e as Error).message ?? e)));
  }, [currentViewSpec, loadViews, flash]);

  // Restore every filter dimension from a saved view in one action, and reflect
  // the filter state in the query string so the view is shareable/bookmarkable.
  const applyView = useCallback((v: ViewDto) => {
    let spec: ViewSpec;
    try { spec = parseView(v.view_spec); } catch { flash("Could not parse view \"" + v.name + "\""); return; }
    setFilters({ priority: spec.priority, assigneeId: spec.assigneeId });
    setSelectedLabels(spec.labels ?? []);
    setQuery(spec.search ?? "");
    // Empty/omitted lanes means ALL lanes shown (the default board).
    const shown = spec.lanes ?? [];
    setHiddenStatuses(new Set(COLUMNS.filter((c) => shown.length > 0 && !shown.includes(c.status)).map((c) => c.status)));
    // Reflect the view in the URL query string so it can be shared/bookmarked.
    // The spec is already URL-encodable (values percent-encoded); URLSearchParams
    // handles the query-string encoding, and get() decodes it back on load.
    const url = new URL(window.location.href);
    url.searchParams.set("view", v.view_spec);
    window.history.replaceState(null, "", url.toString());
    setViewMenuOpen(false);
  }, [flash]);

  const renameView = useCallback((v: ViewDto) => {
    const name = window.prompt("Rename view:", v.name);
    if (!name || !name.trim() || name.trim() === v.name) return;
    api.renameView(v.id, name.trim()).then(loadViews)
      .catch((e) => flash("Failed to rename: " + ((e as Error).message ?? e)));
  }, [loadViews, flash]);

  const deleteView = useCallback((v: ViewDto) => {
    if (!confirm("Delete view \"" + v.name + "\"? Issues are not affected.")) return;
    api.deleteView(v.id).then(() => { loadViews(); flash("Deleted view \"" + v.name + "\""); })
      .catch((e) => flash("Failed to delete: " + ((e as Error).message ?? e)));
  }, [loadViews, flash]);

  // Issue #360: act on a command-palette request when its seq changes. This is
  // what lets the palette (in App) drive board-owned actions from any page:
  // open the new-issue form (optionally pre-filled from a template), open the
  // recurring-templates modal, apply a saved named view, or filter to a project.
  // A ref guards against the effect re-running (its deps include `flash`, which
  // is recreated each render) so an action is only ever performed once per seq.
  const lastPaletteSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!paletteRequest) return;
    if (lastPaletteSeqRef.current === paletteRequest.seq) return;
    lastPaletteSeqRef.current = paletteRequest.seq;
    const req = paletteRequest;
    if (req.kind === "newIssue") {
      if (req.templateId) applySelectedTemplate(req.templateId);
      setCreateOpen(true);
    } else if (req.kind === "recurring") {
      setRecurringOpen(true);
    } else if (req.kind === "view") {
      const v = savedViews.find((sv) => sv.id === req.viewId);
      if (v) applyView(v);
      else flash("View not found");
    } else if (req.kind === "project") {
      setProjectFilter(req.projectId ?? null);
    }
  }, [paletteRequest, savedViews, applySelectedTemplate, applyView, flash]);

  // URL sharing (issue #344): opening a board URL with a valid ?view= spec
  // restores every filter dimension. An invalid/missing spec falls back to the
  // default board with no error.
  useEffect(() => {
    // URLSearchParams.get already decodes the query string, so the spec string
    // is the raw buildView output (values percent-encoded, & as separators).
    const v = new URLSearchParams(window.location.search).get("view");
    if (!v) return;
    try {
      const spec = parseView(v);
      setFilters({ priority: spec.priority, assigneeId: spec.assigneeId });
      setSelectedLabels(spec.labels ?? []);
      setQuery(spec.search ?? "");
      const shown = spec.lanes ?? [];
      setHiddenStatuses(new Set(COLUMNS.filter((c) => shown.length > 0 && !shown.includes(c.status)).map((c) => c.status)));
    } catch {
      // invalid/missing spec -> default board, no error.
    }
  }, []);

  // Issue #102: persist an item's labels through the PATCH issues/:id route.
  // Optimistically updates the open detail popup, and reverts with a notice if
  // the server rejects it.
  const saveLabels = useCallback((id: number, labels: string[]) => {
    setDetailIssue((d) => (d && d.id === id ? { ...d, labels } : d));
    api.updateIssue(id, { labels }).catch(() => {
      flash("Failed to save labels");
      load(filters);
    });
  }, [flash, load, filters]);

  // Issue #106: items always showed "medium" because intake/agent-created
  // issues default to it and there was no way to change severity. The detail
  // popup edits priority through the same PATCH issues/:id route used for
  // labels; optimistic in-place update (detail + board), revert with a notice
  // if the server rejects.
  const savePriority = useCallback((id: number, priority: IssueDto["priority"]) => {
    setDetailIssue((d) => (d && d.id === id ? { ...d, priority } : d));
    setBoard((b) => (b
      ? {
          ...b,
          columns: b.columns.map((c) => ({
            ...c,
            issues: c.issues.map((i) => (i.id === id ? { ...i, priority } : i)),
          })),
        }
      : b));
    api.updateIssue(id, { priority }).catch(() => {
      flash("Failed to update priority");
      load(filters);
    });
  }, [flash, load, filters]);

  // Issue #302: toggle a catalog label on the detail popup's item. Sanitizes so
  // only predefined keys are ever persisted; optimistic update + revert on error.
  const toggleDetailLabel = useCallback((key: string) => {
    if (!detailIssue) return;
    const next =
      detailIssue.labels.includes(key)
        ? detailIssue.labels.filter((l) => l !== key)
        : [...detailIssue.labels, key];
    saveLabels(detailIssue.id, sanitizeLabels(next));
  }, [detailIssue, saveLabels]);

  // Issue #389: watch/unwatch an issue. Optimistic toggle with a revert on
  // error. Pure additive metadata — never touches the issue, board, or feed.
  const toggleWatch = useCallback(async (id: number) => {
    setWatchBusy(id);
    const isWatching = watching.has(id);
    const apply = (w: boolean) => {
      setWatching((prev) => {
        const next = new Set(prev);
        if (w) next.add(id); else next.delete(id);
        return next;
      });
    };
    apply(!isWatching);
    try {
      const res = isWatching
        ? await api.unwatch(id, currentUserId)
        : await api.watch(id, currentUserId);
      apply(res.watching);
    } catch {
      apply(isWatching);
      flash("Failed to update watch");
    } finally {
      setWatchBusy(null);
    }
  }, [watching, currentUserId, flash]);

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

  // Issue #302: multi-select label filter — toggling a label adds/removes it
  // from the selected set; the board keeps issues carrying ALL of them (AND).
  const toggleLabel = (label: string) => {
    setSelectedLabels((s) =>
      s.includes(label) ? s.filter((l) => l !== label) : [...s, label],
    );
  };

  // Issue #202: delete a board item from any lane. Confirms before calling the
  // delete API, removes the card in place on success, and reverts (reloads)
  // with the server's clear message if the delete is refused (e.g. the item has
  // an open PR, is actively claimed, or sits in a not-yet-done release).
  // Issue #313: after confirming, the operator is prompted for an OPTIONAL
  // rejection reason, which is sent as ?reason= so recordRejectedIdea persists
  // WHY the idea was rejected. Blank/cancelled => no reason (stays null).
  // Issue #485: deleting a live in_progress + claimed ticket is a guarded
  // force-delete — it terminates the attached agent's session (releases the
  // claim) so the worker stops. The confirmation copy makes that explicit.
  const removeIssue = useCallback((id: number, title: string, force = false) => {
    const verb = force ? "Force-delete" : "Permanently delete";
    const consequence = force
      ? "\n\nThis will ALSO terminate the running agent's session and release its claim — the agent stops and is not respawned mid-task."
      : "";
    if (!window.confirm(`${verb} "${title}"? This cannot be undone.${consequence}`)) return;
    // Optional rejection reason (architect feature #227): why is this idea being
    // rejected? Blank is fine — the delete still proceeds with a null reason.
    const reason = window.prompt(
      `Optional rejection reason for "${title}" (leave blank to skip):`,
    );
    if (reason === null) return;
    const trimmed = reason.trim();
    setBoard((prev) => (prev
      ? { ...prev, columns: prev.columns.map((c) => ({ ...c, issues: c.issues.filter((i) => i.id !== id) })) }
      : prev));
    api.deleteIssue(id, trimmed || undefined, force).catch((e) => {
      flash("Failed to delete: " + ((e as Error).message ?? e));
      load(filters);
    });
  }, [board, filters, load]);

  // Issue #243: `selected` highlights the keyboard-selected card with the same
  // indigo border/shadow the drag state uses, so the operator can always see
  // which card j/k/g+[lane]/Enter will act on.
  const cardStyle = (i: IssueDto, dragging: boolean, selected: boolean): CSSProperties => ({
    background: "var(--bg-elevated)", border: "1px solid " + (dragging || selected ? "#4f46e5" : "var(--border)"),
    borderRadius: 8, padding: "8px 10px", marginBottom: 8, cursor: "grab",
    boxShadow: dragging || selected ? "0 4px 12px rgba(79,70,229,.25)" : "0 1px 2px rgba(0,0,0,.06)",
    opacity: dragging ? 0.6 : 1,
  });

  // Drop indicator: a 2px line rendered above the card at the drop index.
  const dropLine = { height: 2, background: "#4f46e5", borderRadius: 2, marginBottom: 8 } as CSSProperties;
  const showDropLine = (status: string, index: number) =>
    dragId != null && dropPos != null && dropPos.status === status && dropPos.index === index;

  return (
    <div style={{ padding: 20, overflowY: "auto", height: "100%", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <h2 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: 10 }}>
          Board
          {/* Issue #168: the board refreshes itself on a timer now, so the
              "Live" dot signals that the view updates without a manual reload. */}
          <span
            title={"Updates automatically. Last refreshed " + (lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : "…")}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 500, color: "var(--success-text)" }}
          >
            <span style={{ width: 8, height: 8, borderRadius: 8, background: "#22c55e", animation: "livepulse 1.5s infinite" }} />
            Live
          </span>
        </h2>
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        {/* Issue #174: free-text search — filters cards in place by matching
            the issue id, title, or description as you type. Applied locally on
            the live board payload, so it re-runs on every poll. Drag-and-drop
            is paused while a search is active (reordering a filtered subset is
            ambiguous), then resumes once cleared. */}
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search title, description, id… (press / to focus)"
          style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", fontSize: 13, minWidth: 240, background: "var(--bg-elevated)", color: "var(--text)" }}
        />
        <label style={{ fontSize: 13 }}>Priority
          <select value={filters.priority ?? ""} onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value || undefined }))}
            style={{ marginLeft: 6, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--border-strong)" }}>
            <option value="">all</option>
            {["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label style={{ fontSize: 13 }}>Assignee
          <select value={filters.assigneeId ?? ""} onChange={(e) => setFilters((f) => ({ ...f, assigneeId: e.target.value ? Number(e.target.value) : undefined }))}
            style={{ marginLeft: 6, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--border-strong)" }}>
            <option value="">anyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
          </select>
        </label>
        {labelOptions.length > 0 && (
          <span style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
            Labels
            {labelOptions.map((l) => {
              const active = selectedLabels.includes(l);
              const color = labelColor(l);
              return (
                <button key={l} onClick={() => toggleLabel(l)}
                  title={active ? "Filter out " + (labelMeta(l)?.name ?? l) : "Filter by " + (labelMeta(l)?.name ?? l)}
                  style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, border: "1px solid " + (active ? color : "var(--border-strong)"),
                    background: active ? color : "var(--bg-elevated)", color: active ? "#fff" : "var(--text-secondary)", cursor: "pointer", fontWeight: 600 }}>
                  {labelMeta(l)?.name ?? l}
                </button>
              );
            })}
          </span>
        )}
        {/* Issue #174: status-lane visibility chips — show/hide whole columns.
            Hiding a lane does not disturb the order of the remaining cards, so
            reorder/move stay correct on the visible lanes. */}
        <span style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
          Lanes
          {COLUMNS.map((c) => {
            const hidden = hiddenStatuses.has(c.status);
            return (
              <button key={c.status} onClick={() => toggleStatus(c.status)}
                title={hidden ? "Show " + c.title + " lane" : "Hide " + c.title + " lane"}
                style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, border: "1px solid var(--border-strong)",
                  background: hidden ? "var(--bg-sunken)" : "var(--accent)", color: hidden ? "var(--text-faint)" : "#fff", textDecoration: hidden ? "line-through" : "none", cursor: "pointer" }}>
                {c.title}
              </button>
            );
          })}
        </span>
        {hasActiveFilters && (
          <button onClick={() => { setFilters({}); setQuery(""); setHiddenStatuses(new Set()); setSelectedLabels([]); setProjectFilter(null); }} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>Clear filters</button>
        )}
        {projectFilter != null && (
          <span style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}>
            Project: <strong style={{ fontWeight: 600 }}>{projectById.get(projectFilter) ?? "#" + projectFilter}</strong>
            <button onClick={() => setProjectFilter(null)} title="Clear project filter" style={{ fontSize: 12, padding: "2px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", cursor: "pointer" }}>✕</button>
          </span>
        )}
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {/* Issue #344: saved named board views. "Save view" persists the
              current filter combination as a named preset; the "Views ▾"
              dropdown lists saved views and lets the operator apply (restores
              every filter dimension in one click), rename, or delete them. A
              saved view is shareable via the URL query string (the filter
              state is encoded in ?view=). Additive metadata only — never
              mutates issues or board state. */}
          <button onClick={saveCurrentView} title="Save the current filters as a named view"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>💾 Save view</button>
          <div style={{ position: "relative", display: "inline-flex" }}>
            <button onClick={() => setViewMenuOpen((o) => !o)} title="Saved views"
              style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>Views ▾</button>
            {viewMenuOpen && (
              <div style={{ position: "absolute", right: 0, top: "100%", marginTop: 4, minWidth: 220, maxHeight: 320, overflowY: "auto", background: "var(--bg-elevated)", border: "1px solid var(--border-strong)", borderRadius: 8, boxShadow: "0 6px 20px rgba(0,0,0,.2)", zIndex: 50, padding: 4 }}>
                {savedViews.length === 0 && <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--text-muted)" }}>No saved views yet.</div>}
                {savedViews.map((v) => (
                  <div key={v.id} style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 6px", borderRadius: 6 }}>
                    <button onClick={() => applyView(v)} title={"Apply \"" + v.name + "\""}
                      style={{ flex: 1, textAlign: "left", fontSize: 12, padding: "4px 8px", borderRadius: 6, border: "1px solid transparent", background: "transparent", color: "var(--text)", cursor: "pointer" }}>{v.name}</button>
                    <button onClick={() => renameView(v)} title="Rename" style={{ fontSize: 12, padding: "2px 6px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", cursor: "pointer" }}>✏️</button>
                    <button onClick={() => deleteView(v)} title="Delete" style={{ fontSize: 12, padding: "2px 6px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", cursor: "pointer" }}>🗑</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* Issue #249: export the currently-filtered issue set to CSV or JSON.
              Downloads happen client-side (Blob) from the already-loaded board
              payload; both formats honor the active filters. */}
          <button onClick={() => exportVisible("csv")} disabled={!board}
            title="Download the visible issues as a CSV file"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: board ? "pointer" : "default", opacity: board ? 1 : 0.5 }}>⤓ CSV</button>
          <button onClick={() => exportVisible("json")} disabled={!board}
            title="Download the visible issues as a JSON file"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: board ? "pointer" : "default", opacity: board ? 1 : 0.5 }}>⤓ JSON</button>
          {/* Issue #367: import issues from CSV/JSON — the reverse of export.
              Opens a guarded modal: pick a file, review the per-row preview,
              then confirm to create the issues via the normal create path. */}
          <button onClick={() => { setImportOpen(true); setImportResult(null); }} title="Import issues from a CSV/JSON file"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>⤒ Import</button>
          {/* Issue #243: discoverable entry point to the shortcut help overlay. */}
          <button onClick={() => setShowHelp(true)} title="Keyboard shortcuts"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>⌨ Shortcuts</button>
          {/* Issue #321: recurring scheduled issues — manage templates that
              auto-create a new issue on a cadence. */}
          <button onClick={() => setRecurringOpen(true)} title="Recurring templates"
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>♻ Recurring</button>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>WIP limits: in_progress ≤ 1 · review ≤ 2 · deploy = pending deployment · drag within a lane to reorder</span>
        </span>
      </div>
      {notice && <div style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 6, background: "var(--danger-bg)", border: "1px solid var(--danger-border)", color: "var(--danger-text)", fontSize: 13 }}>{notice}</div>}
      <style>{"@keyframes livepulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }"}</style>

      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        {filteredBoard?.columns.map((col) => {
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
                flex: 1, minWidth: 220, background: isOver ? "var(--accent-soft)" : "var(--bg-sunken)",
                border: "1px solid " + (isOver ? "#4f46e5" : "var(--border)"), borderRadius: 10, padding: 10,
                minHeight: 200,
              }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <strong style={{ fontSize: 14 }}>{col.title}</strong>
                <span style={{ fontSize: 12, padding: "2px 8px", borderRadius: 999, background: full ? "var(--danger-bg)" : "var(--border)", color: full ? "var(--danger-text)" : "var(--text-secondary)", fontWeight: 600 }}>
                  {limit > 0 ? col.issues.length + "/" + limit : col.issues.length}
                </span>
              </div>
              {col.issues.length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 12, textAlign: "center", padding: "20px 0" }}>Drop issues here</div>}
              {col.issues.map((i, idx) => {
                const u = i.assignee_id != null ? userById.get(i.assignee_id) : undefined;
                // Avatar = the LIVE WORKER (the claim), only while running — NOT the
                // assignee (an escalated rework can sit on devon while nobody runs it;
                // a review item stays assigned to its dev while archi reviews it).
                const claimer = i.claimed_by;
                // The live dot means an identity's worker is actively running on
                // THIS card — never render it in the done lane (a done card is
                // terminal; its claimer is the last worker, and their session may
                // still be heartbeating on a DIFFERENT item — the dot is
                // per-identity, so without this guard done cards look like they
                // are being worked on again).
                const live = claimer != null && col.status !== "done" && liveClaimers.has(claimer);
                return (
                  <div key={i.id}>
                    {showDropLine(col.status, idx) && <div style={dropLine} />}
                    <div id={"board-card-" + i.id}
                      draggable={query.trim() === ""}
                      title={query.trim() !== "" ? "Drag is paused while searching" : undefined}
                      onDragStart={() => { setDragId(i.id); setDropPos(null); }}
                      onDragEnd={() => { setDragId(null); setDropPos(null); }}
                      onClick={() => setDetailIssue(i)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setOverStatus(col.status);
                        // Split the card in half: top half -> insert before, bottom half -> insert after.
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const before = e.clientY < rect.top + rect.height / 2;
                        setDropPos({ status: col.status, index: before ? idx : idx + 1 });
                      }}
                      style={{ ...cardStyle(i, dragId === i.id, selectedId === i.id) }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 8, background: PRIORITY_COLORS[i.priority] ?? "#94a3b8", flexShrink: 0 }} />
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{i.title}</span>
                        {/* Issue #202: delete affordance on every lane's cards,
                            with a confirmation step; the server enforces the
                            open-PR / active-claim / release guards. */}
                        <button
                            title={i.status === "in_progress" && i.claimed_by ? "Force-delete this item (kills the agent's session)" : "Delete this item"}
                            onClick={(e) => { e.stopPropagation(); removeIssue(i.id, i.title, i.status === "in_progress" && !!i.claimed_by); }}
                            style={{ background: "none", border: "none", cursor: "pointer", color: "var(--border-strong)", fontSize: 14, padding: "0 2px", lineHeight: 1 }}
                          >
                            🗑
                          </button>
                        {live && (() => {
                          const liveSession = sessions.find((s) => s.identity === claimer);
                          const chip = (
                            <span title={claimer + " is working on this right now — click to view the live session trace"} style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: liveSession ? "pointer" : "default" }}>
                              <span style={{ width: 8, height: 8, borderRadius: 8, background: "#22c55e", animation: "livepulse 1.5s infinite" }} />
                              <span style={{ width: 22, height: 22, borderRadius: "50%", background: avatarColor(claimer), color: "#fff", fontSize: 10, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                                {avatarInitials(claimer)}
                              </span>
          </span>
                          );
                          return liveSession ? (
                            <span
                              onClick={(e) => { e.stopPropagation(); setTraceSession(liveSession); }}
                              style={{ marginLeft: "auto", display: "inline-flex" }}
                            >{chip}</span>
                          ) : (
                            <span style={{ marginLeft: "auto", display: "inline-flex" }}>{chip}</span>
                          );
                        })()}
                      </div>
                      {/* Project label (issue #186): which project this issue belongs to. */}
                      <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
                        {i.project_id != null && <ProjectBadge name={projectById.get(i.project_id) ?? ""} />}
                        {/* Spec badge + rank badge (issue #103) */}
                        {i.spec && i.spec.trim() !== "" && (
                          <span title="Has a spec" style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, background: "var(--warning-bg)", color: "var(--warning-text)", fontWeight: 600 }}>
                            spec
                          </span>
                        )}
                        <RankBadge rank={i.spec_rank} />
                      </div>
                      {/* Issue #302: colored label chips (stable catalog color per key). */}
                      {i.labels.length > 0 && (
                        <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
                          {i.labels.map((l) => (
                            <span key={l} title={labelMeta(l)?.name ?? l} style={{ fontSize: 10, padding: "1px 8px", borderRadius: 999, background: labelColor(l), color: "#fff", fontWeight: 600, whiteSpace: "nowrap" }}>
                              {labelMeta(l)?.name ?? l}
                            </span>
                          ))}
                        </div>
                      )}
                      {/* Feature #91: an issue in the review lane with an open PR shows a
                          link straight to that pull request on its board card. Issues in
                          review without an open PR (or cards in other lanes) render nothing. */}
                      {col.status === "review" && i.prUrl && (
                        <div style={{ marginTop: 6 }}>
                          <a href={i.prUrl} target="_blank" rel="noreferrer"
                            title={"Open pull request #" + (i.pr_number ?? "")}
                            style={{ fontSize: 11, fontWeight: 600, color: "#2563eb", textDecoration: "none" }}>
                            View pull request ↗
                          </a>
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontSize: 11, color: "var(--text-muted)" }}>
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
      {!board && <p style={{ color: "var(--text-muted)" }}>Loading board…</p>}

      {/* Detail view popup */}
      {detailIssue && (
        <div
          onClick={() => setDetailIssue(null)}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)",
            display: "flex", alignItems: "center", justifyContent: "center",
            zIndex: 1000,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "var(--bg-elevated)", borderRadius: 12, padding: 24, maxWidth: 640,
              width: "90%", maxHeight: "80vh", overflowY: "auto",
              boxShadow: "0 8px 32px rgba(0,0,0,.2)",
            }}
          >
            {/* Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18 }}>{detailIssue.title}</h3>
                <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {/* Issue #106: priority was read-only (a static chip) — items
                      created via intake or by agents default to "medium" and the
                      reporter saw no way to update severity. It is now an inline
                      select persisted via PATCH issues/:id. Colors use theme
                      tokens so it reads correctly in dark mode (#225). */}
                  <select
                    value={detailIssue.priority}
                    title="Set priority"
                    onChange={(e) => savePriority(detailIssue.id, e.target.value as IssueDto["priority"])}
                    style={{ fontSize: 12, padding: "2px 6px", borderRadius: 999, border: "1px solid var(--border-strong)", background: PRIORITY_COLORS[detailIssue.priority] ?? "#94a3b8", color: "#fff", fontWeight: 600, cursor: "pointer" }}
                  >
                    {(["low", "medium", "high", "urgent"] as const).map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <span style={{ fontSize: 12, padding: "2px 8px", borderRadius: 999, background: "var(--bg-muted)", color: "var(--text-secondary)" }}>{detailIssue.status}</span>
                  {/* Issue #389: watch/unwatch toggle. Pure additive metadata —
                      never mutates the issue, board, or the existing feed. */}
                  <button
                    onClick={() => toggleWatch(detailIssue.id)}
                    disabled={watchBusy === detailIssue.id}
                    title={watching.has(detailIssue.id) ? "Stop watching this issue" : "Watch this issue (adds it to your Following view)"}
                    style={{ fontSize: 12, padding: "2px 10px", borderRadius: 999, border: "1px solid " + (watching.has(detailIssue.id) ? "#059669" : "var(--border-strong)"), background: watching.has(detailIssue.id) ? "#059669" : "var(--bg-sunken)", color: watching.has(detailIssue.id) ? "#fff" : "var(--text-secondary)", cursor: "pointer", fontWeight: 600 }}
                  >{watching.has(detailIssue.id) ? "✓ Watching" : "+ Watch"}</button>
                  {detailIssue.labels.length > 0 && detailIssue.labels.map((l) => (
                    <span key={l} title={labelMeta(l)?.name ?? l} style={{ fontSize: 11, padding: "1px 8px", borderRadius: 999, background: labelColor(l), color: "#fff", fontWeight: 600 }}>{labelMeta(l)?.name ?? l}</span>
                  ))}
                  {detailIssue.spec && detailIssue.spec.trim() !== "" && (
                    <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, background: "var(--warning-bg)", color: "var(--warning-text)", fontWeight: 600 }}>spec</span>
                  )}
                  {/* Issue #103: show the assigned rank in the detail header too */}
                  <RankBadge rank={detailIssue.spec_rank} />
                </div>
              </div>
              <button
                onClick={() => setDetailIssue(null)}
                style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: "var(--text-muted)", lineHeight: 1 }}
              >
                ✕
              </button>
            </div>

            {/* Description */}
            <div style={{ marginBottom: 16 }}>
              <strong style={{ fontSize: 13, color: "var(--text-muted)" }}>Description</strong>
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap", marginTop: 4, lineHeight: 1.5 }}>{detailIssue.description || "(no description)"}</div>
            </div>

            {/* Labels (issue #302): the fixed label catalog as toggleable, colored
                chips. Clicking a chip adds/removes that label on the item, persisted
                via PATCH issues/:id. Custom label creation is out of scope. */}
            <div style={{ marginBottom: 16 }}>
              <strong style={{ fontSize: 13, color: "var(--text-muted)" }}>Labels</strong>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
                {LABEL_CATALOG.map((l) => {
                  const on = detailIssue.labels.includes(l.key);
                  return (
                    <button key={l.key} title={on ? "Remove " + l.name : "Add " + l.name}
                      onClick={() => toggleDetailLabel(l.key)}
                      style={{ fontSize: 11, padding: "2px 10px", borderRadius: 999, border: "1px solid " + (on ? l.color : "var(--border-strong)"),
                        background: on ? l.color : "var(--bg-sunken)", color: on ? "#fff" : "var(--text-secondary)", cursor: "pointer", fontWeight: 600 }}>
                      {on ? "✓ " : "+ "}{l.name}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Metadata */}
            <div style={{ display: "flex", gap: 16, fontSize: 12, color: "var(--text-muted)", marginBottom: 16, flexWrap: "wrap" }}>
              {/* Issue #186: show the project this issue belongs to. */}
              {detailIssue.project_id != null && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  Project: <ProjectBadge name={projectById.get(detailIssue.project_id) ?? ""} />
                </span>
              )}
              <span>Created: {fmtDate(detailIssue.created_at)}</span>
              <span>Updated: {fmtDate(detailIssue.updated_at)}</span>
              {detailIssue.assignee_id != null && (
                <span>Assignee: {userById.get(detailIssue.assignee_id)?.name ?? "unknown"}</span>
              )}
              {(detailIssue.spec_rank === "junior" || detailIssue.spec_rank === "senior") && (
                <span>Rank: {detailIssue.spec_rank}</span>
              )}
              {detailIssue.due_date != null && (
                <span style={{ color: isOverdue(detailIssue) ? "#dc2626" : "#64748b" }}>Due: {fmtDate(detailIssue.due_date)}</span>
              )}
            </div>

            {/* Live session trace: a claimed item whose worker is running right
                now links to its rendered session trace (re-exported every minute
                by the worker, so it is live). */}
            {(() => {
              const liveSession = detailIssue.claimed_by != null ? sessions.find((s) => s.identity === detailIssue.claimed_by) : null;
              return liveSession ? (
                <div style={{ marginBottom: 16 }}>
                  <button
                    onClick={() => setTraceSession(liveSession)}
                    title="The worker re-exports its rendered session trace every minute — this follows the running session live."
                    style={{ fontSize: 12, fontWeight: 600, color: "var(--success-text)", background: "var(--success-bg)", border: "1px solid var(--success-border)", borderRadius: 6, padding: "6px 12px", cursor: "pointer" }}
                  >● Live session trace — click to view</button>
                </div>
              ) : null;
            })()}

            {/* Spec */}
            {detailIssue.spec && detailIssue.spec.trim() !== "" ? (
              <div>
                <strong style={{ fontSize: 13, color: "var(--text-muted)" }}>Spec</strong>
                <div style={{
                  fontSize: 13, whiteSpace: "pre-wrap", marginTop: 4, lineHeight: 1.5,
                  padding: 12, background: "var(--bg-sunken)", borderRadius: 8, border: "1px solid var(--border)",
                }}>
                  {detailIssue.spec}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 13, color: "var(--text-faint)", fontStyle: "italic" }}>No spec yet</div>
            )}
          </div>
        </div>
      )}

      {/* Session trace popup (issue #101): view a live/recorded trace without
          leaving the board tab — it renders as a modal here instead of
          navigating to /dashboard?trace=... */}
      {traceSession && <TraceModal session={traceSession} onClose={() => setTraceSession(null)} />}

      {/* Issue #243: keyboard-shortcut help overlay (press ? to open, Esc to close). */}
      {showHelp && (
        <div onClick={() => setShowHelp(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 560, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, boxShadow: "0 10px 40px rgba(0,0,0,0.25)", maxHeight: "80vh", overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ fontSize: 17, margin: 0 }}>Keyboard shortcuts</h2>
              <button onClick={() => setShowHelp(false)} title="Close (Esc)" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 18, color: "var(--text-secondary)" }}>✕</button>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 12 }}>Keys</th>
                  <th style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 12 }}>Action</th>
                  <th style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 12 }}>Description</th>
                </tr>
              </thead>
              <tbody>
                {buildHelpTable().map((r) => (
                  <tr key={r.label}>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", whiteSpace: "nowrap", fontWeight: 600, color: "var(--accent-text)" }}><code>{r.keys}</code></td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", fontWeight: 500 }}>{r.label}</td>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", color: "var(--text-secondary)" }}>{r.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 0, marginTop: 12 }}>Shortcuts are disabled while you are typing in a field. Press Esc to close this overlay.</p>
          </div>
        </div>
      )}

      {/* Issue #243: new-issue form (opened by the n shortcut). */}
      {createOpen && (
        <div onClick={() => setCreateOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 460, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, boxShadow: "0 10px 40px rgba(0,0,0,0.25)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ fontSize: 17, margin: 0 }}>New issue</h2>
              <button onClick={() => setCreateOpen(false)} title="Close (Esc)" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 18, color: "var(--text-secondary)" }}>✕</button>
            </div>
            <input
              ref={createTitleRef}
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submitNewIssue(); } }}
              placeholder="Issue title"
              style={{ width: "100%", boxSizing: "border-box", padding: 10, marginBottom: 10, border: "1px solid var(--border-strong)", borderRadius: 6, fontSize: 14, background: "var(--bg-elevated)", color: "var(--text)" }}
            />
            <textarea
              value={createDesc}
              onChange={(e) => setCreateDesc(e.target.value)}
              placeholder="Description"
              rows={4}
              style={{ width: "100%", boxSizing: "border-box", padding: 10, marginBottom: 10, border: "1px solid var(--border-strong)", borderRadius: 6, fontSize: 14, resize: "vertical", background: "var(--bg-elevated)", color: "var(--text)" }}
            />
            <select value={createTemplateId} onChange={(e) => applySelectedTemplate(e.target.value)} style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", marginBottom: 10, borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }} title="Issue template">
              <option value="">(blank — empty issue)</option>
              {listTemplates().map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
            <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
              <select value={createPriority} onChange={(e) => setCreatePriority(e.target.value as IssueDto["priority"])} style={{ flex: 1, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                {(["low", "medium", "high", "urgent"] as const).map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <select value={createProjectId} onChange={(e) => setCreateProjectId(e.target.value === "" ? "" : Number(e.target.value))} style={{ flex: 1, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <button
              onClick={submitNewIssue}
              disabled={!createTitle.trim() || createBusy}
              style={{ width: "100%", padding: 10, borderRadius: 6, border: "none", background: createTitle.trim() && !createBusy ? "var(--accent)" : "var(--border-strong)", color: "#fff", fontWeight: 600, cursor: createTitle.trim() && !createBusy ? "pointer" : "default", fontSize: 14 }}
            >{createBusy ? "Creating…" : "Create issue"}</button>
          </div>
        </div>
      )}
      {recurringOpen && (
        <div onClick={() => setRecurringOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg-panel)", border: "1px solid var(--border-strong)", borderRadius: 12, maxWidth: 640, width: "100%", maxHeight: "86vh", overflowY: "auto", padding: 18, boxShadow: "0 20px 50px rgba(0,0,0,0.4)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ fontSize: 17, margin: 0 }}>Recurring templates</h2>
              <button onClick={() => setRecurringOpen(false)} title="Close" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 18, color: "var(--text-secondary)" }}>✕</button>
            </div>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 0 }}>Mark a reusable template as recurring and the board auto-creates a new issue on each due date. Pausing/deleting a recurrence never removes already-created issues.</p>

            {/* Create a new recurrence. */}
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 16, padding: 12, border: "1px solid var(--border-strong)", borderRadius: 8 }}>
              <select value={recurringTemplate} onChange={(e) => setRecurringTemplate(e.target.value)} title="Template" style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                {listTemplates().map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
              <select value={recurringCadence} onChange={(e) => setRecurringCadence(e.target.value as Cadence)} title="Cadence" style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                {(["daily", "weekly", "monthly"] as const).map((c) => <option key={c} value={c}>{cadenceLabel(c)}</option>)}
              </select>
              <select value={recurringProject} onChange={(e) => setRecurringProject(e.target.value === "" ? "" : Number(e.target.value))} title="Project" style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button onClick={createRecurrence} style={{ padding: "6px 14px", borderRadius: 6, border: "none", background: "var(--accent)", color: "#fff", fontWeight: 600, cursor: "pointer" }}>Schedule</button>
            </div>

            {/* List existing recurrences with schedule + next-run preview. */}
            {recurrences.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>No recurring templates yet.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {recurrences.map((r) => {
                  const tpl = listTemplates().find((t) => t.id === r.template_id);
                  const next = nextOccurrence(r.cadence as Cadence, r.next_run_at);
                  return (
                    <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", border: "1px solid var(--border-strong)", borderRadius: 8, background: "var(--bg-elevated)" }}>
                      <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>{tpl?.label ?? r.template_id}{r.enabled ? "" : " (paused)"}</span>
                        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          {cadenceLabel(r.cadence as Cadence)} · next run {new Date(next).toLocaleString()}
                        </span>
                      </span>
                      {r.enabled ? (
                        <button onClick={() => pauseRecurrence(r.id)} style={{ fontSize: 11, padding: "3px 9px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-sunken)", cursor: "pointer" }}>Pause</button>
                      ) : (
                        <button onClick={() => resumeRecurrence(r.id)} style={{ fontSize: 11, padding: "3px 9px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--accent)", color: "#fff", cursor: "pointer" }}>Resume</button>
                      )}
                      <button onClick={() => deleteRecurrence(r.id)} style={{ fontSize: 11, padding: "3px 9px", borderRadius: 6, border: "1px solid var(--danger-border)", background: "transparent", color: "var(--danger-text)", cursor: "pointer" }}>Delete</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Issue #367: guarded import of issues from CSV/JSON. The operator picks a
          file (or pastes content), reviews the per-row preview (valid + invalid),
          and confirms to create the issues. Nothing is created until confirm. */}
      {importOpen && (
        <div onClick={() => setImportOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 640, background: "var(--bg-panel)", border: "1px solid var(--border-strong)", borderRadius: 12, maxHeight: "86vh", overflowY: "auto", padding: 18, boxShadow: "0 20px 50px rgba(0,0,0,0.4)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ fontSize: 17, margin: 0 }}>Import issues</h2>
              <button onClick={() => setImportOpen(false)} title="Close" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 18, color: "var(--text-secondary)" }}>✕</button>
            </div>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 0 }}>Load a previously-exported (or spreadsheet-shaped) CSV/JSON file into this board. Each row is validated before creation; invalid rows are skipped and reported. Imported issues are fresh — they never carry over the source id, timestamps, PR or release.</p>

            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
              <input type="file" accept=".csv,.json,.txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) onImportFile(f); }} style={{ flex: 1, minWidth: 220, fontSize: 12 }} />
              <select value={importTarget} onChange={(e) => setImportTarget(e.target.value === "" ? "" : Number(e.target.value))} title="Target project" style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text)" }}>
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            {importFile && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 10 }}>
                <strong style={{ color: "var(--text)" }}>{importFile.name}</strong> · format {importPreview?.format ?? "?"}
              </div>
            )}

            {importPreview && importPreview.rows.length > 0 ? (
              <>
                <div style={{ fontSize: 13, marginBottom: 8, fontWeight: 600 }}>
                  <span style={{ color: "var(--ok)" }}>{importPreview.validCount} valid</span>
                  {" · "}
                  <span style={{ color: importPreview.invalidCount > 0 ? "var(--danger-text)" : "var(--text-muted)" }}>{importPreview.invalidCount} invalid</span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 260, overflowY: "auto", marginBottom: 12 }}>
                  {importPreview.rows.map((row) => (
                    <div key={row.rowIndex} style={{ padding: "6px 10px", border: "1px solid var(--border-strong)", borderRadius: 8, background: "var(--bg-elevated)" }}>
                      <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}>
                        <span style={{ color: "var(--text-muted)", fontSize: 11 }}>#{row.rowIndex}</span>
                        <span style={{ fontWeight: row.issue ? 600 : 400, color: row.issue ? "var(--text)" : "var(--danger-text)" }}>{row.title || "(no title)"}</span>
                        {row.issue && (
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {row.issue.status} · {row.issue.priority}{row.issue.labels.length ? " · " + row.issue.labels.join(", ") : ""}
                          </span>
                        )}
                      </div>
                      {row.errors.map((err, i) => <div key={i} style={{ fontSize: 11, color: "var(--danger-text)" }}>✕ {err}</div>)}
                      {row.warnings.map((w, i) => <div key={i} style={{ fontSize: 11, color: "var(--warn)" }}>⚠ {w}</div>)}
                    </div>
                  ))}
                </div>
              </>
            ) : importPreview ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>No rows found — the file is empty or has no recognized columns.</p>
            ) : null}

            {importResult && (
              <div style={{ fontSize: 13, padding: "10px 12px", borderRadius: 8, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", marginBottom: 12 }}>
                <strong>Imported {importResult.created} issue{importResult.created === 1 ? "" : "s"}</strong>
                {importResult.invalid > 0 && <span style={{ color: "var(--danger-text)" }}> · {importResult.invalid} skipped</span>}
                {importResult.results.filter((r) => r.ok).length > 0 && (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
                    {importResult.results.filter((r) => r.ok).map((r) => <li key={r.rowIndex}>#{r.issueId} · {r.title}</li>)}
                  </ul>
                )}
                {importResult.results.filter((r) => !r.ok).length > 0 && (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12, color: "var(--danger-text)" }}>
                    {importResult.results.filter((r) => !r.ok).map((r) => <li key={r.rowIndex}>#{r.rowIndex} · {r.title} — {r.error}</li>)}
                  </ul>
                )}
              </div>
            )}

            <button
              onClick={submitImport}
              disabled={!importFile || !importPreview || importPreview.validCount === 0 || importBusy}
              style={{ width: "100%", padding: 10, borderRadius: 6, border: "none", background: importFile && importPreview && importPreview.validCount > 0 && !importBusy ? "var(--accent)" : "var(--border-strong)", color: "#fff", fontWeight: 600, cursor: importFile && importPreview && importPreview.validCount > 0 && !importBusy ? "pointer" : "default", fontSize: 14 }}
            >{importBusy ? "Importing…" : importPreview && importPreview.validCount > 0 ? `Import ${importPreview.validCount} issue${importPreview.validCount === 1 ? "" : "s"}` : "Import"}</button>
          </div>
        </div>
      )}
    </div>
  );
}

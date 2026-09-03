import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ChannelDto, ChatEventDto, IdeaDto, MessageDto, ProjectDto, ReleaseDto, ViewDto } from "@collective/contracts";
import { api, type BoardDto } from "./api.js";
import { Dashboard } from "./Dashboard.js";
import { Board, type PaletteRequest } from "./Board.js";
import { Settings } from "./Settings.js";
import { Releases } from "./Releases.js";
import { Changelog } from "./Changelog.js";
import { Agents } from "./Agents.js";
import { Analytics } from "./Analytics.js";
import { FeatureRequest } from "./FeatureRequest.js";
import { ThemeToggle } from "./ThemeToggle.js";
import { useTheme } from "./useTheme.js";
import { GlobalSearch } from "./GlobalSearch.js";
import { Deleted } from "./Deleted.js";
import { Following } from "./Following.js";
// Issue #360: command palette (Ctrl/Cmd-K) — a pure command registry + matcher
// (commandPalette.ts) and the modal React component (CommandPalette.tsx).
import { CommandPalette } from "./CommandPalette.js";
import { buildCommands, isPaletteOpenKey } from "./commandPalette.js";

// Public intake route (issue #63). The SPA fallback serves index.html for these
// paths, so we read the pathname to render the feature-request form standalone.
const FEATURE_REQUEST_PATHS = new Set(["/feature-request", "/request"]);

const MENTION_RE = /(@[A-Za-z][A-Za-z0-9_.-]*)/g;

// Pathname routing for the top-level pages (the SPA fallback serves index.html
// for these paths): the active tab derives from the URL, so a refresh lands on
// the same page and browser back/forward work. "/" defaults to the Board.
const VIEW_PATHS = ["board", "dashboard", "chat", "settings", "releases", "changelog", "agents", "analytics", "deleted", "following"] as const;
type View = (typeof VIEW_PATHS)[number];
function viewFromPath(p: string): View {
  const seg = p.split("/")[1] ?? "";
  return (VIEW_PATHS as readonly string[]).includes(seg) ? (seg as View) : "board";
}

function renderBody(body: string) {
  return body.split(MENTION_RE).map((part, idx) =>
    part.startsWith("@")
      ? <span key={idx} style={{ color: "#4f46e5", fontWeight: 600, background: "var(--accent-soft)", borderRadius: 4, padding: "0 2px" }}>{part}</span>
      : <span key={idx}>{part}</span>,
  );
}

export function App() {
  const [channels, setChannels] = useState<ChannelDto[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [messages, setMessages] = useState<(MessageDto & { author: string })[]>([]);
  const [draft, setDraft] = useState("");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [ideas, setIdeas] = useState<IdeaDto[]>([]);
  const [ideaTitle, setIdeaTitle] = useState("");
  const [ideaDesc, setIdeaDesc] = useState("");
  const [ideaModalOpen, setIdeaModalOpen] = useState(false);
  const [archFeatureBusy, setArchFeatureBusy] = useState(false);
  const [archFeatureNotice, setArchFeatureNotice] = useState<string | null>(null);
  const [board, setBoard] = useState<BoardDto | null>(null);
  // Issue #360: command palette state. `paletteOpen` drives the modal; the
  // palette's "New issue"/"New recurring"/"Apply view"/"Open project" commands
  // navigate to the board and ask it (via `paletteRequest`) to act. `seq` is
  // monotonic so the board effect fires even for a repeat of the same kind.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteRequest, setPaletteRequest] = useState<PaletteRequest | null>(null);
  const paletteSeqRef = useRef(0);
  // Ref to the "⌘K Commands" top-nav trigger button, so closing the palette
  // can restore focus to the element that opened it (accessibility requirement).
  const paletteTriggerRef = useRef<HTMLButtonElement>(null);
  // Close the palette AND return focus to the trigger button on every close
  // path (Escape, running a command, outside-click). Without this, the modal
  // unmounts and focus falls to <body>, losing the keyboard user's place.
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
    paletteTriggerRef.current?.focus();
  }, []);
  // Saved named views + releases, so the palette can list "Apply view X" and
  // "Open release X" commands (both dispatch through existing routes/APIs).
  const [views, setViews] = useState<ViewDto[]>([]);
  const [releases, setReleases] = useState<ReleaseDto[]>([]);
  const [view, setView] = useState<View>(() => viewFromPath(window.location.pathname));
  const [path, setPath] = useState<string>(window.location.pathname);
  const navigate = (to: string) => { window.history.pushState({}, "", to); setPath(to); setView(viewFromPath(to)); };
  const [unread, setUnread] = useState<Record<number, number>>({});
  const [mentionUnread, setMentionUnread] = useState(false);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const { mode, setMode, effective } = useTheme();

  // Scroll to bottom helper — only scrolls if user hasn't manually scrolled up.
  // Scrolls the chat container DIRECTLY (scrollTop = scrollHeight) rather than
  // scrollIntoView: scrollIntoView walks every scrollable ancestor, so it also
  // scrolls the page when the chat list is taller than the viewport.
  const scrollToBottom = useCallback(() => {
    if (userScrolledUp) return;
    requestAnimationFrame(() => {
      const el = messagesContainerRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }, [userScrolledUp]);

  const tabStyle = (active: boolean): CSSProperties => ({
    padding: "6px 14px", borderRadius: 6, border: "1px solid " + (active ? "#4f46e5" : "var(--border-strong)"),
    background: active ? "var(--accent-soft)" : "var(--bg-elevated)", cursor: "pointer", fontWeight: active ? 600 : 400,
  });

  useEffect(() => {
    const onPop = () => { const p = window.location.pathname; setPath(p); setView(viewFromPath(p)); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => { api.channels().then(setChannels).catch(console.error); }, []);

  // Open a conversation on load: restore the last active channel (localStorage),
  // else the first channel — the chat never sits on the empty "Pick a channel"
  // state, so the auto-scroll always has content to land on.
  useEffect(() => {
    if (active != null || channels.length === 0) return;
    const saved = localStorage.getItem("collective.lastChannel");
    const found = channels.find((c) => String(c.id) === saved) ?? channels[0];
    if (found) setActive(found.id);
  }, [channels, active]);
  // remember the active channel for the next visit
  useEffect(() => {
    if (active != null) localStorage.setItem("collective.lastChannel", String(active));
  }, [active]);
  useEffect(() => { api.projects().then(setProjects).catch(console.error); }, []);
  useEffect(() => { api.ideas().then(setIdeas).catch(console.error); }, []);
  useEffect(() => { api.board().then(setBoard).catch(console.error); }, []);
  // Issue #360: the command palette lists saved named views and releases, so
  // it can build "Apply view X" and "Open release X" commands.
  useEffect(() => { api.views().then(setViews).catch(console.error); }, []);
  useEffect(() => { api.releases().then(setReleases).catch(console.error); }, []);

  // Issue #360: Ctrl/Cmd-K opens the command palette from any page. This is a
  // global launcher (complementary to global search and the board shortcuts) —
  // it works regardless of which page is showing. preventDefault stops the
  // browser's own Ctrl+K default. The palette's own keydown handler closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteOpenKey(e)) return;
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (active == null) return;
    setUserScrolledUp(false);
    api.messages(active).then((msgs) => {
      // Filter to last 24 hours
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const filtered = msgs.filter((m) => m.created_at >= cutoff);
      setMessages(filtered);
      // Auto-scroll to the most recent message after the channel's messages
      // render. Double-rAF: a SINGLE rAF still races the React commit on the
      // initial load — it can fire before the new list is painted (the container
      // is still the previous/empty state's, so it stays at the top). The second
      // rAF always runs after the commit + paint, landing on the settled bottom.
      // Direct container scroll (scrollTop = scrollHeight) — never scrollIntoView,
      // which would also scroll the page.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = messagesContainerRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });
      });
    }).catch(console.error);
    // opening a channel marks it read
    setUnread((u) => (u[active] ? { ...u, [active]: 0 } : u));
    localStorage.setItem("collective.seen." + active, String(Date.now()));
  }, [active]);

  useEffect(() => {
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws/chat");
    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data) as ChatEventDto;
      if (ev.type === "message.created") {
        // Only append messages that belong to the currently open channel.
        if (ev.message.channel_id === active) {
          setMessages((m) => {
            const cutoff = Date.now() - 24 * 60 * 60 * 1000;
            const newMsg = { ...ev.message, author: ev.author };
            // Don't add if already present or outside 24h window
            if (m.some((x) => x.id === ev.message.id)) return m;
            if (ev.message.created_at < cutoff) return m;
            return [...m, newMsg];
          });
          // Auto-scroll when a new message arrives and user is at bottom
          scrollToBottom();
        }
        // notifications: messages arriving outside the open channel are unread
        if (ev.message.channel_id !== active) {
          setUnread((u) => ({ ...u, [ev.message.channel_id]: (u[ev.message.channel_id] ?? 0) + 1 }));
          if (ev.message.mentions.length > 0) setMentionUnread(true);
        }
      }
      if (ev.type === "channel.created") setChannels((c) => (c.some((x) => x.id === ev.channel.id) ? c : [...c, ev.channel]));
    };
    return () => ws.close();
  }, [active]);

  const send = useCallback(() => {
    if (!draft.trim() || active == null) return;
    api.postMessage({ channelId: active, body: draft }).then(() => setDraft("")).catch(console.error);
  }, [draft, active]);

  const submitIdea = useCallback(() => {
    if (!ideaTitle.trim()) return;
    api.createIdea({ title: ideaTitle, description: ideaDesc }).then(() => {
      setIdeaTitle(""); setIdeaDesc(""); setIdeaModalOpen(false);
      return api.ideas();
    }).then(setIdeas).catch(console.error);
  }, [ideaTitle, ideaDesc]);

  // Issue #171: the "Architect features" top-bar button. It asks the server to
  // go over every project and enqueue a feature-suggestion request (a backlog
  // item) for the architect to fill in. Show a short notice summarizing how many
  // requests were created vs. skipped as already-open duplicates.
  const runArchitectFeatures = useCallback(() => {
    if (archFeatureBusy) return;
    setArchFeatureBusy(true);
    setArchFeatureNotice(null);
    api.architectFeatures()
      .then((r) => {
        const created = r.created.length;
        const skipped = r.skipped.length;
        const errors = r.errors.length;
        let msg: string;
        if (created === 0 && skipped === 0 && errors === 0) {
          msg = "No projects found to enqueue architect-feature requests.";
        } else if (created === 0) {
          msg = "All projects already have an open architect-feature request" + (skipped > 0 ? " (" + skipped + " skipped)" : "") + ".";
        } else {
          msg = "Queued architect feature suggestions for " + created + " project" + (created === 1 ? "" : "s") + " — check the Backlog column."
            + (skipped > 0 ? " " + skipped + " already-open request(s) skipped." : "");
        }
        if (errors > 0) msg += " " + errors + " project(s) failed.";
        setArchFeatureNotice(msg);
        return api.board();
      })
      .then(setBoard)
      .catch((e) => setArchFeatureNotice("Failed to queue architect features: " + ((e as Error).message ?? e)))
      .finally(() => setArchFeatureBusy(false));
  }, [archFeatureBusy]);

  // Issue #360: ask the board to perform a palette action. The palette's
  // commands dispatch through the existing routes/APIs — "New issue", "New
  // recurring" and "Apply view"/"Open project" all navigate to /board and
  // hand the action to the board via paletteRequest (no new write endpoints).
  const sendPaletteRequest = useCallback((req: Omit<PaletteRequest, "seq">) => {
    paletteSeqRef.current += 1;
    setPaletteRequest({ ...req, seq: paletteSeqRef.current });
    navigate("/board");
  }, [navigate]);

  // Build the palette's command list from the current context (projects, saved
  // views, releases) — re-created whenever any of them changes.
  const paletteCommands = useMemo(() => buildCommands({
    navigate,
    projects,
    // ViewDto uses snake_case project_id; the registry expects camelCase.
    views: views.map((v) => ({ id: v.id, name: v.name, projectId: v.project_id })),
    releases: releases.map((r) => ({ id: r.id, name: r.name })),
    openNewIssue: (templateId) => sendPaletteRequest({ kind: "newIssue", templateId }),
    openNewRecurring: () => sendPaletteRequest({ kind: "recurring" }),
    openProject: (projectId) => sendPaletteRequest({ kind: "project", projectId }),
    applyView: (viewId) => sendPaletteRequest({ kind: "view", viewId }),
  }), [navigate, projects, views, releases, sendPaletteRequest]);

  const activeChannel = channels.find((c) => c.id === active);

  // Public feature-request route: render the intake form standalone (no app shell).
  if (FEATURE_REQUEST_PATHS.has(path)) {
    return <FeatureRequest onBack={() => navigate("/")} />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", fontFamily: "system-ui, sans-serif" }}>
      {/* Issue #219: pin the top bar to the top of the viewport on every page,
          not just the dashboard. The dashboard stays fixed because it already
          scrolls its content internally; pages that let the body scroll (e.g.
          Releases, Changelog) would otherwise carry the nav away. Sticky on the
          shared nav keeps it pinned everywhere. z-index 50 sits above page
          content but below the modals/overlays (z-index 100+). */}
      <nav style={{ display: "flex", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border)", background: "var(--bg-elevated)", flexShrink: 0, alignItems: "center", position: "sticky", top: 0, zIndex: 50 }}>
        <button onClick={() => navigate("/chat")} style={tabStyle(view === "chat")}>Chat</button>
        <button onClick={() => navigate("/board")} style={tabStyle(view === "board")}>Board</button>
        <button onClick={() => navigate("/dashboard")} style={tabStyle(view === "dashboard")}>Dashboard</button>
        <button onClick={() => navigate("/settings")} style={tabStyle(view === "settings")}>Settings</button>
        <button onClick={() => navigate("/releases")} style={tabStyle(view === "releases")}>Releases</button>
        <button onClick={() => navigate("/changelog")} style={tabStyle(view === "changelog")}>Changelog</button>
        <button onClick={() => navigate("/agents")} style={tabStyle(view === "agents")}>Agents</button>
        <button onClick={() => navigate("/analytics")} style={tabStyle(view === "analytics")}>Analytics</button>
        <button onClick={() => navigate("/deleted")} style={tabStyle(view === "deleted")}>Deleted</button>
        <button onClick={() => navigate("/following")} style={tabStyle(view === "following")}>Following</button>
        {/* Issue #278: cross-project global search — searches across every project.
            On the board view its own "/" focuses the per-project search, so the
            global shortcut is disabled there (complementary, not a replacement). */}
        {/* Issue #360: command palette trigger in the top nav. Ctrl/Cmd-K also
            opens it from anywhere; this is the discoverable mouse entry point. */}
        <button ref={paletteTriggerRef} onClick={() => setPaletteOpen(true)} title="Open the command palette (Ctrl/Cmd-K)" style={{ ...tabStyle(false), borderStyle: "dashed" }}>⌘K Commands</button>
        <GlobalSearch disabledShortcut={view === "board"} onNavigate={navigate} />
        <button onClick={() => setIdeaModalOpen(true)} title="Seed an idea for the team to consider" style={{ ...tabStyle(false), background: "var(--accent)", color: "#fff", borderColor: "var(--accent)", fontWeight: 600 }}>Seed an idea</button>
        <button
          onClick={runArchitectFeatures}
          disabled={archFeatureBusy}
          title="For each project, enqueue a backlog item asking the architect to suggest a new feature or improvement"
          style={{ ...tabStyle(false), background: "#7c3aed", color: "#fff", borderColor: "#7c3aed", fontWeight: 600, opacity: archFeatureBusy ? 0.6 : 1, cursor: archFeatureBusy ? "default" : "pointer" }}
        >{archFeatureBusy ? "Queuing…" : "Architect features"}</button>
        <button onClick={() => navigate("/feature-request")} title="Public feature request form" style={{ ...tabStyle(false), background: "#4f46e5", color: "#fff", borderColor: "#4f46e5" }}>Request a feature</button>
        {archFeatureNotice && <span style={{ fontSize: 12, color: "var(--text-secondary)", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{archFeatureNotice}</span>}
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 12 }}>
          <ThemeToggle mode={mode} effective={effective} onChange={setMode} />
          {(() => {
            const total = Object.values(unread).reduce((a, b) => a + b, 0);
            if (total === 0) return null;
            return (
              <button onClick={() => { setUnread({}); setMentionUnread(false); channels.forEach((c) => localStorage.setItem("collective.seen." + c.id, String(Date.now()))); navigate("/chat"); }}
                title="Unread messages" style={{ position: "relative", border: "none", background: "none", cursor: "pointer", fontSize: 16 }}>
                🔔
                <span style={{ position: "absolute", top: -6, right: -10, background: mentionUnread ? "#dc2626" : "#4f46e5", color: "#fff", borderRadius: 999, fontSize: 10, padding: "1px 5px", fontWeight: 700 }}>{total}</span>
              </button>
            );
          })()}
          <span style={{ color: "var(--text-muted)", fontSize: 12, alignSelf: "center" }}>The Collective</span>
        </span>
      </nav>
      {view === "dashboard" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Dashboard /></div>
      ) : view === "board" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Board paletteOpen={paletteOpen} paletteRequest={paletteRequest} /></div>
      ) : view === "settings" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Settings /></div>
      ) : view === "releases" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Releases /></div>
      ) : view === "changelog" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Changelog /></div>
      ) : view === "agents" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Agents /></div>
      ) : view === "analytics" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Analytics /></div>
      ) : view === "deleted" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Deleted /></div>
      ) : view === "following" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Following /></div>
      ) : (
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <aside style={{ width: 220, borderRight: "1px solid var(--border)", padding: 12, background: "var(--bg-subtle)" }}>
        <h2 style={{ fontSize: 15, marginTop: 0 }}>Channels</h2>
        <ul style={{ listStyle: "none", padding: 0 }}>
          {channels.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => setActive(c.id)}
                style={{ width: "100%", textAlign: "left", background: c.id === active ? "#e0e7ff" : "transparent", border: "none", padding: "6px 8px", borderRadius: 6, cursor: "pointer" }}
              ># {c.name}</button>
            </li>
          ))}
        </ul>
        <h2 style={{ fontSize: 15, marginTop: 20 }}>Projects</h2>
        <ul style={{ listStyle: "none", padding: 0, fontSize: 13 }}>
          {projects.map((p) => (
            <li key={p.id} style={{ padding: "4px 0" }}>
              <strong>{p.name}</strong> <span style={{ color: "var(--text-muted)" }}>[{p.status}]</span>
            </li>
          ))}
        </ul>
        <h2 style={{ fontSize: 15, marginTop: 20 }}>Ideas</h2>
        <ul style={{ listStyle: "none", padding: 0, fontSize: 13 }}>
          {ideas.map((i) => <li key={i.id}>{i.title} <span style={{ color: "var(--text-muted)" }}>[{i.status}]</span></li>)}
        </ul>
      </aside>

      <main style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <header style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)" }}>
          <strong>{activeChannel ? `# ${activeChannel.name}` : "Select a channel"}</strong>
        </header>
        <div
          ref={messagesContainerRef}
          style={{ flex: 1, overflowY: "auto", padding: 16 }}
          onScroll={(e) => {
            const el = e.currentTarget;
            // Detect if user scrolled up (more than 100px from bottom)
            setUserScrolledUp(el.scrollHeight - el.scrollTop - el.clientHeight > 100);
          }}
        >
          {active != null && messages.length === 0 && <p style={{ color: "var(--text-muted)" }}>No messages in the last 24 hours.</p>}
          {messages.map((m) => (
            <div key={m.id} style={{ marginBottom: 10, borderLeft: m.mentions.length > 0 ? "3px solid #4f46e5" : "3px solid transparent", paddingLeft: 8 }}>
              <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                <strong>{m.author}</strong> · {new Date(m.created_at).toLocaleTimeString()}
                {m.mentions.length > 0 && <span style={{ marginLeft: 8, fontSize: 11, color: "#4f46e5", fontWeight: 600 }}>mentions {m.mentions.join(", ")}</span>}
              </span>
              <div style={{ whiteSpace: "pre-wrap" }}>{renderBody(m.body)}</div>
            </div>
          ))}
          {active == null && <p style={{ color: "var(--text-muted)" }}>Pick a channel to chat.</p>}
        </div>
        <footer style={{ display: "flex", gap: 8, padding: 12, borderTop: "1px solid var(--border)" }}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder="Message..."
            style={{ flex: 1, padding: 8, borderRadius: 6, border: "1px solid var(--border-strong)" }}
          />
          <button onClick={send} disabled={active == null}>Send</button>
        </footer>
      </main>

      <aside style={{ width: 260, borderLeft: "1px solid var(--border)", padding: 12, background: "var(--bg-subtle)" }}>
        <h2 style={{ fontSize: 15, marginTop: 0 }}>Board</h2>
        {board && board.columns.map((col) => (
          <div key={col.status} style={{ marginBottom: 10 }}>
            <strong style={{ fontSize: 13 }}>{col.title} ({col.issues.length})</strong>
            <ul style={{ listStyle: "none", padding: 0, fontSize: 12 }}>
              {col.issues.map((i) => (
                <li key={i.id} style={{ padding: "3px 0", borderBottom: "1px solid var(--border-soft)" }}>
                  {i.title} <span style={{ color: "var(--text-muted)" }}>[{i.priority}]</span>
                  {i.labels.length > 0 && <span style={{ color: "var(--accent-text)", fontSize: 11 }}> {i.labels.join(", ")}</span>}
                  {i.due_date != null && <span style={{ color: "var(--text-muted)", fontSize: 11 }}> · due {new Date(i.due_date).toLocaleDateString()}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
        </div>
      )}
      {/* Issue #360: the command palette modal. onRun executes the highlighted
          command (which navigates/dispatches through existing routes/APIs);
          onClose (closePalette) hides the palette AND restores focus to the
          trigger button so the keyboard user's place is preserved. */}
      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={closePalette}
        onRun={(cmd) => cmd.run()}
      />
      {ideaModalOpen && (
        <div
          onClick={() => setIdeaModalOpen(false)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 440, background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 10, padding: 20, boxShadow: "0 10px 40px rgba(0,0,0,0.25)" }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <h2 style={{ fontSize: 17, margin: 0 }}>Seed an idea</h2>
              <button onClick={() => setIdeaModalOpen(false)} title="Close" style={{ border: "none", background: "none", cursor: "pointer", fontSize: 18, color: "var(--text-secondary)" }}>✕</button>
            </div>
            <input
              value={ideaTitle}
              onChange={(e) => setIdeaTitle(e.target.value)}
              placeholder="Idea title"
              autoFocus
              style={{ width: "100%", padding: 10, marginBottom: 10, boxSizing: "border-box", border: "1px solid var(--border-strong)", borderRadius: 6, fontSize: 14 }}
            />
            <textarea
              value={ideaDesc}
              onChange={(e) => setIdeaDesc(e.target.value)}
              placeholder="Description"
              rows={4}
              style={{ width: "100%", padding: 10, marginBottom: 12, boxSizing: "border-box", border: "1px solid var(--border-strong)", borderRadius: 6, fontSize: 14, resize: "vertical" }}
            />
            <button
              onClick={submitIdea}
              disabled={!ideaTitle.trim()}
              style={{ width: "100%", padding: 10, borderRadius: 6, border: "none", background: ideaTitle.trim() ? "var(--accent)" : "var(--border-strong)", color: "#fff", fontWeight: 600, cursor: ideaTitle.trim() ? "pointer" : "default", fontSize: 14 }}
            >Submit idea</button>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 0, marginTop: 10 }}>The manager agent can turn an open idea into a project.</p>
          </div>
        </div>
      )}
    </div>
  );
}
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { ChannelDto, ChatEventDto, IdeaDto, MessageDto, ProjectDto } from "@collective/contracts";
import { api, type BoardDto } from "./api.js";
import { Dashboard } from "./Dashboard.js";

export function App() {
  const [channels, setChannels] = useState<ChannelDto[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [draft, setDraft] = useState("");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [ideas, setIdeas] = useState<IdeaDto[]>([]);
  const [ideaTitle, setIdeaTitle] = useState("");
  const [ideaDesc, setIdeaDesc] = useState("");
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [view, setView] = useState<"chat" | "dashboard">("dashboard");

  const tabStyle = (active: boolean): CSSProperties => ({
    padding: "6px 14px", borderRadius: 6, border: "1px solid " + (active ? "#4f46e5" : "#ccc"),
    background: active ? "#eef2ff" : "#fff", cursor: "pointer", fontWeight: active ? 600 : 400,
  });

  useEffect(() => { api.channels().then(setChannels).catch(console.error); }, []);
  useEffect(() => { api.projects().then(setProjects).catch(console.error); }, []);
  useEffect(() => { api.ideas().then(setIdeas).catch(console.error); }, []);
  useEffect(() => { api.board().then(setBoard).catch(console.error); }, []);

  useEffect(() => {
    if (active == null) return;
    api.messages(active).then(setMessages).catch(console.error);
  }, [active]);

  useEffect(() => {
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws/chat");
    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data) as ChatEventDto;
      if (ev.type === "message.created") setMessages((m) => (m.some((x) => x.id === ev.message.id) ? m : [...m, ev.message]));
      if (ev.type === "channel.created") setChannels((c) => (c.some((x) => x.id === ev.channel.id) ? c : [...c, ev.channel]));
    };
    return () => ws.close();
  }, []);

  const send = useCallback(() => {
    if (!draft.trim() || active == null) return;
    api.postMessage({ channelId: active, body: draft }).then(() => setDraft("")).catch(console.error);
  }, [draft, active]);

  const submitIdea = useCallback(() => {
    if (!ideaTitle.trim()) return;
    api.createIdea({ title: ideaTitle, description: ideaDesc }).then(() => {
      setIdeaTitle(""); setIdeaDesc("");
      return api.ideas();
    }).then(setIdeas).catch(console.error);
  }, [ideaTitle, ideaDesc]);

  const activeChannel = channels.find((c) => c.id === active);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", fontFamily: "system-ui, sans-serif" }}>
      <nav style={{ display: "flex", gap: 8, padding: "8px 12px", borderBottom: "1px solid #ddd", background: "#fff", flexShrink: 0 }}>
        <button onClick={() => setView("chat")} style={tabStyle(view === "chat")}>Chat</button>
        <button onClick={() => setView("dashboard")} style={tabStyle(view === "dashboard")}>Dashboard</button>
        <span style={{ marginLeft: "auto", color: "#888", fontSize: 12, alignSelf: "center" }}>The Collective</span>
      </nav>
      {view === "dashboard" ? (
        <div style={{ flex: 1, minHeight: 0 }}><Dashboard /></div>
      ) : (
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <aside style={{ width: 220, borderRight: "1px solid #ddd", padding: 12, background: "#fafafa" }}>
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
              <strong>{p.name}</strong> <span style={{ color: "#888" }}>[{p.status}]</span>
            </li>
          ))}
        </ul>
        <h2 style={{ fontSize: 15, marginTop: 20 }}>Ideas</h2>
        <ul style={{ listStyle: "none", padding: 0, fontSize: 13 }}>
          {ideas.map((i) => <li key={i.id}>{i.title} <span style={{ color: "#888" }}>[{i.status}]</span></li>)}
        </ul>
      </aside>

      <main style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <header style={{ padding: "10px 16px", borderBottom: "1px solid #ddd" }}>
          <strong>{activeChannel ? `# ${activeChannel.name}` : "Select a channel"}</strong>
        </header>
        <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
          {messages.map((m) => (
            <div key={m.id} style={{ marginBottom: 10 }}>
              <span style={{ color: "#555", fontSize: 12 }}>user #{m.author_id} · {new Date(m.created_at).toLocaleTimeString()}</span>
              <div style={{ whiteSpace: "pre-wrap" }}>{m.body}</div>
            </div>
          ))}
          {active == null && <p style={{ color: "#888" }}>Pick a channel to chat.</p>}
        </div>
        <footer style={{ display: "flex", gap: 8, padding: 12, borderTop: "1px solid #ddd" }}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder="Message..."
            style={{ flex: 1, padding: 8, borderRadius: 6, border: "1px solid #ccc" }}
          />
          <button onClick={send} disabled={active == null}>Send</button>
        </footer>
      </main>

      <aside style={{ width: 260, borderLeft: "1px solid #ddd", padding: 12, background: "#fafafa" }}>
        <h2 style={{ fontSize: 15, marginTop: 0 }}>Seed an idea</h2>
        <input value={ideaTitle} onChange={(e) => setIdeaTitle(e.target.value)} placeholder="Idea title" style={{ width: "100%", padding: 8, marginBottom: 8, border: "1px solid #ccc", borderRadius: 6 }} />
        <textarea value={ideaDesc} onChange={(e) => setIdeaDesc(e.target.value)} placeholder="Description" rows={4} style={{ width: "100%", padding: 8, marginBottom: 8, border: "1px solid #ccc", borderRadius: 6 }} />
        <button onClick={submitIdea} style={{ width: "100%" }}>Submit idea</button>
        <p style={{ fontSize: 12, color: "#888" }}>The manager agent can turn an open idea into a project.</p>
        <h2 style={{ fontSize: 15, marginTop: 20 }}>Board</h2>
        {board && board.columns.map((col) => (
          <div key={col.status} style={{ marginBottom: 10 }}>
            <strong style={{ fontSize: 13 }}>{col.title} ({col.issues.length})</strong>
            <ul style={{ listStyle: "none", padding: 0, fontSize: 12 }}>
              {col.issues.map((i) => (
                <li key={i.id} style={{ padding: "3px 0", borderBottom: "1px solid #eee" }}>
                  {i.title} <span style={{ color: "#888" }}>[{i.priority}]</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
        </div>
      )}
    </div>
  );
}
import { useEffect, useState, type CSSProperties } from "react";
import type { ProjectDto } from "@collective/contracts";
import { api, type FeatureRequestResult } from "./api.js";

const MIN_DESC = 20;

const inputStyle: CSSProperties = {
  width: "100%", padding: 10, borderRadius: 6, border: "1px solid var(--border-strong)",
  boxSizing: "border-box", fontSize: 14, marginTop: 4,
};

interface Props {
  onDone?: (issueId: number, projectId: number) => void;
  onBack?: () => void;
}

/**
 * Public feature-request intake form (issue #63). No auth — this is the
 * community intake path. Submitting creates a real board issue in todo on the
 * selected (public/deployable) project, unassigned, so the architect specs it.
 */
export function FeatureRequest({ onDone, onBack }: Props) {
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectId, setProjectId] = useState<string>("");
  const [description, setDescription] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [requesterEmail, setRequesterEmail] = useState("");
  const [company, setCompany] = useState(""); // honeypot
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FeatureRequestResult | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  useEffect(() => {
    api.projects()
      .then((ps) => {
        // Only public/deployable projects accept feature requests.
        const publicOnes = ps.filter((p) => p.deployable);
        setProjects(publicOnes);
        if (publicOnes.length === 1) setProjectId(String(publicOnes[0].id));
      })
      .catch((e) => setError("Could not load projects: " + ((e as Error).message ?? e)));
  }, []);

  const submit = () => {
    setError(null);
    setClientError(null);
    // Client-side validation.
    if (!projectId) { setClientError("Please select a project."); return; }
    if (description.trim().length < MIN_DESC) {
      setClientError(`Please describe the feature in at least ${MIN_DESC} characters.`);
      return;
    }
    if (requesterEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(requesterEmail)) {
      setClientError("Please enter a valid email (or leave it blank).");
      return;
    }
    setSubmitting(true);
    api.submitFeatureRequest({
      projectId: Number(projectId),
      description: description.trim(),
      requesterName: requesterName.trim() || undefined,
      requesterEmail: requesterEmail.trim() || undefined,
      company: company, // honeypot sent as-is; backend rejects if filled
    })
      .then((res) => { setResult(res); onDone?.(res.id, res.projectId); })
      .catch((e) => setError((e as Error).message ?? String(e)))
      .finally(() => setSubmitting(false));
  };

  const selectedProject = projects.find((p) => p.id === Number(projectId));

  if (result) {
    return (
      <div style={{ maxWidth: 520, margin: "80px auto", padding: 24, fontFamily: "system-ui, sans-serif" }}>
        <div style={{ padding: 24, border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-elevated)" }}>
          <h1 style={{ fontSize: 20, marginTop: 0 }}>✓ Request submitted</h1>
          <p>Thanks! Your feature request was logged as <strong>issue #{result.id}</strong> on <strong>{selectedProject?.name ?? ("project #" + result.projectId)}</strong>.</p>
          <p style={{ color: "var(--text-secondary)", fontSize: 14 }}>The architect will pick it up to flesh out the spec, and a developer will implement it.</p>
          <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
            <a href="/" style={{ display: "inline-block", padding: "8px 16px", background: "#4f46e5", color: "#fff", borderRadius: 6, textDecoration: "none" }}>View the board</a>
            <button onClick={() => { setResult(null); setDescription(""); }} style={{ padding: "8px 16px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", cursor: "pointer" }}>Submit another</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 560, margin: "40px auto", padding: 20, fontFamily: "system-ui, sans-serif" }}>
      {onBack && (
        <button onClick={onBack} style={{ marginBottom: 16, background: "none", border: "none", color: "#4f46e5", cursor: "pointer", fontSize: 14 }}>← Back to The Collective</button>
      )}
      <h1 style={{ fontSize: 24, marginTop: 0 }}>Request a feature</h1>
      <p style={{ color: "var(--text-secondary)", marginTop: 0 }}>Pick a project and describe the feature you'd like. It becomes a real issue on the board for the team to spec, build, and ship.</p>

      <label style={{ display: "block", marginBottom: 14, fontWeight: 600, fontSize: 14 }}>
        Project
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} style={inputStyle}>
          <option value="">Select a project…</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>

      <label style={{ display: "block", marginBottom: 14, fontWeight: 600, fontSize: 14 }}>
        Feature description <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(at least {MIN_DESC} characters)</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={6} placeholder="Tell us what you'd like to see…" style={inputStyle} />
      </label>

      <div style={{ display: "flex", gap: 12 }}>
        <label style={{ flex: 1, display: "block", marginBottom: 14, fontWeight: 600, fontSize: 14 }}>
          Your name <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(optional)</span>
          <input value={requesterName} onChange={(e) => setRequesterName(e.target.value)} placeholder="Jane Doe" style={inputStyle} />
        </label>
        <label style={{ flex: 1, display: "block", marginBottom: 14, fontWeight: 600, fontSize: 14 }}>
          Your email <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(optional)</span>
          <input value={requesterEmail} onChange={(e) => setRequesterEmail(e.target.value)} placeholder="you@example.com" style={inputStyle} />
        </label>
      </div>

      {/* Honeypot: hidden from humans, bots fill it in. Backend rejects if filled. */}
      <div style={{ position: "absolute", left: "-9999px", width: 0, height: 0, overflow: "hidden" }} aria-hidden="true">
        <label>Company<input tabIndex={-1} autoComplete="off" value={company} onChange={(e) => setCompany(e.target.value)} /></label>
      </div>

      {(error || clientError) && (
        <div style={{ padding: 10, borderRadius: 6, background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid var(--danger-border)", marginBottom: 12, fontSize: 14 }}>
          {error ?? clientError}
        </div>
      )}

      <button
        onClick={submit}
        disabled={submitting || projects.length === 0}
        style={{ width: "100%", padding: "12px", borderRadius: 6, border: "none", background: submitting ? "#a5b4fc" : "#4f46e5", color: "#fff", fontWeight: 600, cursor: submitting ? "default" : "pointer", fontSize: 15 }}
      >
        {submitting ? "Submitting…" : "Submit feature request"}
      </button>
      <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 0 }}>Submissions are rate-limited to prevent spam.</p>
    </div>
  );
}

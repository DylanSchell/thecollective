# fix(api): per-endpoint cap should compare host:port, not the full URL path

> **Board spec archive — source ticket:** The Collective board issue **#206** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#256** · created 2026-08-29.

## Original request

## Problem
The per-agent-concurrency cap (MAX_ACTIVE_PER_ENDPOINT, default 2) limits how many *personas* may share one physical LLM endpoint. But it compares endpoints by **exact full URL string** (===), so the same physical server can be counted as *different* endpoints when the path differs. Because of this, more than 2 streams open on one endpoint: the cap under-counts and a 3rd/4th agent is not blocked.

## Where
apps/api/src/app.ts — three places compare s.endpoint === <resolved base_url>:
- line 755 (connect gate: sameEndpoint = [...SESSIONS.values()].filter(s => s.endpoint === endpoint).length)
- line 843 (dispatch pending endpointBusy)
- line 1359 (dispatch pending per-endpoint busy count)
The endpoint is stored once at connect time (SESSIONS.set(token, {...endpoint})) from configStore.resolveAgentConfig(db, role).base_url.

## Root cause
resolveAgentConfig().base_url is a single source of truth, but the value a session is *stored under* can differ from the value used at *comparison* time in its path, and the comparison is exact-string. Concretely, a session stored as http://host.docker.internal:8080 and one resolved as http://host.docker.internal:8080/v1 (or .../8080/) point at the SAME server but compare unequal, so they don't accumulate in the same count and the cap is defeated.
Observed: with the cap at 2, three agents (e.g. devon + rex + vitruvius) all stream to host.docker.internal:8080 concurrently; connecting a 4th identity correctly returns 409 'endpoint busy' (count=2), but the 3rd that already slipped in under a path-variant URL is not evicted/blocked.

## Desired fix
Compare endpoints by **host + port only** — the path is irrelevant for concurrency accounting. Normalize both sides before the intersection, e.g. strip the protocol and any path/trailing slash to a canonical host:port key (or reuse the normalizeEndpointUrl-style helper in integrations/pi/src/models-config.ts to extract host:port).
Apply the same normalized key in all three comparison sites (lines 755, 843, 1359) and when storing endpoint at connect time, so a session's stored endpoint and the comparison key always collapse to the same host:port form.

## Acceptance criteria
1. Two agents on http://host:port and http://host:port/v1 are treated as the same endpoint (count together).
2. With the cap at N, at most N sessions share one host:port; the (N+1)th connect returns 409 'endpoint busy'.
3. Distinct hosts/ports (e.g. host.docker.internal:8080 vs 192.168.178.241:8080) remain separate endpoints.
4. No regression: the existing per-identity 'identity busy' gate and per-endpoint endpointBusy in /api/dispatch/pending still behave correctly.

## Note
This is a platform self-fix: the collective should fix its own cap logic (repo thecollective/thecollective, project 3).

---

## Spec

## Spec — Normalize per-endpoint concurrency cap to host:port

### Context
The per-agent-concurrency cap `MAX_ACTIVE_PER_ENDPOINT` (default 2) in `apps/api/src/app.ts` limits how many personas may share one physical LLM endpoint. The cap currently compares endpoints by exact full URL string (`===`), so the same physical server reached via different paths (`http://host:8080` vs `http://host:8080/v1` vs `http://host:8080/`) is counted as multiple endpoints. This under-counts active sessions and lets a 3rd/4th agent stream concurrently on one endpoint instead of being blocked.

### Goal
Make the cap count sessions per physical host:port, so the path is irrelevant for concurrency accounting.

### Implementation

1. **Add a canonicalization helper** — a small function that turns any resolved endpoint URL into a `host:port` key, e.g.:
   - strip the protocol (`http://`, `https://`),
   - take only the `host[:port]` authority,
   - drop any path, trailing slash, or query.
   - Handle the default port: if the URL omits a port, use the scheme default (80 for http, 443 for https). Reuse the `normalizeEndpointUrl`-style helper in `integrations/pi/src/models-config.ts` if it already extracts host:port; otherwise add the small helper locally in `apps/api/src/app.ts`. The key form must be consistent everywhere (e.g. `host:port` lowercased).

2. **Store the normalized key at connect time** — where the session is created via `SESSIONS.set(token, {...endpoint})`, store the canonicalized host:port key (in addition to or instead of the raw base_url) so the stored value and the comparison key always collapse to the same form.

3. **Apply the same normalized key in all three comparison sites** (currently exact `s.endpoint === <resolved base_url>`):
   - line ~755 (connect gate: `sameEndpoint = [...SESSIONS.values()].filter(s => s.endpoint === endpoint).length`),
   - line ~843 (dispatch pending `endpointBusy`),
   - line ~1359 (dispatch pending per-endpoint busy count).

   Each site must compare the canonicalized host:port of the incoming/queued endpoint against the canonicalized stored endpoint of each session — never raw path-bearing URLs.

### Acceptance criteria (must all pass)
1. Two agents on `http://host:port` and `http://host:port/v1` are treated as the same endpoint and count together.
2. With the cap at N, at most N sessions share one host:port; the (N+1)th connect returns HTTP 409 `endpoint busy`.
3. Distinct hosts/ports (e.g. `host.docker.internal:8080` vs `192.168.178.241:8080`) remain separate endpoints and do not share a count.
4. No regression: the per-identity `identity busy` gate and the per-endpoint `endpointBusy` logic in `/api/dispatch/pending` still behave correctly.

### Notes
- This is a localized change confined to `apps/api/src/app.ts` (plus optionally the helper). No schema/DB changes.
- Keep existing behavior for the happy path; only the endpoint-comparison basis changes.
- Add/adjust a focused test if the repo has an existing test harness for the connect gate; at minimum verify criteria 1 and 3 by reasoning over the normalized keys.
- Platform self-fix: repo `thecollective/thecollective`, project 3.


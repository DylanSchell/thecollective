import { describe, it, expect, beforeEach, vi } from "bun:test";
import { ForgejoProvider } from "./forgejo.js";

vi.mock("./http.js", () => ({ request: vi.fn(), GitHostError: class extends Error {} }));
import { request } from "./http.js";
// bun:test has no vi.mocked() helper — the mock factory above already makes
// `request` a Mock, so a type cast is the bun-native equivalent.
const requestMock = request as unknown as ReturnType<typeof vi.fn>;

const repo = { name: "r", owner: { login: "o" }, full_name: "o/r", clone_url: "u", default_branch: "main", created_at: "t" };

describe("ForgejoProvider.createRepo", () => {
  beforeEach(() => requestMock.mockReset());
  it("creates under the org when defaultOwner is set", async () => {
    requestMock.mockResolvedValue(repo);
    const p = new ForgejoProvider({ kind: "forgejo", token: "tok", baseUrl: "http://g", defaultOwner: "org" });
    const out = await p.createRepo({ name: "r" });
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/orgs/org/repos", "tok", expect.objectContaining({ method: "POST" }));
    expect(out.owner).toBe("o");
  });
  it("creates under the user namespace when no defaultOwner and strips trailing slash", async () => {
    requestMock.mockResolvedValue(repo);
    const p = new ForgejoProvider({ kind: "forgejo", token: "user:tok", baseUrl: "http://g/" });
    await p.createRepo({ name: "r" });
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/user/repos", "user:tok", expect.objectContaining({ method: "POST" }));
  });
});

describe("ForgejoProvider PR methods", () => {
  beforeEach(() => requestMock.mockReset());
  const p = new ForgejoProvider({ kind: "forgejo", token: "tok", baseUrl: "http://g" });

  it("reviewPr sends a non-empty body (Forgejo rejects empty review bodies)", async () => {
    requestMock.mockResolvedValue({ id: 5, state: "APPROVED", user: { login: "archi" } });
    await p.reviewPr("o", "r", 7, "APPROVED");
    const call = requestMock.mock.calls[0];
    const parsed = JSON.parse((call[2] as any).body);
    expect(parsed.event).toBe("APPROVED");
    expect(parsed.body.trim().length).toBeGreaterThan(0);
  });

  it("mergePr posts the merge and returns the merged PR", async () => {
    requestMock.mockResolvedValueOnce({});
    requestMock.mockResolvedValueOnce({ number: 7, title: "feat", html_url: "http://g/pr/7", state: "merged", head: { ref: "f", sha: "abc" }, base: { ref: "main" } });
    const out = await p.mergePr("o", "r", 7);
    expect(requestMock).toHaveBeenNthCalledWith(1, "http://g/api/v1/repos/o/r/pulls/7/merge", "tok", expect.objectContaining({ method: "POST", body: JSON.stringify({ Do: "merge" }) }));
    expect(out.number).toBe(7);
    expect(out.state).toBe("merged");
  });

  it("openPr posts to pulls with head/base/title and maps html_url", async () => {
    requestMock.mockResolvedValue({ number: 3, title: "feat", body: "b", html_url: "http://g/pr/3", state: "open", head: { ref: "feat/x", sha: "abc" }, base: { ref: "main" }, draft: false });
    const out = await p.openPr("dylan", "r", { head: "feat/x", base: "main", title: "feat" });
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/repos/dylan/r/pulls", "tok", expect.objectContaining({ method: "POST" }));
    expect(out.number).toBe(3);
    expect(out.url).toBe("http://g/pr/3");
    expect(out.head).toBe("feat/x");
    expect(out.headSha).toBe("abc");
  });

  it("listPrs requests open state by default and maps entries", async () => {
    requestMock.mockResolvedValue([{ number: 1, title: "a", html_url: "u", state: "open", head: { ref: "h" }, base: { ref: "main" } }]);
    const out = await p.listPrs("dylan", "r");
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/repos/dylan/r/pulls?state=open&limit=50", "tok");
    expect(out).toHaveLength(1);
    expect(out[0].head).toBe("h");
  });

  it("maps a phantom PR's pull-ref head (refs/pull/N/head) — the sweep's discriminator", async () => {
    requestMock.mockResolvedValue([{ number: 196, title: "x", html_url: "u", state: "open", head: { ref: "refs/pull/196/head", sha: "b" }, base: { ref: "main" } }]);
    const out = await p.listPrs("dylan", "r");
    expect(out[0].head).toBe("refs/pull/196/head");
    expect(out[0].headSha).toBe("b");
  });

  it("closePr PATCHes state=closed and returns the closed PR", async () => {
    requestMock.mockResolvedValue({ number: 196, title: "x", html_url: "u", state: "closed", head: { ref: "refs/pull/196/head", sha: "b" }, base: { ref: "main" } });
    const out = await p.closePr("dylan", "r", 196);
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/repos/dylan/r/pulls/196", "tok", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ state: "closed" }) }));
    expect(out.state).toBe("closed");
    expect(out.number).toBe(196);
  });

  it("getPrStatus resolves head sha then queries commit status", async () => {
    requestMock.mockResolvedValueOnce({ head: { sha: "abc" } });
    requestMock.mockResolvedValueOnce({ state: "success", statuses: [{ context: "CI / build", state: "success" }] });
    const out = await p.getPrStatus("dylan", "r", 3);
    expect(requestMock).toHaveBeenNthCalledWith(1, "http://g/api/v1/repos/dylan/r/pulls/3", "tok");
    expect(requestMock).toHaveBeenNthCalledWith(2, "http://g/api/v1/repos/dylan/r/commits/abc/status", "tok");
    expect(out.state).toBe("success");
    expect(out.statuses[0].context).toBe("CI / build");
  });

  it("reviewPr posts the formal review and maps the result", async () => {
    requestMock.mockResolvedValue({ id: 9, state: "APPROVED", user: { login: "archi" } });
    const out = await p.reviewPr("dylan", "r", 7, "APPROVED", "LGTM");
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/repos/dylan/r/pulls/7/reviews", "tok", expect.objectContaining({ method: "POST", body: JSON.stringify({ event: "APPROVED", body: "LGTM" }) }));
    expect(out.id).toBe(9);
    expect(out.state).toBe("APPROVED");
    expect(out.user).toBe("archi");
  });

  it("listCommits maps the project's git log from the commits endpoint", async () => {
    requestMock.mockResolvedValue([
      { sha: "abc", commit: { message: "feat: add CLI tool", author: { name: "Devon", date: "2024-01-02T03:04:05Z" } }, html_url: "http://g/commit/abc" },
      { sha: "def", commit: { message: "fix: typo", author: { name: "Archi", date: "2024-01-01T00:00:00Z" } }, html_url: "http://g/commit/def" },
    ]);
    const p = new ForgejoProvider({ kind: "forgejo", token: "tok", baseUrl: "http://g" });
    const out = await p.listCommits("dylan", "r", { limit: 20 });
    expect(requestMock).toHaveBeenCalledWith("http://g/api/v1/repos/dylan/r/commits?limit=20", "tok");
    expect(out).toHaveLength(2);
    expect(out[0].sha).toBe("abc");
    expect(out[0].message).toBe("feat: add CLI tool");
    expect(out[0].author).toBe("Devon");
    expect(out[0].date).toBe(Date.parse("2024-01-02T03:04:05Z"));
    expect(out[0].url).toBe("http://g/commit/abc");
  });

  it("getPrStatus includes the formal review state from reviews", async () => {
    requestMock.mockResolvedValueOnce({ head: { sha: "abc" } });
    requestMock.mockResolvedValueOnce({ state: "success", statuses: [{ context: "CI / build", state: "success" }] });
    requestMock.mockResolvedValueOnce([{ user: { login: "archi" }, state: "APPROVED" }, { user: { login: "devon" }, state: "COMMENT" }]);
    const out = await p.getPrStatus("dylan", "r", 3);
    expect(out.reviewState).toBe("approved");
    expect(out.approvedBy).toEqual(["archi"]);
  });
});
describe("ForgejoProvider.pushUrl", () => {
  it("embeds the token as the basic-auth username (token-as-username works on Forgejo) and keeps the host path", () => {
    const p = new ForgejoProvider({ kind: "forgejo", token: "tok123", baseUrl: "http://forgejo.schell.io:3001" });
    expect(p.pushUrl("thecollective", "aipedia")).toBe("http://tok123@forgejo.schell.io:3001/thecollective/aipedia.git");
  });

  it("encodes token characters that would break a URL", () => {
    const p = new ForgejoProvider({ kind: "forgejo", token: "a/b@c", baseUrl: "https://g" });
    expect(p.pushUrl("o", "r")).toBe("https://a%2Fb%40c@g/o/r.git");
  });
});

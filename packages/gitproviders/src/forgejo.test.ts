import { describe, it, expect, beforeEach, vi } from "vitest";
import { ForgejoProvider } from "./forgejo.js";

vi.mock("./http.js", () => ({ request: vi.fn(), GitHostError: class extends Error {} }));
import { request } from "./http.js";
const requestMock = vi.mocked(request);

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

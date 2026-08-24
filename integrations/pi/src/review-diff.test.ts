import { describe, it, expect } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewDiffText, REVIEW_DIFF_FILE, REVIEW_DIFF_STAT_FILE } from "./review-diff.js";

function tmpWorkspace(): string {
  return mkdtempSync(join(tmpdir(), "pi-review-diff-"));
}

describe("reviewDiffText (embedded review evidence)", () => {
  it("returns empty when the diff artifacts are missing (falls back to git guidance)", () => {
    const dir = tmpWorkspace();
    try {
      expect(reviewDiffText(dir)).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("embeds the stat + diff block so the reviewer sees the change", () => {
    const dir = tmpWorkspace();
    try {
      writeFileSync(join(dir, REVIEW_DIFF_STAT_FILE), "FlappyBirdGame.ts | 12 ++++++++--\n");
      writeFileSync(join(dir, REVIEW_DIFF_FILE), "diff --git a/src/lib/FlappyBirdGame.ts b/src/lib/FlappyBirdGame.ts\n@@ -500,7 +500,6 @@\n-      this.togglePause();\n+      this.flapPressed = true;\n");
      const out = reviewDiffText(dir);
      expect(out).toContain("## Changed files");
      expect(out).toContain("FlappyBirdGame.ts | 12");
      expect(out).toContain("## Diff (origin/main...HEAD)");
      expect(out).toContain("```diff");
      expect(out).toContain("this.flapPressed = true;");
      expect(out).not.toContain("truncated");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("truncates a large diff and flags it so the reviewer reads the rest", () => {
    const dir = tmpWorkspace();
    try {
      const big = Array.from({ length: 600 }, (_, i) => `line ${i}: +const v${i} = ${i};`).join("\n");
      writeFileSync(join(dir, REVIEW_DIFF_FILE), big);
      const out = reviewDiffText(dir, { diffLines: 200 });
      expect(out).toContain("truncated");
      expect(out).toContain("read the rest with `git diff origin/main...HEAD`");
      // the embedded block is bounded — never the full 600 lines
      const embedded = out.split("## Diff")[1] ?? "";
      expect(embedded.length).toBeLessThan(big.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps the stat line length", () => {
    const dir = tmpWorkspace();
    try {
      writeFileSync(join(dir, REVIEW_DIFF_STAT_FILE), "x".repeat(2000));
      const out = reviewDiffText(dir, { statChars: 100 });
      expect(out).toContain("## Changed files");
      expect(out.length).toBeLessThan(300);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

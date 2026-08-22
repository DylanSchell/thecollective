import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/api/src/**/*.test.ts", "apps/workers/**/*.test.ts", "apps/deploy-runner/src/**/*.test.ts", "integrations/*/src/**/*.test.ts", "apps/web/src/**/*.test.ts"],
  },
});

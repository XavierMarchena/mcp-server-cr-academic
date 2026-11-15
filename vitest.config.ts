import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["tests/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "lcov"],
      // Floors sit just under the current numbers so a regression fails the build
      // while small refactors do not. Raise them as coverage grows.
      thresholds: {
        lines: 88,
        statements: 84,
        functions: 85,
        branches: 74,
      },
    },
  },
});

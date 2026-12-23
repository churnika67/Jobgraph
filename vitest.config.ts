import { defineConfig } from "vitest/config";
// The first test in each file builds the migrated, seeded, imported template database, so allow it time.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 } });

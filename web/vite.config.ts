import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/graphql": "http://localhost:4000" } },
  test: { environment: "jsdom", setupFiles: ["./test/setup.ts"] },
});

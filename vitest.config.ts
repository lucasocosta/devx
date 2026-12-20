import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: process.env.DEVX_LIVE_TESTS === "1" ? [] : ["./tests/isolated-home.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    exclude: ["node_modules", "dist", ...(process.env.DEVX_LIVE_TESTS === "1" ? [] : ["tests/live/**"])],
    testTimeout: process.platform === "win32" ? 30000 : 10000,
    hookTimeout: 10000,
  },
});

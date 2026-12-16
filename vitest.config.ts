import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    exclude: ["node_modules", "dist", ...(process.env.DEVX_LIVE_TESTS === "1" ? [] : ["tests/live/**"])],
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "/meerwaarde-calculator/",
  build: { outDir: "dist", sourcemap: false },
  test: { environment: "node", include: ["tests/**/*.test.ts"] },
});

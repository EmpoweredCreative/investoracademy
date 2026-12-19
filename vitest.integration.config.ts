import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * Database tests. They run only against TEST_DATABASE_URL, and refuse any database
 * whose name doesn't contain "test", so they can never touch real data.
 *   TEST_DATABASE_URL=postgresql://…/eloway_test npm run test:integration
 */
export default defineConfig({
  test: {
    include: ["src/**/*.int.test.ts"],
    environment: "node",
    setupFiles: ["src/test/integrationSetup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
});

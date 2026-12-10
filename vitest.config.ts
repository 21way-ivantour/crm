import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://crm:crm@localhost:5432/crm_test", NODE_ENV: "test", ZERNIO_WEBHOOK_SECRET: "testsecret", SESSION_SECRET: "test-session-secret" },
    setupFiles: ["./tests/setup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});

import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

const sharedResolve = {
  alias: {
    "@": path.resolve(rootDir, "./src"),
    "server-only": path.resolve(rootDir, "./tests/setup/server-only-shim.ts"),
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: sharedResolve,
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
          setupFiles: ["tests/setup/unit-env.ts"],
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "integration-app",
          environment: "node",
          include: [
            "tests/integration/db-foundation.test.ts",
            "tests/integration/cron-bootstrap.test.ts",
            "tests/integration/profiles-and-rate-limit.test.ts",
            "tests/integration/recovery-authorizations.test.ts",
            "tests/integration/proxy-session-refresh.test.ts",
            "tests/integration/admin-mfa-and-audit.test.ts",
            "tests/integration/mfa-app-concurrency.test.ts",
            "tests/integration/multitenant-rls-and-isolation.test.ts",
            "tests/integration/notification-outbox.test.ts",
            "tests/integration/management.test.ts",
            "tests/integration/catalog.test.ts",
            "tests/integration/bookings.test.ts",
            "tests/integration/portal.test.ts",
          ],
          fileParallelism: false,
          testTimeout: 15_000,
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "provider-guarantees",
          environment: "node",
          include: ["tests/integration/provider-gotrue-guarantees.test.ts"],
          fileParallelism: false,
          testTimeout: 15_000,
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "provider-limitations",
          environment: "node",
          include: ["tests/integration/provider-gotrue-limitations.test.ts"],
          fileParallelism: false,
          testTimeout: 15_000,
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "fault-recovery",
          environment: "node",
          include: ["tests/integration/mfa-fault-recovery.test.ts"],
          fileParallelism: false,
          testTimeout: 15_000,
        },
      },
    ],
  },
});

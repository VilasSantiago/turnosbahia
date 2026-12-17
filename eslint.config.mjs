import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    files: [
      "src/app/**/*.{ts,tsx}",
      "src/components/**/*.{ts,tsx}",
      "src/modules/**/*.{ts,tsx}",
      "src/proxy.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/lib/env.migration",
                "**/env.migration",
                "@/db/migrator",
                "**/db/migrator",
                "@/db/promote-admin",
                "**/db/promote-admin",
                "@/db/resolve-mfa-operation",
                "**/db/resolve-mfa-operation",
                "@/db/run-notifications-worker",
                "**/db/run-notifications-worker",
              ],
              message:
                "H-02 / HIGH-01: el runtime web tiene prohibido importar credenciales, migradores o utilidades administrativas CLI.",
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;

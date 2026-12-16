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
    files: ["src/app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}"],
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
              ],
              message:
                "H-02: el runtime web tiene prohibido importar credenciales o clientes del migrador.",
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;

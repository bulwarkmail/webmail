import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import globals from "globals";

export default [
  js.configs.recommended,
  {
    // The code starts a variable at a safe value and assigns it in a try,
    // so a later edit that skips the assignment still reads that value.
    rules: { "no-useless-assignment": "off" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: {
          jsx: true,
        },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        React: "readonly",
        JSX: "readonly",
        NodeJS: "readonly",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
      "react-hooks": reactHooksPlugin,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-empty-object-type": "off",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-unused-vars": "off",
      "no-undef": "off",
    },
  },
  {
    // Node-only build tooling (Bulwark Lite pipeline).
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: ["lib/email-dark-mode-engine.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
    rules: {
      "no-unused-vars": ["error", { caughtErrors: "none" }],
      // bulwarkmail/native embeds this file as a String.raw string that the
      // WebView evaluates, so it stays ES5 (the export line is stripped there)
      // and no string may hold a backtick or "${".
      "no-restricted-syntax": [
        "error",
        ...[
          "ArrowFunctionExpression", "TemplateLiteral", "TaggedTemplateExpression", "ClassDeclaration", "ClassExpression",
          "VariableDeclaration[kind!='var']", "SpreadElement", "RestElement", "ObjectPattern", "ArrayPattern",
          "AssignmentPattern", "ForOfStatement", "Property[shorthand=true]", "Property[method=true]",
          "Property[computed=true]", "AwaitExpression", "YieldExpression", "FunctionDeclaration[async=true]",
          "FunctionExpression[async=true]", "FunctionDeclaration[generator=true]", "FunctionExpression[generator=true]",
          "ChainExpression", "LogicalExpression[operator='??']", "BinaryExpression[operator='**']",
          "AssignmentExpression[operator=/^(\\*\\*|\\?\\?|&&|\\|\\|)=$/]", "MetaProperty", "ImportDeclaration",
          "ImportExpression", "ExportNamedDeclaration", "Literal[bigint]",
        ].map((selector) => ({ selector, message: "lib/email-dark-mode-engine.js must stay ES5 for bulwarkmail/native." })),
        { selector: "Literal[raw=/`|\\$\\{/]", message: "bulwarkmail/native embeds this file in a String.raw template: no backtick or \"${\"." },
      ],
    },
  },
  {
    files: ["app/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "proxy.ts"],
    ignores: ["**/__tests__/**", "**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error",
        ...["[callee.object.name=/cookie|jar/i]", "[callee.object.property.name='cookies']", "[callee.object.type='AwaitExpression']"].map((on) => ({
          selector: `CallExpression[callee.property.name='delete']${on}`,
          message: "Delete a cookie with deleteCookie (lib/oauth/cookie-config.ts), with the options it is set with.",
        })),
      ],
    },
  },
  {
    // lib/jmap/core is the JMAP client without the app around it, kept so it
    // can be published on its own: it imports only from itself and npm
    // packages, and whatever it needs from the app comes in as a hook
    // (JmapCoreHooks). Tests of the core may use the app.
    files: ["lib/jmap/core/**/*.ts"],
    ignores: ["lib/jmap/core/**/__tests__/**", "lib/jmap/core/**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["@/*"], message: "lib/jmap/core imports nothing from the app: take what it needs as a hook." },
          { group: ["../*"], message: "lib/jmap/core imports only from lib/jmap/core: take what it needs as a hook." },
          { group: ["next", "next/*", "react", "react-dom", "react/*"], message: "lib/jmap/core runs outside Next and React." },
        ],
      }],
      "no-restricted-syntax": ["error",
        {
          selector: "ImportExpression[source.value=/^(@|\.\.|next|react)/]",
          message: "lib/jmap/core imports nothing from the app, dynamically either: take what it needs as a hook.",
        },
        {
          // A path the linter can't read could be anything.
          selector: "ImportExpression[source.type!='Literal']",
          message: "lib/jmap/core imports only modules named by a literal path.",
        },
        {
          selector: "CallExpression[callee.name='require']",
          message: "lib/jmap/core loads modules with import, not require.",
        },
        {
          selector: "TSImportType",
          message: "lib/jmap/core names no types of other modules: import them from lib/jmap/core.",
        },
      ],
      // globalThis and self are banned whole: an alias or a cast of either
      // reaches every global, so naming the forbidden ones isn't enough.
      "no-restricted-globals": ["error",
        ...["window", "document", "localStorage", "sessionStorage", "process", "console", "globalThis", "self"].map((name) => ({
          name,
          message: "lib/jmap/core runs outside the browser and the app: take what it needs as a hook (JmapCoreHooks).",
        })),
      ],
    },
  },
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "repos/**",
      "data/admin/plugins/**",
      "public/**/*.js",
      "*.config.js",
      "*.config.mjs",
      "local-data/**",
      "benchmark/**",
      "examples/**",
      "integration/**",
      "scripts/a11y-guard/axe.min.js",
      // Plugin bundles for the perf guard: CommonJS the sandbox evaluates, like data/admin/plugins.
      "scripts/perf-guard/fixtures/plugins/**",
      "vendor/**",
    ],
  },
];

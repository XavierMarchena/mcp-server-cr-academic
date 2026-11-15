import js from "@eslint/js";
import tseslint from "typescript-eslint";
import security from "eslint-plugin-security";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "coverage/", "bench/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "off",
      // Paths reach the filesystem only after resolveOutputDir() or from the download root,
      // so the non-literal-path rule would flag every intended call.
      "security/detect-non-literal-fs-filename": "off",
      // Repository records and parsed XML are read by key on purpose; the rule flags every
      // bracket access and has no useful signal here.
      "security/detect-object-injection": "off",
    },
  },
);

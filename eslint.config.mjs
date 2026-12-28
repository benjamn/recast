import tsParser from "@typescript-eslint/parser";

export default [
  { ignores: ["test/data/", "**/*.js"] },
  {
    files: ["**/*.ts"],
    languageOptions: { parser: tsParser },
    rules: {
      "no-var": "error",
      "no-case-declarations": "error",
      "no-fallthrough": "error",
    },
  },
];

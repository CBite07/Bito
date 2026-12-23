import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: ["dist/**", "node_modules/**", "backups/**", "logs/**", "coverage/**"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended.map((config) => ({
        ...config,
        files: ["src/**/*.ts"],
    })),
    {
        files: ["src/**/*.ts"],
        rules: {
            "@typescript-eslint/no-unused-vars": [
                "error",
                { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
            ],
            "no-control-regex": "off",
            "no-irregular-whitespace": ["error", { skipStrings: true, skipTemplates: true }],
        },
    },
    {
        files: ["migrations/**/*.cjs"],
        linterOptions: {
            reportUnusedDisableDirectives: "off",
        },
    },
    {
        files: ["**/*.cjs"],
        languageOptions: {
            sourceType: "commonjs",
            globals: {
                __dirname: "readonly",
                __filename: "readonly",
                console: "readonly",
                exports: "writable",
                module: "writable",
                process: "readonly",
                require: "readonly",
            },
        },
        rules: {
            "@typescript-eslint/no-require-imports": "off",
        },
    },
);

import { defineConfig } from "vitest/config";

// Several tests run real git (repos in a temp folder); git is slow on Windows. setup.ts removes those folders after each file.
export default defineConfig({ test: { testTimeout: 60_000, setupFiles: ["test/setup.ts"] } });

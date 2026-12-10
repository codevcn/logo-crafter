import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["../packages/cli/tests/helpers/offline-network-guard.mjs"],
  },
});

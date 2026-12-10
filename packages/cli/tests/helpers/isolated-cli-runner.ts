import "./offline-network-guard.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApplication } from "../../src/composition-root.js";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";

const offlineGuardUrl = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "offline-network-guard.mjs"),
).href;

/**
 * Test-only subprocess CLI runner (`NOT` part of production `dist/`).
 * Injects an explicit temporary `stateDirectory` and `workerImportUrls` via `createApplication()` DI
 * so multi-process/subprocess E2E tests stay isolated without touching canonical state
 * or exposing environment/flag overrides in the production CLI binary.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const sep = args.indexOf("--");
  if (args[0] !== "--state-dir" || !args[1] || sep < 2) {
    process.stderr.write("Usage: isolated-cli-runner.ts --state-dir <dir> -- <cli-args...>\n");
    process.exit(1);
  }
  const stateDirectory = args[1];
  const cliArgs = ["node", "logocrafter", ...args.slice(sep + 1)];
  const app = createApplication({
    stateDirectory,
    workerImportUrls: [offlineGuardUrl],
  });
  const exitCode = await runCliWithApp(cliArgs, app);
  process.exitCode = exitCode;
}

main().catch(() => {
  process.exit(1);
});

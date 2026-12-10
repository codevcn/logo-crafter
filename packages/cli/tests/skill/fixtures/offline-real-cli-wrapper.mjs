#!/usr/bin/env node

import "../../helpers/offline-network-guard.mjs";
import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApplication } from "../../../dist/composition-root.js";
import { runCliWithApp } from "../../../dist/cli/commands/register-commands.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const guardUrl = pathToFileURL(
  path.resolve(__dirname, "../../helpers/offline-network-guard.mjs"),
).href;

const stateDirectory = process.env.TEST_CLI_STATE_DIR;
if (!stateDirectory) {
  process.stderr.write("TEST_CLI_STATE_DIR is required\n");
  process.exit(1);
}

if (process.env.TEST_CLI_INVOCATION_LOG) {
  fs.appendFileSync(
    process.env.TEST_CLI_INVOCATION_LOG,
    JSON.stringify(process.argv.slice(2)) + "\n",
    "utf8",
  );
}

const app = createApplication({
  stateDirectory,
  workerImportUrls: [guardUrl],
});

const exitCode = await runCliWithApp(["node", "logocrafter", ...process.argv.slice(2)], app);
process.exitCode = exitCode;

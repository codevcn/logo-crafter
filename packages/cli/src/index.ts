#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCliWithApp } from "./cli/commands/register-commands.js";
import { createApplication, type ApplicationDependencies } from "./composition-root.js";
import type { ExitCode } from "./errors/codes.js";

export { createApplication, type ApplicationDependencies, type LogoCrafterApplication } from "./composition-root.js";
export { runCliWithApp, buildCliProgram } from "./cli/commands/register-commands.js";
export { AppError, ERROR_EXIT_CODE, type ErrorCode, type ExitCode } from "./errors/codes.js";
export * from "./schemas/constants.js";
export * from "./schemas/contracts.js";

export async function runCli(
  argv: readonly string[] = process.argv,
  deps?: ApplicationDependencies,
): Promise<ExitCode> {
  const app = createApplication(deps);
  return runCliWithApp(argv, app);
}

function isCliEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryPath = fs.realpathSync(path.resolve(entry));
    return process.platform === "win32"
      ? selfPath.toLowerCase() === entryPath.toLowerCase()
      : selfPath === entryPath;
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
  runCli(process.argv).then((code) => {
    process.exitCode = code;
  });
}

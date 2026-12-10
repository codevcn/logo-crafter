import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AppError } from "../errors/codes.js";
import {
  DEFAULT_DAILY_LIMIT_CENTINEURONS,
  CENTINEURONS_PER_NEURON,
  MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS,
} from "../schemas/constants.js";

const AdminConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    adminDailyLimitNeurons: z
      .number()
      .int()
      .min(1)
      .max(MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS / CENTINEURONS_PER_NEURON),
  })
  .strict();

export interface AdminQuotaOverride {
  dailyLimitCentiNeurons: number;
  source: "default" | "admin-config";
}

/**
 * Read optional human administrative quota override (`config.json` in canonical state dir).
 * Ordinary Agent CLI commands only read this file and never write or bypass it.
 */
export function readAdminQuotaOverride(
  stateDirectory: string,
  persistedDailyLimitCentiNeurons: number = DEFAULT_DAILY_LIMIT_CENTINEURONS,
): AdminQuotaOverride {
  const configPath = path.join(stateDirectory, "config.json");
  let exists = false;
  try {
    exists = fs.existsSync(configPath);
  } catch {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Unable to inspect administrative config state.");
  }

  if (!exists) {
    return {
      dailyLimitCentiNeurons: persistedDailyLimitCentiNeurons,
      source: "default",
    };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Unable to read administrative config file.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Administrative config file is malformed JSON.");
  }

  const checked = AdminConfigSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new AppError(
      "BUDGET_LEDGER_CORRUPT",
      "Administrative config file failed schema or ceiling validation.",
    );
  }

  return {
    dailyLimitCentiNeurons: checked.data.adminDailyLimitNeurons * CENTINEURONS_PER_NEURON,
    source: "admin-config",
  };
}

import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

if (!globalThis.__logoCrafterOfflineGuardInstalled) {
  globalThis.__logoCrafterOfflineGuardInstalled = true;
  globalThis.__logoCrafterOfflineBlockedCount = 0;

  // Propagate test-only network guard to spawned Node descendant processes (e.g., vectorization workers)
  const guardOption = `--import=${import.meta.url}`;
  const currentNodeOptions = process.env.NODE_OPTIONS ?? "";
  if (!currentNodeOptions.includes(import.meta.url)) {
    process.env.NODE_OPTIONS = currentNodeOptions
      ? `${currentNodeOptions} ${guardOption}`
      : guardOption;
  }

  const blockNetwork = () => {
    globalThis.__logoCrafterOfflineBlockedCount =
      Number(globalThis.__logoCrafterOfflineBlockedCount ?? 0) + 1;
    throw new Error(
      "OFFLINE_NETWORK_BLOCKED: outbound network requests are disabled in offline tests.",
    );
  };

  globalThis.fetch = async () => blockNetwork();
  http.request = blockNetwork;
  http.get = blockNetwork;
  https.request = blockNetwork;
  https.get = blockNetwork;
  syncBuiltinESMExports();
}

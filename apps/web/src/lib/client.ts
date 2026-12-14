import { createDriveClient, type HavenClient } from "@haven/core";
import { createMemoryStorage, createWebStorage } from "@haven/platform";
import { getAnon } from "./anon";
import { CLIENT_NEEDS, config, missingConfig } from "./config";

export function unavailableReason(): string | null {
  const missing = missingConfig(CLIENT_NEEDS);
  return missing.length ? `This deployment is missing settings: ${missing.join(", ")}.` : null;
}

export function makeClient(session: "account" | "guest"): HavenClient | null {
  if (unavailableReason()) return null;
  return createDriveClient({
    anon: getAnon(),
    storage: session === "account" ? createWebStorage({ dbName: "haven" }) : createMemoryStorage(),
    appOrigin: config.appOrigin,
    apiUrl: config.apiUrl,
    beeUrl: config.beeUrl,
    sepoliaRpcUrl: config.sepoliaRpcUrl,
    arkivRpcUrl: config.arkivRpcUrl,
    arkivAccessKey: config.arkivAccessKey,
    demoMode: config.demoMode,
  });
}

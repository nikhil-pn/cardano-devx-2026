import { BlockfrostProvider, customNetwork, type NetworkInput, YaciProvider } from "@meshsdk/core";
import type { GlideProvider, SettingsDeployment } from "cardano-devx-2026-off-chain";
import rawDeployment, { deploymentError, deploymentFile } from "virtual:glide-deployment";

declare const __ROOT_INDEXER_URL__: string;

// ------------------------------------------------------------------ deployment

export type NetworkName = "preprod" | "preview" | "devnet";

export type Deployment = {
  network: NetworkName;
  settings: SettingsDeployment;
};

export type DeploymentState =
  | { kind: "ok"; deployment: Deployment; file: string }
  | { kind: "missing"; file: string }
  | { kind: "invalid"; file: string; reason: string };

const isHex = (s: unknown, bytes?: number): s is string =>
  typeof s === "string" && /^[0-9a-fA-F]*$/.test(s) && (bytes === undefined || s.length === bytes * 2);

/** Validate the shape of deployments/<network>.json; never throws. */
export function readDeployment(): DeploymentState {
  const file = deploymentFile;
  if (deploymentError) return { kind: "invalid", file, reason: deploymentError };
  if (rawDeployment === null || rawDeployment === undefined) return { kind: "missing", file };
  const d = rawDeployment as Record<string, unknown>;
  const network = (d.network ?? "preprod") as string;
  if (network !== "preprod" && network !== "preview" && network !== "devnet") {
    return { kind: "invalid", file, reason: `"network" must be preprod, preview or devnet (got ${JSON.stringify(network)})` };
  }
  const s = d.settings as Record<string, unknown> | undefined;
  const seed = s?.seedUtxo as Record<string, unknown> | undefined;
  if (
    !s ||
    !seed ||
    !isHex(seed.txHash, 32) ||
    !Number.isInteger(seed.outputIndex) ||
    !isHex(s.authKeyHash, 28) ||
    typeof s.applyDelay !== "number"
  ) {
    return {
      kind: "invalid",
      file,
      reason: 'expected { "settings": { "seedUtxo": { "txHash", "outputIndex" }, "authKeyHash", "applyDelay" } }',
    };
  }
  return {
    kind: "ok",
    file,
    deployment: {
      network,
      settings: {
        seedUtxo: { txHash: seed.txHash as string, outputIndex: seed.outputIndex as number },
        authKeyHash: s.authKeyHash as string,
        applyDelay: s.applyDelay as number,
      },
    },
  };
}

// ------------------------------------------------------------------ provider

export type ProviderKeyKind = "blockfrost" | "demeter";
export type StoredKey = { kind: ProviderKeyKind; value: string };

const KEY_STORAGE = "glide.providerKey";

export function loadStoredKey(): StoredKey | null {
  try {
    const raw = localStorage.getItem(KEY_STORAGE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredKey;
    if ((parsed.kind === "blockfrost" || parsed.kind === "demeter") && typeof parsed.value === "string" && parsed.value) {
      return parsed;
    }
  } catch {
    // ignore a corrupt entry
  }
  return null;
}

export function saveStoredKey(key: StoredKey | null): void {
  if (key === null) localStorage.removeItem(KEY_STORAGE);
  else localStorage.setItem(KEY_STORAGE, JSON.stringify(key));
}

export type ProviderChoice = {
  provider: GlideProvider;
  /** Human description, never the key itself. */
  label: string;
  source: "env" | "browser";
};

const env = import.meta.env;
const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const demeterUrl = (network: "preprod" | "preview", key: string) =>
  `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

/** Is a provider configured through environment variables (so no key prompt is needed)? */
export function envProviderConfigured(network: NetworkName): boolean {
  return (
    trimmed(env.VITE_PROVIDER_URL) !== "" ||
    (network === "devnet" && trimmed(__ROOT_INDEXER_URL__) !== "") ||
    (network !== "devnet" &&
      (trimmed(env.VITE_DEMETER_API_KEY) !== "" || trimmed(env.VITE_BLOCKFROST_PROJECT_ID) !== "" || trimmed(env.VITE_SHARED_PROVIDER_URL) !== ""))
  );
}

/**
 * The chain provider, in order of precedence: VITE_PROVIDER_URL (any
 * Blockfrost-compatible URL), the devnet's INDEXER_URL from the repo's .env,
 * VITE_DEMETER_API_KEY, VITE_BLOCKFROST_PROJECT_ID, then a key pasted in the UI.
 */
export function chooseProvider(network: NetworkName, stored: StoredKey | null): ProviderChoice | { error: string } | null {
  const url = trimmed(env.VITE_PROVIDER_URL);
  if (url) {
    return {
      provider: network === "devnet" ? new YaciProvider(url) : new BlockfrostProvider(url),
      label: `custom endpoint (${new URL(url).host})`,
      source: "env",
    };
  }
  if (network === "devnet") {
    const indexer = trimmed(__ROOT_INDEXER_URL__);
    if (!indexer) return { error: "Devnet deployment, but no VITE_PROVIDER_URL and no INDEXER_URL in the repo's .env (start the devnet first)." };
    return { provider: new YaciProvider(indexer), label: `local devnet (${indexer})`, source: "env" };
  }
  const demeter = trimmed(env.VITE_DEMETER_API_KEY);
  if (demeter) return { provider: new BlockfrostProvider(demeterUrl(network, demeter)), label: "Demeter (env)", source: "env" };
  const projectId = trimmed(env.VITE_BLOCKFROST_PROJECT_ID);
  if (projectId) return blockfrost(network, projectId, "env");
  if (stored) {
    if (stored.kind === "demeter") {
      return { provider: new BlockfrostProvider(demeterUrl(network, stored.value)), label: "Demeter (key saved in this browser)", source: "browser" };
    }
    return blockfrost(network, stored.value, "browser");
  }
  // Last resort for the hosted demo: a same-origin proxy that holds a provider
  // key on the server (never in this bundle). A key set above always wins.
  const shared = trimmed(env.VITE_SHARED_PROVIDER_URL);
  if (shared) return { provider: new BlockfrostProvider(shared), label: "shared demo endpoint", source: "env" };
  return null;
}

function blockfrost(network: "preprod" | "preview", projectId: string, source: "env" | "browser"): ProviderChoice | { error: string } {
  // Mesh reads the network from the project id's prefix ("preprod…").
  if (!projectId.startsWith(network)) {
    return { error: `The Blockfrost project id is not a ${network} project (it should start with "${network}").` };
  }
  return {
    provider: new BlockfrostProvider(projectId),
    label: source === "env" ? "Blockfrost (env)" : "Blockfrost (key saved in this browser)",
    source,
  };
}

/**
 * The network to build for. A public network by name; a devnet as a custom
 * network whose slot clock is derived from the indexer (as off-chain/src/node.ts does).
 */
export async function resolveNetwork(network: NetworkName, provider: GlideProvider): Promise<NetworkInput> {
  if (network !== "devnet") return network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
  } catch {
    // keep 1 s slots
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) throw new Error("The devnet returned no latest block");
  return customNetwork({ name: "devnet", systemStart: time * 1000 - slot * slotLengthMs, slotLengthMs, epochLength });
}

// ------------------------------------------------------------------ explorer

export function explorerBase(network: NetworkName): string | null {
  if (network === "preprod") return "https://preprod.cardanoscan.io";
  if (network === "preview") return "https://preview.cardanoscan.io";
  return null;
}

export const explorer = {
  tx: (n: NetworkName, hash: string) => (explorerBase(n) ? `${explorerBase(n)}/transaction/${hash}?tab=utxo` : null),
  address: (n: NetworkName, addr: string) => (explorerBase(n) ? `${explorerBase(n)}/address/${addr}` : null),
  policy: (n: NetworkName, policy: string) => (explorerBase(n) ? `${explorerBase(n)}/tokenPolicy/${policy}` : null),
};

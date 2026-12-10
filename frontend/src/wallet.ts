import { type Cip30WalletApi, deserializeAddress, type NetworkInput, TxBuilder } from "@meshsdk/core";

// Plain CIP-30: wallets inject `window.cardano.<name>`, and `enable()` returns
// the api object. Mesh's TxBuilder takes that api as it is as a payer, and a
// BuiltTx signs with it (`signTx(tx, true)`), so no wallet adapter is needed.

type InjectedWallet = {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable(): Promise<Cip30WalletApi>;
  isEnabled?(): Promise<boolean>;
};

export type WalletInfo = { id: string; name: string; icon?: string };

function injected(): Record<string, InjectedWallet> {
  const cardano = (window as unknown as { cardano?: Record<string, unknown> }).cardano;
  if (!cardano || typeof cardano !== "object") return {};
  const out: Record<string, InjectedWallet> = {};
  for (const [id, w] of Object.entries(cardano)) {
    if (w && typeof w === "object" && typeof (w as InjectedWallet).enable === "function") {
      out[id] = w as InjectedWallet;
    }
  }
  return out;
}

export function listWallets(): WalletInfo[] {
  const seen = new Set<string>();
  const wallets: WalletInfo[] = [];
  for (const [id, w] of Object.entries(injected())) {
    const name = w.name || id;
    // Some wallets register under two keys (e.g. a legacy alias): show one.
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    wallets.push({ id, name, icon: w.icon });
  }
  return wallets.sort((a, b) => a.name.localeCompare(b.name));
}

export async function enableWallet(id: string): Promise<Cip30WalletApi> {
  const w = injected()[id];
  if (!w) throw new Error(`Wallet "${id}" is not installed in this browser`);
  return w.enable();
}

export async function wasEnabled(id: string): Promise<boolean> {
  const w = injected()[id];
  if (!w?.isEnabled) return false;
  try {
    return await w.isEnabled();
  } catch {
    return false;
  }
}

export type WalletSnapshot = {
  changeAddress: string;
  /** Payment key hash of the change address: who a lot created from this wallet names as seller. */
  paymentKeyHash: string | null;
  lovelace: bigint;
  tokens: Map<string, bigint>;
};

/** Read the wallet through Mesh (bech32 change address + its UTxOs). */
export async function readWallet(api: Cip30WalletApi, network: NetworkInput): Promise<WalletSnapshot> {
  const builder = new TxBuilder({ network });
  const { changeAddress, utxos } = await builder.readPayer(api);
  let lovelace = 0n;
  const tokens = new Map<string, bigint>();
  for (const u of utxos) {
    for (const [unit, qty] of Object.entries(u.value)) {
      if (unit === "lovelace") lovelace += qty;
      else tokens.set(unit, (tokens.get(unit) ?? 0n) + qty);
    }
  }
  let paymentKeyHash: string | null = null;
  try {
    paymentKeyHash = deserializeAddress(changeAddress).pubKeyHash || null;
  } catch {
    paymentKeyHash = null;
  }
  return { changeAddress, paymentKeyHash, lovelace, tokens };
}

import { serializeData, type UTxO } from "@meshsdk/core";
import { walletDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { ADA_LOT_RESERVE } from "./glide.js";
import {
  planTreasuryLot,
  readLastUpper,
  spendWindow,
  TREASURY_TOKEN_NAME,
  type TreasuryDeployment,
  treasuryDatum,
  treasuryScripts,
  WALLET_MIN_LOVELACE,
} from "./treasury.js";

const ADA = 1_000_000n;
const deployment: TreasuryDeployment = {
  configSeed: { txHash: "11".repeat(32), outputIndex: 0 },
  walletSeed: { txHash: "22".repeat(32), outputIndex: 1 },
  adminKeyHash: "aa".repeat(28),
  members: ["aa".repeat(28)],
  threshold: 1,
  walletTokenName: TREASURY_TOKEN_NAME,
  windowMs: 300_000,
  limitLovelace: (150n * ADA).toString(),
  configApplyDelay: 3_600_000,
};

describe("treasury scripts", () => {
  const s = treasuryScripts(deployment, 0);

  it("makes the stateful spending_window script the Glide seller", () => {
    expect(s.seller).toEqual({ kind: "script", hash: s.window.hash });
    expect(new Set([s.wallet.hash, s.limit.hash, s.window.hash, s.config.policyId]).size).toBe(4);
    expect(s.wallet.address.startsWith("addr_test1w")).toBe(true);
  });

  it("is deterministic and pinned to the wallet", () => {
    expect(treasuryScripts(deployment, 0)).toEqual(s);
    const other = treasuryScripts({ ...deployment, walletSeed: { ...deployment.walletSeed, outputIndex: 2 } }, 0);
    expect(other.wallet.hash).not.toBe(s.wallet.hash);
    expect(other.window.hash).not.toBe(s.window.hash);
  });

  it("stores the window state in the wallet datum and reads it back", () => {
    const datum = treasuryDatum(s, 1_234_000);
    expect(datum.depositors).toEqual([]);
    expect(datum.spenders.map((x) => x.scriptHash)).toEqual([s.limit.hash, s.window.hash]);
    const utxo = {
      input: { txHash: "33".repeat(32), outputIndex: 0 },
      output: { address: s.wallet.address, amount: [], plutusData: serializeData(walletDatumToData(datum)) },
    } as unknown as UTxO;
    expect(readLastUpper(utxo, s.window.hash)).toBe(1_234_000);
  });
});

describe("planTreasuryLot", () => {
  const wallet = [{ unit: "lovelace", quantity: (300n * ADA).toString() }];

  it("takes the lot plus its reserve out of the wallet", () => {
    const { outflow, continuation } = planTreasuryLot(wallet, 100n * ADA, 150n * ADA);
    expect(outflow).toBe(100n * ADA + ADA_LOT_RESERVE);
    expect(continuation).toEqual([{ unit: "lovelace", quantity: (197n * ADA).toString() }]);
  });

  it("keeps other assets (the NFT) in the continuation", () => {
    const nft = { unit: "ab".repeat(28) + TREASURY_TOKEN_NAME, quantity: "1" };
    const { continuation } = planTreasuryLot([...wallet, nft], 10n * ADA, 150n * ADA);
    expect(continuation).toContainEqual(nft);
  });

  it("enforces the strict spending limit (outflow < limit)", () => {
    expect(() => planTreasuryLot(wallet, 147n * ADA, 150n * ADA)).toThrow(/spending limit/);
    expect(() => planTreasuryLot(wallet, 147n * ADA - 1n, 150n * ADA)).not.toThrow();
  });

  it("keeps the wallet's minimum ADA", () => {
    const small = [{ unit: "lovelace", quantity: (50n * ADA).toString() }];
    expect(() => planTreasuryLot(small, 50n * ADA - ADA_LOT_RESERVE - WALLET_MIN_LOVELACE + 1n, 150n * ADA)).toThrow(/must keep/);
  });

  it("rejects an empty lot", () => {
    expect(() => planTreasuryLot(wallet, 0n, 150n * ADA)).toThrow();
  });
});

describe("spendWindow", () => {
  const now = Date.UTC(2026, 11, 13, 12, 0, 0, 500);

  it("first spend starts now (slot-aligned), upper within the window", () => {
    const { from, upper } = spendWindow("preprod", now, 0, 300_000);
    expect(from % 1000).toBe(0);
    expect(from).toBeGreaterThanOrEqual(now);
    expect(upper - from).toBeLessThanOrEqual(300_000);
    expect(upper % 1000).toBe(0);
  });

  it("waits out the cooldown after the previous spend", () => {
    const lastUpper = now + 60_000;
    const { from } = spendWindow("preprod", now, lastUpper, 300_000);
    expect(from - lastUpper).toBeGreaterThanOrEqual(300_000);
  });
});

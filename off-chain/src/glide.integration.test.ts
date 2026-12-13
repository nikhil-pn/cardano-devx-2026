import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { ADA, GlideContract, hasBundledBlueprint, type Lot, testUsd } from "./glide.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";

// End-to-end test of Glide on a real local devnet (Yaci DevKit), with three
// wallets: an operator (Settings + fees), a seller and a buyer.
//
//   1. launch Settings (live, 25 bps fee to the operator)
//   2. the seller opens a 1,000 ADA lot, 0.50 → 0.40 tUSD/ADA
//   3. the buyer mints test tUSD and buys 100 ADA at the current price
//   4. the operator pauses: a fill is refused, yet the seller can still
//      cancel a second lot
//   5. unpaused, the buyer takes the rest; the lot closes and its beacon burns
//   6. a routed buy: three lots at different prices, ONE transaction buys out
//      the two cheapest (two beacons burned) and part of the third
//
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled;
// otherwise it skips. CARDANO_INIT_REQUIRE_DEVNET turns that skip into a
// failure once a devnet is live.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Glide on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("Glide on a Yaci devnet", () => {
  it("runs a lot from open to closed, and cancels while paused", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    const newWallet = async () => {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      // Yaci's topup unit is ADA. A small UTxO for collateral, big ones to spend.
      await provider.addressTopup(address, "10");
      await provider.addressTopup(address, "5000");
      await provider.addressTopup(address, "5000");
      await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 3);
      return { wallet, address, words };
    };
    const operator = await newWallet();
    const seller = await newWallet();
    const buyer = await newWallet();

    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: operator.words },
      provider,
    );

    // 1. Settings: live, 25 bps to the operator.
    const launch = await launchSettings({
      provider,
      wallet: operator.wallet,
      network,
      applyDelay: 0,
      params: { paused: false, feeBps: 25n, feeAddress: operator.address },
    });
    await waitForTx(provider, await signAndSubmit(launch.built));
    const settings = new ProtocolSettings({ provider, wallet: operator.wallet, network, deployment: launch.deployment });
    expect((await settings.read()).params).toEqual({ paused: false, feeBps: 25n, feeAddress: operator.address });

    const as = (wallet: MeshWallet) => new GlideContract({ provider, network, wallet, settings: settings.ref });
    const sellerGlide = as(seller.wallet);
    const buyerGlide = as(buyer.wallet);
    const usd = testUsd();
    const usdAsset = { policyId: usd.policyId, assetName: usd.assetName };

    const setPaused = async (paused: boolean) => {
      const proposal = await settings.proposePaused(paused);
      await waitForTx(provider, await signAndSubmit(proposal.built));
      await waitUntil(provider, proposal.applyAfter);
      await waitForTx(provider, await signAndSubmit(await settings.apply()));
      expect((await settings.read()).params.paused).toBe(paused);
    };

    const openLot = async (ada: bigint, priceStart = 500_000n, priceFloor = 400_000n): Promise<Lot> => {
      const now = await sellerGlide.pricingTime();
      const { built, lotId } = await sellerGlide.createLot(
        {
          sell: ADA,
          buy: usdAsset,
          priceStart,
          priceFloor,
          priceDenom: 1_000_000n,
          startTime: now,
          endTime: now + 30 * 60_000,
          minTranche: 10_000_000n,
        },
        ada,
      );
      await waitForTx(provider, await signAndSubmit(built));
      return poll(
        () => sellerGlide.findLot(lotId),
        (l) => l !== undefined,
      ) as Promise<Lot>;
    };

    const usdAt = async (address: string) =>
      (await provider.fetchAddressUTxOs(address))
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === usd.unit)
        .reduce((s, a) => s + BigInt(a.quantity), 0n);

    // 2. A 1,000 ADA lot, found by its beacon.
    const lot = await openLot(1_000_000_000n);
    expect(lot.available).toBe(1_000_000_000n);
    expect(lot.datum.payout).toBe(seller.address);

    // 3. The buyer mints tUSD and buys 100 ADA.
    await waitForTx(provider, await signAndSubmit(await buyerGlide.mintTestUsd(2_000_000_000n)));
    const first = await buyerGlide.fill(lot, 100_000_000n);
    await waitForTx(provider, await signAndSubmit(first.built));
    expect(first.quote.price <= 500_000n && first.quote.price >= 400_000n).toBe(true);
    expect(await usdAt(seller.address)).toBe(first.quote.payment);
    expect(await usdAt(operator.address)).toBe(first.quote.fee);
    const afterFirst = await poll(
      () => buyerGlide.findLot(lot.datum.lotId),
      (l) => l !== undefined && l.available === 900_000_000n,
    );

    // 4. Paused: fills are refused, cancel still works.
    const second = await openLot(50_000_000n);
    await setPaused(true);
    await expect(buyerGlide.fill(afterFirst!, 100_000_000n)).rejects.toThrow();
    await waitForTx(provider, await signAndSubmit(await sellerGlide.cancel(second)));
    expect(await sellerGlide.findLot(second.datum.lotId)).toBeUndefined();

    // 5. Unpaused: the buyer takes the rest; the lot closes.
    await setPaused(false);
    const current = (await buyerGlide.findLot(lot.datum.lotId))!;
    const last = await buyerGlide.fill(current, current.available);
    await waitForTx(provider, await signAndSubmit(last.built));
    expect(await buyerGlide.findLot(lot.datum.lotId)).toBeUndefined();
    expect(await usdAt(seller.address)).toBe(first.quote.payment + last.quote.payment);
    // The beacon is gone from the chain's supply.
    const beacon = sellerGlide.policyId + lot.datum.lotId;
    const holders = (await provider.fetchAddressUTxOs(seller.address)).concat(
      await provider.fetchAddressUTxOs(buyer.address),
    );
    expect(holders.some((u) => u.output.amount.some((a) => a.unit === beacon))).toBe(false);

    // 6. Routed buy across three lots in one transaction.
    const cheap = await openLot(40_000_000n, 420_000n, 400_000n);
    const mid = await openLot(60_000_000n, 460_000n, 440_000n);
    const dear = await openLot(80_000_000n, 500_000n, 480_000n);
    const sellerUsdBefore = await usdAt(seller.address);
    const feeBefore = await usdAt(operator.address);
    const plan = await buyerGlide.planRoute(150_000_000n, { sell: ADA, buy: usdAsset });
    expect(plan.slices.map((s) => s.lot.datum.lotId)).toEqual([cheap.datum.lotId, mid.datum.lotId, dear.datum.lotId]);
    expect(plan.slices.map((s) => s.amount)).toEqual([40_000_000n, 60_000_000n, 50_000_000n]);
    expect(plan.slices.map((s) => s.final)).toEqual([true, true, false]);
    const routed = await buyerGlide.routeFill(plan);
    await waitForTx(provider, await signAndSubmit(routed.built));
    expect(routed.route.amount).toBe(150_000_000n);
    // Each seller payment and each fee landed, tagged per lot, in one tx.
    expect(await usdAt(seller.address)).toBe(sellerUsdBefore + routed.route.payment);
    expect(await usdAt(operator.address)).toBe(feeBefore + routed.route.fee);
    expect(await buyerGlide.findLot(cheap.datum.lotId)).toBeUndefined();
    expect(await buyerGlide.findLot(mid.datum.lotId)).toBeUndefined();
    const dearAfter = await buyerGlide.findLot(dear.datum.lotId);
    expect(dearAfter?.available).toBe(30_000_000n);
    expect(dearAfter?.datum).toEqual(dear.datum);
  }, 900_000);
});

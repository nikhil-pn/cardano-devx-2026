// Treasury CLI: a contracts-library Smart Wallet that sells ADA through Glide.
// See ./treasury.ts for the design. Uses the wallet in MNEMONIC as the
// treasury's admin, its single member and its fee payer.
//
//   npx tsx src/treasury-cli.ts init [window_min] [limit_ada]
//   npx tsx src/treasury-cli.ts status
//   npx tsx src/treasury-cli.ts deposit <ada> [tusd]
//   npx tsx src/treasury-cli.ts create <ada> <start> <floor> <minutes> [min_tranche]
//   npx tsx src/treasury-cli.ts cancel <lot_id>

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { BuiltTx } from "@meshsdk/core";

import { ADA, testUsd } from "./glide.js";
import { createGlideFromEnv, DEPLOYMENT_FILE, loadDeployment, loadEnv, resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { TREASURY_TOKEN_NAME, type TreasuryDeployment, TreasuryDesk, treasuryScripts } from "./treasury.js";

const TREASURY_FILE = process.env.TREASURY_FILE ?? "treasury.json";
const MICRO = 1_000_000n;

function toMicro(x: string): bigint {
  const [whole, frac = ""] = x.split(".");
  return BigInt(whole || "0") * MICRO + BigInt((frac + "000000").slice(0, 6));
}

async function connect() {
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing environment: ${env.missing.join(", ")}`);
  const deployment = loadDeployment();
  if (deployment === null) throw new Error(`No Glide Settings (${DEPLOYMENT_FILE} missing)`);
  const glide = await createGlideFromEnv({ env: env.env, deployment });
  const network = await resolveNetwork(env.env, glide.provider);
  const desk = new TreasuryDesk({
    provider: glide.provider as never,
    network,
    wallet: glide.wallet,
    glideSettings: glide.contract.settings,
  });
  const address = await glide.wallet.getChangeAddress();
  return { ...glide, desk, address };
}

function loadTreasury(): TreasuryDeployment {
  if (!existsSync(TREASURY_FILE)) throw new Error(`No treasury (${TREASURY_FILE} missing): run init first`);
  return JSON.parse(readFileSync(TREASURY_FILE, "utf-8")) as TreasuryDeployment;
}

async function send(built: BuiltTx, provider: Parameters<typeof waitForTx>[0], address: string, what: string) {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  console.log(`${what}\n  tx: ${built.txHash}`);
}

/** Wait (on the chain's clock) until the treasury's spending window opens. */
async function awaitWindow(desk: TreasuryDesk, d: TreasuryDeployment, provider: Parameters<typeof waitUntil>[0]) {
  const next = desk.nextSpendAt(d, await desk.walletUtxo(d));
  if (next > (await desk.chainNow())) {
    console.log(`Spending window opens at ${new Date(next).toISOString()}; waiting…`);
    await waitUntil(provider, next + 1000);
  }
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  const { desk, provider, address, contract } = await connect();
  switch (cmd) {
    case "init": {
      if (existsSync(TREASURY_FILE)) throw new Error(`${TREASURY_FILE} exists: a treasury is already launched`);
      const windowMs = Number(args[0] ?? "5") * 60_000;
      const limitLovelace = toMicro(args[1] ?? "150").toString();
      const cfg = await desk.launchConfig();
      await send(cfg.built, provider, address, "Launched the treasury's M-of-N config (contracts-library Settings).");
      const { built, deployment } = await desk.mintWallet({
        configSeed: cfg.configSeed,
        adminKeyHash: cfg.adminKeyHash,
        members: [cfg.adminKeyHash],
        threshold: 1,
        walletTokenName: TREASURY_TOKEN_NAME,
        windowMs,
        limitLovelace,
        configApplyDelay: 3_600_000,
      });
      await send(built, provider, address, "Minted the treasury smart wallet; published its spending_limit + spending_window scripts.");
      writeFileSync(TREASURY_FILE, `${JSON.stringify(deployment, null, 2)}\n`);
      console.log(`Saved ${TREASURY_FILE}.`);
      printStatus(deployment, desk.networkId);
      return;
    }
    case "status": {
      const d = loadTreasury();
      printStatus(d, desk.networkId);
      const w = await desk.walletUtxo(d);
      console.log(`  holds: ${w.output.amount.map((a) => `${a.quantity} ${a.unit === "lovelace" ? "lovelace" : a.unit.slice(0, 16) + "…"}`).join(", ")}`);
      const s = treasuryScripts(d, desk.networkId);
      const lots = (await contract.listLots()).filter((l) => l.datum.seller.kind === "script" && l.datum.seller.hash === s.seller.hash);
      for (const l of lots) console.log(`  open lot ${l.datum.lotId}: ${l.available} lovelace left`);
      return;
    }
    case "deposit": {
      const d = loadTreasury();
      const assets = [{ unit: "lovelace", quantity: toMicro(args[0] ?? "0").toString() }];
      if (args[1]) assets.push({ unit: testUsd().unit, quantity: toMicro(args[1]).toString() });
      await send(await desk.deposit(d, assets.filter((a) => a.quantity !== "0")), provider, address, `Deposited ${args[0]} ADA${args[1] ? ` + ${args[1]} tUSD` : ""} into the treasury.`);
      return;
    }
    case "create": {
      const d = loadTreasury();
      const [ada, start, floor, minutes, minTranche = "10"] = args;
      if (!ada || !start || !floor || !minutes) throw new Error("usage: create <ada> <start> <floor> <minutes> [min_tranche]");
      await awaitWindow(desk, d, provider);
      const now = Date.now();
      const usd = testUsd();
      const { built, lotId } = await desk.createLot(
        d,
        {
          sell: ADA,
          buy: { policyId: usd.policyId, assetName: usd.assetName },
          priceStart: toMicro(start),
          priceFloor: toMicro(floor),
          priceDenom: MICRO,
          startTime: now,
          endTime: now + Number(minutes) * 60_000,
          minTranche: toMicro(minTranche),
          payout: address,
        },
        toMicro(ada),
      );
      await send(built, provider, address, `Treasury opened a lot: ${ada} ADA, ${start} -> ${floor} tUSD/ADA over ${minutes} min.\n  lot id: ${lotId}`);
      return;
    }
    case "cancel": {
      const d = loadTreasury();
      const lot = await contract.findLot(args[0] ?? "");
      if (!lot) throw new Error(`Lot ${args[0]} not found (filled or cancelled?)`);
      await awaitWindow(desk, d, provider);
      await send(await desk.cancelLot(d, lot), provider, address, `Treasury cancelled lot ${args[0]}; beacon burned.`);
      return;
    }
    default:
      console.log("usage: treasury-cli.ts init [window_min] [limit_ada] | status | deposit <ada> [tusd] | create <ada> <start> <floor> <minutes> [min_tranche] | cancel <lot_id>");
  }
}

function printStatus(d: TreasuryDeployment, networkId: number): void {
  const s = treasuryScripts(d, networkId);
  console.log(`Treasury smart wallet
  address:        ${s.wallet.address}
  script hash:    ${s.wallet.hash}
  NFT:            ${s.wallet.hash}.${d.walletTokenName}
  config policy:  ${s.config.policyId} (M-of-N: ${d.threshold} of ${d.members.length})
  spending limit: ${s.limit.hash} (< ${Number(d.limitLovelace) / 1e6} ADA per spend)
  spending window:${s.window.hash} (${d.windowMs / 60_000} min between spends) <- Glide seller credential`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

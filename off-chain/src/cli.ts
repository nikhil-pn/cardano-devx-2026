import {
  ADA,
  type AssetId,
  getBundledValidators,
  glideScript,
  hasBundledBlueprint,
  lotAddress,
  type Lot,
  priceAt,
  testUsd,
} from "./glide.js";
import {
  createGlideFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  type GlideEnv,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchSettings, type SettingsDeployment, settingsRefFor } from "./settings.js";

// Runnable entry point for `just dev` / `npm start` and the Glide commands.
// It submits real transactions when the blueprint is bundled and the required
// environment variables are present, and prints guidance otherwise.
//
//   npm start                                   # status
//   npx tsx src/cli.ts settings-init [feeBps] [applyDelayMs]
//   npx tsx src/cli.ts pause | unpause
//   npx tsx src/cli.ts set-fee <bps>
//   npx tsx src/cli.ts mint-usd <tUSD>          # test stablecoin, not mainnet
//   npx tsx src/cli.ts create <ADA> <startPrice> <floorPrice> <minutes> [minTrancheADA]
//   npx tsx src/cli.ts lots
//   npx tsx src/cli.ts fill <lotId> <ADA|all>
//   npx tsx src/cli.ts route <ADA> [maxPrice] [--dry]  # one tx across the cheapest lots
//   npx tsx src/cli.ts cancel <lotId>
//
// Prices are tUSD per ADA, e.g. 0.45. On chain they are kept as integers:
// micro-tUSD per 1,000,000 lovelace.

const MICRO = 1_000_000n;

/** "0.45" → 450000 (6 decimals). */
export function toMicro(text: string): bigint {
  if (!/^\d+(\.\d{1,6})?$/.test(text)) throw new Error(`Not a number with up to 6 decimals: ${text}`);
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole!) * MICRO + BigInt(frac.padEnd(6, "0"));
}

export function fromMicro(q: bigint): string {
  const sign = q < 0n ? "-" : "";
  const abs = q < 0n ? -q : q;
  const frac = (abs % MICRO).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${abs / MICRO}${frac ? `.${frac}` : ""}`;
}

function usdAsset(): AssetId {
  const usd = testUsd();
  return { policyId: usd.policyId, assetName: usd.assetName };
}

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  const { glide, testUsd: usd } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  glide    (beacon mint + lot spend): ${glide.length / 2} bytes`);
  console.log(`  test_usd (open mint, test only):    ${usd.length / 2} bytes`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }
  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npx tsx src/cli.ts settings-init");
    return;
  }
  const { settings, contract } = await createGlideFromEnv({ env: env.env, deployment });
  try {
    const state = await settings.read();
    const p = state.params;
    console.log(`Glide policy / script hash: ${contract.policyId}`);
    console.log(`Lot address (no stake part): ${contract.baseAddress}`);
    console.log(`Settings: paused = ${p.paused}, fee = ${p.feeBps} bps → ${p.feeAddress}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: ${JSON.stringify(state.pending.params, bigintJson)} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

function bigintJson(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

function requireEnv(): GlideEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: npx tsx src/cli.ts settings-init`,
    );
  }
  return createGlideFromEnv({ env, deployment });
}

async function settingsInit(feeBps: bigint, applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }
  const network = await resolveNetwork(env, provider);
  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network,
    applyDelay,
    params: { paused: false, feeBps, feeAddress: address },
  });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  saveDeployment(deployment);

  const ref = settingsRefFor(deployment, env.networkId);
  const script = glideScript(ref);
  console.log(`Settings launched: live, fee ${feeBps} bps to ${address}.`);
  console.log(`  tx: ${built.txHash}`);
  console.log(`  settings NFT: ${ref.policyId}.${ref.tokenName}`);
  console.log(`  glide script hash / beacon policy: ${script.hash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}.`);
  console.log(`  published to ${publish(env, deployment, built.txHash)}.`);
}

/**
 * Write deployments/<network>.json at the repo root: the file the frontend
 * reads, plus every script hash and address a reader needs to check the
 * deployment on an explorer.
 */
function publish(env: GlideEnv, deployment: SettingsDeployment, launchTx?: string): string {
  const network = env.provider.kind === "yaci" ? "devnet" : env.network;
  const ref = settingsRefFor(deployment, env.networkId);
  const glide = glideScript(ref);
  const usd = testUsd();
  const file = resolve(dirname(fileURLToPath(import.meta.url)), "../../deployments", `${network}.json`);
  const body = {
    network,
    settings: deployment,
    settingsNft: { policyId: ref.policyId, tokenName: ref.tokenName, address: ref.address },
    glide: {
      scriptHash: glide.hash,
      beaconPolicyId: glide.hash,
      lotAddress: lotAddress(glide.hash, env.networkId),
    },
    testUsd: { policyId: usd.policyId, assetName: usd.assetName },
    ...(launchTx ? { settingsLaunchTx: launchTx } : {}),
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  return file;
}

async function changeSettings(change: { paused?: boolean; feeBps?: bigint }): Promise<void> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  const next = { ...state.params, ...change };
  const same = (a: typeof next) => a.paused === next.paused && a.feeBps === next.feeBps && a.feeAddress === next.feeAddress;
  if (same(state.params) && state.pending === null) {
    console.log("Settings already hold that value; nothing to do.");
    return;
  }
  let applyAfter: number;
  if (state.pending && same(state.pending.params)) {
    applyAfter = state.pending.applyAfter;
    console.log("That change is already proposed; applying it.");
  } else {
    const proposal = await settings.propose(change);
    await proposal.built.sign();
    await proposal.built.submit();
    console.log(`Proposed ${JSON.stringify(change, bigintJson)}.\n  tx: ${proposal.built.txHash}`);
    await waitForTx(provider, proposal.built.txHash, address);
    applyAfter = proposal.applyAfter;
  }
  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, applyAfter);
  const apply = await settings.apply();
  await apply.sign();
  await apply.submit();
  await waitForTx(provider, apply.txHash, address);
  console.log(`Applied.\n  tx: ${apply.txHash}`);
}

async function mintUsd(amount: string): Promise<void> {
  const { contract, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) console.log("Funded from the devnet faucet.");
  const built = await contract.mintTestUsd(toMicro(amount));
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  console.log(`Minted ${amount} tUSD (${testUsd().unit}).\n  tx: ${built.txHash}`);
}

async function create(ada: string, start: string, floor: string, minutes: string, minTranche = "10"): Promise<void> {
  const { contract, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) console.log("Funded from the devnet faucet.");
  const now = await contract.pricingTime();
  const { built, lotId } = await contract.createLot(
    {
      sell: ADA,
      buy: usdAsset(),
      priceStart: toMicro(start),
      priceFloor: toMicro(floor),
      priceDenom: MICRO,
      startTime: now,
      endTime: now + Number(minutes) * 60_000,
      minTranche: toMicro(minTranche),
    },
    toMicro(ada),
  );
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  console.log(`Lot opened: ${ada} ADA, ${start} → ${floor} tUSD/ADA over ${minutes} min.`);
  console.log(`  lot id: ${lotId}\n  tx: ${built.txHash}`);
}

function describe(lot: Lot, now: number): string {
  const d = lot.datum;
  return [
    `${d.lotId}`,
    `  available: ${fromMicro(lot.available)} ADA, min tranche ${fromMicro(d.minTranche)}`,
    `  price now: ${fromMicro(priceAt(d, now))} (from ${fromMicro(d.priceStart)} to ${fromMicro(d.priceFloor)} by ${new Date(d.endTime).toISOString()})`,
    `  at: ${lot.utxo.input.txHash}#${lot.utxo.input.outputIndex}`,
  ].join("\n");
}

async function listLots(): Promise<void> {
  const { contract } = await connect();
  const [lots, now] = await Promise.all([contract.listLots(), contract.pricingTime()]);
  if (lots.length === 0) console.log("No open lots.");
  for (const lot of lots) console.log(describe(lot, now));
}

async function requireLot(lotId: string) {
  const ctx = await connect();
  const lot = await ctx.contract.findLot(lotId);
  if (!lot) throw new Error(`No open lot ${lotId}`);
  return { ...ctx, lot };
}

async function fill(lotId: string, amount: string): Promise<void> {
  const { contract, provider, wallet, lot } = await requireLot(lotId);
  const qty = amount === "all" ? lot.available : toMicro(amount);
  const { built, quote } = await contract.fill(lot, qty);
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Bought ${fromMicro(qty)} ADA at ${fromMicro(quote.price)} tUSD/ADA.`);
  console.log(`  paid ${fromMicro(quote.payment)} tUSD to the seller + ${fromMicro(quote.fee)} fee`);
  console.log(`  tx: ${built.txHash}`);
}

async function route(ada: string, maxPrice?: string, dry = false): Promise<void> {
  const { contract, provider, wallet } = await connect();
  const plan = await contract.planRoute(toMicro(ada), {
    sell: ADA,
    buy: usdAsset(),
    ...(maxPrice ? { maxPrice: { num: toMicro(maxPrice), denom: MICRO } } : {}),
  });
  if (plan.slices.length === 0) throw new Error("No lot can fill this route (check the price cap and the open lots)");
  const lines = plan.slices.map(
    (s) =>
      `  ${s.lot.datum.lotId.slice(0, 12)}…  ${fromMicro(s.amount).padStart(8)} ADA @ ${fromMicro(s.price)}  = ${fromMicro(s.payment)} tUSD${s.final ? "  (buys the lot out)" : ""}`,
  );
  console.log(`Route for ${ada} ADA across ${plan.slices.length} lot(s):\n${lines.join("\n")}`);
  console.log(
    `  total ${fromMicro(plan.amount)} ADA for ${fromMicro(plan.payment)} tUSD + ${fromMicro(plan.fee)} fee, average ${fromMicro(plan.averagePrice)} tUSD/ADA`,
  );
  if (plan.unfilled > 0n) console.log(`  not routed: ${fromMicro(plan.unfilled)} ADA (price cap, tranches or liquidity)`);
  if (dry) return;
  const { built, route: done } = await contract.routeFill(plan);
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Bought ${fromMicro(done.amount)} ADA from ${done.slices.length} lots in ONE transaction.`);
  console.log(`  paid ${fromMicro(done.payment)} tUSD to sellers + ${fromMicro(done.fee)} fee (avg ${fromMicro(done.averagePrice)})`);
  console.log(`  tx: ${built.txHash}`);
}

async function cancel(lotId: string): Promise<void> {
  const { contract, provider, wallet, lot } = await requireLot(lotId);
  const built = await contract.cancel(lot);
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`Lot cancelled; ${fromMicro(lot.available)} ADA back to the seller.\n  tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return printStatus();
    case "settings-init":
      return settingsInit(BigInt(args[0] ?? "25"), Number(args[1] ?? "0"));
    case "pause":
      return changeSettings({ paused: true });
    case "unpause":
      return changeSettings({ paused: false });
    case "set-fee":
      if (!args[0]) throw new Error("usage: set-fee <bps>");
      return changeSettings({ feeBps: BigInt(args[0]) });
    case "mint-usd":
      if (!args[0]) throw new Error("usage: mint-usd <tUSD>");
      return mintUsd(args[0]);
    case "create":
      if (args.length < 4) throw new Error("usage: create <ADA> <startPrice> <floorPrice> <minutes> [minTrancheADA]");
      return create(args[0]!, args[1]!, args[2]!, args[3]!, args[4]);
    case "lots":
      return listLots();
    case "publish": {
      const env = requireEnv();
      const deployment = loadDeployment();
      if (!deployment) throw new Error(`No Settings instance (${DEPLOYMENT_FILE} missing). Run settings-init first.`);
      console.log(`Published to ${publish(env, deployment)}.`);
      return;
    }
    case "fill":
      if (args.length < 2) throw new Error("usage: fill <lotId> <ADA|all>");
      return fill(args[0]!, args[1]!);
    case "route": {
      const dry = args.includes("--dry");
      const rest = args.filter((a) => a !== "--dry");
      if (!rest[0]) throw new Error("usage: route <ADA> [maxPrice] [--dry]");
      return route(rest[0], rest[1], dry);
    }
    case "cancel":
      if (!args[0]) throw new Error("usage: cancel <lotId>");
      return cancel(args[0]);
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | pause | unpause | set-fee | mint-usd | create | lots | publish | fill | route | cancel`,
      );
  }
}

// Only run when executed directly (the tests import the helpers above).
if (process.argv[1] && /cli\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

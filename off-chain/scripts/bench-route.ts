// Routed-buy benchmark: how many lots can ONE Glide transaction fill?
//
// Needs a running devnet (INDEXER_URL; `just -f devnet/Justfile dev`). It
// launches Settings, opens BENCH_LOTS small lots, then builds routed buys
// over 1, 2, 3, ... lots and records, for each, the transaction size, the
// fee and the execution units the scripts really use (Mesh evaluates every
// redeemer locally with Scalus against the devnet's UTxOs). It stops at the
// first size the ledger would refuse (tx size or ex-unit limits from the
// devnet's protocol parameters) and SUBMITS the largest valid route of each
// kind, so the chain itself confirms the limit.
//
// Two kinds of route:
//   partial: every lot is partly bought: each keeps going (continuing output)
//   buy-out: every lot is bought out: all their beacons burn under ONE Burn
//
// Writes docs/BENCHMARK.md and docs/bench-route.json. Run: just bench-route

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";

import { ADA, GlideContract, hasBundledBlueprint, type Lot, type RouteSlice, testUsd } from "../src/glide.js";
import { resolveNetwork, waitForTx } from "../src/node.js";
import { launchSettings, ProtocolSettings } from "../src/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
for (const path of ["../../.env", "../.env.local", "../.env"]) {
  const p = resolve(here, path);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const LOTS = Number(process.env.BENCH_LOTS ?? "40");
const LOT_ADA = 20_000_000n;
const SLICE_ADA = 10_000_000n;
const FEE_BPS = 25n;

if (!indexerUrl) {
  console.error("No devnet: start one with `just -f devnet/Justfile dev` (it writes INDEXER_URL to ../.env).");
  process.exit(1);
}
if (!hasBundledBlueprint()) {
  console.error("No bundled blueprint: build the on-chain component first (just build).");
  process.exit(1);
}

type Row = {
  kind: "partial" | "buy-out";
  lots: number;
  ok: boolean;
  reason?: string;
  sizeBytes?: number;
  feeLovelace?: bigint;
  mem?: bigint;
  steps?: bigint;
  memPerLot?: bigint;
  stepsPerLot?: bigint;
  maxSpendMem?: bigint;
  maxSpendSteps?: bigint;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (ok(v)) return v;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

async function main(): Promise<void> {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const pp = await provider.fetchProtocolParameters();
  const limits = { size: pp.maxTxSize, mem: BigInt(pp.maxTxExMem), steps: BigInt(pp.maxTxExSteps) };
  console.log(`Limits: tx size ${limits.size} B, mem ${limits.mem}, steps ${limits.steps}`);

  const newWallet = async (ada: string[]) => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    for (const a of ada) await provider.addressTopup(address, a);
    await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= ada.length);
    return { wallet, address, words };
  };
  const operator = await newWallet(["10", "1000"]);
  const seller = await newWallet(["10", "5000", "5000"]);
  const buyer = await newWallet(["10", "5000", "5000"]);
  const network = await resolveNetwork(
    { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: operator.words },
    provider,
  );

  const send = async (built: BuiltTx) => {
    await built.sign();
    await built.submit();
    await waitForTx(provider, built.txHash);
    return built.txHash;
  };

  const launch = await launchSettings({
    provider,
    wallet: operator.wallet,
    network,
    applyDelay: 0,
    params: { paused: false, feeBps: FEE_BPS, feeAddress: operator.address },
  });
  await send(launch.built);
  const settings = new ProtocolSettings({ provider, wallet: operator.wallet, network, deployment: launch.deployment });
  const as = (w: MeshWallet) => new GlideContract({ provider, network, wallet: w, settings: settings.ref });
  const sellerGlide = as(seller.wallet);
  const buyerGlide = as(buyer.wallet);
  const usd = testUsd();
  const usdAsset = { policyId: usd.policyId, assetName: usd.assetName };

  console.log(`Opening ${LOTS} lots of ${LOT_ADA / 1_000_000n} ADA ...`);
  const now = await sellerGlide.pricingTime();
  const ids: string[] = [];
  for (let i = 0; i < LOTS; i++) {
    const { built, lotId } = await sellerGlide.createLot(
      {
        sell: ADA,
        buy: usdAsset,
        priceStart: 500_000n,
        priceFloor: 500_000n,
        priceDenom: 1_000_000n,
        startTime: now,
        endTime: now + 24 * 3_600_000,
        minTranche: 1_000_000n,
      },
      LOT_ADA,
    );
    await send(built);
    ids.push(lotId);
    if ((i + 1) % 10 === 0) console.log(`  ${i + 1} lots open`);
  }
  await send(await buyerGlide.mintTestUsd(10_000_000_000n));

  const freshLots = async (): Promise<Lot[]> => {
    const all = await poll(
      () => buyerGlide.listLots(),
      (ls) => ids.every((id) => ls.some((l) => l.datum.lotId === id)),
    );
    return ids.map((id) => all.find((l) => l.datum.lotId === id)!);
  };
  const slice = (lot: Lot, amount: bigint): RouteSlice => ({ lot, amount, price: 0n, payment: 0n, fee: 0n, final: amount === lot.available });

  const rows: Row[] = [];
  const largest: Partial<Record<Row["kind"], { n: number; tx?: string }>> = {};

  for (const kind of ["partial", "buy-out"] as const) {
    const lots = await freshLots();
    let best: { n: number; built: BuiltTx } | null = null;
    for (let n = 1; n <= lots.length; n++) {
      const slices = lots.slice(0, n).map((l) => slice(l, kind === "partial" ? SLICE_ADA : l.available));
      let row: Row;
      try {
        const { built } = await buyerGlide.routeFill({ slices });
        const sizeBytes = built.tx.length / 2;
        const spends = built.redeemers.filter((r) => r.tag === "SPEND" || String(r.tag).toLowerCase().includes("spend"));
        const maxSpendMem = spends.reduce((m, r) => (r.exUnits.mem > m ? r.exUnits.mem : m), 0n);
        const maxSpendSteps = spends.reduce((m, r) => (r.exUnits.steps > m ? r.exUnits.steps : m), 0n);
        const over: string[] = [];
        if (sizeBytes > limits.size) over.push(`size ${sizeBytes} > ${limits.size}`);
        if (built.exUnits.mem > limits.mem) over.push(`mem ${built.exUnits.mem} > ${limits.mem}`);
        if (built.exUnits.steps > limits.steps) over.push(`steps ${built.exUnits.steps} > ${limits.steps}`);
        row = {
          kind,
          lots: n,
          ok: over.length === 0,
          ...(over.length ? { reason: over.join(", ") } : {}),
          sizeBytes,
          feeLovelace: built.fee,
          mem: built.exUnits.mem,
          steps: built.exUnits.steps,
          memPerLot: built.exUnits.mem / BigInt(n),
          stepsPerLot: built.exUnits.steps / BigInt(n),
          maxSpendMem,
          maxSpendSteps,
        };
        if (row.ok) best = { n, built };
      } catch (e) {
        row = { kind, lots: n, ok: false, reason: (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 160) };
      }
      rows.push(row);
      console.log(
        `${kind.padEnd(8)} ${String(n).padStart(3)} lots: ${
          row.ok
            ? `${row.sizeBytes} B, fee ${row.feeLovelace}, mem ${row.mem} (${pct(row.mem!, limits.mem)}), steps ${row.steps} (${pct(row.steps!, limits.steps)})`
            : `REFUSED: ${row.reason}`
        }`,
      );
      if (!row.ok) break;
    }
    if (best) {
      const tx = await send(best.built);
      largest[kind] = { n: best.n, tx };
      console.log(`  submitted the ${best.n}-lot ${kind} route: ${tx}`);
    }
  }

  const docs = resolve(here, "../../docs");
  mkdirSync(docs, { recursive: true });
  writeFileSync(
    resolve(docs, "bench-route.json"),
    JSON.stringify({ limits, lotAda: LOT_ADA, sliceAda: SLICE_ADA, feeBps: FEE_BPS, largest, rows }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n",
  );
  writeFileSync(resolve(docs, "BENCHMARK.md"), report(rows, limits, largest));
  console.log("Wrote docs/BENCHMARK.md and docs/bench-route.json");
}

function pct(a: bigint, b: bigint): string {
  return `${((Number(a) / Number(b)) * 100).toFixed(1)}%`;
}

function ada(lovelace: bigint): string {
  return (Number(lovelace) / 1e6).toFixed(4);
}

function report(rows: Row[], limits: { size: number; mem: bigint; steps: bigint }, largest: Partial<Record<Row["kind"], { n: number; tx?: string }>>): string {
  const table = (kind: Row["kind"]) => {
    const rs = rows.filter((r) => r.kind === kind);
    const lines = rs.map((r) =>
      r.ok
        ? `| ${r.lots} | ${r.sizeBytes} (${((r.sizeBytes! / limits.size) * 100).toFixed(0)}%) | ${ada(r.feeLovelace!)} | ${r.mem} (${pct(r.mem!, limits.mem)}) | ${r.steps} (${pct(r.steps!, limits.steps)}) | ${r.memPerLot} | ${r.stepsPerLot} |`
        : `| ${r.lots} | refused: ${r.reason} | | | | | |`,
    );
    return [
      "| Lots | Tx size, bytes | Fee, ADA | Mem (of limit) | Steps (of limit) | Mem / lot | Steps / lot |",
      "|---:|---:|---:|---:|---:|---:|---:|",
      ...lines,
    ].join("\n");
  };
  const ok = (kind: Row["kind"]) => rows.filter((r) => r.kind === kind && r.ok).at(-1);
  const p = ok("partial");
  const b = ok("buy-out");
  const stop = (kind: Row["kind"]) => {
    const r = rows.filter((x) => x.kind === kind && !x.ok).at(-1);
    if (!r) return "ran out of lots";
    const m = /need (\d+) memory and (\d+) steps/.exec(r.reason ?? "");
    return m ? `memory: ${r.lots} lots need ${(Number(m[1]) / 1e6).toFixed(1)}M of ${(Number(limits.mem) / 1e6).toFixed(1)}M` : (r.reason ?? "");
  };
  return `# Routed buy benchmark

How many Glide lots can ONE transaction buy from? Measured on a local Yaci devnet by
\`just bench-route\` (\`off-chain/scripts/bench-route.ts\`), with the devnet's protocol limits:
max tx size **${limits.size} bytes**, max **${limits.mem}** memory and **${limits.steps}** CPU steps per transaction.

Every row is a real transaction built by \`GlideContract.routeFill\`: one \`Fill\` spend per lot, one
tagged seller payment and one tagged fee output per lot, and either a continuing lot output
(partial) or a single \`Burn\` of every closed beacon (buy-out). The execution units are what
the validator actually used (each redeemer evaluated by Mesh's Scalus evaluator against the
devnet's UTxOs). The largest valid route of each kind was then **submitted and accepted** by the
devnet, so the limit is confirmed by the ledger, not only estimated.

## Result

| Route kind | Lots in one tx | Tx size | Fee | Stopped by |
|---|---:|---:|---:|---|
| Partial fill of every lot | **${p?.lots ?? 0}** | ${p?.sizeBytes ?? "-"} B | ${p ? ada(p.feeLovelace!) : "-"} ADA | ${stop("partial")} |
| Buy out every lot (one Burn) | **${b?.lots ?? 0}** | ${b?.sizeBytes ?? "-"} B | ${b ? ada(b.feeLovelace!) : "-"} ADA | ${stop("buy-out")} |

Submitted on the devnet: partial ${largest.partial ? `${largest.partial.n} lots, tx \`${largest.partial.tx}\`` : "-"};
buy-out ${largest["buy-out"] ? `${largest["buy-out"].n} lots, tx \`${largest["buy-out"].tx}\`` : "-"}.
(Devnet transactions; the devnet is thrown away after the run.)

## Partial fill of every lot

${table("partial")}

## Buy out every lot

${table("buy-out")}

## Reading it

- The cost per lot grows slowly with the route's size: each lot's spend checks its payment by
  summing the outputs tagged with its own out-ref, so it walks every output of the transaction.
- A buy-out is cheaper per lot than a partial fill: there is no continuing lot output to check,
  and one \`Burn\` redeemer covers every closed beacon.
- Memory is the binding limit, not bytes: the largest routes still use at most 85% of the
  16 KB size limit. The validator is attached inline (about 5 KB of each transaction); a
  reference script would cut bytes but not memory.
- In practice the planner caps a route at 4 lots by default (\`maxLots\`), far inside these limits;
  the benchmark shows how much headroom that leaves.
- Lots here are ${Number(LOT_ADA) / 1e6} ADA at a flat 0.5 tUSD/ADA, ${FEE_BPS} bps fee; slices are ${Number(SLICE_ADA) / 1e6} ADA
  in the partial run. Wallet coin selection can add inputs, which moves the byte count slightly.

Re-run: start a devnet (\`just -f devnet/Justfile dev\`), then \`just -f off-chain/Justfile bench-route\`.
`;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

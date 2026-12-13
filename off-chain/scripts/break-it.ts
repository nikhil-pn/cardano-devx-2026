// "Try to break it" from the command line: builds an honest fill of the live
// preprod lot plus every attack in src/attacks.ts, asks the chain's evaluator
// about each one, and prints the verdicts. Nothing is signed or submitted.
//
// Needs a Blockfrost-compatible provider for preprod (DEMETER_API_KEY or
// BLOCKFROST_PROJECT_ID in .env.local) and reads the Settings instance from
// ../deployments/preprod.json. BREAK_IT_PAYER picks the funded address that
// would pay (default: the public preprod buyer address in the README).
// Writes docs/break-it.json. Run: just break-it

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider } from "@meshsdk/core";

import { GlideContract } from "../src/glide.js";
import { runAttackSuite } from "../src/attacks.js";

const here = dirname(fileURLToPath(import.meta.url));
for (const path of ["../.env.local", "../.env", "../../.env"]) {
  const p = resolve(here, path);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const DEFAULT_PAYER =
  "addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj";

function provider(): BlockfrostProvider {
  const demeter = (process.env.DEMETER_API_KEY ?? "").trim();
  if (demeter) return new BlockfrostProvider(`https://${demeter}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  const project = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  if (project) return new BlockfrostProvider(project);
  throw new Error("Set DEMETER_API_KEY or BLOCKFROST_PROJECT_ID (preprod) in off-chain/.env.local");
}

async function main() {
  const deployment = JSON.parse(readFileSync(resolve(here, "../../deployments/preprod.json"), "utf8"));
  const p = provider();
  const payer = (process.env.BREAK_IT_PAYER ?? DEFAULT_PAYER).trim();
  const contract = new GlideContract({ provider: p, network: "preprod", wallet: payer as never, settings: deployment.settingsNft });

  console.log(`Glide on preprod · script ${contract.policyId}`);
  console.log(`Payer (never signs): ${payer.slice(0, 20)}…${payer.slice(-6)}\n`);
  const { lot, results } = await runAttackSuite({ contract, network: "preprod", payer });
  console.log(`Target lot ${lot.datum.lotId} at ${lot.utxo.input.txHash.slice(0, 10)}…#${lot.utxo.input.outputIndex}\n`);

  const rows = results.map((r) => [
    r.pass ? "PASS" : "FAIL",
    r.expect === "ok" ? "accept" : "refuse",
    r.verdict.ok ? "ACCEPTED" : "REFUSED",
    r.name,
    r.verdict.message.replace(/\s+/g, " ").slice(0, 90),
  ]);
  const head = ["", "expect", "chain says", "case", "evaluator"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ");
  console.log(line(head));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) console.log(line(r));

  const passed = results.filter((r) => r.pass).length;
  const refused = results.filter((r) => r.expect === "refused" && !r.verdict.ok).length;
  const attacks = results.filter((r) => r.expect === "refused").length;
  console.log(`\n${passed}/${results.length} as expected: honest buy ${results[0]?.verdict.ok ? "accepted" : "NOT accepted"}, ${refused}/${attacks} attacks refused. Nothing was signed or sent.`);

  const out = resolve(here, "../../docs/break-it.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        ranAt: new Date().toISOString(),
        network: "preprod",
        script: contract.policyId,
        lot: { id: lot.datum.lotId, utxo: `${lot.utxo.input.txHash}#${lot.utxo.input.outputIndex}` },
        results: results.map(({ txHex: _tx, ...r }) => r),
      },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
      2,
    ) + "\n",
  );
  console.log(`Wrote docs/break-it.json`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

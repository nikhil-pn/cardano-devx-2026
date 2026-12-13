import { type NetworkInput } from "@meshsdk/core";
import { type AttackResult, type GlideContract, runAttackSuite } from "cardano-devx-2026-off-chain";
import { useState } from "react";

import { errorText, shortHex } from "../format";

/** A funded public preprod address that "pays" when no wallet is connected. It never signs. */
export const DEMO_PAYER =
  "addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj";

type Props = {
  contract: GlideContract;
  network: NetworkInput;
  /** The connected wallet's address, if any; otherwise DEMO_PAYER pays (on paper). */
  payerAddress?: string | null;
};

/**
 * "Try to break it": builds an honest buy of the live lot and 16 attacks on
 * it, and asks a Cardano node, through the provider's evaluate endpoint, what
 * the Glide validator says about each. Nothing is signed or sent.
 */
export function BreakIt({ contract, network, payerAddress }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<AttackResult[] | null>(null);
  const [lotId, setLotId] = useState<string | null>(null);
  const payer = payerAddress || DEMO_PAYER;

  const run = async () => {
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const { lot, results } = await runAttackSuite({ contract, network, payer });
      setLotId(lot.datum.lotId);
      setResults(results);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const attacks = results?.filter((r) => r.expect === "refused") ?? [];
  const refused = attacks.filter((r) => r.verdict.scriptRefused).length;
  const honest = results?.find((r) => r.expect === "ok");
  const allGood = results !== null && results.every((r) => r.pass);

  return (
    <section className="card route breakit" aria-label="Try to break it">
      <header className="route-head">
        <div>
          <h3>Try to break it</h3>
          <p className="dim">
            One honest buy of the live lot, then 16 ways to cheat it. Each transaction is built in your browser and checked by a Cardano preprod
            node running the Glide validator. Nothing is signed or sent.
          </p>
        </div>
        <span className="route-tag mono">{payerAddress ? "your wallet pays (on paper)" : "demo address pays (on paper)"}</span>
      </header>

      {results && (
        <div className="breakit-summary">
          <span className={`chip ${honest?.verdict.ok ? "chip-data" : "chip-down"}`}>Honest buy {honest?.verdict.ok ? "accepted" : "not accepted"}</span>
          <span className={`chip ${refused === attacks.length ? "chip-data" : "chip-down"}`}>
            {refused}/{attacks.length} attacks refused
          </span>
          {lotId && <span className="chip mono">lot {shortHex(lotId, 8, 4)}</span>}
        </div>
      )}

      {results && (
        <div className="breakit-scroll">
          <table className="quote breakit-table">
            <thead>
              <tr>
                <th>Attempt</th>
                <th>What it tries</th>
                <th>Node says</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.id} className={r.pass ? "" : "breakit-miss"}>
                  <td className="breakit-name">{r.name}</td>
                  <td className="dim breakit-why">{r.explanation}</td>
                  <td className="breakit-verdict">
                    <span className={`chip ${r.verdict.ok ? "chip-data" : "chip-down"}`}>{r.verdict.ok ? "OK" : "REFUSED"}</span>
                    <small className="mono dim breakit-msg">{r.verdict.message}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {results && !allGood && <p className="banner-inline danger">A result did not match what was expected. See the rows marked in red.</p>}
      {error && <p className="banner-inline danger">{error}</p>}
      <p className="note dim">
        Same suite from a terminal: <span className="mono">just -f off-chain/Justfile break-it</span>.
      </p>

      <div className="panel-actions">
        <button className="btn primary" onClick={run} disabled={busy}>
          {busy ? "Asking the node…" : results ? "Run the attacks again" : "Run the attacks"}
        </button>
      </div>
    </section>
  );
}

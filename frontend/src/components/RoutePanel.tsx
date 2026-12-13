import { type BuiltTx, type Cip30WalletApi } from "@meshsdk/core";
import { type AssetId, type GlideContract, type GlideParams, type Lot, type RoutePlan, effectiveFeeBps, planRoute } from "cardano-devx-2026-off-chain";
import { useMemo, useState } from "react";

import { errorText, fmtUnits, parseUnits, pricePerAda, shortHex } from "../format";
import type { WalletSnapshot } from "../wallet";

type Props = {
  /** Open ADA lots, any order. */
  lots: Lot[];
  now: number;
  contract: GlideContract;
  params: GlideParams | null;
  wallet: { api: Cip30WalletApi; snapshot: WalletSnapshot | null } | null;
  walletProblem: string | null;
  tusd: AssetId | null;
  tusdUnit: string | null;
  runTx: (label: string, build: () => Promise<BuiltTx>) => Promise<string | null>;
};

const PRICE_DENOM = 1_000_000n;
/** The chain's slot can lag this computer's clock a little: allow that much drift between preview and signing. */
const DRIFT_BPS = 50n;

/**
 * "Buy across lots": one amount, the cheapest lots first, ONE transaction.
 * The route is planned live in the browser with the same pure planner the CLI
 * uses, then re-planned at the chain's time right before signing.
 */
export function RoutePanel({ lots, now, contract, params, wallet, walletProblem, tusd, tusdUnit, runTx }: Props) {
  const [text, setText] = useState("");
  const [maxText, setMaxText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const amount = parseUnits(text);
  const maxPrice = maxText.trim() === "" ? undefined : parseUnits(maxText);
  const feeBps = params ? effectiveFeeBps(params.feeBps) : null;

  const plan: RoutePlan | null = useMemo(() => {
    if (!tusd || feeBps === null || amount === null || amount <= 0n || maxPrice === null) return null;
    try {
      return planRoute(lots, amount, now, feeBps, {
        sell: { policyId: "", assetName: "" },
        buy: tusd,
        ...(maxPrice !== undefined ? { maxPrice: { num: maxPrice, denom: PRICE_DENOM } } : {}),
      });
    } catch {
      return null;
    }
  }, [lots, amount, now, feeBps, maxPrice, tusd]);

  const problem =
    text.trim() === ""
      ? null
      : amount === null
        ? "Up to 6 decimal places"
        : amount <= 0n
          ? "Amount must be above zero"
          : maxPrice === null
            ? "Max price: a plain decimal, e.g. 0.75"
            : plan && plan.slices.length === 0
              ? "No lot fits: raise the max price or lower the amount"
              : null;

  const balance = wallet?.snapshot && tusdUnit ? (wallet.snapshot.tokens.get(tusdUnit) ?? 0n) : null;
  const short = balance !== null && plan !== null && plan.total > balance;
  const paused = params?.paused ?? false;
  const canBuy = !!plan && plan.slices.length > 0 && !!wallet && !walletProblem && !paused && !short && !busy && !problem;

  async function buy() {
    if (!plan || amount === null || maxPrice === null) return;
    const shown = plan;
    setBusy(true);
    setError(null);
    setDone(null);
    const failure = await runTx(`Buy ${fmtUnits(shown.amount, { minFrac: 0 })} ADA across ${shown.slices.length} lots`, async () => {
      // Re-plan on fresh lots at the chain's own time, then build that.
      const fresh = await contract.planRoute(amount, {
        sell: { policyId: "", assetName: "" },
        buy: tusd!,
        ...(maxPrice !== undefined ? { maxPrice: { num: maxPrice, denom: PRICE_DENOM } } : {}),
      });
      if (fresh.amount < shown.amount) throw new Error("A lot sold or closed in the meantime: review the new route and try again.");
      const { built, route } = await contract.routeFill(fresh);
      // Prices only fall; refuse anything dearer than what was shown (beyond clock drift).
      if (route.total * 10_000n > shown.total * (10_000n + DRIFT_BPS)) {
        throw new Error("The route got dearer (fee or lots changed). Review it and try again.");
      }
      return built;
    });
    setBusy(false);
    if (failure === null) {
      setDone(`Submitted: ${fmtUnits(shown.amount, { minFrac: 0 })} ADA from ${shown.slices.length} lots in one transaction.`);
      setText("");
    } else setError(failure);
  }

  const label = "tUSD";
  return (
    <section className="card route" aria-label="Buy across lots">
      <header className="route-head">
        <div>
          <h3>Buy across lots</h3>
          <p className="dim">One amount, cheapest lots first, one transaction. Each seller is paid in it; lots you buy out close.</p>
        </div>
        <span className="route-tag mono">{lots.length} lots</span>
      </header>

      <div className="route-inputs">
        <label className="field">
          <span>Amount (ADA)</span>
          <input className="mono" inputMode="decimal" placeholder="e.g. 100" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <label className="field">
          <span>Max price ({label}/ADA, optional)</span>
          <input className="mono" inputMode="decimal" placeholder="any" value={maxText} onChange={(e) => setMaxText(e.target.value)} />
        </label>
      </div>
      {problem && <small className="warn">{problem}</small>}

      {plan && plan.slices.length > 0 && (
        <>
          <table className="quote mono route-table">
            <thead>
              <tr>
                <th>Lot</th>
                <th>Slice</th>
                <th>Price</th>
                <th>Pay</th>
              </tr>
            </thead>
            <tbody>
              {plan.slices.map((s) => (
                <tr key={s.lot.datum.lotId}>
                  <th title={s.lot.datum.lotId}>
                    {shortHex(s.lot.datum.lotId, 6, 4)}
                    {s.final && <span className="route-out"> buys out</span>}
                  </th>
                  <td>{fmtUnits(s.amount, { minFrac: 0 })} ADA</td>
                  <td>{fmtUnits(pricePerAda(s.price, s.lot.datum.priceDenom), { minFrac: 4 })}</td>
                  <td>{fmtUnits(s.payment)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="quote mono">
            <tbody>
              <tr>
                <th>You get</th>
                <td>{fmtUnits(plan.amount, { minFrac: 0 })} ADA</td>
              </tr>
              <tr>
                <th>Average price</th>
                <td>
                  {fmtUnits(pricePerAda(plan.averagePrice, plan.priceDenom), { minFrac: 4 })} {label}/ADA
                </td>
              </tr>
              <tr>
                <th>To sellers</th>
                <td>
                  {fmtUnits(plan.payment)} {label}
                </td>
              </tr>
              <tr>
                <th>Protocol fee {feeBps !== null ? `(${feeBps.toString()} bps)` : ""}</th>
                <td>
                  {fmtUnits(plan.fee)} {label}
                </td>
              </tr>
              <tr className="total">
                <th>Total</th>
                <td>
                  {fmtUnits(plan.total)} {label}
                </td>
              </tr>
              {plan.unfilled > 0n && (
                <tr>
                  <th>Not routed</th>
                  <td className="warn">{fmtUnits(plan.unfilled, { minFrac: 0 })} ADA</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="note">
            Live estimate on this computer&apos;s clock. On sign the route is re-planned at the chain&apos;s time; it is refused if it got dearer.
            Your wallet also pays the network fee and the minimum ADA on each seller and fee output.
          </p>
        </>
      )}

      {paused && <p className="banner-inline danger">The protocol is paused: fills are stopped.</p>}
      {short && <p className="banner-inline warn">Not enough {label}. The Faucet tab mints test tUSD.</p>}
      {walletProblem && <p className="banner-inline warn">{walletProblem}</p>}
      {!wallet && <p className="banner-inline">Connect a wallet to buy.</p>}
      {error && <p className="banner-inline danger">{errorText(error)}</p>}
      {done && <p className="banner-inline">{done}</p>}

      <div className="panel-actions">
        <button className="btn primary" disabled={!canBuy} onClick={buy}>
          {busy ? "Waiting for wallet…" : plan && plan.slices.length > 1 ? `Sign one tx across ${plan.slices.length} lots` : "Sign and buy"}
        </button>
      </div>
    </section>
  );
}

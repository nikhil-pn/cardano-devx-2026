import { type BuiltTx } from "@meshsdk/core";
import { ADA, ADA_LOT_RESERVE, type AssetId, assertWellFormed, type GlideContract, type GlideParams, type LotTerms } from "cardano-devx-2026-off-chain";
import { useMemo, useState } from "react";

import { errorText, fmtDuration, fmtUnits, parseUnits } from "../format";
import type { WalletSnapshot } from "../wallet";
import { PriceChart } from "./PriceChart";

const PRICE_DENOM = 1_000_000n; // prices are quote base units per 1 ADA
const FEE_MARGIN = 2_000_000n; // rough allowance for the network fee + collateral headroom

type Props = {
  now: number;
  contract: GlideContract | null;
  params: GlideParams | null;
  wallet: { snapshot: WalletSnapshot | null } | null;
  walletProblem: string | null;
  quoteAsset: AssetId | null;
  /** Builds, signs and submits; resolves to null on submission, else the error. */
  runTx: (label: string, build: () => Promise<BuiltTx>) => Promise<string | null>;
};

export function SellForm({ now, contract, params, wallet, walletProblem, quoteAsset, runTx }: Props) {
  const [amount, setAmount] = useState("10000");
  const [start, setStart] = useState("0.50");
  const [floor, setFloor] = useState("0.40");
  const [duration, setDuration] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours">("hours");
  const [minTranche, setMinTranche] = useState("100");
  const [keepStake, setKeepStake] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountL = parseUnits(amount);
  const startP = parseUnits(start);
  const floorP = parseUnits(floor);
  const minL = parseUnits(minTranche);
  const durationN = Number(duration);
  const durationMs = Number.isFinite(durationN) && durationN > 0 ? Math.round(durationN * (unit === "hours" ? 3_600_000 : 60_000)) : 0;

  const problems = useMemo(() => {
    const p: string[] = [];
    if (!quoteAsset) p.push("The test stablecoin is unavailable (no blueprint bundled)");
    if (amountL === null || amountL <= 0n) p.push("Amount must be a positive ADA amount (up to 6 decimals)");
    if (startP === null || floorP === null) p.push("Prices must be decimals with up to 6 places");
    if (minL === null || minL <= 0n) p.push("Minimum tranche must be above zero");
    if (durationMs <= 0) p.push("Duration must be above zero");
    if (amountL !== null && minL !== null && minL > 0n && amountL < minL) p.push("A lot must hold at least one tranche (amount >= min tranche)");
    if (quoteAsset && startP !== null && floorP !== null && minL !== null && minL > 0n && durationMs > 0) {
      try {
        // The same checks the beacon policy runs on creation.
        assertWellFormed({ sell: ADA, buy: quoteAsset, priceStart: startP, priceFloor: floorP, priceDenom: PRICE_DENOM, startTime: 0, endTime: durationMs, minTranche: minL });
      } catch (e) {
        p.push(errorText(e).replace(/^Invalid lot terms: /, ""));
      }
    }
    const bal = wallet?.snapshot?.lovelace;
    if (bal !== undefined && amountL !== null && amountL > 0n && amountL + ADA_LOT_RESERVE + FEE_MARGIN > bal) {
      p.push(`Your wallet holds ${fmtUnits(bal)} ADA; this lot needs ${fmtUnits(amountL + ADA_LOT_RESERVE)} ADA plus the network fee`);
    }
    return p;
  }, [quoteAsset, amountL, startP, floorP, minL, durationMs, wallet?.snapshot?.lovelace]);

  const previewCurve =
    startP !== null && floorP !== null && floorP > 0n && startP >= floorP && durationMs > 0
      ? { priceStart: startP, priceFloor: floorP, priceDenom: PRICE_DENOM, startTime: now, endTime: now + durationMs }
      : null;

  const paused = params?.paused ?? false;
  const canSubmit = problems.length === 0 && !!contract && !!wallet && !walletProblem && !paused && !busy;

  async function submit() {
    if (!contract || !quoteAsset || amountL === null || startP === null || floorP === null || minL === null) return;
    setError(null);
    setBusy(true);
    const failure = await runTx(`Open lot of ${fmtUnits(amountL, { minFrac: 0 })} ADA`, async () => {
      const startTime = Math.floor(Date.now() / 1000) * 1000;
      const terms: LotTerms = {
        sell: ADA,
        buy: quoteAsset,
        priceStart: startP,
        priceFloor: floorP,
        priceDenom: PRICE_DENOM,
        startTime,
        endTime: startTime + durationMs,
        minTranche: minL,
      };
      const { built } = await contract.createLot(terms, amountL, { keepStake });
      return built;
    });
    setBusy(false);
    if (failure !== null) setError(`The lot was not opened: ${failure}`);
  }

  return (
    <div className="sell-grid">
      <section className="card">
        <h2>Open a lot</h2>
        <p className="dim">
          Lock ADA in a lot. Its asking price slides in a straight line from the start price to the floor over the duration, then stays at the floor.
          Anyone can buy any slice of at least the minimum tranche (or the whole remainder) at the current price, and the payment goes to your
          address in the same transaction.
        </p>

        <div className="form-grid">
          <label className="field">
            <span>Amount to sell (ADA)</span>
            <input className="mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="field">
            <span>Minimum tranche (ADA)</span>
            <input className="mono" inputMode="decimal" value={minTranche} onChange={(e) => setMinTranche(e.target.value)} />
          </label>
          <label className="field">
            <span>Start price (tUSD per ADA)</span>
            <input className="mono" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="field">
            <span>Floor price (tUSD per ADA)</span>
            <input className="mono" inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} />
          </label>
          <label className="field">
            <span>Duration</span>
            <div className="input-row">
              <input className="mono" inputMode="decimal" value={duration} onChange={(e) => setDuration(e.target.value)} />
              <select value={unit} onChange={(e) => setUnit(e.target.value as "minutes" | "hours")}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
              </select>
            </div>
          </label>
          <label className="check">
            <input type="checkbox" checked={keepStake} onChange={(e) => setKeepStake(e.target.checked)} />
            <span>Keep my stake key on the lot address, so the ADA waiting in it stays delegated</span>
          </label>
        </div>

        {problems.length > 0 && (
          <ul className="problems">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {paused && <p className="banner-inline danger">The protocol is paused: new lots are stopped. Existing lots can still be cancelled.</p>}
        {walletProblem && <p className="banner-inline warn">{walletProblem}</p>}
        {!wallet && <p className="banner-inline">Connect a wallet to open a lot.</p>}
        {error && <p className="banner-inline danger">{error}</p>}

        <div className="panel-actions">
          <button className="btn primary" disabled={!canSubmit} onClick={submit}>
            {busy ? "Waiting for wallet…" : "Sign and open lot"}
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Preview</h2>
        {previewCurve ? <PriceChart curve={previewCurve} now={now} height={140} /> : <p className="dim">Enter valid prices and a duration.</p>}
        <dl className="stats single">
          <div>
            <dt>Lot holds</dt>
            <dd className="mono">{amountL !== null ? `${fmtUnits(amountL + ADA_LOT_RESERVE)} ADA` : "–"}</dd>
          </div>
          <div>
            <dt>For sale</dt>
            <dd className="mono">{amountL !== null ? `${fmtUnits(amountL)} ADA` : "–"}</dd>
          </div>
          <div>
            <dt>Reserve</dt>
            <dd className="mono">{fmtUnits(ADA_LOT_RESERVE)} ADA</dd>
          </div>
          <div>
            <dt>Slide</dt>
            <dd className="mono">{durationMs > 0 ? fmtDuration(durationMs) : "–"}</dd>
          </div>
          <div>
            <dt>Proceeds if all sells at floor</dt>
            <dd className="mono">{amountL !== null && floorP !== null ? `${fmtUnits((amountL * floorP) / PRICE_DENOM)} tUSD` : "–"}</dd>
          </div>
          <div>
            <dt>Proceeds if all sells at start</dt>
            <dd className="mono">{amountL !== null && startP !== null ? `${fmtUnits((amountL * startP) / PRICE_DENOM)} tUSD` : "–"}</dd>
          </div>
        </dl>
        <p className="note">
          The lot keeps {fmtUnits(ADA_LOT_RESERVE, { minFrac: 0 })} ADA back so its UTxO always meets the ledger&apos;s minimum. It is not for sale and
          comes back to you when the lot closes, whether it sells out or you cancel. You can cancel at any time, even while the protocol is paused.
          The protocol fee is paid by buyers on top of the price, not taken from your proceeds.
        </p>
      </section>
    </div>
  );
}

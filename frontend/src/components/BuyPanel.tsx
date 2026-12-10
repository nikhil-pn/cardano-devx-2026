import { type BuiltTx, type Cip30WalletApi } from "@meshsdk/core";
import { type FillQuote, type GlideContract, type GlideParams, type Lot, effectiveFeeBps, quote, unitOf } from "cardano-devx-2026-off-chain";
import { useEffect, useMemo, useState } from "react";

import { errorText, fmtTime, fmtUnits, parseUnits, pricePerAda } from "../format";
import type { WalletSnapshot } from "../wallet";
import { assetLabel } from "./LotCard";

type Props = {
  lot: Lot;
  now: number;
  contract: GlideContract;
  params: GlideParams | null;
  wallet: { api: Cip30WalletApi; snapshot: WalletSnapshot | null } | null;
  walletProblem: string | null;
  tusdUnit: string | null;
  /** Builds, signs and submits; resolves to null on submission, else the error. */
  runTx: (label: string, build: () => Promise<BuiltTx>) => Promise<string | null>;
  onClose: () => void;
};

export function BuyPanel({ lot, now, contract, params, wallet, walletProblem, tusdUnit, runTx, onClose }: Props) {
  const d = lot.datum;
  const buyUnit = unitOf(d.buy);
  const quoteLabel = assetLabel(buyUnit, tusdUnit);
  const [text, setText] = useState("");
  const [exact, setExact] = useState<{ amount: bigint; q: FillQuote } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const amount = parseUnits(text);
  useEffect(() => {
    setExact(null);
    setError(null);
  }, [text, lot.utxo.input.txHash, lot.utxo.input.outputIndex]);

  const problem = useMemo(() => {
    if (text.trim() === "") return "Enter an amount";
    if (amount === null) return "Up to 6 decimal places";
    if (amount <= 0n) return "Amount must be above zero";
    if (amount > lot.available) return `Only ${fmtUnits(lot.available, { minFrac: 0 })} ADA is available`;
    if (amount < d.minTranche && amount !== lot.available) {
      return `Minimum tranche is ${fmtUnits(d.minTranche, { minFrac: 0 })} ADA (or take all ${fmtUnits(lot.available, { minFrac: 0 })})`;
    }
    return null;
  }, [text, amount, lot.available, d.minTranche]);

  const feeBps = params ? effectiveFeeBps(params.feeBps) : null;
  const estimate = amount !== null && !problem && feeBps !== null ? quote(d, amount, now, feeBps) : null;
  const balance = wallet?.snapshot ? (wallet.snapshot.tokens.get(buyUnit) ?? 0n) : null;
  const shown = exact ? exact.q : estimate;
  const total = shown ? shown.payment + shown.fee : null;
  const short = balance !== null && total !== null && total > balance;

  async function getQuote() {
    if (amount === null || problem) return;
    setQuoting(true);
    setError(null);
    try {
      const q = await contract.quoteFill(lot, amount);
      setExact({ amount, q });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setQuoting(false);
    }
  }

  async function buy() {
    if (!exact) return;
    const quoted = exact.q.payment + exact.q.fee;
    setBusy(true);
    const failure = await runTx(`Buy ${fmtUnits(exact.amount, { minFrac: 0 })} ADA`, async () => {
      const { built, quote: q } = await contract.fill(lot, exact.amount);
      // The price only falls, so a rebuild can only match or beat the quote.
      // Refuse anything else (e.g. the fee was raised in between) rather than sign it.
      if (q.payment + q.fee > quoted) {
        setExact({ amount: exact.amount, q });
        throw new Error("The quote changed (fee or terms). Review the new amounts and try again.");
      }
      return built;
    });
    setBusy(false);
    if (failure === null) onClose();
    else setError(failure);
  }

  const paused = params?.paused ?? false;
  const canQuote = !problem && !paused && !quoting;
  const canBuy = !!exact && !!wallet && !walletProblem && !paused && !short && !busy;

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Buy from lot" onClick={onClose}>
      <section className="panel" onClick={(e) => e.stopPropagation()}>
        <header className="panel-head">
          <h2>Buy ADA</h2>
          <button className="btn ghost" onClick={onClose} aria-label="Close">
            Close
          </button>
        </header>

        <div className="price-now mono">
          {fmtUnits(pricePerAda(quote(d, 1n, now, 0n).price, d.priceDenom), { minFrac: 6 })} <span className="unit">{quoteLabel}/ADA now</span>
        </div>

        <label className="field">
          <span>Amount (ADA)</span>
          <div className="input-row">
            <input
              className="mono"
              inputMode="decimal"
              placeholder={`${fmtUnits(d.minTranche, { minFrac: 0 })} – ${fmtUnits(lot.available, { minFrac: 0 })}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button className="btn" type="button" onClick={() => setText(fmtUnits(lot.available, { minFrac: 0 }).replace(/,/g, ""))}>
              All
            </button>
          </div>
          {text.trim() !== "" && problem && <small className="warn">{problem}</small>}
        </label>

        <table className="quote mono">
          <tbody>
            <tr>
              <th>{exact ? "Price (exact)" : "Price (live estimate)"}</th>
              <td>{shown ? `${fmtUnits(pricePerAda(shown.price, d.priceDenom), { minFrac: 6 })} ${quoteLabel}/ADA` : "–"}</td>
            </tr>
            <tr>
              <th>Payment to seller</th>
              <td>{shown ? `${fmtUnits(shown.payment)} ${quoteLabel}` : "–"}</td>
            </tr>
            <tr>
              <th>Protocol fee {feeBps !== null ? `(${feeBps.toString()} bps)` : ""}</th>
              <td>{shown ? `${fmtUnits(shown.fee)} ${quoteLabel}` : "–"}</td>
            </tr>
            <tr className="total">
              <th>Total</th>
              <td>{total !== null ? `${fmtUnits(total)} ${quoteLabel}` : "–"}</td>
            </tr>
            {balance !== null && (
              <tr>
                <th>Your {quoteLabel} balance</th>
                <td className={short ? "warn" : ""}>{fmtUnits(balance)}</td>
              </tr>
            )}
          </tbody>
        </table>

        {exact ? (
          <p className="note">
            Exact quote: the script prices a fill at its transaction&apos;s validity start, here {fmtTime(exact.q.pricedAt)} (the start of the
            chain&apos;s current slot). The ledger only accepts the transaction at or after that time, so these are the amounts you sign for. The
            price only falls; if it ticks down before you sign, the rebuilt transaction pays the lower amount. Your wallet also pays the network
            fee and the minimum ADA (about 1 to 1.5 ADA) that travels with the payment and fee outputs.
          </p>
        ) : (
          <p className="note">
            The estimate uses this computer&apos;s clock. Get the exact quote to price it at the chain&apos;s time, the time the script uses.
          </p>
        )}

        {paused && <p className="banner-inline danger">The protocol is paused: fills are stopped.</p>}
        {short && <p className="banner-inline warn">Not enough {quoteLabel}. The Faucet tab mints test tUSD.</p>}
        {walletProblem && <p className="banner-inline warn">{walletProblem}</p>}
        {!wallet && <p className="banner-inline">Connect a wallet to buy.</p>}
        {error && <p className="banner-inline danger">{error}</p>}

        <div className="panel-actions">
          <button className="btn" disabled={!canQuote} onClick={getQuote}>
            {quoting ? "Quoting…" : exact ? "Refresh quote" : "Get exact quote"}
          </button>
          <button className="btn primary" disabled={!canBuy} onClick={buy}>
            {busy ? "Waiting for wallet…" : "Sign and buy"}
          </button>
        </div>
      </section>
    </div>
  );
}

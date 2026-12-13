import { type Lot, priceAt, unitOf } from "cardano-devx-2026-off-chain";
import type { ReactNode } from "react";

import { explorer, type NetworkName } from "../config";
import { fmtDuration, fmtUnits, pricePerAda, shortHex } from "../format";
import { PriceChart } from "./PriceChart";

export function assetLabel(unit: string, tusdUnit: string | null): string {
  if (unit === "lovelace") return "ADA";
  if (tusdUnit && unit === tusdUnit) return "tUSD";
  return shortHex(unit, 6, 4);
}

export function lotPhase(lot: Lot, now: number): { label: string; value: string } {
  const { startTime, endTime } = lot.datum;
  if (now < startTime) return { label: "Starts in", value: fmtDuration(startTime - now) };
  if (now < endTime) return { label: "Floor in", value: fmtDuration(endTime - now) };
  return { label: "Status", value: "At floor" };
}

/** Price drop per minute while the lot is sliding, in quote units per ADA. */
function dropPerMinute(lot: Lot): bigint {
  const d = lot.datum;
  const perAdaRange = pricePerAda(d.priceStart - d.priceFloor, d.priceDenom);
  const minutes = BigInt(Math.max(Math.round((d.endTime - d.startTime) / 60_000), 1));
  return perAdaRange / minutes;
}

function CurPill({ label }: { label: string }) {
  const ada = label === "ADA";
  return (
    <span className="cur">
      <span className={`cur-dot ${ada ? "ada" : "usd"}`} aria-hidden="true">
        {ada ? "₳" : "$"}
      </span>
      {label}
    </span>
  );
}

export function LotCard({
  lot,
  now,
  network,
  tusdUnit,
  mine,
  featured,
  actions,
  cta,
}: {
  lot: Lot;
  now: number;
  network: NetworkName;
  tusdUnit: string | null;
  mine?: boolean;
  featured?: boolean;
  actions?: ReactNode;
  cta?: ReactNode;
}) {
  const d = lot.datum;
  const quote = assetLabel(unitOf(d.buy), tusdUnit);
  const price = pricePerAda(priceAt(d, now), d.priceDenom);
  const phase = lotPhase(lot, now);
  const sliding = now >= d.startTime && now < d.endTime;
  const ref = lot.utxo.input;
  const txUrl = explorer.tx(network, ref.txHash);
  const sellerUrl = explorer.address(network, d.payout);

  return (
    <article className={`card lot${mine ? " lot-mine" : ""}`} aria-label={`Lot ${shortHex(d.lotId, 6, 4)}`}>
      <header className="lot-hd">
        <span className="lbl">{featured ? "Best price now" : `Lot ${shortHex(d.lotId, 6, 4)}`}</span>
        {mine ? <span className="tag">Yours</span> : <span className="lbl">ADA / {quote}</span>}
      </header>

      <div className="lot-body">
        <div className="tfield">
          <div className="tfield-head">
            <span className="lbl">Price now</span>
            <span className={`lot-trend mono ${sliding ? "down" : ""}`}>
              {sliding ? `−${fmtUnits(dropPerMinute(lot), { minFrac: 4 })} / min` : now < d.startTime ? "not started" : "at floor"}
            </span>
          </div>
          <div className="tfield-row">
            <div className="lot-price">
              {fmtUnits(price, { minFrac: 6 })}
              <span className="unit"> {quote}/ADA</span>
            </div>
            <CurPill label={quote} />
          </div>
          <PriceChart curve={d} now={now} />
        </div>

        <div className="swap-switch-row" aria-hidden="true">
          <span className="swap-switch">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 5v14M6 13l6 6 6-6" />
            </svg>
          </span>
        </div>

        <div className="tfield">
          <div className="tfield-head">
            <span className="lbl">Available</span>
            <span className="lbl">
              Min {fmtUnits(d.minTranche, { minFrac: 0 })} ADA
            </span>
          </div>
          <div className="tfield-row">
            <div className="lot-price">{fmtUnits(lot.available, { minFrac: 0 })}</div>
            <CurPill label="ADA" />
          </div>
        </div>

        <dl className="stats">
          <div>
            <dt>{phase.label}</dt>
            <dd className="mono">{phase.value}</dd>
          </div>
          <div>
            <dt>Seller</dt>
            <dd className="mono">
              {sellerUrl ? (
                <a href={sellerUrl} target="_blank" rel="noreferrer">
                  {shortHex(d.payout, 12, 6)}
                </a>
              ) : (
                shortHex(d.payout, 12, 6)
              )}
            </dd>
          </div>
        </dl>

        {cta && <div className="lot-cta">{cta}</div>}

        <footer className="lot-foot">
          <span className="mono dim">
            UTxO{" "}
            {txUrl ? (
              <a href={txUrl} target="_blank" rel="noreferrer">
                {shortHex(ref.txHash, 8, 4)}#{ref.outputIndex}
              </a>
            ) : (
              `${shortHex(ref.txHash, 8, 4)}#${ref.outputIndex}`
            )}
          </span>
          {actions && <div className="lot-actions">{actions}</div>}
        </footer>
      </div>
    </article>
  );
}

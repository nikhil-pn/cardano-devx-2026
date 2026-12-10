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

export function LotCard({
  lot,
  now,
  network,
  tusdUnit,
  mine,
  actions,
}: {
  lot: Lot;
  now: number;
  network: NetworkName;
  tusdUnit: string | null;
  mine?: boolean;
  actions?: ReactNode;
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
    <article className={`card lot${mine ? " lot-mine" : ""}`}>
      <header className="lot-head">
        <div>
          <div className="eyebrow">Lot {shortHex(d.lotId, 6, 4)}</div>
          <div className="lot-price mono">
            {fmtUnits(price, { minFrac: 6 })}
            <span className="unit"> {quote}/ADA</span>
          </div>
          <div className={`lot-trend mono ${sliding ? "down" : ""}`}>
            {sliding ? `−${fmtUnits(dropPerMinute(lot), { minFrac: 4 })} ${quote}/ADA per min` : now < d.startTime ? "not started" : "holding at floor"}
          </div>
        </div>
        {mine && <span className="tag">Yours</span>}
      </header>

      <PriceChart curve={d} now={now} />

      <dl className="stats">
        <div>
          <dt>Available</dt>
          <dd className="mono">{fmtUnits(lot.available, { minFrac: 0 })} ADA</dd>
        </div>
        <div>
          <dt>Min tranche</dt>
          <dd className="mono">{fmtUnits(d.minTranche, { minFrac: 0 })} ADA</dd>
        </div>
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
        <div className="lot-actions">{actions}</div>
      </footer>
    </article>
  );
}

import { priceAt } from "cardano-devx-2026-off-chain";

import { fmtUnits, pricePerAda } from "../format";

type Curve = {
  priceStart: bigint;
  priceFloor: bigint;
  priceDenom: bigint;
  startTime: number;
  endTime: number;
};

/**
 * The lot's price schedule: a straight line from the start price to the floor
 * between startTime and endTime, flat after. The marker is the price now.
 */
export function PriceChart({ curve, now, height = 96, showLabels = true }: { curve: Curve; now: number; height?: number; showLabels?: boolean }) {
  const width = 320;
  const pad = { l: 4, r: 4, t: 10, b: 10 };
  const span = Math.max(curve.endTime - curve.startTime, 1);
  const tMin = curve.startTime;
  const tMax = curve.endTime + span * 0.15;
  const top = Number(curve.priceStart);
  const bottom = Number(curve.priceFloor);
  const range = top - bottom || Math.max(top, 1);
  const yMax = top + range * 0.08;
  const yMin = Math.max(bottom - range * 0.12, 0);

  const x = (t: number) => pad.l + ((t - tMin) / (tMax - tMin)) * (width - pad.l - pad.r);
  const y = (p: number) => pad.t + (1 - (p - yMin) / (yMax - yMin || 1)) * (height - pad.t - pad.b);

  const clampedNow = Math.min(Math.max(now, tMin), tMax);
  const pNow = Number(priceAt(curve, now));
  const line = `M ${x(tMin)} ${y(top)} L ${x(curve.endTime)} ${y(bottom)} L ${x(tMax)} ${y(bottom)}`;
  const area = `${line} L ${x(tMax)} ${height} L ${x(tMin)} ${height} Z`;
  const past = `M ${x(tMin)} ${y(top)} L ${x(Math.min(clampedNow, curve.endTime))} ${y(Math.max(pNow, bottom))}${
    clampedNow > curve.endTime ? ` L ${x(clampedNow)} ${y(bottom)}` : ""
  }`;

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Price schedule">
        <path d={area} className="chart-area" />
        <line x1={pad.l} x2={width - pad.r} y1={y(bottom)} y2={y(bottom)} className="chart-floor" />
        <path d={line} className="chart-line" />
        <path d={past} className="chart-past" />
        <line x1={x(clampedNow)} x2={x(clampedNow)} y1={pad.t / 2} y2={height - pad.b / 2} className="chart-now-line" />
        <circle cx={x(clampedNow)} cy={y(pNow)} r={3.5} className="chart-now" />
      </svg>
      {showLabels && (
        <div className="chart-labels mono">
          <span>{fmtUnits(pricePerAda(curve.priceStart, curve.priceDenom))}</span>
          <span>floor {fmtUnits(pricePerAda(curve.priceFloor, curve.priceDenom))}</span>
        </div>
      )}
    </div>
  );
}

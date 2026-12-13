import { serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { fromMicro, toMicro } from "./cli.js";
import {
  ADA,
  ADA_LOT_RESERVE,
  assertWellFormed,
  availableIn,
  beaconName,
  decodeLotDatum,
  effectiveFeeBps,
  feeFor,
  getBundledValidators,
  glideScript,
  type Lot,
  type LotDatum,
  lotAddress,
  lotDatumToData,
  paymentFor,
  planRoute,
  priceAt,
  quote,
  testUsd,
} from "./glide.js";

// Offline: the maths mirrors on-chain/lib/glide/lot.ak, and these cases use
// the same numbers as its Aiken tests.

const SELLER = "addr_test1qpvx0sacufuypa2k4sngk7q40zc5c4npl337uusdh64kv0uafhxhu32dys6pvn6wlw8dav6cmp4pmtv7cc3yel9uu0nq93swx9";

const DATUM: LotDatum = {
  seller: { kind: "key", hash: "aa".repeat(28) },
  payout: SELLER,
  sell: ADA,
  buy: { policyId: "bb".repeat(28), assetName: "74555344" },
  priceStart: 500_000n,
  priceFloor: 400_000n,
  priceDenom: 1_000_000n,
  startTime: 1_000,
  endTime: 11_000,
  minTranche: 10_000_000n,
  lotId: "11".repeat(28),
};

describe("price curve", () => {
  it("starts at the start price and ends at the floor", () => {
    expect(priceAt(DATUM, 0)).toBe(500_000n);
    expect(priceAt(DATUM, 1_000)).toBe(500_000n);
    expect(priceAt(DATUM, 6_000)).toBe(450_000n);
    expect(priceAt(DATUM, 11_000)).toBe(400_000n);
    expect(priceAt(DATUM, 99_999_999)).toBe(400_000n);
  });

  it("rounds the price up for the seller", () => {
    expect(priceAt({ ...DATUM, endTime: 4_000 }, 1_001)).toBe(499_967n);
  });

  it("never rises with time and never leaves [floor, start]", () => {
    let last = priceAt(DATUM, -5_000);
    for (let t = -5_000; t < 20_000; t += 37) {
      const p = priceAt(DATUM, t);
      expect(p <= last).toBe(true);
      expect(p >= 400_000n && p <= 500_000n).toBe(true);
      last = p;
    }
  });
});

describe("payments and fees", () => {
  it("rounds payments and fees up", () => {
    expect(paymentFor(10n, 1n, 3n)).toBe(4n);
    expect(paymentFor(9n, 1n, 3n)).toBe(3n);
    expect(feeFor(450_000n, 25n)).toBe(1_125n);
    expect(feeFor(1n, 1n)).toBe(1n);
    expect(feeFor(0n, 100n)).toBe(0n);
  });

  it("clamps the governed fee to 1%", () => {
    expect(effectiveFeeBps(250n)).toBe(100n);
    expect(effectiveFeeBps(-5n)).toBe(0n);
    expect(effectiveFeeBps(25n)).toBe(25n);
  });

  it("quotes 100 ADA at midway: 45 tUSD + 0.1125 fee", () => {
    const d = { ...DATUM, startTime: 1_000_000, endTime: 2_000_000 };
    expect(quote(d, 100_000_000n, 1_500_000, 25n)).toEqual({
      price: 450_000n,
      payment: 45_000_000n,
      fee: 112_500n,
    });
  });

  it("keeps the ADA reserve out of what is for sale", () => {
    expect(availableIn([{ unit: "lovelace", quantity: "103000000" }], ADA)).toBe(100_000_000n);
    expect(ADA_LOT_RESERVE).toBe(3_000_000n);
    const token = { policyId: "cc".repeat(28), assetName: "54" };
    expect(availableIn([{ unit: "lovelace", quantity: "2000000" }, { unit: "cc".repeat(28) + "54", quantity: "42" }], token)).toBe(42n);
  });
});

describe("lot terms", () => {
  it("accepts good terms and rejects each bad one", () => {
    expect(() => assertWellFormed(DATUM)).not.toThrow();
    expect(() => assertWellFormed({ ...DATUM, priceFloor: 0n })).toThrow(/priceFloor/);
    expect(() => assertWellFormed({ ...DATUM, priceStart: 1n })).toThrow(/priceStart/);
    expect(() => assertWellFormed({ ...DATUM, endTime: DATUM.startTime })).toThrow(/endTime/);
    expect(() => assertWellFormed({ ...DATUM, minTranche: 0n })).toThrow(/minTranche/);
    expect(() => assertWellFormed({ ...DATUM, buy: ADA })).toThrow(/differ/);
  });

  it("round-trips the lot datum", () => {
    const cbor = serializeData(lotDatumToData(DATUM), "Mesh");
    expect(decodeLotDatum(cbor, 0)).toEqual(DATUM);
  });
});

describe("scripts", () => {
  it("matches the Aiken beacon names", () => {
    // Same values as `beacon_name_matches_off_chain` in on-chain/validators/glide.ak.
    expect(beaconName({ txHash: "00".repeat(32), outputIndex: 7 })).toBe(
      "9078c05136a35575f3e6a1fe01ea555764f2e03b228fffddae73dfdc",
    );
    expect(beaconName({ txHash: "ab".repeat(32), outputIndex: 300 })).toBe(
      "a0c7a793fbab5aabe3d51480dc113745583bedebd0a9bbb976ba0a49",
    );
  });

  it("parameterises glide by its Settings instance", () => {
    expect(getBundledValidators().glide.length).toBeGreaterThan(0);
    const a = glideScript({ policyId: "11".repeat(28), tokenName: "73657474696e6773" });
    const b = glideScript({ policyId: "22".repeat(28), tokenName: "73657474696e6773" });
    expect(a.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(a.hash).not.toBe(b.hash);
  });

  it("puts the seller's stake key on the lot address", () => {
    const hash = "9a".repeat(28);
    expect(lotAddress(hash, 0).startsWith("addr_test1w")).toBe(true);
    expect(lotAddress(hash, 0, "77".repeat(28)).startsWith("addr_test1z")).toBe(true);
  });

  it("derives the test stablecoin", () => {
    expect(testUsd().unit).toBe(`${testUsd().policyId}74555344`);
  });
});

describe("CLI amounts", () => {
  it("converts 6-decimal amounts", () => {
    expect(toMicro("0.45")).toBe(450_000n);
    expect(toMicro("1000")).toBe(1_000_000_000n);
    expect(fromMicro(450_000n)).toBe("0.45");
    expect(fromMicro(1_000_000_000n)).toBe("1000");
    expect(() => toMicro("1.2345678")).toThrow();
  });
});

// A lot fixture: `ada` for sale (micro), price sliding start→floor over 1..11 s.
function lot(id: string, ada: bigint, start: bigint, floor: bigint, minTranche = 10_000_000n): Lot {
  const datum: LotDatum = { ...DATUM, lotId: id.repeat(28), priceStart: start, priceFloor: floor, minTranche };
  return {
    datum,
    available: ada,
    utxo: {
      input: { txHash: id.repeat(32), outputIndex: 0 },
      output: { address: "addr_test", amount: [{ unit: "lovelace", quantity: (ada + ADA_LOT_RESERVE).toString() }] },
    },
  };
}

describe("routed buy planner", () => {
  const A = lot("a1", 50_000_000n, 600_000n, 600_000n); // 50 ADA @ 0.60
  const B = lot("b2", 60_000_000n, 700_000n, 700_000n); // 60 ADA @ 0.70
  const C = lot("c3", 80_000_000n, 800_000n, 800_000n); // 80 ADA @ 0.80

  it("fills cheapest first and spans lots", () => {
    const plan = planRoute([C, A, B], 100_000_000n, 6_000, 25n);
    expect(plan.slices.map((s) => [s.lot.datum.lotId.slice(0, 2), s.amount, s.final])).toEqual([
      ["a1", 50_000_000n, true],
      ["b2", 50_000_000n, false],
    ]);
    expect(plan.amount).toBe(100_000_000n);
    expect(plan.unfilled).toBe(0n);
    expect(plan.payment).toBe(30_000_000n + 35_000_000n);
    expect(plan.fee).toBe(75_000n + 87_500n);
    expect(plan.total).toBe(plan.payment + plan.fee);
    expect(plan.averagePrice).toBe(650_000n);
  });

  it("matches a single-lot quote per slice", () => {
    const plan = planRoute([A, B], 70_000_000n, 6_000, 25n);
    for (const s of plan.slices) {
      expect({ price: s.price, payment: s.payment, fee: s.fee }).toEqual(quote(s.lot.datum, s.amount, 6_000, 25n));
    }
  });

  it("uses the price now, not the start price", () => {
    // D starts dearer but has slid below A by t = 11 s.
    const D = lot("d4", 40_000_000n, 900_000n, 500_000n);
    expect(planRoute([A, D], 10_000_000n, 1_000, 0n).slices[0]!.lot).toBe(A);
    expect(planRoute([A, D], 10_000_000n, 11_000, 0n).slices[0]!.lot).toBe(D);
  });

  it("stops at the price cap and reports what is left", () => {
    const plan = planRoute([A, B, C], 150_000_000n, 6_000, 0n, { maxPrice: { num: 700_000n, denom: 1_000_000n } });
    expect(plan.slices.map((s) => s.lot)).toEqual([A, B]);
    expect(plan.amount).toBe(110_000_000n);
    expect(plan.unfilled).toBe(40_000_000n);
  });

  it("skips a lot when the leftover slice is below its tranche", () => {
    // 55 ADA: A gives 50, the 5 left is below B's 10 tranche → C (tranche 1) takes it.
    const cSmall = lot("c3", 80_000_000n, 800_000n, 800_000n, 1_000_000n);
    const plan = planRoute([A, B, cSmall], 55_000_000n, 6_000, 0n);
    expect(plan.slices.map((s) => [s.lot.datum.lotId.slice(0, 2), s.amount])).toEqual([
      ["a1", 50_000_000n],
      ["c3", 5_000_000n],
    ]);
  });

  it("allows a sub-tranche slice that buys a lot out", () => {
    const tiny = lot("e5", 4_000_000n, 500_000n, 500_000n); // 4 ADA left, tranche 10
    const plan = planRoute([tiny, B], 20_000_000n, 6_000, 0n);
    expect(plan.slices[0]).toMatchObject({ amount: 4_000_000n, final: true });
    expect(plan.slices[1]).toMatchObject({ amount: 16_000_000n, final: false });
  });

  it("caps the number of lots per transaction", () => {
    const plan = planRoute([A, B, C], 190_000_000n, 6_000, 0n, { maxLots: 2 });
    expect(plan.slices).toHaveLength(2);
    expect(plan.unfilled).toBe(80_000_000n);
  });

  it("ignores lots selling or buying other assets", () => {
    const other = { ...A, datum: { ...A.datum, buy: { policyId: "cc".repeat(28), assetName: "" } } };
    const plan = planRoute([other, B], 10_000_000n, 6_000, 0n, { buy: B.datum.buy });
    expect(plan.slices[0]!.lot).toBe(B);
  });

  it("rejects a zero amount and returns an empty plan when nothing fits", () => {
    expect(() => planRoute([A], 0n, 6_000, 0n)).toThrow();
    const plan = planRoute([A], 10_000_000n, 6_000, 0n, { maxPrice: { num: 1n, denom: 1_000_000n } });
    expect(plan.slices).toHaveLength(0);
    expect(plan.unfilled).toBe(10_000_000n);
    expect(plan.averagePrice).toBe(0n);
  });
});

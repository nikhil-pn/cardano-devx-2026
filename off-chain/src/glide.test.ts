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
  type LotDatum,
  lotAddress,
  lotDatumToData,
  paymentFor,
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

import { describe, expect, it } from "vitest";

import { honestShape, MUTATIONS, parseEvaluation, pickTarget } from "./attacks.js";
import { ADA, ADA_LOT_RESERVE, feeFor, type GlideParams, type Lot, type LotDatum, paymentFor, priceAt } from "./glide.js";

// Offline parts of "Try to break it": the honest fill shape, what each attack
// changes, which lot is picked, and how the evaluator's answer is read. The
// verdicts themselves come from a live node (just break-it).

const TUSD = { policyId: "bb".repeat(28), assetName: "74555344" };
const TUSD_UNIT = TUSD.policyId + TUSD.assetName;
const SELLER = "addr_test1seller";
const FEE_ADDR = "addr_test1fee";
const PAYER = "addr_test1payer";
const POLICY = "cc".repeat(28);

const DATUM: LotDatum = {
  seller: { kind: "key", hash: "aa".repeat(28) },
  payout: SELLER,
  sell: ADA,
  buy: TUSD,
  priceStart: 800_000n,
  priceFloor: 600_000n,
  priceDenom: 1_000_000n,
  startTime: 1_000,
  endTime: 11_000,
  minTranche: 10_000_000n,
  lotId: "11".repeat(28),
};

const PARAMS: GlideParams = { paused: false, feeBps: 25n, feeAddress: FEE_ADDR } as GlideParams;

function lot(id: string, ada: bigint, datum: Partial<LotDatum> = {}): Lot {
  return {
    datum: { ...DATUM, lotId: id.repeat(28), ...datum },
    available: ada,
    utxo: {
      input: { txHash: id.repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1lot",
        amount: [
          { unit: "lovelace", quantity: (ada + ADA_LOT_RESERVE).toString() },
          { unit: POLICY + id.repeat(28), quantity: "1" },
        ],
      },
    },
  };
}

const T = 6_000;
const L = lot("a1", 100_000_000n);
const honest = honestShape(L, 10_000_000n, T, PARAMS, POLICY);
const env = { payer: PAYER, beaconUnit: POLICY + L.datum.lotId, otherLot: lot("b2", 50_000_000n), pricedAt: T, params: PARAMS, beaconPolicy: POLICY };

describe("honest fill shape", () => {
  it("pays the seller the curve price and the fee address the Settings fee, both tagged", () => {
    const payment = paymentFor(10_000_000n, priceAt(DATUM, T), DATUM.priceDenom);
    expect(honest.payout?.value.get(TUSD_UNIT)).toBe(payment);
    expect(honest.payout?.tagged).toBe(true);
    expect(honest.fee?.value.get(TUSD_UNIT)).toBe(feeFor(payment, 25n));
    expect(honest.fee?.address).toBe(FEE_ADDR);
  });

  it("re-creates the lot with the slice taken out and the same datum and beacon", () => {
    expect(honest.rest?.value.get("lovelace")).toBe(90_000_000n + ADA_LOT_RESERVE);
    expect(honest.rest?.value.get(POLICY + L.datum.lotId)).toBe(1n);
    expect(honest.rest?.datum).toEqual(L.datum);
  });

  it("is only built for a partial fill", () => {
    expect(() => honestShape(L, 100_000_000n, T, PARAMS, POLICY)).toThrow(/partial/);
  });
});

describe("attacks", () => {
  const apply = (id: string) => {
    const m = MUTATIONS.find((x) => x.id === id)!;
    const out = m.apply(structuredCloneShape(), env);
    return Array.isArray(out) ? out : [out];
  };

  it("has a unique id, a name and a plain explanation for each", () => {
    const ids = MUTATIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(MUTATIONS.length).toBeGreaterThanOrEqual(12);
    for (const m of MUTATIONS) expect(m.explanation.length).toBeGreaterThan(20);
  });

  it("each one changes the honest transaction", () => {
    const fingerprint = (shapes: ReturnType<typeof apply>) =>
      JSON.stringify(shapes, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Map ? [...v] : v));
    const base = fingerprint([honest]);
    for (const m of MUTATIONS) expect(fingerprint(apply(m.id)), m.id).not.toBe(base);
  });

  it("underpays by exactly one unit and shorts the fee by one", () => {
    expect(apply("underpay")[0]!.payout!.value.get(TUSD_UNIT)).toBe(honest.payout!.value.get(TUSD_UNIT)! - 1n);
    expect(apply("short-fee")[0]!.fee!.value.get(TUSD_UNIT)).toBe(honest.fee!.value.get(TUSD_UNIT)! - 1n);
  });

  it("double satisfaction spends a second lot with no payment of its own", () => {
    const [a, b] = apply("double");
    expect(a!.payout).not.toBeNull();
    expect(b!.lot.datum.lotId).toBe("b2".repeat(28));
    expect(b!.payout).toBeNull();
    expect(b!.fee).toBeNull();
  });

  it("redirect and seller-change point money at the attacker", () => {
    expect(apply("redirect")[0]!.payout!.address).toBe(PAYER);
    expect(apply("seller-change")[0]!.rest!.datum.payout).toBe(PAYER);
  });

  it("dust buys one unit under the minimum tranche", () => {
    expect(apply("dust")[0]!.amount).toBe(DATUM.minTranche - 1n);
  });

  it("beacon attacks take the beacon out of the lot", () => {
    const carried = apply("beacon")[0]!;
    expect(carried.rest!.value.get(env.beaconUnit)).toBe(0n);
    expect(carried.extra[0]!.value.get(env.beaconUnit)).toBe(1n);
    expect(apply("burn-partial")[0]!.burn).toEqual([L.datum.lotId]);
  });
});

describe("target lot", () => {
  it("picks the lot with the most room for a partial fill, and a second lot of the same pair", () => {
    const small = lot("s1", 15_000_000n);
    const big = lot("b1", 300_000_000n);
    const other = lot("o1", 40_000_000n);
    const { target, other: second } = pickTarget([small, big, other]);
    expect(target).toBe(big);
    expect(second).toBe(small);
  });

  it("finds nothing when no lot can take two tranches", () => {
    expect(pickTarget([lot("s1", 15_000_000n)]).target).toBeUndefined();
  });
});

describe("reading the evaluator", () => {
  it("reads a success (Blockfrost returns the v6 result list)", () => {
    const v = parseEvaluation([{ validator: { purpose: "spend", index: 0 }, budget: { memory: 561433, cpu: 207957350 } }]);
    expect(v.ok).toBe(true);
    expect(v.message).toContain("561433");
  });

  it("reads a script refusal with its trace", () => {
    const v = parseEvaluation({
      jsonrpc: "2.0",
      error: {
        code: 3010,
        message: "Some scripts of the transactions terminated with error(s).",
        data: [
          {
            validator: { index: 0, purpose: "spend" },
            error: { code: 3012, message: "…", data: { validationError: "An error has occurred:\nCaused by: [ (force (builtin headList)) ]", traces: ["Expected a non-empty list but got an empty one"] } },
          },
        ],
      },
    });
    expect(v).toMatchObject({ ok: false, scriptRefused: true, failed: ["spend:0"] });
    expect(v.message).toContain("lot validator #0: Expected a non-empty list");
  });

  it("names an explicit fail plainly", () => {
    const v = parseEvaluation({
      error: { code: 3010, data: [{ validator: { index: 1, purpose: "mint" }, error: { code: 3012, data: { validationError: "x\nCaused by: (error)", traces: [] } } }] },
    });
    expect(v.message).toBe("beacon policy #1: a check failed (explicit fail)");
  });

  it("does not count a malformed transaction as a script refusal", () => {
    const v = parseEvaluation({ error: { code: 3117, message: "Unknown transaction input" } });
    expect(v).toMatchObject({ ok: false, scriptRefused: false });
  });
});

function structuredCloneShape() {
  return {
    ...honest,
    payout: honest.payout ? { ...honest.payout, value: new Map(honest.payout.value) } : null,
    fee: honest.fee ? { ...honest.fee, value: new Map(honest.fee.value) } : null,
    rest: honest.rest ? { ...honest.rest, value: new Map(honest.rest.value), datum: { ...honest.rest.datum } } : null,
    extra: [],
    burn: [],
  };
}

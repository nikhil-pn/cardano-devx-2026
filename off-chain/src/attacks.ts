import {
  type Asset as MeshAsset,
  type Budget,
  type NetworkInput,
  output,
  referenceInput,
  spend,
  mint,
  TxBuilder,
  type TxPart,
  type UTxO,
  validity,
} from "@meshsdk/core";

import {
  burnRedeemer,
  fillRedeemer,
  type GlideContract,
  type GlideParams,
  type Lot,
  lotDatumToData,
  type LotDatum,
  outRefToData,
  quote,
  unitOf,
} from "./glide.js";

// "Try to break it": build an honest fill of a live lot and a set of attacks
// on it, each an UNSIGNED transaction, and ask the chain's own evaluator
// whether the Glide validator would accept it. Nothing is signed or sent.
//
// Every transaction is built with fixed execution units and no local
// evaluation, so a transaction the validator refuses can still be built. The
// verdict comes from the provider's evaluate endpoint (Blockfrost
// `/utils/txs/evaluate`, served by Ogmios on a real node), which runs the
// scripts against the live ledger state.

/** What the evaluator is expected to say about a case. */
export type Expectation = "ok" | "refused";

export type AttackCase = {
  id: string;
  name: string;
  /** What the transaction tries, in plain words. */
  explanation: string;
  expect: Expectation;
  /** The unsigned transaction, when it could be built. */
  txHex?: string;
  /** Why it could not be built (counts as refused before the chain is asked). */
  buildError?: string;
};

export type Verdict = {
  /** True when every script in the transaction passed. */
  ok: boolean;
  /** True when the node ran the scripts and a Glide validator said no (not a malformed transaction). */
  scriptRefused: boolean;
  /** Which redeemers failed, e.g. "spend:0". */
  failed?: string[];
  /** The evaluator's message: the budget used, or the validator's error and trace. */
  message: string;
};

export type AttackResult = AttackCase & {
  verdict: Verdict;
  /** True when the verdict matches the expectation. */
  pass: boolean;
};

/** Evaluates an unsigned transaction against the live chain. */
export type Evaluate = (txHex: string) => Promise<Verdict>;

export type AttackContext = {
  contract: GlideContract;
  network: NetworkInput;
  /** Who pays for the transactions and gets the change: a funded address. Never signs. */
  payer: string;
  /** Defaults to the contract provider's Blockfrost-compatible evaluate endpoint. */
  evaluate?: Evaluate;
};

/** Generous fixed budgets, so a refused script can still be built into a transaction. */
const SPEND_BUDGET: Budget = { mem: 3_000_000, steps: 1_200_000_000 };
const MINT_BUDGET: Budget = { mem: 1_500_000, steps: 600_000_000 };

// ------------------------------------------------------------------ fill shape

/** Everything an honest partial fill of `lot` is made of, as plain values an attack can change. */
export type FillShape = {
  lot: Lot;
  amount: bigint;
  /** Validity lower bound; null leaves it out. */
  from: number | null;
  /** The redeemer's amount (normally `amount`). */
  redeemerAmount: bigint;
  payout: { address: string; value: Map<string, bigint>; tagged: boolean } | null;
  fee: { address: string; value: Map<string, bigint>; tagged: boolean } | null;
  rest: { address: string; value: Map<string, bigint>; datum: LotDatum; withScriptRef?: boolean } | null;
  /** Extra outputs (e.g. a beacon carried off to the attacker). */
  extra: { address: string; value: Map<string, bigint> }[];
  /** Beacons burned in this transaction. */
  burn: string[];
  withSettings: boolean;
};

/** The honest shape of buying `amount` (less than everything) of `lot` at `pricedAt`. */
export function honestShape(lot: Lot, amount: bigint, pricedAt: number, params: GlideParams, beaconPolicy: string): FillShape {
  if (amount >= lot.available) throw new Error("The demonstration uses a partial fill: amount must be below what is available");
  const q = quote(lot.datum, amount, pricedAt, params.feeBps);
  const buyUnit = unitOf(lot.datum.buy);
  const sellUnit = unitOf(lot.datum.sell);
  const rest = valueOf(lot.utxo.output.amount);
  rest.set(sellUnit, (rest.get(sellUnit) ?? 0n) - amount);
  const sameAddress = lot.datum.payout === params.feeAddress;
  const toSeller = new Map<string, bigint>([[buyUnit, q.payment + (sameAddress ? q.fee : 0n)]]);
  void beaconPolicy;
  return {
    lot,
    amount,
    from: pricedAt,
    redeemerAmount: amount,
    payout: { address: lot.datum.payout, value: toSeller, tagged: true },
    fee: !sameAddress && q.fee > 0n ? { address: params.feeAddress, value: new Map([[buyUnit, q.fee]]), tagged: true } : null,
    rest: { address: lot.utxo.output.address, value: rest, datum: lot.datum },
    extra: [],
    burn: [],
    withSettings: true,
  };
}

/** The transaction parts of a fill shape (one lot, or several shapes sharing one tx). */
export function shapeParts(shape: FillShape, contract: GlideContract): TxPart[] {
  const script = { code: contract.script.code, version: contract.script.version };
  const tag = { type: "inline" as const, data: outRefToData(shape.lot.utxo.input) };
  const parts: TxPart[] = [
    spend.plutus({
      utxo: shape.lot.utxo,
      script,
      redeemer: { data: fillRedeemer(shape.redeemerAmount), exUnits: SPEND_BUDGET },
      label: `lot ${shape.lot.datum.lotId.slice(0, 8)}`,
    }),
  ];
  if (shape.payout) {
    parts.push(output({ address: shape.payout.address, value: toAssets(shape.payout.value), ...(shape.payout.tagged ? { datum: tag } : {}) }));
  }
  if (shape.fee) {
    parts.push(output({ address: shape.fee.address, value: toAssets(shape.fee.value), ...(shape.fee.tagged ? { datum: tag } : {}) }));
  }
  if (shape.rest) {
    parts.push(
      output({
        address: shape.rest.address,
        value: toAssets(shape.rest.value),
        datum: { type: "inline", data: lotDatumToData(shape.rest.datum) },
        ...(shape.rest.withScriptRef ? { scriptRef: script } : {}),
      }),
    );
  }
  for (const e of shape.extra) parts.push(output({ address: e.address, value: toAssets(e.value) }));
  return parts;
}

// ------------------------------------------------------------------ the suite

export type Mutation = {
  id: string;
  name: string;
  explanation: string;
  /** Change the shape (or return a replacement list of shapes for multi-lot attacks). */
  apply: (s: FillShape, env: MutationEnv) => FillShape[] | FillShape;
};

export type MutationEnv = { payer: string; beaconUnit: string; otherLot?: Lot; pricedAt: number; params: GlideParams; beaconPolicy: string };

const ADA = "lovelace";

/** The attacks, in the order they are shown. Each must be refused by the validator. */
export const MUTATIONS: Mutation[] = [
  {
    id: "underpay",
    name: "Underpay the seller",
    explanation: "Pays the seller 1 unit less than the price of the slice.",
    apply: (s) => bump(s, "payout", -1n),
  },
  {
    id: "no-fee",
    name: "Skip the protocol fee",
    explanation: "Leaves out the fee output to the Settings fee address.",
    apply: (s) => ({ ...s, fee: null }),
  },
  {
    id: "short-fee",
    name: "Pay a smaller fee",
    explanation: "Pays the fee address 1 unit less than the fee the Settings rate asks for.",
    apply: (s) => bump(s, "fee", -1n),
  },
  {
    id: "untagged",
    name: "Untagged payment",
    explanation: "Pays the seller the right amount but without the lot's out-ref tag, so the payment could be counted for another lot too.",
    apply: (s) => (s.payout ? { ...s, payout: { ...s.payout, tagged: false } } : s),
  },
  {
    id: "double",
    name: "One payment for two lots",
    explanation: "Buys from two lots in one transaction but pays only the first one (the double-satisfaction attack).",
    apply: (s, env) => {
      if (!env.otherLot) throw new Error("Needs a second open lot with the same pair");
      const second = honestShape(env.otherLot, env.otherLot.datum.minTranche, env.pricedAt, env.params, env.beaconPolicy);
      return [s, { ...second, payout: null, fee: null }];
    },
  },
  {
    id: "steal-rest",
    name: "Take ADA from the lot",
    explanation: "Re-creates the lot with 1 ADA less than it should hold and keeps that ADA.",
    apply: (s) => (s.rest ? { ...s, rest: { ...s.rest, value: add(s.rest.value, ADA, -1_000_000n) } } : s),
  },
  {
    id: "floor",
    name: "Lower the floor",
    explanation: "Re-creates the lot with its floor price cut in half, so later buyers pay less.",
    apply: (s) => (s.rest ? { ...s, rest: { ...s.rest, datum: { ...s.rest.datum, priceFloor: s.rest.datum.priceFloor / 2n } } } : s),
  },
  {
    id: "start-price",
    name: "Rewrite the start price",
    explanation: "Re-creates the lot with a lower start price, so the curve restarts lower.",
    apply: (s) => (s.rest ? { ...s, rest: { ...s.rest, datum: { ...s.rest.datum, priceStart: s.rest.datum.priceFloor } } } : s),
  },
  {
    id: "redirect",
    name: "Redirect the payout",
    explanation: "Sends the seller's payment to the buyer's own address instead of the lot's payout address.",
    apply: (s, env) => (s.payout ? { ...s, payout: { ...s.payout, address: env.payer } } : s),
  },
  {
    id: "seller-change",
    name: "Change the seller",
    explanation: "Re-creates the lot naming the buyer as its payout address, hijacking every later payment.",
    apply: (s, env) => (s.rest ? { ...s, rest: { ...s.rest, datum: { ...s.rest.datum, payout: env.payer } } } : s),
  },
  {
    id: "dust",
    name: "Buy less than the minimum slice",
    explanation: "Buys one unit below the lot's minimum tranche.",
    apply: (s, env) => {
      const amount = s.lot.datum.minTranche - 1n;
      return { ...honestShape(s.lot, amount, env.pricedAt, env.params, env.beaconPolicy), amount };
    },
  },
  {
    id: "beacon",
    name: "Carry off the beacon",
    explanation: "Re-creates the lot without its beacon token and sends the beacon to the buyer.",
    apply: (s, env) =>
      s.rest
        ? { ...s, rest: { ...s.rest, value: add(s.rest.value, env.beaconUnit, -1n) }, extra: [{ address: env.payer, value: add(new Map([[ADA, 1_500_000n]]), env.beaconUnit, 1n) }] }
        : s,
  },
  {
    id: "burn-partial",
    name: "Burn the beacon on a partial fill",
    explanation: "Buys a slice, burns the beacon and leaves the rest of the lot behind as an untracked UTxO.",
    apply: (s, env) => (s.rest ? { ...s, rest: { ...s.rest, value: add(s.rest.value, env.beaconUnit, -1n) }, burn: [s.lot.datum.lotId] } : s),
  },
  {
    id: "ref-script",
    name: "Weigh the lot down",
    explanation:
      "Re-creates the lot exactly, but hangs a large reference script on it, so every later buyer and the seller's cancel pay the reference-script fee (griefing). Refused since v3.",
    apply: (s) => (s.rest ? { ...s, rest: { ...s.rest, withScriptRef: true } } : s),
  },
  {
    id: "no-clock",
    name: "Leave out the time",
    explanation: "Builds the fill with no validity start, so the script cannot know the current price.",
    apply: (s) => ({ ...s, from: null }),
  },
  {
    id: "no-settings",
    name: "Hide the Settings",
    explanation: "Leaves out the Settings reference input that carries the fee and the pause switch.",
    apply: (s) => ({ ...s, withSettings: false }),
  },
];

/** Pick the lot to attack: the open lot with the most room for a partial fill. */
export function pickTarget(lots: Lot[]): { target?: Lot; other?: Lot } {
  const fillable = lots.filter((l) => l.available >= l.datum.minTranche * 2n);
  fillable.sort((a, b) => (b.available > a.available ? 1 : b.available < a.available ? -1 : 0));
  const target = fillable[0];
  const other = target
    ? lots.find((l) => l !== target && unitOf(l.datum.buy) === unitOf(target.datum.buy) && l.available >= l.datum.minTranche)
    : undefined;
  return { target, other };
}

/** Build the honest case and every attack against the live lot. Nothing is signed. */
export async function buildAttackSuite(ctx: AttackContext): Promise<{ lot: Lot; cases: AttackCase[] }> {
  const { contract } = ctx;
  const [lots, { utxo: settingsUtxo, params }, pricedAt] = await Promise.all([contract.listLots(), contract.readParams(), contract.pricingTime()]);
  const { target, other } = pickTarget(lots);
  if (!target) throw new Error("No open lot with room for a partial fill: open one first");
  const builder = new TxBuilder({ network: ctx.network, provider: contract.provider, evaluator: null });
  const beaconPolicy = contract.policyId;
  const env: MutationEnv = {
    payer: ctx.payer,
    beaconUnit: beaconPolicy + target.datum.lotId,
    otherLot: other,
    pricedAt,
    params,
    beaconPolicy,
  };
  const honest = honestShape(target, target.datum.minTranche, pricedAt, params, beaconPolicy);

  const build = async (shapes: FillShape[]): Promise<string> => {
    const parts: TxPart[] = [];
    if (shapes.every((s) => s.withSettings)) parts.push(referenceInput({ utxo: settingsUtxo }));
    const from = shapes[0]!.from;
    if (from !== null) parts.push(validity({ from }));
    for (const s of shapes) parts.push(...shapeParts(s, contract));
    const burns = shapes.flatMap((s) => s.burn);
    if (burns.length > 0) {
      const assets: Record<string, bigint> = {};
      for (const id of burns) assets[id] = -1n;
      parts.push(
        mint.plutus({
          script: { code: contract.script.code, version: contract.script.version },
          redeemer: { data: burnRedeemer(), exUnits: MINT_BUDGET },
          assets,
        }),
      );
    }
    const built = await builder.build(parts, { payer: ctx.payer });
    return built.tx;
  };

  const cases: AttackCase[] = [];
  const honestCase: AttackCase = {
    id: "honest",
    name: "Honest buy",
    explanation: `Buys the minimum slice of lot ${target.datum.lotId.slice(0, 8)} at the current price, with the fee. This one should pass.`,
    expect: "ok",
  };
  try {
    honestCase.txHex = await build([honest]);
  } catch (e) {
    honestCase.buildError = errorText(e);
  }
  cases.push(honestCase);

  for (const m of MUTATIONS) {
    const c: AttackCase = { id: m.id, name: m.name, explanation: m.explanation, expect: "refused" };
    try {
      const out = m.apply(cloneShape(honest), env);
      c.txHex = await build(Array.isArray(out) ? out : [out]);
    } catch (e) {
      c.buildError = errorText(e);
    }
    cases.push(c);
  }
  return { lot: target, cases };
}

/** Build every case and ask the evaluator about each. */
export async function runAttackSuite(ctx: AttackContext): Promise<{ lot: Lot; results: AttackResult[] }> {
  const evaluate = ctx.evaluate ?? blockfrostEvaluator(ctx.contract.provider);
  const { lot, cases } = await buildAttackSuite(ctx);
  const results: AttackResult[] = [];
  for (const c of cases) {
    const verdict: Verdict = c.txHex
      ? await evaluate(c.txHex).catch((e): Verdict => ({ ok: false, scriptRefused: false, message: `evaluator error: ${errorText(e)}` }))
      : { ok: false, scriptRefused: false, message: `not built: ${c.buildError ?? "unknown"}` };
    // An attack only counts as refused when a Glide script itself said no.
    const pass = c.expect === "ok" ? verdict.ok : verdict.scriptRefused;
    results.push({ ...c, verdict, pass });
    await sleep(250); // stay under the provider's rate limit
  }
  return { lot, results };
}

// ------------------------------------------------------------------ evaluator

type AxiosLike = { post: (url: string, body: unknown, config?: unknown) => Promise<{ status: number; data: unknown }> };

/**
 * Evaluate through a Mesh BlockfrostProvider's own HTTP client (so a Blockfrost
 * project id or a Demeter key-in-URL both work): POST /utils/txs/evaluate.
 */
export function blockfrostEvaluator(provider: unknown): Evaluate {
  const http = (provider as { _axiosInstance?: AxiosLike })._axiosInstance;
  if (!http) throw new Error("This provider has no Blockfrost-compatible evaluate endpoint");
  const once = async (txHex: string): Promise<{ verdict: Verdict; retry: boolean }> => {
    try {
      const res = await http.post("utils/txs/evaluate?version=6", txHex, { headers: { "Content-Type": "application/cbor" } });
      if (res.data === "" || res.data === undefined || res.data === null) return { verdict: emptyVerdict(), retry: true };
      return { verdict: parseEvaluation(res.data), retry: false };
    } catch (e) {
      const r = (e as { response?: { status?: number; data?: unknown } }).response;
      if (r && r.data !== undefined && r.data !== "" && r.status !== 429 && (r.status ?? 0) < 500) return { verdict: parseEvaluation(r.data), retry: false };
      return { verdict: { ok: false, scriptRefused: false, message: `evaluator unavailable (${r?.status ?? errorText(e)})` }, retry: true };
    }
  };
  return async (txHex) => {
    let last = emptyVerdict();
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await sleep(800 * attempt);
      const { verdict, retry } = await once(txHex);
      last = verdict;
      if (!retry) return verdict;
    }
    return last;
  };
}

function emptyVerdict(): Verdict {
  return { ok: false, scriptRefused: false, message: "the evaluator returned an empty answer" };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read Blockfrost's evaluate answer (Ogmios v6 JSON-RPC, asked for with
 * `?version=6`) into a verdict. A refusal by a script is error 3010 whose
 * items carry error 3012 with the machine's error and the script's traces.
 */
export function parseEvaluation(data: unknown): Verdict {
  const raw = typeof data === "string" ? safeJson(data) : data;
  // Blockfrost answers a successful v6 evaluation with the result list itself.
  const body = (Array.isArray(raw) ? { result: raw } : raw) as Record<string, unknown> | undefined;
  if (body && Array.isArray(body.result)) {
    const rs = body.result as { validator?: { purpose: string; index: number }; budget?: { memory: number; cpu: number } }[];
    return {
      ok: true,
      scriptRefused: false,
      message:
        rs.map((r) => `${scriptName(r.validator?.purpose)} #${r.validator?.index} passed (${r.budget?.memory ?? "?"} mem, ${r.budget?.cpu ?? "?"} cpu)`).join("; ") ||
        "ok",
    };
  }
  const error = (body?.error ?? body) as { code?: number; message?: string; data?: unknown } | undefined;
  if (error && error.code === 3010 && Array.isArray(error.data)) {
    const items = error.data as { validator?: { purpose: string; index: number }; error?: { code?: number; message?: string; data?: { validationError?: string; traces?: string[] } } }[];
    const failed = items.map((i) => `${i.validator?.purpose}:${i.validator?.index}`);
    const why = items.map((i) => {
      const d = i.error?.data;
      const traces = (d?.traces ?? []).filter(Boolean);
      const cause = (d?.validationError ?? i.error?.message ?? "").split("Caused by:")[1]?.trim();
      const head =
        traces.length > 0
          ? traces.join(" · ")
          : cause === "(error)"
            ? "a check failed (explicit fail)"
            : cause
              ? `script error: ${cause.slice(0, 80)}`
              : "script error";
      return `${scriptName(i.validator?.purpose)} #${i.validator?.index}: ${head}`;
    });
    return { ok: false, scriptRefused: items.some((i) => i.error?.code === 3012), failed, message: why.join("; ").slice(0, 400) };
  }
  return { ok: false, scriptRefused: false, message: `ledger error ${error?.code ?? ""}: ${(error?.message ?? JSON.stringify(body)).slice(0, 300)}` };
}

// ------------------------------------------------------------------ helpers

function scriptName(purpose: string | undefined): string {
  if (purpose === "spend") return "lot validator";
  if (purpose === "mint") return "beacon policy";
  return purpose ?? "script";
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function valueOf(amount: MeshAsset[]): Map<string, bigint> {
  const m = new Map<string, bigint>();
  for (const a of amount) m.set(a.unit, (m.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return m;
}

function add(value: Map<string, bigint>, unit: string, delta: bigint): Map<string, bigint> {
  const m = new Map(value);
  m.set(unit, (m.get(unit) ?? 0n) + delta);
  return m;
}

function bump(s: FillShape, which: "payout" | "fee", delta: bigint): FillShape {
  const o = s[which];
  if (!o) return s;
  const unit = unitOf(s.lot.datum.buy);
  return { ...s, [which]: { ...o, value: add(o.value, unit, delta) } };
}

function cloneShape(s: FillShape): FillShape {
  return {
    ...s,
    payout: s.payout ? { ...s.payout, value: new Map(s.payout.value) } : null,
    fee: s.fee ? { ...s.fee, value: new Map(s.fee.value) } : null,
    rest: s.rest ? { ...s.rest, value: new Map(s.rest.value), datum: { ...s.rest.datum } } : null,
    extra: s.extra.map((e) => ({ ...e, value: new Map(e.value) })),
    burn: [...s.burn],
  };
}

function toAssets(value: Map<string, bigint>): MeshAsset[] {
  const assets: MeshAsset[] = [];
  for (const [unit, qty] of value) {
    if (qty < 0n) throw new Error(`Negative ${unit} in an output`);
    if (qty > 0n) assets.push({ unit, quantity: qty.toString() });
  }
  return assets;
}

export type { UTxO };

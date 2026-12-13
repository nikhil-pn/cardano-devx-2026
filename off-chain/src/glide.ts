import {
  type Asset as MeshAsset,
  applyParamsToScript,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  spend,
  TxBuilder,
  type TxPart,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { addressToData, credentialToData } from "@contracts-library/meshjs";
import { blake2b } from "@noble/hashes/blake2b";

import { bundledBlueprint } from "./blueprint.generated.js";

// Framework-agnostic bindings for Glide, the Dutch-auction block desk. No
// Node-only imports: safe in a browser frontend and in a backend. The on-chain
// blueprint is bundled at build time from ../blueprint/plutus.json.
//
// A lot sells `sell` for `buy`. Its price (units of `buy` per `priceDenom`
// units of `sell`) slides linearly from `priceStart` at `startTime` to
// `priceFloor` at `endTime`. Anyone can fill any slice of it at the current
// price; the seller is paid in the same transaction. The seller can cancel at
// any time, even while the protocol is paused. See ../../spec/glide.md.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Lovelace an ADA-selling lot keeps back so its UTxO always meets min-ADA.
 * Not for sale; returned to the seller when the lot closes. Mirrors
 * `ada_lot_reserve` in on-chain/lib/glide/lot.ak.
 */
export const ADA_LOT_RESERVE = 3_000_000n;

/** The on-chain fee cap (basis points), mirroring `max_fee_bps`. */
export const MAX_FEE_BPS = 100n;

// ------------------------------------------------------------------ blueprint

/** Shape of the CIP-57 blueprint; only the fields read here are named. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Find a validator by its "<validator>.<purpose>" suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export type GlideValidators = {
  /** The glide script (beacon policy + lot validator), not yet parameterised. */
  glide: string;
  /** The open test-stablecoin policy (devnet and preprod demos only). */
  testUsd: string;
};

export function getBundledValidators(): GlideValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the off-chain `just build`.",
    );
  }
  return {
    glide: findValidator(bundledBlueprint, "glide.spend"),
    testUsd: findValidator(bundledBlueprint, "test_usd.mint"),
  };
}

// ------------------------------------------------------------------ types

/** Reads chain state and submits. Give a MeshWallet the same object. */
export type GlideProvider = IFetcher & ISubmitter;

/**
 * The Settings instance Glide reads: the settings NFT (policy id + hex token
 * name) and the address of the UTxO holding it. See `settingsRefFor`.
 */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** An asset class. ADA is `{ policyId: "", assetName: "" }`. */
export type AssetId = { policyId: string; assetName: string };

export const ADA: AssetId = { policyId: "", assetName: "" };

export type Credential = { kind: "key" | "script"; hash: string };

export type LotDatum = {
  /** Who may cancel. */
  seller: Credential;
  /** Bech32 address every payment goes to. */
  payout: string;
  sell: AssetId;
  buy: AssetId;
  priceStart: bigint;
  priceFloor: bigint;
  priceDenom: bigint;
  /** POSIX ms. */
  startTime: number;
  endTime: number;
  minTranche: bigint;
  /** Hex asset name of the lot's beacon token. */
  lotId: string;
};

/** A lot found on chain. */
export type Lot = {
  utxo: UTxO;
  datum: LotDatum;
  /** Units of `sell` still for sale. */
  available: bigint;
};

/** The terms a seller chooses; the seller, payout and lot id are filled in. */
export type LotTerms = Omit<LotDatum, "seller" | "payout" | "lotId"> & {
  /** Defaults to the wallet's change address. */
  payout?: string;
};

/** Protocol parameters held in the Settings UTxO. */
export type GlideParams = {
  paused: boolean;
  feeBps: bigint;
  /** Bech32. */
  feeAddress: string;
};

// ------------------------------------------------------------------ pure maths
// Each mirrors on-chain/lib/glide/lot.ak exactly.

export function isAda(asset: AssetId): boolean {
  return asset.policyId === "";
}

export function unitOf(asset: AssetId): string {
  return isAda(asset) ? "lovelace" : asset.policyId + asset.assetName;
}

/** The contracts-library linear schedule: floored, 0 before start, total after end. */
export function vestedQuantity(total: bigint, start: number, end: number, now: number): bigint {
  if (now <= start) return 0n;
  if (now >= end) return total;
  return (total * BigInt(now - start)) / BigInt(end - start);
}

/** Price numerator at `now` (POSIX ms). */
export function priceAt(d: Pick<LotDatum, "priceStart" | "priceFloor" | "startTime" | "endTime">, now: number): bigint {
  return d.priceStart - vestedQuantity(d.priceStart - d.priceFloor, d.startTime, d.endTime, now);
}

/** What `amount` costs at `price`, rounded up. */
export function paymentFor(amount: bigint, price: bigint, priceDenom: bigint): bigint {
  return (amount * price + priceDenom - 1n) / priceDenom;
}

/** Fee on a payment, rounded up. */
export function feeFor(payment: bigint, feeBps: bigint): bigint {
  return (payment * feeBps + 9_999n) / 10_000n;
}

/** The on-chain clamp of the governed fee. */
export function effectiveFeeBps(feeBps: bigint): bigint {
  if (feeBps < 0n) return 0n;
  return feeBps > MAX_FEE_BPS ? MAX_FEE_BPS : feeBps;
}

function quantityOf(amount: MeshAsset[], unit: string): bigint {
  return amount
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/** Units of `sell` still for sale in a lot holding `amount`. */
export function availableIn(amount: MeshAsset[], sell: AssetId): bigint {
  return isAda(sell)
    ? quantityOf(amount, "lovelace") - ADA_LOT_RESERVE
    : quantityOf(amount, unitOf(sell));
}

/** The terms the beacon policy accepts. */
export function assertWellFormed(d: Omit<LotDatum, "seller" | "payout" | "lotId">): void {
  const problems: string[] = [];
  if (d.priceDenom <= 0n) problems.push("priceDenom must be > 0");
  if (d.priceFloor <= 0n) problems.push("priceFloor must be > 0");
  if (d.priceStart < d.priceFloor) problems.push("priceStart must be >= priceFloor");
  if (d.endTime <= d.startTime) problems.push("endTime must be after startTime");
  if (d.minTranche <= 0n) problems.push("minTranche must be > 0");
  if (unitOf(d.sell) === unitOf(d.buy)) problems.push("sell and buy must differ");
  if (problems.length > 0) throw new Error(`Invalid lot terms: ${problems.join("; ")}`);
}

/** Exact cost of buying `amount` from a lot at `now`, with the protocol fee. */
export function quote(
  datum: LotDatum,
  amount: bigint,
  now: number,
  feeBps: bigint,
): { price: bigint; payment: bigint; fee: bigint } {
  const price = priceAt(datum, now);
  const payment = paymentFor(amount, price, datum.priceDenom);
  return { price, payment, fee: feeFor(payment, effectiveFeeBps(feeBps)) };
}

// ------------------------------------------------------------------ routing

/** A price as a fraction: units of `buy` per `denom` units of `sell`. */
export type Price = { num: bigint; denom: bigint };

export type RouteOptions = {
  /** Only buy where the current price is at or below this. */
  maxPrice?: Price;
  /** Only route lots selling this asset (default: the cheapest lot's). */
  sell?: AssetId;
  /** Only route lots paid in this asset (default: the cheapest lot's). */
  buy?: AssetId;
  /** Most lots one transaction may touch (default 4; keeps it inside the tx limits). */
  maxLots?: number;
};

export type RouteSlice = {
  lot: Lot;
  amount: bigint;
  price: bigint;
  payment: bigint;
  fee: bigint;
  /** Buys the lot out: its beacon is burned. */
  final: boolean;
};

export type RoutePlan = {
  slices: RouteSlice[];
  /** Units of `sell` the route buys. */
  amount: bigint;
  /** What was asked for but could not be routed (price cap, tranches, liquidity). */
  unfilled: bigint;
  /** Sum of the seller payments. */
  payment: bigint;
  fee: bigint;
  /** payment + fee. */
  total: bigint;
  /** Average price paid to sellers, in the lots' price units (per `priceDenom`), rounded up. */
  averagePrice: bigint;
  priceDenom: bigint;
};

/** a/b <= c/d for positive denominators. */
function priceLe(a: Price, b: Price): boolean {
  return a.num * b.denom <= b.num * a.denom;
}

function routeTotal(slices: RouteSlice[]): bigint {
  return slices.reduce((sum, s) => sum + s.amount, 0n);
}

function summarise(slices: RouteSlice[], wanted: bigint): RoutePlan {
  const amount = routeTotal(slices);
  const payment = slices.reduce((sum, s) => sum + s.payment, 0n);
  const fee = slices.reduce((sum, s) => sum + s.fee, 0n);
  const priceDenom = slices[0]?.lot.datum.priceDenom ?? 1n;
  return {
    slices,
    amount,
    unfilled: wanted > amount ? wanted - amount : 0n,
    payment,
    fee,
    total: payment + fee,
    averagePrice: amount === 0n ? 0n : (payment * priceDenom + amount - 1n) / amount,
    priceDenom,
  };
}

/** The rules a single fill must follow (mirrors the Fill checks on chain). */
function checkSlice(lot: Lot, amount: bigint): void {
  if (amount <= 0n || amount > lot.available) {
    throw new Error(`Amount must be between 1 and ${lot.available}`);
  }
  if (amount !== lot.available && amount < lot.datum.minTranche) {
    throw new Error(`Below the lot's minimum tranche (${lot.datum.minTranche}); take at least that, or all of it`);
  }
}

/**
 * Split a buy of `wanted` units across `lots`, cheapest current price first.
 * Each slice respects its lot's availability and minimum tranche (a slice
 * smaller than the tranche is only allowed when it buys the lot out). Lots
 * above `maxPrice` are skipped. Pure: same inputs, same plan, so a frontend
 * and a backend agree on the route before anything is signed.
 */
export function planRoute(lots: Lot[], wanted: bigint, now: number, feeBps: bigint, options: RouteOptions = {}): RoutePlan {
  if (wanted <= 0n) throw new Error("Amount to buy must be > 0");
  const maxLots = options.maxLots ?? 4;
  const priced = lots
    .filter((l) => l.available > 0n)
    .map((l) => ({ lot: l, price: { num: priceAt(l.datum, now), denom: l.datum.priceDenom } }));
  const sell = options.sell ?? priced.slice().sort((a, b) => (priceLe(a.price, b.price) ? -1 : 1))[0]?.lot.datum.sell;
  const buy = options.buy ?? priced.find((p) => sell && unitOf(p.lot.datum.sell) === unitOf(sell))?.lot.datum.buy;
  const candidates = priced
    .filter((p) => sell && buy && unitOf(p.lot.datum.sell) === unitOf(sell) && unitOf(p.lot.datum.buy) === unitOf(buy))
    .filter((p) => !options.maxPrice || priceLe(p.price, options.maxPrice))
    .sort((a, b) => {
      const ab = a.price.num * b.price.denom;
      const ba = b.price.num * a.price.denom;
      if (ab !== ba) return ab < ba ? -1 : 1;
      // Same price: the deeper lot first (fewer slices), then a stable order.
      if (a.lot.available !== b.lot.available) return a.lot.available > b.lot.available ? -1 : 1;
      return a.lot.datum.lotId < b.lot.datum.lotId ? -1 : 1;
    });

  const slices: RouteSlice[] = [];
  let left = wanted;
  for (const { lot } of candidates) {
    if (left <= 0n || slices.length >= maxLots) break;
    const take = left < lot.available ? left : lot.available;
    const final = take === lot.available;
    if (!final && take < lot.datum.minTranche) continue; // too small a slice for this lot
    const q = quote(lot.datum, take, now, feeBps);
    slices.push({ lot, amount: take, price: q.price, payment: q.payment, fee: q.fee, final });
    left -= take;
  }
  return summarise(slices, wanted);
}

// ------------------------------------------------------------------ encoding

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function bytesOf(value: PlutusJson | undefined, what: string): string {
  if (typeof value?.bytes !== "string") throw new Error(`Expected bytes for ${what}`);
  return value.bytes;
}

function intOf(value: PlutusJson | undefined, what: string): bigint {
  if (value?.int === undefined) throw new Error(`Expected an integer for ${what}`);
  return BigInt(value.int);
}

export function assetToData(a: AssetId): Data {
  return mConStr0([a.policyId, a.assetName]);
}

export function boolToData(b: boolean): Data {
  return b ? mConStr1([]) : mConStr0([]);
}

export function outRefToData(ref: { txHash: string; outputIndex: number }): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

export function lotDatumToData(d: LotDatum): Data {
  return mConStr0([
    credentialToData(d.seller),
    addressToData(d.payout),
    assetToData(d.sell),
    assetToData(d.buy),
    d.priceStart,
    d.priceFloor,
    d.priceDenom,
    d.startTime,
    d.endTime,
    d.minTranche,
    d.lotId,
  ]);
}

function decodeCredential(v: PlutusJson | undefined): Credential {
  const index = constrIndex(v);
  if (index !== 0 && index !== 1) throw new Error("Expected a credential");
  return { kind: index === 0 ? "key" : "script", hash: bytesOf(v?.fields?.[0], "credential") };
}

function decodeAsset(v: PlutusJson | undefined): AssetId {
  return {
    policyId: bytesOf(v?.fields?.[0], "policy id"),
    assetName: bytesOf(v?.fields?.[1], "asset name"),
  };
}

function decodeAddress(v: PlutusJson | undefined, networkId: number): string {
  // deserializeDatum's JSON form is the shape serializeAddressObj reads.
  return serializeAddressObj(v as Parameters<typeof serializeAddressObj>[0], networkId);
}

/** Decode a lot's inline datum (CBOR hex). Throws on anything else. */
export function decodeLotDatum(datumCbor: string, networkId: number): LotDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const f = json.fields ?? [];
  if (constrIndex(json) !== 0 || f.length !== 11) throw new Error("Not a Glide lot datum");
  return {
    seller: decodeCredential(f[0]),
    payout: decodeAddress(f[1], networkId),
    sell: decodeAsset(f[2]),
    buy: decodeAsset(f[3]),
    priceStart: intOf(f[4], "price_start"),
    priceFloor: intOf(f[5], "price_floor"),
    priceDenom: intOf(f[6], "price_denom"),
    startTime: Number(intOf(f[7], "start_time")),
    endTime: Number(intOf(f[8], "end_time")),
    minTranche: intOf(f[9], "min_tranche"),
    lotId: bytesOf(f[10], "lot_id"),
  };
}

/** `ProtocolSettings { params: GlideParams { .. } }` as Plutus data. */
export function glideParamsToData(p: GlideParams): Data {
  return mConStr0([mConStr0([boolToData(p.paused), p.feeBps, addressToData(p.feeAddress)])]);
}

/** Decode a `ProtocolSettings` value (the JSON form of its Plutus data). */
export function decodeGlideParams(value: PlutusJson | undefined, networkId: number): GlideParams {
  const params = value?.fields?.[0];
  const [paused, feeBps, feeAddress] = params?.fields ?? [];
  const flag = constrIndex(paused);
  if (constrIndex(value) !== 0 || constrIndex(params) !== 0 || (flag !== 0 && flag !== 1)) {
    throw new Error("Settings value is not a Glide ProtocolSettings record");
  }
  return {
    paused: flag === 1,
    feeBps: intOf(feeBps, "fee_bps"),
    feeAddress: decodeAddress(feeAddress, networkId),
  };
}

// Redeemers.
export const createRedeemer = (seed: { txHash: string; outputIndex: number }): Data =>
  mConStr0([outRefToData(seed)]);
export const burnRedeemer = (): Data => mConStr1([]);
export const fillRedeemer = (amount: bigint): Data => mConStr0([amount]);
export const cancelRedeemer = (): Data => mConStr1([]);

/**
 * The beacon name for a lot seeded by spending `seed`:
 * blake2b-224 of the seed's Plutus-data CBOR, as `cbor.serialise` writes it
 * (`Constr 0` tag 121, indefinite-length field list).
 */
export function beaconName(seed: { txHash: string; outputIndex: number }): string {
  const cbor = `d8799f5820${seed.txHash}${cborUint(seed.outputIndex)}ff`;
  return toHex(blake2b(fromHex(cbor), { dkLen: 28 }));
}

function cborUint(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error("Output index must be a natural number");
  if (n < 24) return n.toString(16).padStart(2, "0");
  if (n < 0x100) return `18${n.toString(16).padStart(2, "0")}`;
  if (n < 0x10000) return `19${n.toString(16).padStart(4, "0")}`;
  return `1a${n.toString(16).padStart(8, "0")}`;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ scripts

/** The glide script parameterised by a Settings instance, and its hash. */
export function glideScript(settings: Pick<SettingsRef, "policyId" | "tokenName">) {
  const code = applyParamsToScript(getBundledValidators().glide, [
    settings.policyId,
    settings.tokenName,
  ]);
  const hash = resolveScriptHash(code, LANGUAGE_VERSION);
  return { code, version: LANGUAGE_VERSION, hash };
}

/**
 * Address of a lot: the glide script's payment credential, plus (optionally)
 * the seller's stake key, so ADA waiting in a lot keeps its stake delegation.
 */
export function lotAddress(scriptHash: string, networkId: number, stakeKeyHash?: string): string {
  return serializeAddressObj(scriptAddress(scriptHash, stakeKeyHash), networkId);
}

/** The test stablecoin's script, policy id and unit. Not for mainnet. */
export function testUsd() {
  const code = applyParamsToScript(getBundledValidators().testUsd, []);
  const policyId = resolveScriptHash(code, LANGUAGE_VERSION);
  const assetName = "74555344"; // "tUSD"
  return { code, version: LANGUAGE_VERSION, policyId, assetName, unit: policyId + assetName };
}

export async function findSettingsUtxo(fetcher: IFetcher, settings: SettingsRef): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(settings.address, settings.policyId + settings.tokenName);
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/** The chain's "now": the latest block's time (POSIX ms). */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

// ------------------------------------------------------------------ contract

export type GlideContractInput = {
  provider: GlideProvider;
  /** "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** Pays, receives change, signs. */
  wallet: TxWallet;
  settings: SettingsRef;
};

export type CreateOptions = {
  /** Put the seller's stake key on the lot address (default true). */
  keepStake?: boolean;
};

export type FillQuote = {
  price: bigint;
  payment: bigint;
  fee: bigint;
  /** The POSIX ms the script prices the fill at (the tx's lower bound). */
  pricedAt: number;
  params: GlideParams;
};

export class GlideContract {
  readonly provider: GlideProvider;
  readonly settings: SettingsRef;
  readonly networkId: number;
  readonly script: { code: string; version: typeof LANGUAGE_VERSION; hash: string };
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;

  constructor(input: GlideContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.networkId = networkConfig(input.network).networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.script = glideScript(input.settings);
  }

  /** The beacon policy id (= the glide script hash). */
  get policyId(): string {
    return this.script.hash;
  }

  /** The lot address with no stake part. */
  get baseAddress(): string {
    return lotAddress(this.script.hash, this.networkId);
  }

  /** The live protocol parameters from the Settings UTxO. */
  async readParams(): Promise<{ utxo: UTxO; params: GlideParams }> {
    const utxo = await findSettingsUtxo(this.provider, this.settings);
    if (utxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.settings.address}. Launch it first (just settings-init).`);
    }
    const json = deserializeDatum<PlutusJson>(utxo.output.plutusData!);
    return { utxo, params: decodeGlideParams(json.fields?.[0], this.networkId) };
  }

  /** The start of the slot the chain is in now: what a fill built now is priced at. */
  async pricingTime(): Promise<number> {
    const now = await chainTime(this.provider);
    return this.builder.timeAt(this.builder.slotAt(now));
  }

  /**
   * Build the transaction that opens a lot selling `amount` of `terms.sell`.
   * Returns the built, UNSIGNED transaction and the lot's beacon name.
   */
  async createLot(terms: LotTerms, amount: bigint, options: CreateOptions = {}): Promise<{ built: BuiltTx; lotId: string }> {
    assertWellFormed(terms);
    if (amount < terms.minTranche) throw new Error("A lot must hold at least one tranche");
    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    const { pubKeyHash, stakeCredentialHash } = deserializeAddress(changeAddress);
    if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");

    const lotId = beaconName(seed);
    const datum: LotDatum = {
      ...terms,
      seller: { kind: "key", hash: pubKeyHash },
      payout: terms.payout ?? changeAddress,
      lotId,
    };
    const keepStake = options.keepStake ?? true;
    const address = lotAddress(this.script.hash, this.networkId, keepStake && stakeCredentialHash ? stakeCredentialHash : undefined);
    const beaconUnit = this.script.hash + lotId;
    const value: MeshAsset[] = isAda(terms.sell)
      ? [{ unit: "lovelace", quantity: (amount + ADA_LOT_RESERVE).toString() }]
      : [{ unit: unitOf(terms.sell), quantity: amount.toString() }];
    value.push({ unit: beaconUnit, quantity: "1" });

    const { utxo: settingsUtxo } = await this.readParams();
    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: { code: this.script.code, version: this.script.version },
          redeemer: { data: createRedeemer(seed) },
          assets: { [lotId]: 1n },
        }),
        output({
          address,
          value,
          datum: { type: "inline", data: lotDatumToData(datum) },
          label: "lot",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: pubKeyHash }),
      ],
      { payer: this.wallet },
    );
    return { built, lotId };
  }

  /** What filling `amount` of `lot` costs if built now. */
  async quoteFill(lot: Lot, amount: bigint): Promise<FillQuote> {
    const [{ params }, pricedAt] = await Promise.all([this.readParams(), this.pricingTime()]);
    return { ...quote(lot.datum, amount, pricedAt, params.feeBps), pricedAt, params };
  }

  /**
   * Build the transaction that buys `amount` of `lot` at the current price.
   * The payment and fee come from the wallet; the bought asset lands in the
   * wallet's change. Returns the built, UNSIGNED transaction and the quote.
   */
  async fill(lot: Lot, amount: bigint): Promise<{ built: BuiltTx; quote: FillQuote }> {
    checkSlice(lot, amount);
    const [{ utxo: settingsUtxo, params }, pricedAt] = await Promise.all([this.readParams(), this.pricingTime()]);
    if (params.paused) throw new Error("The protocol is paused: fills are stopped (cancels still work)");
    const q = quote(lot.datum, amount, pricedAt, params.feeBps);
    const { parts, burn } = this.sliceParts(lot, amount, q, params);
    if (burn) parts.push(this.burnPart([lot.datum.lotId]));
    const built = await this.builder.build(
      [referenceInput({ utxo: settingsUtxo, label: "settings" }), validity({ from: pricedAt }), ...parts],
      { payer: this.wallet },
    );
    return { built, quote: { ...q, pricedAt, params } };
  }

  /**
   * Plan a routed buy of `amount` across the open lots selling `sell` for
   * `buy`, cheapest first, priced at the slot a transaction built now uses.
   */
  async planRoute(
    amount: bigint,
    options: Omit<RouteOptions, "sell" | "buy"> & { sell?: AssetId; buy?: AssetId } = {},
  ): Promise<RoutePlan & { pricedAt: number; params: GlideParams }> {
    const [lots, { params }, pricedAt] = await Promise.all([this.listLots(), this.readParams(), this.pricingTime()]);
    const plan = planRoute(lots, amount, pricedAt, params.feeBps, options);
    return { ...plan, pricedAt, params };
  }

  /**
   * Build ONE transaction that buys every slice of `plan` (from planRoute):
   * each lot is spent with its own Fill redeemer and paid through its own
   * tagged seller and fee outputs; partly bought lots are re-created, lots
   * bought out are closed with a single Burn of all their beacons. The slices
   * are re-priced at the transaction's own validity lower bound.
   */
  async routeFill(plan: Pick<RoutePlan, "slices">): Promise<{ built: BuiltTx; route: RoutePlan & { pricedAt: number } }> {
    if (plan.slices.length === 0) throw new Error("Nothing to buy: the route is empty");
    const seen = new Set<string>();
    for (const s of plan.slices) {
      if (seen.has(s.lot.datum.lotId)) throw new Error(`Lot ${s.lot.datum.lotId} appears twice in the route`);
      seen.add(s.lot.datum.lotId);
      checkSlice(s.lot, s.amount);
    }
    const [{ utxo: settingsUtxo, params }, pricedAt] = await Promise.all([this.readParams(), this.pricingTime()]);
    if (params.paused) throw new Error("The protocol is paused: fills are stopped (cancels still work)");
    const parts: TxPart[] = [referenceInput({ utxo: settingsUtxo, label: "settings" }), validity({ from: pricedAt })];
    const burns: string[] = [];
    const slices: RouteSlice[] = [];
    for (const s of plan.slices) {
      const q = quote(s.lot.datum, s.amount, pricedAt, params.feeBps);
      const sp = this.sliceParts(s.lot, s.amount, q, params);
      parts.push(...sp.parts);
      if (sp.burn) burns.push(s.lot.datum.lotId);
      slices.push({ lot: s.lot, amount: s.amount, price: q.price, payment: q.payment, fee: q.fee, final: sp.burn });
    }
    if (burns.length > 0) parts.push(this.burnPart(burns));
    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, route: { ...summarise(slices, routeTotal(slices)), pricedAt } };
  }

  /** The spend, payment, fee and continuing outputs of buying `amount` of `lot`. */
  private sliceParts(lot: Lot, amount: bigint, q: { payment: bigint; fee: bigint }, params: GlideParams): { parts: TxPart[]; burn: boolean } {
    const { datum } = lot;
    const isFinal = amount === lot.available;
    const tag = { type: "inline" as const, data: outRefToData(lot.utxo.input) };
    const buyUnit = unitOf(datum.buy);
    const sellUnit = unitOf(datum.sell);
    const beaconUnit = this.script.hash + datum.lotId;

    // What stays in the lot, or (final fill) goes back to the seller.
    const rest = new Map<string, bigint>();
    for (const a of lot.utxo.output.amount) rest.set(a.unit, (rest.get(a.unit) ?? 0n) + BigInt(a.quantity));
    rest.set(sellUnit, (rest.get(sellUnit) ?? 0n) - amount);

    const toSeller = new Map<string, bigint>([[buyUnit, q.payment]]);
    if (isFinal) {
      rest.delete(beaconUnit);
      for (const [unit, qty] of rest) toSeller.set(unit, (toSeller.get(unit) ?? 0n) + qty);
    }
    const sameAddress = datum.payout === params.feeAddress;
    if (sameAddress && q.fee > 0n) toSeller.set(buyUnit, (toSeller.get(buyUnit) ?? 0n) + q.fee);

    const parts: TxPart[] = [
      spend.plutus({
        utxo: lot.utxo,
        script: { code: this.script.code, version: this.script.version },
        redeemer: { data: fillRedeemer(amount) },
        label: `lot ${datum.lotId.slice(0, 8)}`,
      }),
      output({ address: datum.payout, value: toAssets(toSeller), datum: tag, label: `payment ${datum.lotId.slice(0, 8)}` }),
    ];
    if (!sameAddress && q.fee > 0n) {
      parts.push(
        output({
          address: params.feeAddress,
          value: [{ unit: buyUnit, quantity: q.fee.toString() }],
          datum: tag,
          label: `fee ${datum.lotId.slice(0, 8)}`,
        }),
      );
    }
    if (!isFinal) {
      parts.push(
        output({
          address: lot.utxo.output.address,
          value: toAssets(rest),
          datum: { type: "inline", data: lotDatumToData(datum) },
          label: `lot ${datum.lotId.slice(0, 8)} (rest)`,
        }),
      );
    }
    return { parts, burn: isFinal };
  }

  /** One Burn redeemer for every beacon closed in this transaction. */
  private burnPart(lotIds: string[]): TxPart {
    const assets: Record<string, bigint> = {};
    for (const id of lotIds) assets[id] = -1n;
    return mint.plutus({
      script: { code: this.script.code, version: this.script.version },
      redeemer: { data: burnRedeemer() },
      assets,
    });
  }

  /** Build the seller's cancel: the whole lot back to the wallet, beacon burned. */
  async cancel(lot: Lot): Promise<BuiltTx> {
    if (lot.datum.seller.kind !== "key") {
      throw new Error("This lot's seller is a script: cancel it from that script's own flow (withdraw-0)");
    }
    return this.builder.build(
      [
        spend.plutus({
          utxo: lot.utxo,
          script: { code: this.script.code, version: this.script.version },
          redeemer: { data: cancelRedeemer() },
          label: "lot",
        }),
        mint.plutus({
          script: { code: this.script.code, version: this.script.version },
          redeemer: { data: burnRedeemer() },
          assets: { [lot.datum.lotId]: -1n },
        }),
        guard.pubKey({ keyHash: lot.datum.seller.hash }),
      ],
      { payer: this.wallet },
    );
  }

  /** Parse a UTxO as a lot; undefined if it is not a genuine one. */
  toLot(utxo: UTxO): Lot | undefined {
    if (!utxo.output.plutusData) return undefined;
    let datum: LotDatum;
    try {
      datum = decodeLotDatum(utxo.output.plutusData, this.networkId);
    } catch {
      return undefined;
    }
    if (quantityOf(utxo.output.amount, this.script.hash + datum.lotId) !== 1n) return undefined;
    return { utxo, datum, available: availableIn(utxo.output.amount, datum.sell) };
  }

  /** The lot whose beacon is `lotId`, if it is still open. */
  async findLot(lotId: string): Promise<Lot | undefined> {
    const unit = this.policyId + lotId;
    for (const address of await this.holdersOf(unit)) {
      for (const utxo of await this.provider.fetchAddressUTxOs(address, unit)) {
        const lot = this.toLot(utxo);
        if (lot && lot.datum.lotId === lotId) return lot;
      }
    }
    return undefined;
  }

  /**
   * Every open lot. Lots sit at many addresses (each keeps its seller's stake
   * key), so they are found through their beacon tokens: the beacon policy's
   * units, then the address holding each one. The stake-less address is always
   * read too, so a provider with no asset index still sees those lots.
   */
  async listLots(): Promise<Lot[]> {
    const addresses = new Set<string>([this.baseAddress]);
    for (const unit of await this.beaconUnits()) {
      for (const address of await this.holdersOf(unit)) addresses.add(address);
    }
    const seen = new Set<string>();
    const lots: Lot[] = [];
    for (const address of addresses) {
      for (const utxo of await this.provider.fetchAddressUTxOs(address)) {
        const key = `${utxo.input.txHash}#${utxo.input.outputIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const lot = this.toLot(utxo);
        if (lot) lots.push(lot);
      }
    }
    return lots;
  }

  /** Addresses holding `unit` (empty if the provider has no asset index). */
  private async holdersOf(unit: string): Promise<string[]> {
    try {
      const holders = (await this.provider.get(`assets/${unit}/addresses`)) as { address: string; quantity: string }[];
      return (holders ?? []).filter((h) => BigInt(h.quantity) > 0n).map((h) => h.address);
    } catch {
      return [];
    }
  }

  /**
   * Beacon units still in circulation. Blockfrost lists a policy's assets
   * directly; Yaci Store only has the policy's mint history, so the net minted
   * quantity per unit is summed from that.
   */
  private async beaconUnits(): Promise<string[]> {
    const units = new Set<string>();
    try {
      for (let page = 1; page <= 100; page++) {
        const assets = (await this.provider.get(`assets/policy/${this.policyId}?page=${page}`)) as {
          asset: string;
          quantity: string;
        }[];
        if (!Array.isArray(assets) || assets.length === 0) break;
        for (const a of assets) if (BigInt(a.quantity) > 0n) units.add(a.asset);
        if (assets.length < 100) break;
      }
      return [...units];
    } catch {
      // Not Blockfrost: try the Yaci Store mint history below.
    }
    try {
      const net = new Map<string, bigint>();
      for (let page = 0; page < 100; page++) {
        const rows = (await this.provider.get(`assets/policy/${this.policyId}/history?page=${page}&count=100`)) as {
          unit: string;
          quantity: number | string;
          mint_type?: "MINT" | "BURN";
        }[];
        if (!Array.isArray(rows) || rows.length === 0) break;
        for (const r of rows) {
          let q = BigInt(r.quantity);
          if (r.mint_type === "BURN" && q > 0n) q = -q;
          net.set(r.unit, (net.get(r.unit) ?? 0n) + q);
        }
        if (rows.length < 100) break;
      }
      for (const [unit, q] of net) if (q > 0n) units.add(unit);
    } catch {
      // No asset index at all: listLots falls back to the stake-less address.
    }
    return [...units];
  }

  /** Mint `amount` test stablecoin to the wallet (devnet and preprod only). */
  async mintTestUsd(amount: bigint): Promise<BuiltTx> {
    if (this.networkId === 1) throw new Error("The test stablecoin is not for mainnet");
    const usd = testUsd();
    return this.builder.build(
      [
        mint.plutus({
          script: { code: usd.code, version: usd.version },
          redeemer: { data: mConStr0([]) },
          assets: { [usd.assetName]: amount },
        }),
      ],
      { payer: this.wallet },
    );
  }
}

function toAssets(value: Map<string, bigint>): MeshAsset[] {
  const assets: MeshAsset[] = [];
  for (const [unit, qty] of value) {
    if (qty < 0n) throw new Error(`Negative ${unit} in an output`);
    if (qty > 0n) assets.push({ unit, quantity: qty.toString() });
  }
  return assets;
}

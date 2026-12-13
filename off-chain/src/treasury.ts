import {
  type Asset as MeshAsset,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  type IFetcher,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  referenceInput,
  resolveScriptHash,
  slotAt,
  spend,
  timeAt,
  toMeshUtxo,
  TxBuilder,
  type TxPart,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  invokeWithdrawalScript,
  launchParts,
  lovelaceSpendingLimitScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  spendingWindowScript,
  spendingWindowStateToData,
  walletConfigToData,
  type WalletDatum,
  walletDatumToData,
  walletDepositParts,
  walletMintParts,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

import {
  ADA_LOT_RESERVE,
  assertWellFormed,
  beaconName,
  burnRedeemer,
  cancelRedeemer,
  createRedeemer,
  findSettingsUtxo,
  glideScript,
  isAda,
  type Lot,
  type LotDatum,
  lotAddress,
  lotDatumToData,
  type LotTerms,
  type SettingsRef,
} from "./glide.js";

// A treasury that sells ADA through Glide: a contracts-library Smart Wallet
// (M-of-N members, read from its own Settings instance) opens and cancels lots
// as their seller. No new validator: everything here is contracts-library
// scripts plus the existing glide validator.
//
// Which credential is the seller. Glide authorises a seller with
// `authorization.is_authorized`: a key signs, a script runs as a withdraw-0.
//  - The wallet script itself cannot be the seller: the reference smart_wallet
//    validator has no `withdraw` handler (spec §3), so it cannot run as a
//    withdraw-0.
//  - A *stateless* spender (e.g. the spending limit) must not be the seller
//    either: it approves in any transaction that spends the wallet UTxO, and
//    `Deposit` (open when `depositors` is empty) spends it without any
//    signature. Anyone could then cancel the lot and keep its ADA.
//  - The *stateful* `spending_window` spender is a sound seller. Its withdraw
//    passes only if the wallet output records this transaction's upper bound
//    as its new state, and only `Spend` may change a spender's state (Deposit
//    and UpdatePermissions keep it, Mint and Close have no wallet input/output
//    pair). `Spend` needs the members' M-of-N signatures. So "the window
//    script approved" means "the treasury's members signed this transaction".
//
// The wallet also carries a `lovelace_spending_limit` spender: one Spend (one
// lot) can take at most `limitLovelace` out of the treasury.
//
// Proceeds. A lot's `payout` must not be the wallet address: a Glide payout is
// an NFT-less output, which the wallet can never spend. Proceeds and cancelled
// ADA land at a payout address instead, and `deposit` moves them back into the
// treasury (Deposit is permissionless and only adds value).

/** Public chain data that re-derives a treasury: commit it, it holds no secret. */
export type TreasuryDeployment = {
  /** Seed of the Settings instance holding the wallet's M-of-N config. */
  configSeed: { txHash: string; outputIndex: number };
  /** Seed of the wallet NFT (one-shot mint). */
  walletSeed: { txHash: string; outputIndex: number };
  /** Admin of the wallet and of its config Settings. */
  adminKeyHash: string;
  /** M-of-N members. */
  members: string[];
  threshold: number;
  /** Wallet NFT asset name (hex). */
  walletTokenName: string;
  /** Cooldown between treasury spends, ms (spending_window). */
  windowMs: number;
  /** Max lovelace one spend may take out (lovelace_spending_limit), as a string. */
  limitLovelace: string;
  /** Apply delay of the config Settings, ms. */
  configApplyDelay: number;
};

/** Hex of "treasury". */
export const TREASURY_TOKEN_NAME = "7472656173757279";

/** Lovelace kept with the wallet NFT when it is minted. */
export const WALLET_MIN_LOVELACE = 3_000_000n;

type Script = { code: string; version: "V3" };

export type TreasuryScripts = {
  config: { script: Script; policyId: string; tokenName: string; address: string };
  wallet: { script: Script; hash: string; address: string };
  limit: { script: Script; hash: string };
  window: { script: Script; hash: string };
  /** The Glide seller credential of every treasury lot. */
  seller: { kind: "script"; hash: string };
};

function hashOf(s: Script): string {
  return resolveScriptHash(s.code, s.version);
}

/** Every script of a treasury, derived from its deployment. */
export function treasuryScripts(d: TreasuryDeployment, networkId: number): TreasuryScripts {
  const admin = { kind: "key", hash: d.adminKeyHash } as const;
  const configScript = settingsScript({
    seedUtxo: d.configSeed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: d.configApplyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  }) as Script;
  const configPolicy = hashOf(configScript);
  const walletScript = smartWalletScript({
    seedUtxo: d.walletSeed,
    settingsPolicy: configPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: d.walletTokenName,
    admin,
  }) as Script;
  const walletHash = hashOf(walletScript);
  const pinned = { wallet: { kind: "script", hash: walletHash } as const, walletTokenName: d.walletTokenName };
  const limitScript = lovelaceSpendingLimitScript({ ...pinned, bound: Number(d.limitLovelace) }) as Script;
  const windowScript = spendingWindowScript({ ...pinned, window: d.windowMs }) as Script;
  const windowHash = hashOf(windowScript);
  return {
    config: {
      script: configScript,
      policyId: configPolicy,
      tokenName: SETTINGS_TOKEN_NAME,
      address: settingsScriptAddress(configScript, networkId),
    },
    wallet: {
      script: walletScript,
      hash: walletHash,
      address: smartWalletScriptAddress(walletScript, networkId === 1 ? 1 : 0),
    },
    limit: { script: limitScript, hash: hashOf(limitScript) },
    window: { script: windowScript, hash: windowHash },
    seller: { kind: "script", hash: windowHash },
  };
}

/** The wallet datum: both spenders, no depositors (deposits are open). */
export function treasuryDatum(s: TreasuryScripts, lastUpper: number): WalletDatum {
  return {
    spenders: [
      { scriptHash: s.limit.hash, data: 0 },
      { scriptHash: s.window.hash, data: spendingWindowStateToData({ lastUpper }) },
    ],
    depositors: [],
  };
}

/** The spending_window state stored in a wallet UTxO's datum. */
export function readLastUpper(walletUtxo: UTxO, windowHash: string): number {
  const json = deserializeDatum<{ fields?: { map?: { k: { bytes: string }; v: { fields?: { int: number | bigint }[] } }[] }[] }>(
    walletUtxo.output.plutusData!,
  );
  const spenders = json.fields?.[0]?.map ?? [];
  const entry = spenders.find((e) => e.k.bytes === windowHash);
  if (!entry) throw new Error("The wallet datum has no spending_window entry");
  return Number(entry.v.fields?.[0]?.int ?? 0);
}

function lovelaceOf(value: MeshAsset[]): bigint {
  return value.filter((a) => a.unit === "lovelace").reduce((n, a) => n + BigInt(a.quantity), 0n);
}

function subtract(value: MeshAsset[], unit: string, qty: bigint): MeshAsset[] {
  return value
    .map((a) => (a.unit === unit ? { ...a, quantity: (BigInt(a.quantity) - qty).toString() } : { ...a }))
    .filter((a) => BigInt(a.quantity) > 0n || a.unit === "lovelace");
}

/**
 * What one treasury lot takes out of the wallet, and what the wallet keeps.
 * Checks the two delegated rules off-chain so a bad lot fails with a clear
 * message instead of a script error: the spending limit is strict
 * (`outflow < limit`), and the wallet must keep its minimum ADA.
 */
export function planTreasuryLot(walletValue: MeshAsset[], amount: bigint, limitLovelace: bigint): {
  outflow: bigint;
  continuation: MeshAsset[];
} {
  if (amount <= 0n) throw new Error("A lot must sell a positive amount");
  const outflow = amount + ADA_LOT_RESERVE;
  if (outflow >= limitLovelace) {
    throw new Error(
      `The treasury's spending limit is ${limitLovelace} lovelace per spend; this lot takes ${outflow} (amount + ${ADA_LOT_RESERVE} reserve)`,
    );
  }
  const have = lovelaceOf(walletValue);
  if (have - outflow < WALLET_MIN_LOVELACE) {
    throw new Error(`The treasury holds ${have} lovelace; it must keep ${WALLET_MIN_LOVELACE} after the lot`);
  }
  return { outflow, continuation: subtract(walletValue, "lovelace", outflow) };
}

/**
 * The validity window of a treasury spend: starts at the current slot, ends
 * at a slot boundary at most `windowMs` later, and starts at least `windowMs`
 * after the previous spend's upper bound. `upper` is what the wallet must
 * record as its new spending_window state.
 */
export function spendWindow(network: NetworkInput, now: number, lastUpper: number, windowMs: number): {
  from: number;
  upper: number;
} {
  const earliest = lastUpper === 0 ? now : Math.max(now, lastUpper + windowMs);
  const from = timeAt(network, slotAt(network, earliest, "up"));
  const width = Math.min(windowMs, 10 * 60_000);
  const upper = timeAt(network, slotAt(network, from + width, "down"));
  if (upper <= from) throw new Error("The spending window is shorter than one slot");
  return { from, upper };
}

export type TreasuryInput = {
  provider: IFetcher & { submitTx(tx: string): Promise<string> };
  network: NetworkInput;
  /** Pays fees, signs as the member/admin. */
  wallet: TxWallet;
  /** The Glide protocol Settings (pause switch, fee). */
  glideSettings: SettingsRef;
};

export class TreasuryDesk {
  readonly networkId: number;
  readonly glide: { code: string; version: "V3"; hash: string };
  private readonly builder: TxBuilder;

  constructor(private readonly input: TreasuryInput) {
    this.networkId = networkConfig(input.network).networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider as never });
    this.glide = glideScript(input.glideSettings);
  }

  /** Step 1: the Settings instance holding the wallet's M-of-N config. */
  async launchConfig(options: {
    members?: string[];
    threshold?: number;
    configApplyDelay?: number;
  } = {}): Promise<{ built: BuiltTx; configSeed: TreasuryDeployment["configSeed"]; adminKeyHash: string }> {
    const { utxos, changeAddress } = await this.builder.readPayer(this.input.wallet);
    const first = utxos[0];
    if (!first) throw new Error("No UTxOs found in wallet");
    const seed = toMeshUtxo(first);
    const adminKeyHash = deserializeAddress(changeAddress).pubKeyHash;
    const members = options.members ?? [adminKeyHash];
    const threshold = options.threshold ?? 1;
    const configApplyDelay = options.configApplyDelay ?? 3_600_000;
    const admin = { kind: "key", hash: adminKeyHash } as const;
    const script = settingsScript({
      seedUtxo: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
      proposeAuth: admin,
      applyAuth: admin,
      applyDelay: configApplyDelay,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    });
    const parts = launchParts({
      script,
      seedUtxo: seed,
      datum: { current: walletConfigToData({ members, threshold }), next: null, nextApply: null },
      applyAuth: admin,
      networkId: this.networkId === 1 ? 1 : 0,
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, configSeed: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex }, adminKeyHash };
  }

  /** Step 2: mint the wallet NFT and publish both spender scripts. */
  async mintWallet(partial: Omit<TreasuryDeployment, "walletSeed">): Promise<{ built: BuiltTx; deployment: TreasuryDeployment }> {
    const { utxos } = await this.builder.readPayer(this.input.wallet);
    const pick = utxos.find(
      (u) => !(u.txHash === partial.configSeed.txHash && u.outputIndex === partial.configSeed.outputIndex),
    );
    if (!pick) throw new Error("No UTxOs found in wallet");
    const seed = toMeshUtxo(pick);
    const deployment: TreasuryDeployment = {
      ...partial,
      walletSeed: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
    };
    const s = treasuryScripts(deployment, this.networkId);
    const parts = walletMintParts({
      script: s.wallet.script,
      walletTokenName: deployment.walletTokenName,
      seedUtxo: seed,
      datum: treasuryDatum(s, 0),
      admin: { kind: "key", hash: deployment.adminKeyHash },
      registerScripts: [s.limit.script, s.window.script],
      networkId: this.networkId === 1 ? 1 : 0,
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, deployment };
  }

  /** The wallet UTxO (the one holding the NFT). */
  async walletUtxo(d: TreasuryDeployment): Promise<UTxO> {
    const s = treasuryScripts(d, this.networkId);
    const unit = s.wallet.hash + d.walletTokenName;
    const utxos = await this.input.provider.fetchAddressUTxOs(s.wallet.address, unit);
    const found = utxos.find((u) => u.output.amount.some((a) => a.unit === unit && a.quantity === "1"));
    if (!found) throw new Error(`Treasury wallet UTxO not found at ${s.wallet.address}`);
    return found;
  }

  /** Add `assets` to the treasury (Deposit: open, only adds value). */
  async deposit(d: TreasuryDeployment, assets: MeshAsset[]): Promise<BuiltTx> {
    const s = treasuryScripts(d, this.networkId);
    const walletUtxo = await this.walletUtxo(d);
    const parts = walletDepositParts({
      script: s.wallet.script,
      walletUtxo,
      datum: treasuryDatum(s, readLastUpper(walletUtxo, s.window.hash)),
      deposit: assets,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /**
   * The parts every treasury spend shares: the wallet Spend with its members'
   * signatures, both spender scripts as withdraw-0, the config reference input,
   * the validity window, and the continuation recording the new window state.
   */
  private async spendParts(d: TreasuryDeployment, walletUtxo: UTxO, continuation: MeshAsset[]): Promise<TxPart[]> {
    const s = treasuryScripts(d, this.networkId);
    const configUtxo = await findSettingsUtxo(this.input.provider, {
      policyId: s.config.policyId,
      tokenName: s.config.tokenName,
      address: s.config.address,
    });
    if (!configUtxo) throw new Error("The treasury's config Settings UTxO was not found");
    const now = await this.chainNow();
    const next = this.nextSpendAt(d, walletUtxo);
    if (next > now) {
      throw new Error(`The treasury's spending window is closed until ${new Date(next).toISOString()} (one spend per ${d.windowMs / 60_000} min)`);
    }
    const { from, upper } = spendWindow(this.input.network, now, readLastUpper(walletUtxo, s.window.hash), d.windowMs);
    return [
      ...d.members.slice(0, d.threshold).map((keyHash) => guard.pubKey({ keyHash })),
      invokeWithdrawalScript(s.limit.script),
      invokeWithdrawalScript(s.window.script),
      validity({ from, until: upper }),
      spend.plutus({ utxo: walletUtxo, script: s.wallet.script, redeemer: { data: walletSpendRedeemer() }, label: "wallet" }),
      referenceInput({ utxo: configUtxo, label: "wallet-config" }),
      output({
        address: walletUtxo.output.address,
        value: continuation,
        datum: { type: "inline", data: walletDatumToData(treasuryDatum(s, upper)) },
        label: "wallet-out",
      }),
    ] as TxPart[];
  }

  /** POSIX ms from which the next treasury spend is allowed (0 = now). */
  nextSpendAt(d: TreasuryDeployment, walletUtxo: UTxO): number {
    const last = readLastUpper(walletUtxo, treasuryScripts(d, this.networkId).window.hash);
    return last === 0 ? 0 : last + d.windowMs;
  }

  async chainNow(): Promise<number> {
    const block = (await (this.input.provider as unknown as { get(p: string): Promise<{ time: number }> }).get("blocks/latest"));
    return Number(block.time) * 1000;
  }

  /**
   * Open a lot selling `amount` lovelace from the treasury. The wallet UTxO is
   * the beacon seed, so the lot id is derived from the treasury's own UTxO.
   */
  async createLot(d: TreasuryDeployment, terms: LotTerms & { payout: string }, amount: bigint): Promise<{ built: BuiltTx; lotId: string }> {
    if (!isAda(terms.sell)) throw new Error("The treasury sells ADA only");
    assertWellFormed(terms);
    if (amount < terms.minTranche) throw new Error("A lot must hold at least one tranche");
    const s = treasuryScripts(d, this.networkId);
    const walletUtxo = await this.walletUtxo(d);
    if (walletUtxo.output.address === terms.payout) {
      throw new Error("The payout cannot be the wallet address: an NFT-less output there is unspendable");
    }
    const { continuation } = planTreasuryLot(walletUtxo.output.amount, amount, BigInt(d.limitLovelace));
    const lotId = beaconName(walletUtxo.input);
    const datum: LotDatum = { ...terms, seller: s.seller, payout: terms.payout, lotId };
    const glideSettings = await findSettingsUtxo(this.input.provider, this.input.glideSettings);
    if (!glideSettings) throw new Error("Glide Settings UTxO not found");
    const glide = { code: this.glide.code, version: this.glide.version };
    const parts: TxPart[] = [
      ...(await this.spendParts(d, walletUtxo, continuation)),
      mint.plutus({ script: glide, redeemer: { data: createRedeemer(walletUtxo.input) }, assets: { [lotId]: 1n } }),
      output({
        address: lotAddress(this.glide.hash, this.networkId),
        value: [
          { unit: "lovelace", quantity: (amount + ADA_LOT_RESERVE).toString() },
          { unit: this.glide.hash + lotId, quantity: "1" },
        ],
        datum: { type: "inline", data: lotDatumToData(datum) },
        label: "lot",
      }),
      referenceInput({ utxo: glideSettings, label: "glide-settings" }),
    ];
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, lotId };
  }

  /**
   * Cancel a treasury lot. The lot's ADA goes to the payer's change (a Spend
   * may not add value to the wallet); `deposit` puts it back.
   */
  async cancelLot(d: TreasuryDeployment, lot: Lot): Promise<BuiltTx> {
    const s = treasuryScripts(d, this.networkId);
    if (lot.datum.seller.kind !== "script" || lot.datum.seller.hash !== s.seller.hash) {
      throw new Error("This lot was not opened by this treasury");
    }
    const walletUtxo = await this.walletUtxo(d);
    const glide = { code: this.glide.code, version: this.glide.version };
    const parts: TxPart[] = [
      ...(await this.spendParts(d, walletUtxo, walletUtxo.output.amount)),
      spend.plutus({ utxo: lot.utxo, script: glide, redeemer: { data: cancelRedeemer() }, label: "lot" }),
      mint.plutus({ script: glide, redeemer: { data: burnRedeemer() }, assets: { [lot.datum.lotId]: -1n } }),
    ];
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}

export type { Data };

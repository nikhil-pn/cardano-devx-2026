//// Glide: a Dutch-auction block desk.
////
//// A seller locks a block of an asset (ADA or any token) in a *lot*. The lot
//// asks a price that slides linearly from `price_start` down to `price_floor`
//// over a time window. Anyone may buy any slice of it at the current price;
//// the payment goes straight to the seller's payout address in the same
//// transaction. The seller can take the rest back at any time.
////
//// One script plays two roles under one hash:
////   * `mint`  — the beacon policy. Each lot carries exactly one beacon token
////               (name = hash of a spent seed UTxO), so lots are unique and
////               easy to find, and a lot can only be created well-formed.
////   * `spend` — the lot validator: `Fill` (buy a slice) and `Cancel`.
////
//// Protocol parameters (pause switch, fee, fee address) live in a
//// contracts-library Settings UTxO, read as a reference input. Pausing stops
//// new lots and fills. It never stops `Cancel`: a seller can always leave.

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{blake2b_224}
use aiken/fuzz
use aiken/interval.{Finite}
use cardano/address.{
  Address, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{AssetName, Assets, PolicyId, ada_policy_id}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/authorization.{is_authorized}
use glide/lot.{
  Asset, LotDatum, ada_lot_reserve, available, fee_for, is_well_formed,
  payment_for, price_at,
}
use helpers.{
  mock_input, mock_output_reference, test_buyer_key, test_fee_address,
  test_glide_hash, test_params, test_seller_key, test_settings_policy,
  test_settings_token_name, test_usd_name, test_usd_policy, with_settings,
}
use protocol_settings.{GlideParams, effective_fee_bps}

/// Redeemer of the beacon policy.
pub type MintAction {
  /// Create one lot. `seed` must be spent; it makes the beacon name unique.
  Create { seed: OutputReference }
  /// Burn beacons (when a lot is filled out or cancelled).
  Burn
}

/// Redeemer of the lot validator.
pub type SpendAction {
  /// Buy `amount` units of the lot's sell asset at the current price.
  Fill { amount: Int }
  /// The seller takes the lot back.
  Cancel
}

validator glide(settings_policy: PolicyId, settings_token_name: AssetName) {
  mint(redeemer: MintAction, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      Create { seed } -> {
        let lot_id = beacon_name(seed)
        let params = protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        )
        // The lot: the one output holding the new beacon.
        expect Some(lot_output) = list.find(
          tx.outputs,
          fn(o) { assets.quantity_of(o.value, policy_id, lot_id) == 1 },
        )
        expect InlineDatum(raw) = lot_output.datum
        expect datum: LotDatum = raw
        and {
          !params.paused,
          // The seed is consumed, so this beacon name can never repeat.
          list.any(tx.inputs, fn(i) { i.output_reference == seed }),
          // Exactly one token of this policy is minted.
          dict.to_pairs(assets.tokens(tx.mint, policy_id)) == [Pair(lot_id, 1)],
          // It sits at this script's own payment address.
          lot_output.address.payment_credential == Script(policy_id),
          datum.lot_id == lot_id,
          is_well_formed(datum),
          datum.sell.policy != policy_id,
          datum.buy.policy != policy_id,
          // The lot holds only ADA, the asset for sale and its beacon.
          only_lot_assets(lot_output.value, datum.sell, policy_id, lot_id),
          available(lot_output.value, datum.sell) >= datum.min_tranche,
          // No reference script rides on the lot (it would raise every later fee).
          lot_output.reference_script == None,
          // The named seller agreed to this lot.
          is_authorized(datum.seller, tx.extra_signatories, tx.withdrawals),
        }
      }
      Burn ->
        dict.foldl(
          assets.tokens(tx.mint, policy_id),
          True,
          fn(_name, quantity, ok) { ok && quantity < 0 },
        )
    }
  }

  spend(
    datum: Option<LotDatum>,
    redeemer: SpendAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential
    let burned = assets.quantity_of(tx.mint, own_hash, datum.lot_id) == -1
    let has_beacon = assets.quantity_of(
      own_input.output.value,
      own_hash,
      datum.lot_id,
    ) == 1
    when redeemer is {
      Cancel -> and {
          // Never reads Settings: cancelling works even while paused.
          is_authorized(datum.seller, tx.extra_signatories, tx.withdrawals),
          // A real lot gives its beacon back to the policy.
          !has_beacon || burned,
        }
      Fill { amount } -> {
        let params = protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        )
        expect Finite(now) = tx.validity_range.lower_bound.bound_type
        let lot_value = own_input.output.value
        let left = available(lot_value, datum.sell)
        let sold = asset_value(datum.sell, amount)
        let payment = payment_for(
          amount,
          price_at(datum, now),
          datum.price_denom,
        )
        let fee = fee_for(payment, effective_fee_bps(params))
        let rest = assets.merge(lot_value, assets.negate(sold))
        let is_final = amount == left
        let to_seller = if is_final {
          // The last fill closes the lot: the seller also receives what is
          // left in it (the ADA reserve or min-ADA), minus the beacon.
          assets.merge(
            asset_value(datum.buy, payment),
            assets.merge(rest, assets.from_asset(own_hash, datum.lot_id, -1)),
          )
        } else {
          asset_value(datum.buy, payment)
        }
        and {
          !params.paused,
          has_beacon,
          amount > 0,
          amount <= left,
          amount >= datum.min_tranche || is_final,
          paid(tx, own_ref, datum.payout, params, to_seller, datum.buy, fee),
          if is_final {
            burned
          } else {
            continues(tx, own_input, own_hash, datum, rest)
          },
        }
      }
    }
  }

  else(_) {
    fail
  }
}

/// Beacon token name for a lot created by spending `seed`.
pub fn beacon_name(seed: OutputReference) -> AssetName {
  blake2b_224(cbor.serialise(seed))
}

fn asset_value(asset: Asset, quantity: Int) -> Assets {
  if asset.policy == ada_policy_id {
    assets.from_lovelace(quantity)
  } else {
    assets.from_asset(asset.policy, asset.name, quantity)
  }
}

fn only_lot_assets(
  value: Assets,
  sell: Asset,
  policy_id: PolicyId,
  lot_id: AssetName,
) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (p, n, _) = entry
      p == ada_policy_id || p == sell.policy && n == sell.name || p == policy_id && n == lot_id
    },
  )
}

/// Does `paid` hold at least everything in `required`?
fn covers(paid: Assets, required: Assets) -> Bool {
  list.all(
    assets.flatten(required),
    fn(entry) {
      let (p, n, q) = entry
      assets.quantity_of(paid, p, n) >= q
    },
  )
}

/// Everything sent to `to` in outputs tagged with this lot's out-ref. The tag
/// stops one payment from being counted by two lots in the same transaction.
fn tagged_to(tx: Transaction, own_ref: OutputReference, to: Address) -> Assets {
  let tag: Data = own_ref
  list.foldl(
    tx.outputs,
    assets.zero,
    fn(o, acc) {
      if o.address == to && o.datum == InlineDatum(tag) {
        assets.merge(acc, o.value)
      } else {
        acc
      }
    },
  )
}

fn paid(
  tx: Transaction,
  own_ref: OutputReference,
  payout: Address,
  params: GlideParams,
  to_seller: Assets,
  buy: Asset,
  fee: Int,
) -> Bool {
  if payout == params.fee_address {
    covers(
      tagged_to(tx, own_ref, payout),
      assets.merge(to_seller, asset_value(buy, fee)),
    )
  } else {
    covers(tagged_to(tx, own_ref, payout), to_seller) && (
      fee == 0 || covers(
        tagged_to(tx, own_ref, params.fee_address),
        asset_value(buy, fee),
      )
    )
  }
}

/// A partial fill re-creates the lot: same address, same datum, the same value
/// minus exactly what was sold, beacon kept.
fn continues(
  tx: Transaction,
  own_input: Input,
  own_hash: PolicyId,
  datum: LotDatum,
  rest: Assets,
) -> Bool {
  expect Some(next) = list.find(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, own_hash, datum.lot_id) == 1 },
  )
  let same_datum: Data = datum
  and {
    next.address == own_input.output.address,
    next.datum == InlineDatum(same_datum),
    next.value == rest,
    // A buyer cannot hang a reference script on the lot to grief later fills.
    next.reference_script == None,
    assets.quantity_of(tx.mint, own_hash, datum.lot_id) == 0,
  }
}

// --------------------------------- TESTS --------------------------------------
// A 1,000 ADA lot priced 0.50 → 0.40 tUSD per ADA between t = 1_000_000 and
// t = 2_000_000 (ms). At t = 1_500_000 the price is 0.45 tUSD.

const lot_ada = 1_000_000_000

const mid = 1_500_000

fn seed() -> OutputReference {
  mock_output_reference(7)
}

fn lot_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: 0,
  }
}

fn other_lot_ref() -> OutputReference {
  OutputReference { ..lot_ref(), output_index: 1 }
}

fn usd() -> Asset {
  Asset { policy: test_usd_policy, name: test_usd_name }
}

fn seller_address() -> Address {
  from_verification_key(test_seller_key)
}

fn lot_address() -> Address {
  from_script(test_glide_hash)
}

fn datum() -> LotDatum {
  LotDatum {
    seller: VerificationKey(test_seller_key),
    payout: seller_address(),
    sell: Asset { policy: ada_policy_id, name: "" },
    buy: usd(),
    price_start: 500_000,
    price_floor: 400_000,
    price_denom: 1_000_000,
    start_time: 1_000_000,
    end_time: 2_000_000,
    min_tranche: 10_000_000,
    lot_id: beacon_name(seed()),
  }
}

fn beacon() -> Assets {
  assets.from_asset(test_glide_hash, beacon_name(seed()), 1)
}

fn lot_value() -> Assets {
  assets.merge(assets.from_lovelace(lot_ada + ada_lot_reserve), beacon())
}

fn lot_output(d: LotDatum, value: Assets) -> Output {
  let raw: Data = d
  Output {
    address: lot_address(),
    value,
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn lot_input(at: OutputReference) -> Input {
  Input { output_reference: at, output: lot_output(datum(), lot_value()) }
}

fn tagged(at: OutputReference, to: Address, value: Assets) -> Output {
  let tag: Data = at
  Output { address: to, value, datum: InlineDatum(tag), reference_script: None }
}

fn usd_value(q: Int) -> Assets {
  assets.merge(
    assets.from_lovelace(2_000_000),
    assets.from_asset(test_usd_policy, test_usd_name, q),
  )
}

// ---- create ----

fn create_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [mock_input(seed())],
    outputs: [lot_output(datum(), lot_value())],
    mint: beacon(),
    extra_signatories: [test_seller_key],
  }
    |> with_settings(test_params(False))
}

fn run_create(tx: Transaction) -> Bool {
  glide.mint(
    test_settings_policy,
    test_settings_token_name,
    Create { seed: seed() },
    test_glide_hash,
    tx,
  )
}

test create_lot() {
  run_create(create_tx())
}

test create_fails_when_paused() fail {
  run_create(create_tx() |> with_settings(test_params(True)))
}

test create_fails_without_seed() fail {
  run_create(Transaction { ..create_tx(), inputs: [] })
}

test create_fails_minting_two_beacons() fail {
  run_create(
    Transaction { ..create_tx(), mint: assets.merge(beacon(), beacon()) },
  )
}

test create_fails_without_seller_signature() fail {
  run_create(Transaction { ..create_tx(), extra_signatories: [test_buyer_key] })
}

test create_fails_with_bad_terms() fail {
  let bad = LotDatum { ..datum(), price_floor: 600_000 }
  run_create(
    Transaction { ..create_tx(), outputs: [lot_output(bad, lot_value())] },
  )
}

test create_fails_when_beacon_leaves_the_script() fail {
  let out = Output {
    ..lot_output(datum(), lot_value()),
    address: seller_address(),
  }
  run_create(Transaction { ..create_tx(), outputs: [out] })
}

test create_fails_with_junk_token_in_lot() fail {
  let junk = assets.add(lot_value(), #"cc", "junk", 1)
  run_create(
    Transaction { ..create_tx(), outputs: [lot_output(datum(), junk)] },
  )
}

test create_fails_when_smaller_than_one_tranche() fail {
  let tiny = assets.merge(assets.from_lovelace(ada_lot_reserve + 5), beacon())
  run_create(
    Transaction { ..create_tx(), outputs: [lot_output(datum(), tiny)] },
  )
}

test create_fails_with_wrong_lot_id() fail {
  let d = LotDatum { ..datum(), lot_id: "other" }
  run_create(
    Transaction { ..create_tx(), outputs: [lot_output(d, lot_value())] },
  )
}

// ---- fill ----

// 100 ADA at 0.45 = 45 tUSD; fee 0.25% = 0.1125 tUSD.
const part = 100_000_000

const part_pay = 45_000_000

const part_fee = 112_500

fn continuing() -> Output {
  lot_output(datum(), assets.merge(lot_value(), assets.from_lovelace(-part)))
}

fn fill_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [lot_input(lot_ref())],
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
    validity_range: interval.after(mid),
  }
    |> with_settings(test_params(False))
}

fn run_fill(tx: Transaction, amount: Int) -> Bool {
  glide.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(datum()),
    Fill { amount },
    lot_ref(),
    tx,
  )
}

test fill_partial() {
  run_fill(fill_tx(), part)
}

test fill_later_is_cheaper() {
  // At the end the price is the floor, 0.40: 40 tUSD + 0.1 tUSD fee.
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(40_000_000)),
      tagged(lot_ref(), test_fee_address(), usd_value(100_000)),
    ],
    validity_range: interval.after(5_000_000),
  }
  run_fill(tx, part)
}

test fill_fails_when_underpaid() fail {
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay - 1)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_claiming_a_later_time_than_allowed() fail {
  // Paying the floor price while the transaction may land at `mid`.
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(40_000_000)),
      tagged(lot_ref(), test_fee_address(), usd_value(100_000)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_without_a_lower_time_bound() fail {
  run_fill(
    Transaction { ..fill_tx(), validity_range: interval.everything },
    part,
  )
}

test fill_fails_when_fee_is_missing() fail {
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_when_payment_is_untagged() fail {
  let untagged = Output {
    address: seller_address(),
    value: usd_value(part_pay),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      untagged,
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_reusing_another_lots_payment() fail {
  // Double satisfaction: the payment is tagged for a different lot.
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      continuing(),
      tagged(other_lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_when_paused() fail {
  run_fill(fill_tx() |> with_settings(test_params(True)), part)
}

test fill_fails_without_settings() fail {
  run_fill(Transaction { ..fill_tx(), reference_inputs: [] }, part)
}

test fill_fails_below_min_tranche() fail {
  // 1 ADA (min tranche is 10 ADA), paid in full.
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      lot_output(
        datum(),
        assets.merge(lot_value(), assets.from_lovelace(-1_000_000)),
      ),
      tagged(lot_ref(), seller_address(), usd_value(450_000)),
      tagged(lot_ref(), test_fee_address(), usd_value(1_125)),
    ],
  }
  run_fill(tx, 1_000_000)
}

test fill_fails_when_lot_is_skimmed() fail {
  let skimmed = lot_output(
    datum(),
    assets.merge(lot_value(), assets.from_lovelace(-part - 1)),
  )
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      skimmed,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_when_terms_change() fail {
  let cheaper = LotDatum { ..datum(), price_floor: 1 }
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      lot_output(
        cheaper,
        assets.merge(lot_value(), assets.from_lovelace(-part)),
      ),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_when_lot_moves() fail {
  let moved = Output { ..continuing(), address: seller_address() }
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      moved,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  run_fill(tx, part)
}

test fill_fails_taking_more_than_available() fail {
  // The ADA reserve is not for sale.
  run_fill(fill_tx(), lot_ada + 1)
}

// The whole lot: 450 tUSD + 1.125 tUSD fee, the 3 ADA reserve back to the
// seller, beacon burned.
fn final_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [lot_input(lot_ref())],
    outputs: [
      tagged(
        lot_ref(),
        seller_address(),
        assets.merge(
          assets.from_lovelace(ada_lot_reserve),
          assets.from_asset(test_usd_policy, test_usd_name, 450_000_000),
        ),
      ),
      tagged(lot_ref(), test_fee_address(), usd_value(1_125_000)),
    ],
    mint: assets.negate(beacon()),
    validity_range: interval.after(mid),
  }
    |> with_settings(test_params(False))
}

test fill_final_closes_the_lot() {
  let tx = final_tx()
  run_fill(tx, lot_ada) && glide.mint(
    test_settings_policy,
    test_settings_token_name,
    Burn,
    test_glide_hash,
    tx,
  )
}

test fill_final_fails_without_burning() fail {
  run_fill(Transaction { ..final_tx(), mint: assets.zero }, lot_ada)
}

test fill_final_fails_keeping_the_reserve() fail {
  let tx = Transaction {
    ..final_tx(),
    outputs: [
      tagged(
        lot_ref(),
        seller_address(),
        assets.from_asset(test_usd_policy, test_usd_name, 450_000_000),
      ),
      tagged(lot_ref(), test_fee_address(), usd_value(1_125_000)),
    ],
  }
  run_fill(tx, lot_ada)
}

test fill_when_payout_is_the_fee_address() {
  // Seller and fee collector are the same address: one output must hold both.
  let d = LotDatum { ..datum(), payout: test_fee_address() }
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      lot_output(d, assets.merge(lot_value(), assets.from_lovelace(-part))),
      tagged(lot_ref(), test_fee_address(), usd_value(part_pay + part_fee)),
    ],
  }
  glide.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(d),
    Fill { amount: part },
    lot_ref(),
    tx,
  )
}

test fill_fails_when_payout_is_fee_address_and_fee_not_added() fail {
  let d = LotDatum { ..datum(), payout: test_fee_address() }
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      lot_output(d, assets.merge(lot_value(), assets.from_lovelace(-part))),
      tagged(lot_ref(), test_fee_address(), usd_value(part_pay)),
    ],
  }
  glide.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(d),
    Fill { amount: part },
    lot_ref(),
    tx,
  )
}

// ---- cancel ----

fn cancel_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [lot_input(lot_ref())],
    mint: assets.negate(beacon()),
    extra_signatories: [test_seller_key],
  }
}

fn run_cancel(d: LotDatum, tx: Transaction) -> Bool {
  glide.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(d),
    Cancel,
    lot_ref(),
    tx,
  )
}

test cancel_by_seller() {
  run_cancel(datum(), cancel_tx())
}

test cancel_works_while_paused() {
  // Exit guarantee: the paused Settings UTxO is present and cancel still works.
  run_cancel(datum(), cancel_tx() |> with_settings(test_params(True)))
}

test cancel_fails_for_anyone_else() fail {
  run_cancel(
    datum(),
    Transaction { ..cancel_tx(), extra_signatories: [test_buyer_key] },
  )
}

test cancel_fails_keeping_the_beacon() fail {
  run_cancel(datum(), Transaction { ..cancel_tx(), mint: assets.zero })
}

test cancel_by_script_seller_via_withdrawal() {
  // A contracts-library Smart wallet (or DAO) seller authorises by withdraw-0.
  let wallet = Script(
    #"77777777777777777777777777777777777777777777777777777777",
  )
  let d = LotDatum { ..datum(), seller: wallet }
  let tx = Transaction {
    ..cancel_tx(),
    extra_signatories: [],
    withdrawals: [Pair(wallet, 0)],
  }
  run_cancel(d, tx)
}

test cancel_fails_for_script_seller_without_withdrawal() fail {
  let wallet = Script(
    #"77777777777777777777777777777777777777777777777777777777",
  )
  let d = LotDatum { ..datum(), seller: wallet }
  run_cancel(d, Transaction { ..cancel_tx(), extra_signatories: [] })
}

// ---- properties ----

// Any partial fill at any time, paid exactly what `payment_for` asks, passes;
// one lovelace-unit less fails.
test prop_exact_payment_always_accepted(
  (amount, now) via fuzz.both(
    fuzz.int_between(10_000_000, 999_000_000),
    fuzz.int_between(0, 3_000_000),
  ),
) {
  let pay = payment_for(amount, price_at(datum(), now), 1_000_000)
  let fee = fee_for(pay, 25)
  let tx = Transaction {
    ..fill_tx(),
    outputs: [
      lot_output(
        datum(),
        assets.merge(lot_value(), assets.from_lovelace(-amount)),
      ),
      tagged(lot_ref(), seller_address(), usd_value(pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(fee)),
    ],
    validity_range: interval.after(now),
  }
  run_fill(tx, amount)
}

test prop_seller_never_gets_less_than_floor(
  (amount, now) via fuzz.both(
    fuzz.int_between(1, 1_000_000_000),
    fuzz.int_between(-1_000_000, 9_000_000),
  ),
) {
  payment_for(amount, price_at(datum(), now), 1_000_000) * 1_000_000 >= amount * 400_000
}

// ---- off-chain parity ----

// The same names off-chain/src/glide.ts `beaconName` computes, so the off-chain
// code can pick the beacon name before it builds the transaction.
test beacon_name_matches_off_chain() {
  and {
    beacon_name(mock_output_reference(7)) == #"9078c05136a35575f3e6a1fe01ea555764f2e03b228fffddae73dfdc",
    beacon_name(
      OutputReference {
        transaction_id: #"abababababababababababababababababababababababababababababababab",
        output_index: 300,
      },
    ) == #"a0c7a793fbab5aabe3d51480dc113745583bedebd0a9bbb976ba0a49",
  }
}

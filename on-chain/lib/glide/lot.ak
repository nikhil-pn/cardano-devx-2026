//// Pure logic for a Glide lot: the price curve, payment rounding and the
//// amount a lot still has for sale. No transaction access here, so every
//// function can be unit- and property-tested on its own.

use aiken/fuzz
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, Assets, PolicyId, ada_policy_id}
use contracts_library/vesting/linear.{vested_quantity}

/// One asset class.
pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

/// The immutable terms of a lot. Written once when the lot is created; every
/// partial fill re-creates the lot with this exact datum.
///
/// Prices are in units of the `buy` asset per `price_denom` units of the
/// `sell` asset. The price slides linearly from `price_start` at `start_time`
/// down to `price_floor` at `end_time`, and stays at the floor afterwards.
/// Times are POSIX milliseconds.
pub type LotDatum {
  /// Who may cancel the lot. A key authorises by signing; a script (a
  /// contracts-library Smart wallet, a DAO, a multisig) by running as a
  /// withdraw-0 in the same transaction.
  seller: Credential,
  /// Where every payment (and, when the lot closes, its leftovers) goes.
  payout: Address,
  sell: Asset,
  buy: Asset,
  price_start: Int,
  price_floor: Int,
  price_denom: Int,
  start_time: Int,
  end_time: Int,
  /// Smallest fill allowed, except the one that takes the whole remainder.
  min_tranche: Int,
  /// The asset name of this lot's beacon token.
  lot_id: AssetName,
}

/// Lovelace an ADA-selling lot keeps back so its UTxO always satisfies the
/// ledger's minimum-ADA rule. It is never for sale and goes back to the seller
/// when the lot closes.
pub const ada_lot_reserve = 3_000_000

pub fn is_ada(asset: Asset) -> Bool {
  asset.policy == ada_policy_id
}

/// The terms a lot must satisfy to be created.
pub fn is_well_formed(datum: LotDatum) -> Bool {
  and {
    datum.price_denom > 0,
    datum.price_floor > 0,
    datum.price_start >= datum.price_floor,
    datum.end_time > datum.start_time,
    datum.min_tranche > 0,
    datum.sell != datum.buy,
  }
}

/// Price numerator (buy units per `price_denom` sell units) at time `now`.
///
/// The drop from the start price is the contracts-library linear-vesting
/// schedule applied to `price_start - price_floor`: floored, so the price is
/// rounded *up* (in the seller's favour), never below the floor, and
/// non-increasing in time.
pub fn price_at(datum: LotDatum, now: Int) -> Int {
  datum.price_start - vested_quantity(
    datum.price_start - datum.price_floor,
    datum.start_time,
    datum.end_time,
    now,
  )
}

/// What a buyer must pay for `amount` units of the sell asset at `price`:
/// rounded up, so rounding never favours the buyer.
pub fn payment_for(amount: Int, price: Int, price_denom: Int) -> Int {
  ( amount * price + price_denom - 1 ) / price_denom
}

/// Protocol fee on a payment, rounded up. `fee_bps` is already clamped.
pub fn fee_for(payment: Int, fee_bps: Int) -> Int {
  ( payment * fee_bps + 9_999 ) / 10_000
}

/// Units of the sell asset still for sale in a lot holding `value`.
pub fn available(value: Assets, sell: Asset) -> Int {
  if is_ada(sell) {
    assets.lovelace_of(value) - ada_lot_reserve
  } else {
    assets.quantity_of(value, sell.policy, sell.name)
  }
}

// --------------------------------- TESTS --------------------------------------

fn sample() -> LotDatum {
  LotDatum {
    seller: address.VerificationKey(#"aa"),
    payout: address.from_verification_key(#"aa"),
    sell: Asset { policy: ada_policy_id, name: "" },
    buy: Asset { policy: #"bb", name: "tUSD" },
    // 0.50 → 0.40 tUSD per ADA, 6-decimal units on both sides.
    price_start: 500_000,
    price_floor: 400_000,
    price_denom: 1_000_000,
    start_time: 1_000,
    end_time: 11_000,
    min_tranche: 10_000_000,
    lot_id: "lot",
  }
}

test price_is_start_before_and_at_start() {
  and {
    price_at(sample(), 0) == 500_000,
    price_at(sample(), 1_000) == 500_000,
  }
}

test price_is_floor_at_and_after_end() {
  and {
    price_at(sample(), 11_000) == 400_000,
    price_at(sample(), 99_999_999) == 400_000,
  }
}

test price_midway() {
  price_at(sample(), 6_000) == 450_000
}

test price_rounds_up_for_the_seller() {
  // 1/10_000 of the way: drop is 100_000 * 1 / 10_000 = 10 exactly; at 1/3 of
  // a ms step the floored drop keeps the price higher.
  let d = LotDatum { ..sample(), end_time: 4_000 }
  // drop = 100_000 * 1 / 3_000 = 33.33 → 33, price = 499_967 (not 499_966)
  price_at(d, 1_001) == 499_967
}

test payment_rounds_up() {
  and {
    payment_for(10, 1, 3) == 4,
    payment_for(9, 1, 3) == 3,
    payment_for(1_000_000, 450_000, 1_000_000) == 450_000,
  }
}

test fee_rounds_up() {
  and {
    fee_for(450_000, 25) == 1_125,
    fee_for(1, 1) == 1,
    fee_for(0, 100) == 0,
  }
}

test well_formed_rejects_bad_terms() {
  let d = sample()
  and {
    is_well_formed(d),
    !is_well_formed(LotDatum { ..d, price_floor: 0 }),
    !is_well_formed(LotDatum { ..d, price_start: 399_999 }),
    !is_well_formed(LotDatum { ..d, end_time: d.start_time }),
    !is_well_formed(LotDatum { ..d, min_tranche: 0 }),
    !is_well_formed(LotDatum { ..d, price_denom: 0 }),
    !is_well_formed(LotDatum { ..d, buy: d.sell }),
  }
}

test available_keeps_the_ada_reserve() {
  let v = assets.from_lovelace(100_000_000)
  available(v, sample().sell) == 97_000_000
}

test available_counts_tokens() {
  let token = Asset { policy: #"cc", name: "T" }
  let v = assets.from_lovelace(2_000_000)
    |> assets.add(token.policy, token.name, 42)
  available(v, token) == 42
}

// Properties: the price never leaves [floor, start] and never rises with time.

test prop_price_within_bounds(t via fuzz_time()) {
  let p = price_at(sample(), t)
  p >= 400_000 && p <= 500_000
}

test prop_price_non_increasing((a, b) via fuzz_time_pair()) {
  let (t1, t2) = if a <= b {
    (a, b)
  } else {
    (b, a)
  }
  price_at(sample(), t1) >= price_at(sample(), t2)
}

test prop_payment_never_undercharges((amount, price) via fuzz_amount_price()) {
  // Paying `payment_for` always covers the exact rational price.
  let pay = payment_for(amount, price, 1_000_000)
  pay * 1_000_000 >= amount * price && ( pay - 1 ) * 1_000_000 < amount * price
}

fn fuzz_time() -> Fuzzer<Int> {
  fuzz.int_between(-1_000, 20_000)
}

fn fuzz_time_pair() -> Fuzzer<(Int, Int)> {
  fuzz.both(fuzz_time(), fuzz_time())
}

fn fuzz_amount_price() -> Fuzzer<(Int, Int)> {
  fuzz.both(
    fuzz.int_between(1, 1_000_000_000_000),
    fuzz.int_between(1, 10_000_000),
  )
}

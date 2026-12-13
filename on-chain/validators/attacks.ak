//// Attack suite for Glide.
////
//// Each `fail` test below is one attempt to cheat a lot, the beacon policy or
//// the protocol settings. It must be rejected. The attacks already covered by
//// the tests in `glide.ak` are not repeated here; docs/SECURITY.md lists every
//// attack and the test that covers it.
////
//// A `fail` test also passes if the transaction is broken for an unrelated
//// reason. To rule that out, every attack is a small change to one of the
//// `control_*` transactions, and each control is checked to pass first.

use aiken/interval
use cardano/address.{
  Address, Inline, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets, ada_policy_id}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/settings/types.{SettingsDatum}
use glide.{Burn, Cancel, Create, Fill, beacon_name}
use glide/lot.{Asset, LotDatum, ada_lot_reserve}
use helpers.{
  mock_input, mock_output_reference, mock_settings_input, test_buyer_key,
  test_fee_address, test_glide_hash, test_params, test_seller_key,
  test_settings_policy, test_settings_token_name, test_usd_name, test_usd_policy,
  with_settings,
}
use protocol_settings.{GlideParams}

// ------------------------------- fixtures -------------------------------------
// Same lot as glide.ak: 1,000 ADA, 0.50 → 0.40 tUSD per ADA between
// t = 1_000_000 and t = 2_000_000. At t = 1_500_000 the price is 0.45.

const lot_ada = 1_000_000_000

const mid = 1_500_000

const part = 100_000_000

const part_pay = 45_000_000

const part_fee = 112_500

const attacker_key = #"dddd0000dddd0000dddd0000dddd0000dddd0000dddd0000dddd0000"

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

fn continuing() -> Output {
  lot_output(datum(), assets.merge(lot_value(), assets.from_lovelace(-part)))
}

// ------------------------------- controls -------------------------------------

fn control_fill() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: lot_ref(),
        output: lot_output(datum(), lot_value()),
      },
    ],
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
    validity_range: interval.after(mid),
  }
    |> with_settings(test_params(False))
}

fn fill_with(d: Option<LotDatum>, amount: Int, tx: Transaction) -> Bool {
  glide.glide.spend(
    test_settings_policy,
    test_settings_token_name,
    d,
    Fill { amount },
    lot_ref(),
    tx,
  )
}

fn fill(amount: Int, tx: Transaction) -> Bool {
  fill_with(Some(datum()), amount, tx)
}

fn control_create() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [mock_input(seed())],
    outputs: [lot_output(datum(), lot_value())],
    mint: beacon(),
    extra_signatories: [test_seller_key],
  }
    |> with_settings(test_params(False))
}

fn create(tx: Transaction) -> Bool {
  glide.glide.mint(
    test_settings_policy,
    test_settings_token_name,
    Create { seed: seed() },
    test_glide_hash,
    tx,
  )
}

fn burn(tx: Transaction) -> Bool {
  glide.glide.mint(
    test_settings_policy,
    test_settings_token_name,
    Burn,
    test_glide_hash,
    tx,
  )
}

test control_fill_passes() {
  fill(part, control_fill())
}

test control_create_passes() {
  create(control_create())
}

// ------------------------- A. forged protocol settings ------------------------

// A01: the attacker brings their own "settings" UTxO (fee 0, not paused) that
// carries a look-alike NFT under a policy they control.
test a01_fill_with_forged_settings_nft() fail {
  let forged = mock_settings_input(
    GlideParams { ..test_params(False), fee_bps: 0 },
  )
  let fake = Input {
    ..forged,
    output: Output {
      ..forged.output,
      value: assets.from_lovelace(2_000_000)
        |> assets.add(#"eeee", test_settings_token_name, 1),
    },
  }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
    ],
    reference_inputs: [fake],
  }
  fill(part, tx)
}

// A02: the real NFT, but a datum that is not a Glide ProtocolSettings.
test a02_fill_with_malformed_settings_datum() fail {
  let real = mock_settings_input(test_params(False))
  let junk: Data = 42
  let bad = Input {
    ..real,
    output: Output {
      ..real.output,
      datum: InlineDatum(
        SettingsDatum { current: junk, next: None, next_apply: None },
      ),
    },
  }
  fill(part, Transaction { ..control_fill(), reference_inputs: [bad] })
}

// A03: creating a lot with no Settings reference input at all.
test a03_create_without_settings() fail {
  create(Transaction { ..control_create(), reference_inputs: [] })
}

// ------------------------------ B. fee abuse ----------------------------------

// B01 (must PASS): the operator sets a 100% fee; the buyer still only owes the
// on-chain cap of 1% (100 bps): 45 tUSD * 1% = 0.45 tUSD.
test b01_operator_fee_is_capped_at_100_bps() {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(450_000)),
    ],
  }
    |> with_settings(GlideParams { ..test_params(False), fee_bps: 10_000 })
  fill(part, tx)
}

// B02 (must PASS): a negative fee is treated as zero, so it cannot be used to
// make the fee address "owe" the buyer anything.
test b02_negative_fee_is_zero() {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
    ],
  }
    |> with_settings(GlideParams { ..test_params(False), fee_bps: -500 })
  fill(part, tx)
}

// B03: the fee output is tagged for a different lot (double satisfaction on
// the fee leg rather than the payout leg).
test b03_fee_tagged_for_another_lot() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(other_lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// B04: the fee is paid in ADA instead of the lot's buy asset.
test b04_fee_paid_in_the_wrong_asset() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), assets.from_lovelace(50_000_000)),
    ],
  }
  fill(part, tx)
}

// ---------------------------- C. payment tricks -------------------------------

// C01: the seller is paid in ADA instead of tUSD.
test c01_payment_in_the_wrong_asset() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), seller_address(), assets.from_lovelace(part_pay * 10)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// C02: the payment goes to the seller's key but with the attacker's stake
// credential: a different address, so it does not count.
test c02_payment_to_seller_key_with_attacker_stake() fail {
  let wrong = Address {
    ..seller_address(),
    stake_credential: Some(Inline(VerificationKey(attacker_key))),
  }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      tagged(lot_ref(), wrong, usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// C03: the payment carries the lot's out-ref as a datum *hash* instead of an
// inline datum. The tag must be inline.
test c03_payment_tag_as_datum_hash() fail {
  let hashed = Output {
    address: seller_address(),
    value: usd_value(part_pay),
    datum: DatumHash(
      #"abababababababababababababababababababababababababababababababab",
    ),
    reference_script: None,
  }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      continuing(),
      hashed,
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// ------------------------------ D. amount games -------------------------------

// D01: a zero fill (touch the lot, pay nothing).
test d01_fill_zero() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [lot_output(datum(), lot_value())],
  }
  fill(0, tx)
}

// D02: a negative fill: "buy" -100 ADA, i.e. take ADA out and pay negative.
test d02_fill_negative() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      lot_output(datum(), assets.merge(lot_value(), assets.from_lovelace(part))),
    ],
  }
  fill(-part, tx)
}

// D03: a partial fill that burns the beacon and walks away with the rest.
test d03_partial_fill_burns_beacon_and_takes_rest() fail {
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
    mint: assets.negate(beacon()),
  }
  fill(part, tx)
}

// --------------------------- E. continuation tricks ---------------------------

// E01: dust a junk token into the continuing lot (bloat it or break the
// "only lot assets" shape).
test e01_continuation_with_junk_token() fail {
  let dusted = lot_output(
    datum(),
    assets.merge(lot_value(), assets.from_lovelace(-part))
      |> assets.add(#"cc", "junk", 1),
  )
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      dusted,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// E02: the continuing lot keeps its value but drops the inline datum, so the
// next buyer cannot read its terms.
test e02_continuation_without_datum() fail {
  let bare = Output { ..continuing(), datum: NoDatum }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      bare,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// E03: the continuing lot stays at the script's payment key but swaps in the
// attacker's stake credential (stealing the lot's staking rewards).
test e03_continuation_with_attacker_stake() fail {
  let restaked = Output {
    ..continuing(),
    address: Address {
      ..lot_address(),
      stake_credential: Some(Inline(VerificationKey(attacker_key))),
    },
  }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      restaked,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// E04: a buyer hangs a large reference script on the continuing lot. Nothing
// is stolen, but every later fill or cancel pays the reference-script fee
// (griefing). Found by an independent review; refused since v3.
test e04_continuation_with_reference_script() fail {
  let weighted = Output { ..continuing(), reference_script: Some(#"deadbeef") }
  let tx = Transaction {
    ..control_fill(),
    outputs: [
      weighted,
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// E05: a lot created with a reference script on it (same griefing, at create).
test e05_create_with_reference_script() fail {
  let weighted = Output {
    ..lot_output(datum(), lot_value()),
    reference_script: Some(#"deadbeef"),
  }
  create(Transaction { ..control_create(), outputs: [weighted] })
}

// ------------------------------ F. fake lots ----------------------------------

// F01: a UTxO sent to the script address with a lot-shaped datum but no
// beacon cannot be filled (no one can pose as a real lot).
test f01_fill_a_lot_without_beacon() fail {
  let fake_value = assets.from_lovelace(lot_ada + ada_lot_reserve)
  let tx = Transaction {
    ..control_fill(),
    inputs: [
      Input {
        output_reference: lot_ref(),
        output: lot_output(datum(), fake_value),
      },
    ],
    outputs: [
      lot_output(
        datum(),
        assets.from_lovelace(lot_ada + ada_lot_reserve - part),
      ),
      tagged(lot_ref(), seller_address(), usd_value(part_pay)),
      tagged(lot_ref(), test_fee_address(), usd_value(part_fee)),
    ],
  }
  fill(part, tx)
}

// F02: spending a lot with no datum at all.
test f02_spend_without_datum() fail {
  fill_with(None, part, control_fill())
}

// ---------------------------- G. beacon policy --------------------------------

// G01: the Burn redeemer used to mint a fresh beacon out of thin air.
test g01_burn_redeemer_mints() fail {
  burn(Transaction { ..placeholder, mint: beacon() })
}

// G02: Burn redeemer that burns one beacon and mints another in the same tx.
test g02_burn_redeemer_burns_one_mints_another() fail {
  burn(
    Transaction {
      ..placeholder,
      mint: assets.negate(beacon())
        |> assets.add(test_glide_hash, beacon_name(mock_output_reference(8)), 1),
    },
  )
}

// G03: Create mints the beacon plus a second token of another name.
test g03_create_mints_an_extra_name() fail {
  create(
    Transaction {
      ..control_create(),
      mint: beacon() |> assets.add(test_glide_hash, "extra", 1),
    },
  )
}

// G04: a lot that sells this policy's own tokens (beacons).
test g04_create_lot_selling_beacons() fail {
  let d = LotDatum {
    ..datum(),
    sell: Asset { policy: test_glide_hash, name: "x" },
  }
  create(
    Transaction { ..control_create(), outputs: [lot_output(d, lot_value())] },
  )
}

// G05: a lot priced in this policy's own tokens.
test g05_create_lot_priced_in_beacons() fail {
  let d = LotDatum {
    ..datum(),
    buy: Asset { policy: test_glide_hash, name: "x" },
  }
  create(
    Transaction { ..control_create(), outputs: [lot_output(d, lot_value())] },
  )
}

// G06: a lot naming a script seller that did not authorise it (no withdraw-0).
test g06_create_for_script_seller_without_withdrawal() fail {
  let wallet = Script(
    #"77777777777777777777777777777777777777777777777777777777",
  )
  let d = LotDatum { ..datum(), seller: wallet }
  create(
    Transaction {
      ..control_create(),
      outputs: [lot_output(d, lot_value())],
      extra_signatories: [],
    },
  )
}

// G07: the beacon goes to the script, but the lot datum is a datum hash, so
// no buyer can read its terms.
test g07_create_with_hashed_datum() fail {
  let out = Output {
    ..lot_output(datum(), lot_value()),
    datum: DatumHash(
      #"abababababababababababababababababababababababababababababababab",
    ),
  }
  create(Transaction { ..control_create(), outputs: [out] })
}

// G08: a lot whose seller key is the attacker's, created with the real
// seller's payout: the attacker cannot sign for a lot they do not name.
test g08_create_signed_by_someone_else() fail {
  create(Transaction { ..control_create(), extra_signatories: [attacker_key] })
}

// ------------------------------ H. cancel -------------------------------------

// H01: cancel signed by the buyer while also redirecting the lot (anyone
// else's cancel, paused protocol).
test h01_cancel_by_buyer_while_paused() fail {
  glide.glide.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(datum()),
    Cancel,
    lot_ref(),
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: lot_ref(),
          output: lot_output(datum(), lot_value()),
        },
      ],
      mint: assets.negate(beacon()),
      extra_signatories: [test_buyer_key],
    }
      |> with_settings(test_params(True)),
  )
}

// ----------------------------- I. time tricks ---------------------------------

// I01: a lower bound far in the future would claim the floor price; the
// ledger rejects the tx before then, so the buyer has to wait. Here we check
// the other side: a lower bound in the past cannot be used to pay *less* than
// the price at that bound (it is the start price, the highest).
test i01_past_lower_bound_pays_start_price() fail {
  let tx = Transaction { ..control_fill(), validity_range: interval.after(0) }
  // control pays 0.45; at t = 0 the price is 0.50, so this underpays.
  fill(part, tx)
}

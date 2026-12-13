# Glide security

Glide has **not been audited**. Neither has the contracts-library it builds on,
which is pre-release. This page lists what we tried to break and how each
attempt is stopped, so a reviewer can check our reasoning against the code.

- Validator: [`on-chain/validators/glide.ak`](../on-chain/validators/glide.ak) (the tests at the end of the file)
- Attack suite: [`on-chain/validators/attacks.ak`](../on-chain/validators/attacks.ak)
- Price maths: [`on-chain/lib/glide/lot.ak`](../on-chain/lib/glide/lot.ak)
- Spec and limits: [`spec/glide.md`](../spec/glide.md)

Run everything with `cd on-chain && aiken check`. The last run gave
**578 checks, 0 errors, 0 warnings**: 83 unit and property tests, and the
property tests' generated cases make up the rest.

## What is at stake

| Asset | Who holds it | What must never happen |
|---|---|---|
| The block of ADA or tokens in a lot | the lot UTxO at the Glide script | Someone other than a paying buyer, or the seller, takes any of it |
| The seller's proceeds | outputs to the lot's `payout` address | A buyer pays less than the price at the transaction's time, or one payment is counted twice |
| The beacon token | the lot UTxO | Beacons are forged, duplicated or detached, so a fake lot passes as real |
| Protocol parameters | the contracts-library Settings UTxO | Anyone except the operator changes them, or the operator uses them to trap or rob a lot |

## How the validator defends

1. **One beacon per lot.** The beacon's name is the hash of a UTxO the create
   transaction spends, so it can never repeat. Exactly one token is minted, it
   must sit at the script, and the lot's datum must name it. A fill needs the
   beacon in the input, so a UTxO without one cannot be filled.
2. **Price at the lower bound, rounded for the seller.** The price is read at
   the lower bound of the validity range. The ledger rejects a transaction
   before that bound, so a buyer can only pick a time that has already passed.
   Since the price only goes down, that can only cost them more. Payments and
   fees round up.
3. **Tagged payments.** Every output that pays a seller or the fee address
   must carry the lot's own out-ref as its inline datum. Two lots in one
   transaction have different out-refs, so one payment cannot satisfy both.
4. **Exact continuation.** A partial fill must re-create the lot with the same
   address (stake credential included), the same inline datum, and exactly the
   old value minus what was sold. Nothing can be skimmed, added or retyped.
5. **Close means burn.** The fill that takes the rest must burn the beacon and
   send the seller the leftovers (the 3 ADA reserve or min-ADA).
6. **Settings bound by parameter.** The Settings NFT's policy and name are
   parameters of the validator, so no datum or redeemer can point it at an
   attacker's settings. The fee is clamped on-chain to 0–100 bps.
7. **The seller can always leave.** Cancel never reads Settings, so pausing
   or breaking Settings cannot trap a lot.

## Attack table

Status **Rejected** means the test builds the attack and the validator fails
it. **Allowed by design** means the test passes on purpose and shows the
attacker's limit. Every attack in `attacks.ak` is a small change to a control
transaction that passes, and we also checked near-miss versions (the same
fixture without the attack) pass, so each failure comes from the attack and
not a broken fixture.

### Buying for less

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 1 | Pay one unit less than the price | reject | `glide.fill_fails_when_underpaid` | Rejected |
| 2 | Pay the floor price while the tx may land mid-auction (claim a later time) | reject | `glide.fill_fails_claiming_a_later_time_than_allowed` | Rejected |
| 3 | No lower time bound (price undefined) | reject | `glide.fill_fails_without_a_lower_time_bound` | Rejected |
| 4 | Lower bound in the past, paying today's lower price | reject | `attacks.i01_past_lower_bound_pays_start_price` | Rejected |
| 5 | Any amount at any time paid exactly: accepted; one unit less: rejected | property | `glide.prop_exact_payment_always_accepted` | Holds |
| 6 | Seller ever gets less than the floor price | property | `glide.prop_seller_never_gets_less_than_floor` | Holds |
| 7 | Pay the seller in ADA instead of the buy asset | reject | `attacks.c01_payment_in_the_wrong_asset` | Rejected |
| 8 | Fill zero units | reject | `attacks.d01_fill_zero` | Rejected |
| 9 | Fill a negative amount (take ADA out, "pay" negative) | reject | `attacks.d02_fill_negative` | Rejected |
| 10 | Fill below the minimum tranche | reject | `glide.fill_fails_below_min_tranche` | Rejected |
| 11 | Buy more than the lot holds (eat the ADA reserve) | reject | `glide.fill_fails_taking_more_than_available` | Rejected |

### Double satisfaction and payment routing

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 12 | Payment with no tag | reject | `glide.fill_fails_when_payment_is_untagged` | Rejected |
| 13 | Payment tagged for another lot in the same tx | reject | `glide.fill_fails_reusing_another_lots_payment` | Rejected |
| 14 | Fee output tagged for another lot | reject | `attacks.b03_fee_tagged_for_another_lot` | Rejected |
| 15 | Tag as a datum hash instead of inline | reject | `attacks.c03_payment_tag_as_datum_hash` | Rejected |
| 16 | Pay the seller's key with the attacker's stake credential | reject | `attacks.c02_payment_to_seller_key_with_attacker_stake` | Rejected |
| 17 | Seller is also the fee address and one output carries only the price | reject | `glide.fill_fails_when_payout_is_fee_address_and_fee_not_added` | Rejected |

### Robbing the lot

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 18 | Take one extra lovelace from the continuing lot | reject | `glide.fill_fails_when_lot_is_skimmed` | Rejected |
| 19 | Rewrite the datum to a lower floor | reject | `glide.fill_fails_when_terms_change` | Rejected |
| 20 | Move the continuing lot to another address | reject | `glide.fill_fails_when_lot_moves` | Rejected |
| 21 | Keep the script key but swap in the attacker's stake key | reject | `attacks.e03_continuation_with_attacker_stake` | Rejected |
| 22 | Drop the continuing lot's datum | reject | `attacks.e02_continuation_without_datum` | Rejected |
| 23 | Dust a junk token into the continuing lot | reject | `attacks.e01_continuation_with_junk_token` | Rejected |
| 24 | Partial fill that burns the beacon and keeps the rest | reject | `attacks.d03_partial_fill_burns_beacon_and_takes_rest` | Rejected |
| 25 | Final fill without burning the beacon | reject | `glide.fill_final_fails_without_burning` | Rejected |
| 26 | Final fill that keeps the 3 ADA reserve | reject | `glide.fill_final_fails_keeping_the_reserve` | Rejected |

### Forged lots and beacons

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 27 | Fill a lot-shaped UTxO with no beacon | reject | `attacks.f01_fill_a_lot_without_beacon` | Rejected |
| 28 | Spend a lot with no datum | reject | `attacks.f02_spend_without_datum` | Rejected |
| 29 | Mint a beacon with the Burn redeemer | reject | `attacks.g01_burn_redeemer_mints` | Rejected |
| 30 | Burn one beacon and mint another under Burn | reject | `attacks.g02_burn_redeemer_burns_one_mints_another` | Rejected |
| 31 | Create without spending the seed | reject | `glide.create_fails_without_seed` | Rejected |
| 32 | Mint two beacons of the same name | reject | `glide.create_fails_minting_two_beacons` | Rejected |
| 33 | Mint the beacon plus a token of another name | reject | `attacks.g03_create_mints_an_extra_name` | Rejected |
| 34 | Send the new beacon outside the script | reject | `glide.create_fails_when_beacon_leaves_the_script` | Rejected |
| 35 | Datum names another lot id | reject | `glide.create_fails_with_wrong_lot_id` | Rejected |
| 36 | Lot datum as a hash (unreadable terms) | reject | `attacks.g07_create_with_hashed_datum` | Rejected |
| 37 | Lot that sells beacons / is priced in beacons | reject | `attacks.g04_create_lot_selling_beacons`, `attacks.g05_create_lot_priced_in_beacons` | Rejected |
| 38 | Junk token inside a new lot | reject | `glide.create_fails_with_junk_token_in_lot` | Rejected |
| 39 | Bad terms (floor above start, etc.) | reject | `glide.create_fails_with_bad_terms` | Rejected |
| 40 | Lot smaller than one tranche | reject | `glide.create_fails_when_smaller_than_one_tranche` | Rejected |
| 41 | Create a lot in someone else's name (no signature) | reject | `glide.create_fails_without_seller_signature`, `attacks.g08_create_signed_by_someone_else` | Rejected |
| 42 | Create for a script seller that did not run (no withdraw-0) | reject | `attacks.g06_create_for_script_seller_without_withdrawal` | Rejected |

### Cancel

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 43 | Cancel someone else's lot | reject | `glide.cancel_fails_for_anyone_else`, `attacks.h01_cancel_by_buyer_while_paused` | Rejected |
| 44 | Cancel and keep the beacon | reject | `glide.cancel_fails_keeping_the_beacon` | Rejected |
| 45 | Cancel a script seller's lot without the script running | reject | `glide.cancel_fails_for_script_seller_without_withdrawal` | Rejected |
| 46 | Pause the protocol to trap sellers | cancel still works | `glide.cancel_works_while_paused` | Allowed by design |

### Settings and the operator

| # | Attack | Expected | Test | Status |
|---|---|---|---|---|
| 47 | Bring a forged Settings UTxO with a look-alike NFT (fee 0) | reject | `attacks.a01_fill_with_forged_settings_nft` | Rejected |
| 48 | Real NFT, datum that is not Glide settings | reject | `attacks.a02_fill_with_malformed_settings_datum` | Rejected |
| 49 | Fill or create with no Settings reference input | reject | `glide.fill_fails_without_settings`, `attacks.a03_create_without_settings` | Rejected |
| 50 | Fill or create while paused | reject | `glide.fill_fails_when_paused`, `glide.create_fails_when_paused` | Rejected |
| 51 | Operator sets a 100% fee | buyer owes only 1% | `attacks.b01_operator_fee_is_capped_at_100_bps` | Allowed by design (capped) |
| 52 | Operator sets a negative fee | treated as 0 | `attacks.b02_negative_fee_is_zero` | Allowed by design (clamped) |
| 53 | Fee paid in the wrong asset | reject | `attacks.b04_fee_paid_in_the_wrong_asset` | Rejected |
| 54 | Leave the fee out | reject | `glide.fill_fails_when_fee_is_missing` | Rejected |

### Griefing (found in self-review, fixed in v3)

| # | Attack | Expected | Test | Result |
|---|---|---|---|---|
| 55 | A buyer re-creates the lot exactly but hangs a large reference script on it, so every later fill and the seller's cancel pay the reference-script fee | reject | `attacks.e04_continuation_with_reference_script`, live: *Weigh the lot down* | Rejected since v3 |
| 56 | A lot is created with a reference script on it | reject | `attacks.e05_create_with_reference_script` | Rejected since v3 |

Nothing in this group could steal funds: the value, datum and address were
already pinned. It could only make the lot dearer to use. Both tests fail
against the v2 validator (we ran them against it to be sure the hole was
real) and pass against v3.

No attack in rows 1–54 succeeded against v2 or v3. Rows 55–56 got through v2;
v3 (`d10f4377ab3282bcf188ea9b4a50c5c3442b4977d718a03763ae3e91`) refuses them,
in `aiken check` and live on preprod.

## Self-review findings

What reviewing our own code turned up after the first deployment, and what we
did about each.

| Finding | Severity | Status |
|---|---|---|
| `continues()` did not check the continuing lot's `reference_script`, and Create did not check the new lot's: a buyer could grief a lot by making it expensive to spend (rows 55–56) | Low: no funds at risk, but every later user pays more | **Fixed in v3**: both outputs must carry no reference script. Redeployed on preprod and the full proof re-run on v3 ([PROOF.md](PROOF.md)) |
| A Smart Wallet seller (the treasury) is authorised through a stateless withdrawal, so the spending-window check runs only if the withdrawal is in the transaction; Glide calls `is_authorized`, which requires it | Informational | Covered by `attacks.g06_create_for_script_seller_without_withdrawal`; documented in [spec/glide.md](../spec/glide.md) |
| One lot is one UTxO, so two buyers in the same block contend and one transaction fails | Known limit | Not a bug: nothing is lost and the loser rebuilds. The routed buy spreads a large order over several lots ([BENCHMARK.md](BENCHMARK.md)) |

Reported upstream: the library's stateless delegated spenders (for example `lovelace_spending_limit`) also pass
their withdraw-0 inside a permissionless `Deposit`, so a contract that treats "this script ran" as "the wallet
approved" can be satisfied by anyone. Glide uses the stateful `spending_window` script as the treasury's seller
for this reason. Filed as
[contracts-library #150](https://github.com/input-output-hk/contracts-library/issues/150).


## Operator powers

The operator is whoever can update the contracts-library Settings UTxO. On
preprod that is one key, separate from every seller and buyer, and every
change waits a **one-hour apply delay** after it is proposed.

| The operator can | The operator cannot |
|---|---|
| Pause new lots and fills | Stop a seller from cancelling |
| Set the fee anywhere in 0–1% (higher values are capped on-chain) | Charge more than 1%, or charge the seller |
| Change the fee address for future fills | Move, change or take any lot or payment |
| Change parameters after the 1 h delay | Change them instantly: users see it coming and can cancel first |

On mainnet the Settings authorisation can be a multisig or the
contracts-library DAO instead of one key.

## Known limits (not bugs)

These are in [`spec/glide.md`](../spec/glide.md) too.

- **Contention.** A lot is one UTxO. Two buyers in the same block conflict and
  one transaction fails. The loser rebuilds; nothing is lost.
- **Script payout addresses.** Payments carry the lot's out-ref as inline
  datum. A seller whose `payout` is a script must use one that accepts that
  datum, or the proceeds are stuck. A key address always works.
- **Min-ADA.** Each payment and fee output must meet the ledger minimum, so
  very small fills cost proportionally more.
- **One mint redeemer per transaction.** A transaction cannot create one lot
  and close another.
- **Funds sent to the script without a datum** cannot be spent by anyone.
  Funds with a lot-shaped datum but no beacon can be taken back by the
  `seller` that datum names.
- **Front-running.** A lot's price is public and falls over time. Buyers race
  for the best price, as in any Dutch auction. That is the mechanism, not a
  leak.

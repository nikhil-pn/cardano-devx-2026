# Glide: Dutch-auction block desk

## Overview

A **seller** with a large block of an asset (ADA, or any native token) wants to
convert it into another asset (typically a stablecoin) without dumping it into
an AMM pool in one go. They open a **lot**: the block is locked at the `glide`
script with a datum that fixes the terms. The asking price slides linearly from
`price_start` at `start_time` down to `price_floor` at `end_time`, and stays at
the floor after that.

Any **buyer** can **fill** any slice of a lot at the current price. The payment
goes straight to the seller's payout address in the same transaction, together
with a small protocol fee. The rest of the lot stays on chain, unchanged except
for what was sold. The seller can **cancel** at any time and take back what is
left.

An **operator** governs three protocol parameters through a Settings instance of
the [contracts-library](https://github.com/input-output-hk/contracts-library)
(beta): a pause switch, a fee in basis points, and the fee address. Pausing
stops new lots and fills. It never stops a cancel: sellers can always leave.

## Actors

| Actor    | Role |
|----------|------|
| Seller   | Opens a lot (signs creation), receives every payment, may cancel. A key, or a script such as a contracts-library Smart wallet or DAO (authorised by withdraw-0). |
| Buyer    | Anyone. Spends a lot with `Fill`, pays the seller and the fee, keeps the bought asset. |
| Operator | Owns the Settings instance: launches it and proposes/applies parameter changes. |

## Assets

- **Lot beacon**: one token per lot under the `glide` policy (policy id = the
  `glide` script hash). Its name is `blake2b_224(cbor.serialise(seed))`, where
  `seed` is an output reference spent by the creating transaction, so names
  never repeat. The beacon marks genuine lots and makes them easy to index.
- **Sell asset**: what the lot sells (ADA or a token).
- **Buy asset**: what buyers pay with (on preprod, the test stablecoin `tUSD`).
- **Settings NFT**: identifies the Settings UTxO (contracts-library, typed
  variant).
- **tUSD** (test only): an open mint policy, `test_usd`, used as a stand-in
  stablecoin on devnet and preprod. Never used on mainnet.

## Prices

Prices are integers: units of `buy` per `price_denom` units of `sell`. For an
ADA lot priced in a 6-decimal stablecoin, `price_denom = 1_000_000` and a price
of `450_000` means 0.45 stablecoin per ADA.

```
price(t) = price_start - vested_quantity(price_start - price_floor, start_time, end_time, t)
payment  = ceil(amount * price(t) / price_denom)
fee      = ceil(payment * min(max(fee_bps, 0), 100) / 10_000)
```

`vested_quantity` is the contracts-library linear-vesting schedule (floored,
0 at or before the start, the full amount at or after the end). Using it for
the price drop gives a curve that never rises, never leaves
`[price_floor, price_start]`, and rounds in the seller's favour. Payments and
fees are rounded up. `t` is the **lower bound of the transaction's validity
range**: the ledger only accepts the transaction at or after that time, and the
price only falls with time, so a buyer can never pay less than the price at the
moment the transaction lands.

## Validators

One script, `glide`, with a `mint` purpose (the beacon policy) and a `spend`
purpose (the lot validator). Both share one hash.

Parameters:
- `settings_policy: PolicyId`, `settings_token_name: AssetName`: which Settings
  instance to read.

Settings value (`ProtocolSettings`, read from the reference input holding the
settings NFT):

```
ProtocolSettings { params: GlideParams { paused: Bool, fee_bps: Int, fee_address: Address } }
```

`fee_bps` is clamped on chain to `[0, 100]` (at most 1%), whatever the operator
sets.

Lot datum (inline):

```
LotDatum {
  seller: Credential,      -- who may cancel; must authorise creation
  payout: Address,         -- receives every payment and, on close, the leftovers
  sell: Asset, buy: Asset, -- Asset { policy: PolicyId, name: AssetName }
  price_start: Int, price_floor: Int, price_denom: Int,
  start_time: Int, end_time: Int,  -- POSIX ms
  min_tranche: Int,        -- smallest fill, except the one taking the remainder
  lot_id: AssetName,       -- the beacon's name
}
```

**Available** in a lot: for an ADA lot, its lovelace minus a fixed reserve of
3 ADA (`ada_lot_reserve`), which keeps the UTxO above min-ADA and goes back to
the seller on close; for a token lot, the quantity of the sell token.

### `mint` redeemer: `Create { seed } | Burn`

| Redeemer | Must hold |
|----------|-----------|
| `Create { seed }` | Settings not paused. `seed` is spent. Exactly one token of this policy is minted, named `beacon_name(seed)`. The output holding it pays to this script's payment credential (any stake part), with an inline `LotDatum` whose `lot_id` is that name. The terms are well formed: `price_denom > 0`, `price_floor > 0`, `price_start >= price_floor`, `end_time > start_time`, `min_tranche > 0`, `sell != buy`, neither asset uses the glide policy. The lot holds only ADA, the sell asset and its beacon. Available `>= min_tranche`. The lot output carries no reference script. The `seller` credential authorises the transaction. |
| `Burn` | Every quantity of this policy in the mint is negative. |

### `spend` redeemer: `Fill { amount } | Cancel`

The datum must decode as a `LotDatum`.

| Redeemer | Must hold |
|----------|-----------|
| `Cancel` | The `seller` credential authorises the transaction (a key signs; a script runs as a withdraw-0). If the input holds its beacon, the beacon is burned. **Settings are not read.** |
| `Fill { amount }` | Settings not paused. The input holds its beacon. The validity range has a finite lower bound `t`. `0 < amount <= available`, and `amount >= min_tranche` unless it takes the whole remainder. Outputs to `payout` whose inline datum is this input's output reference hold at least `payment` of `buy` (plus, on the final fill, everything left in the lot except the beacon). Outputs to `fee_address` with the same datum hold at least `fee` of `buy` (when `payout == fee_address`, one sum must cover both). **Partial fill**: the output holding the beacon has the same address as the input, the identical datum, and a value of exactly the input's value minus `amount` of `sell`, and no reference script; this lot's beacon is not minted or burned. **Final fill**: the beacon is burned. |

## Transactions

### Launch Settings (operator)
Contracts-library `launchParts`, with the value
`ProtocolSettings { params: { paused: False, fee_bps, fee_address } }`.
Changes go through `propose` then `apply` after the configured delay.

### Create a lot (seller)
- Inputs: the seed (any seller UTxO), funding.
- Reference inputs: Settings UTxO.
- Mint: `+1` beacon, redeemer `Create { seed }`.
- Outputs: the lot (script payment credential + the seller's stake key, so
  ADA in a lot keeps its delegation), inline `LotDatum`.
- Required signer: the seller key (or the seller script's withdraw-0).

### Fill (buyer)
- Inputs: the lot (`Fill { amount }`), buyer funding.
- Reference inputs: Settings UTxO.
- Validity: from `t` (the off-chain code uses the start of the current slot,
  so the quote shown to the buyer is exactly what the script checks).
- Outputs: payment to `payout` tagged with the lot's out-ref; fee to
  `fee_address` with the same tag; on a partial fill, the continuing lot.
- Mint: on the final fill, `-1` beacon (`Burn`).

### Cancel (seller)
- Inputs: the lot (`Cancel`).
- Mint: `-1` beacon (`Burn`).
- Required signer: the seller key.
- No Settings reference input is needed.

## Invariants

1. **Exit**: a seller can always cancel a lot, in any protocol state. Nothing
   the operator does can lock a seller's funds. (`cancel_works_while_paused`)
2. **Paid in full**: every unit that leaves a lot through `Fill` is paid for at
   no less than the price at the time the transaction lands, rounded up, to the
   seller's payout address. (`prop_exact_payment_always_accepted`,
   `fill_fails_when_underpaid`, `fill_fails_claiming_a_later_time_than_allowed`,
   `prop_seller_never_gets_less_than_floor`)
3. **No double counting**: a payment output counts only for the lot whose
   out-ref it carries, so one payment cannot settle two lots in one
   transaction. (`fill_fails_reusing_another_lots_payment`,
   `fill_fails_when_payment_is_untagged`)
4. **Lot integrity**: a partial fill cannot change the terms, the address
   (payment or stake part), or take anything beyond what it pays for.
   (`fill_fails_when_terms_change`, `fill_fails_when_lot_moves`,
   `fill_fails_when_lot_is_skimmed`, `fill_fails_taking_more_than_available`)
5. **Bounded fee**: the fee is at most 1% of the payment, whatever the Settings
   say.
6. **Genuine lots**: a beacon exists only in a well-formed lot its seller
   agreed to; it is burned when the lot closes or is cancelled. A lot-shaped
   UTxO without a beacon cannot be filled.
7. **Closing returns everything**: the final fill sends the seller the payment
   and every leftover (the ADA reserve, or the token lot's min-ADA).
   (`fill_final_fails_keeping_the_reserve`)
8. **No griefing weight**: a lot output never carries a reference script, at
   create or on a partial fill, so nobody can make a lot dearer to fill or
   cancel. Added in v3 after a self-review. (`e04_continuation_with_reference_script`,
   `e05_create_with_reference_script`)

## Threat model and limits

- **Operator power.** The operator can pause fills and new lots, change the fee
  within 0–1%, and redirect future fees. It cannot touch lots, cancel them, or
  stop cancels. In the preprod deployment the operator is one key, separate
  from every seller and buyer, and every change waits a one-hour apply delay
  after it is proposed, so users see it coming and can cancel first. The
  Settings authorisation accepts any contracts-library credential, so on
  mainnet the operator can be a multisig or the library's DAO instead.
- **Time.** Buyers choose the lower bound of their validity range, but can only
  pick a time at or before the moment their transaction is accepted, which can
  only make them pay more.
- **Contention.** A lot is one UTxO, so two buyers filling the same lot in the
  same block conflict and one transaction fails; the loser rebuilds against the
  new lot. Sellers who expect heavy demand can split a block into several lots.
- **One mint redeemer per transaction.** A transaction cannot both create a lot
  and burn another lot's beacon. Create and close in separate transactions.
- **Min-ADA on payments.** When `buy` is ADA, tiny fills whose payment is below
  the ledger's minimum output fail; sellers should pick `min_tranche`
  accordingly.
- **Script payout addresses.** Payments to the seller carry the lot's out-ref
  as their inline datum (that tag is what stops double satisfaction). A seller
  whose `payout` is a script must use a script that accepts outputs with that
  datum; a key address always works.
- **Fee outputs and min-ADA.** A fee above zero is its own output at the fee
  address, so when `buy` is ADA the ledger's minimum output (about 1 ADA) sets
  a floor on every fill's cost. Small fills pay proportionally more; batching
  fees per block is future work.
- **Script sellers and smart wallets.** `is_authorized` accepts a script
  seller when a withdrawal from that script is in the transaction. A
  contracts-library Smart Wallet cannot be the seller directly: its validator
  has no withdraw handler. Its stateless delegated spenders are unsafe as
  sellers too: they approve any transaction that spends the wallet UTxO,
  including a permissionless `Deposit`, which would let anyone cancel the lot
  and take its value, since `Cancel` does not fix where the value goes. The
  safe choice is a stateful spender whose state only a members-signed `Spend`
  can move (`spending_window`); that is what the preprod treasury uses.
  Treasury lots must not pay out to the wallet address, because an output
  there without the wallet NFT can never be spent.
- **Funds sent without a valid datum** to the script address cannot be spent
  by anyone. Funds with a lot-shaped datum but no beacon can be recovered by the
  `seller` named in that datum (cancel without a burn).
- **Contracts-library is pre-release and not audited**, nor is this code.

## Off-chain

`off-chain/src/glide.ts` mirrors every formula above (`priceAt`, `paymentFor`,
`feeFor`, `effectiveFeeBps`, `availableIn`, `beaconName`) and builds the three
transactions. `beaconName` is checked against the on-chain function by
`beacon_name_matches_off_chain`. Lots are discovered by their beacon policy.

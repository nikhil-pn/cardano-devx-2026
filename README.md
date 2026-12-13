<div align="center">

<img src="docs/images/glide-mark.svg" width="64" alt="Glide's dotted pixel mark" />

# Glide

**Sell ADA in big blocks, at a price that slides.**

A Dutch-auction block desk on Cardano. The price starts high and falls to the seller's floor;<br />
anyone buys any slice at the price of the moment, and the seller is paid in the same transaction.<br />
No pool, so a big sale does not crash the price. The seller can always take the rest back, even while the protocol is paused.

**[Open the app](https://glide.exprmnts.fun)** · **[Watch the 66 s video](https://youtu.be/stwbIUHGoTc)** · [For judges: one page](JUDGE.md) · [On-chain proof](docs/PROOF.md) · [Security and 56 attacks](docs/SECURITY.md) · [Benchmark](docs/BENCHMARK.md) · [Spec](spec/glide.md) · [Pitch deck](pitch/Glide-pitch.pdf)

[![ci](https://github.com/nikhil-pn/cardano-devx-2026/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nikhil-pn/cardano-devx-2026/actions/workflows/ci.yml)
[![Cardano preprod](https://img.shields.io/badge/Cardano-preprod_live-0033ad)](docs/PROOF.md)
[![Aiken checks](https://img.shields.io/badge/aiken-578_checks_·_0_errors-2ea44f)](on-chain/)
[![Attacks](https://img.shields.io/badge/attacks-56_tested_·_all_refused-2ea44f)](docs/SECURITY.md)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

</div>

> [!IMPORTANT]
> **In one minute** ([JUDGE.md](JUDGE.md) has each criterion with its evidence):
> - **Live on preprod with three separate wallets** (operator, seller, buyer) and a fourth seller that is a **contracts-library Smart Wallet treasury**. Glide is on its **third deployment (v3)**, after our own review found and fixed a griefing gap; the full proof was re-run on v3 (8 transactions, plus 19 on v2 kept as history) in [PROOF.md](docs/PROOF.md).
> - **One transaction buys across many lots**, cheapest first: up to **16 buy-outs or 12 partial fills** per transaction ([benchmark](docs/BENCHMARK.md)). Every payment carries its lot's out-ref, so one payment can never count for two lots.
> - **Try to break it, live:** the app builds an honest buy of the live lot plus **16 attacks** and asks a preprod node to run the real validator. The honest buy passes; all 16 are refused. Nothing is signed or sent.
> - **56 attacks** in the Aiken suite, each one a test that must fail ([SECURITY.md](docs/SECURITY.md)); 578 checks, 0 errors; CI on every push. A [self-review findings](docs/SECURITY.md#self-review-findings) table lists what we found in our own code and what we fixed.
> - **Upstream:** building the treasury seller found that a Smart Wallet's stateless spender passes in a permissionless deposit, so it must not be used as a seller credential; Glide uses the stateful `spending_window` instead, and we filed it as [contracts-library #150](https://github.com/input-output-hk/contracts-library/issues/150).
> - **Built on the toolkit:** `cardano-init` scaffold, contracts-library **Settings** (pause, fee, fee address, 1 h apply delay), **`vesting/linear`** for the price curve, **`authorization`** for key or script sellers, and the **Smart Wallet** as a treasury seller.

<p align="center">
<a href="https://youtu.be/stwbIUHGoTc"><img src="https://i.ytimg.com/vi/stwbIUHGoTc/maxresdefault.jpg" width="720" alt="Glide in 66 seconds: watch the explainer on YouTube" /></a><br />
<sub><a href="https://youtu.be/stwbIUHGoTc">Glide in 66 seconds</a> · animated explainer with an AI voice (ElevenLabs)</sub>
</p>

![Glide's market: the live best-priced lot beside "Buy ADA in blocks, at a price that slides."](docs/images/market.jpg)

<p align="center">
<a href="#glide-in-30-seconds">In 30 seconds</a> ·
<a href="#try-it">Try it</a> ·
<a href="#how-it-works">How it works</a> ·
<a href="#what-glide-adds">What Glide adds</a> ·
<a href="#preprod-deployment">Live on preprod</a> ·
<a href="#contracts-library-usage">contracts-library</a> ·
<a href="#tests">Tests</a> ·
<a href="#limits">Limits</a>
</p>

## Glide in 30 seconds

- **The problem.** Selling a big block of ADA on a DEX means one large swap into a thin pool. In November 2025 one holder swapped 14.4M ADA into a stablecoin in one transaction and lost about $6M to price impact.
- **The fix.** A seller locks the block in a *lot* with a start price, a floor and an end time. The price falls in a straight line. Arbitrageurs, market makers and DCA buyers take slices whenever the price suits them. There is no pool, so there is no price impact.
- **The guarantees.** The seller is paid in the same transaction as every buy. The price is read at the transaction's earliest valid time and every rounding favours the seller. The fee is capped at 1% on chain. Pausing the protocol stops new lots and buys, never a seller's cancel. ADA for sale keeps its stake key, so it keeps earning rewards.
- **Who it is for.** Treasuries, DAOs, funds, SPOs and long-term holders converting ADA to stablecoins; the preprod run includes a contracts-library Smart Wallet treasury selling through Glide.

**Team:** Exprmnts — Nikhil P N ([@nikhil-pn](https://github.com/nikhil-pn)), solo.

## Try it

1. Open **https://glide.exprmnts.fun** and paste a free preprod key from [Demeter](https://demeter.run) (Blockfrost-compatible; it stays in your browser). The live lots load.
2. Press **Run the attacks** under *Try to break it*: 16 attacks against the live lot, each refused by a preprod node. No wallet needed.
3. Connect a preprod wallet (Lace, Eternl), get test tUSD from the **Faucet** tab, and **Buy** a slice, or use **Buy across lots** to fill several lots in one transaction. **Sell** opens your own lot; **My lots** cancels it.

From a terminal, the same things: `just test` (everything, with a devnet run), `just -f off-chain/Justfile break-it` (the attack table against preprod), `just -f off-chain/Justfile route 100` (a routed buy).

<p align="center">
<img src="docs/images/landing.jpg" width="62%" alt="The landing page: one-line pitch, an animated example lot and how a sale works" />
<img src="docs/images/phone.jpg" width="20%" alt="The landing page on a phone" />
</p>

## Why

Selling a large position on a DEX means one big swap into an AMM pool. The price impact of a
single large order can cost the seller far more than any fee. In November 2025 one holder swapped
14.4M ADA into a stablecoin in a single transaction through a thin pool and lost about $6M
([Cointelegraph](https://cointelegraph.com/news/cardano-holders-loses-6-million-from-stablecoin-swap)). Treasuries, funds, SPOs and long-term holders
who need to convert ADA into stablecoins face the same problem at smaller sizes.

A Dutch auction turns the problem around. The seller states the most they hope for and the least
they will take. The price drops with time, and buyers (arbitrageurs, market makers, DCA buyers)
take slices whenever the price suits them. There is no pool, so there is no price impact; the
seller is paid at the price of the moment, every time.

## How it works

```
price
  |  start ●
  |         ‾‾‾‾‾‾‾---___
  |                      ‾‾‾‾---___
  |                                ‾‾‾● floor ─────────────
  +----------------------------------------------------------> time
        start_time                   end_time
```

- **Create.** The seller mints a unique *beacon* token into the lot. The beacon policy checks
  that the terms are sane, that the lot holds only the block and the beacon, and that the named
  seller signed. ADA in a lot keeps the seller's stake key, so it keeps earning rewards and keeps
  its vote while it waits.
- **Fill.** Any buyer spends the lot with `Fill { amount }`. The script prices the fill at the
  transaction's validity start, checks that the seller's payout address received the payment
  (rounded up) and the fee address received the fee, both tagged with the lot's output reference
  so one payment can never be counted twice. A partial fill must recreate the lot with the same
  terms and exactly the unsold remainder; the final fill burns the beacon and returns every
  leftover to the seller.
- **Cancel.** The seller (a key, or a script such as a contracts-library Smart wallet or DAO via
  withdraw-0) takes the lot back and burns the beacon. Cancel never reads the protocol settings,
  so no protocol state can trap a seller's funds.
- **Protocol settings.** A contracts-library Settings instance holds the pause switch, the fee
  (basis points, capped at 1% on chain) and the fee address. Changes go through the library's
  propose → apply flow.

The full specification, with invariants and a threat model, is in [`spec/glide.md`](spec/glide.md).

## What Glide adds

### Buy across lots in one transaction
`just -f off-chain/Justfile route 120 [max_price]`, or **Buy across lots** on the Market tab, splits one order across the cheapest open lots. Each lot is spent with its own `Fill` and paid through its own tagged seller and fee outputs; lots bought out close together under one `Burn`, lots bought in part carry on with the same terms. The validator did not change: every lot still checks only its own payment, which is exactly why this is safe. On preprod, [`88dbc2bc…`](https://preprod.cardanoscan.io/transaction/88dbc2bc53065122385ccb07aac8edf91b259b4c095e085baabdeac2c6e9123c) bought 120 ADA from two lots at an average of 0.7893 tUSD/ADA. One transaction fits up to **16 buy-outs or 12 partial fills** before the memory limit ([docs/BENCHMARK.md](docs/BENCHMARK.md)); the app caps a route at 4 lots (about 17% of the limit) and refuses to sign if the route got more than 0.5% dearer since it was shown.

<p align="center"><img src="docs/images/lots.jpg" width="88%" alt="Buy across lots above the open lots on preprod" /></p>

### A treasury sells through Glide (contracts-library Smart Wallet)
A DAO or treasury can diversify ADA into stablecoins without dumping it. `just -f off-chain/Justfile treasury-init` launches a contracts-library **Smart Wallet** whose members (M-of-N) are read from its own Settings instance, with two delegated spender scripts: a per-spend ADA limit (150 ADA) and a spending window. The window script is the lot's seller credential, so every create or cancel is a members-signed wallet `Spend`, at most 150 ADA, at most once per window. On preprod the treasury opened two lots, another key bought part of one, the treasury cancelled the other, and the proceeds went back into the wallet ([PROOF.md](docs/PROOF.md); on v3 it opened a lot and another key bought 20 ADA of it).

Getting this right took care. The Smart Wallet itself has no withdraw handler, so it cannot be a seller; its *stateless* spenders approve any transaction that spends the wallet UTxO, including a permissionless deposit, so making one the seller would let anyone cancel the treasury's lot and take the ADA. Glide uses the *stateful* spending-window script, whose state only a members-signed `Spend` can move. The reasoning is in the [spec](spec/glide.md#threat-model-and-limits).

### Try to break it, against the live contract
The Market tab builds an honest buy of the live lot and 16 attacks: underpaying the seller, skipping or shrinking the fee, an untagged payment, one payment for two lots, taking ADA from the lot, lowering the floor, rewriting the start price, redirecting the payout, changing the seller, buying below the minimum slice, carrying off or burning the beacon, weighing the lot down with a reference script, leaving out the time, hiding the Settings. A Cardano preprod node evaluates each one against the real Glide validator (Ogmios v6 through the provider). The honest buy passes and all 16 are refused; nothing is signed or sent. From a terminal: `just -f off-chain/Justfile break-it` prints the same table and writes [`docs/break-it.json`](docs/break-it.json).

<p align="center"><img src="docs/images/break-it.jpg" width="70%" alt="Try to break it: honest buy accepted, every attack refused by a preprod node" /></p>

### 56 attacks in the test suite
Every attack we could think of is an Aiken test that must fail: forged Settings, fee abuse, payment tricks, amount games, continuation tricks (junk tokens, swapped stake key, dropped datum, a reference script hung on the lot), fake lots, beacon-policy abuse, cancels by the wrong party, time games. 26 were already covered by the validator tests; 30 more are in [`on-chain/validators/attacks.ak`](on-chain/validators/attacks.ak), each next to a control transaction that passes, so a failure comes from the attack and not a broken fixture. The full table is in [docs/SECURITY.md](docs/SECURITY.md).

## Pitch

The business case (who sells, who buys, fee revenue scenarios) is in [`pitch/Glide-pitch.pdf`](pitch/Glide-pitch.pdf).

## contracts-library usage

| Library piece | Where Glide uses it |
|---------------|--------------------|
| Settings (typed, `@contracts-library/meshjs`) | Protocol parameters: pause, fee, fee address; read on chain as a reference input with `settings/utils.get_settings_datum`. |
| `vesting/linear.vested_quantity` | The price curve: the price drop is the linear vesting schedule applied to `start − floor`, so it is floored, monotone and bounded. |
| `authorization.is_authorized` | Who may create and cancel a lot: a key signature or a script credential via withdraw-0. |
| `common.addressToData` / `credentialToData` | Off-chain datum encoding. |

## Preprod deployment

See [`deployments/preprod.json`](deployments/preprod.json) for the full record.

| Item | Value |
|------|-------|
| Glide v3 script hash (beacon policy id) | `d10f4377ab3282bcf188ea9b4a50c5c3442b4977d718a03763ae3e91` |
| Lot address (v3, no stake part) | `addr_test1wrgs7smh4veg90833r4fkjjschp5g26fwlt33gphvwhraygdwv58m` |
| Glide v2 (retired: no reference-script check) | `79712650538fb67c43b96e591371dcd47265581f2f03ba5755ad3f50` |
| Settings NFT policy id | `f0132a6e2664f55beca9b3646b4f16330db8e2a39f027761077a34b2` |
| Settings address | `addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud` |
| tUSD policy id (test stablecoin) | `def68337867cb4f1f95b6b811fedbfcdd7780d10a95cc072077088ea` |
| Operator (fee address, 1 h apply delay) | `addr_test1qr2hv2e4xdqhrqumvldpl5wcen6xj8m4ne65m28mxeys9gyfp6njxgf3nnrafgjfm43zwx0feaxjddl25ke760rypeysq2mfc2` |
| Seller | `addr_test1qpqyz0sq3ahh3n4c87k53c32q5fd8k4k7nlh9xt0layv7gljfun8mwnfuef4m0mqv8u4plyd07ufzcmczyekgz524npqprt5qs` |
| Buyer | `addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj` |

The whole lifecycle on **v3**, with three separate wallets and the treasury (view on
[Cardanoscan](https://preprod.cardanoscan.io)):

| Step | Transaction |
|------|-------------|
| Open lot A: 500 ADA, 0.80 → 0.60 tUSD/ADA over 3 days (seller) | [`335e62ae…64d6b854`](https://preprod.cardanoscan.io/transaction/335e62aebbabde09759df4ba4e61e18e869aad131b6d9718993f5f8f64d6b854) |
| Open lot B: 100 ADA (seller) | [`d37a36c9…4a3f0f4b`](https://preprod.cardanoscan.io/transaction/d37a36c91a1da89ae58144259b6ee6fcb0ced143f262817f354309054a3f0f4b) |
| Open lot C: 60 ADA, 0.78 → 0.70 (seller) | [`a54b6d14…82ca5ddd`](https://preprod.cardanoscan.io/transaction/a54b6d14b71a03417143a45594ca56111b7fd598e052050e0477cf2e82ca5ddd) |
| Buy 50 ADA from lot A at 0.7999; seller and operator paid in the same tx (buyer) | [`c8ee2c87…8c93b577`](https://preprod.cardanoscan.io/transaction/c8ee2c87c379303e79d0e4cac5ce322d4ec6d6b3a58d94deb5f32e968c93b577) |
| Routed buy: 120 ADA in one tx, lot C bought out + 60 ADA of lot A (buyer) | [`d7e89fca…bbea0527`](https://preprod.cardanoscan.io/transaction/d7e89fca6a52f70cde369e10e64a16966c77f4344edc0db94f12840cbbea0527) |
| Cancel lot B; 100 ADA back, beacon burned (seller) | [`8fd1f990…d65abcd4`](https://preprod.cardanoscan.io/transaction/8fd1f990ba87c0b029611f2a12e1514174eaf95772ff870b14c14f5ed65abcd4) |
| Treasury Smart Wallet opens a 100 ADA lot | [`7e11d942…aee1d321`](https://preprod.cardanoscan.io/transaction/7e11d942f24d3a32bc3ea1b6873d2173434cf65c956b352976ff584baee1d321) |
| Another key buys 20 ADA from the treasury's lot | [`5808bc1e…6270f22f`](https://preprod.cardanoscan.io/transaction/5808bc1ea117cb5d7951b7b5521d4393e96c899dcb1ecf2d6d3a00616270f22f) |

Lot A (`543d0e976ebac79f39030b58a4e5116b8a229541a187335f302e026a`, 390 ADA left) and the treasury's
lot stay open until 16 Dec 2026, so the web app shows live lots to buy from. Settings, tUSD and the
19 v2 transactions (lifecycle, routed buy, treasury setup) are in [docs/PROOF.md](docs/PROOF.md#v2-history),
with a one-line Koios command to check every hash.

**Hosted web app:** https://glide.exprmnts.fun (paste your own free preprod key from
[Demeter](https://demeter.run); it stays in your browser).

## Run it

Prerequisites: [`just`](https://just.systems), [Aiken](https://aiken-lang.org) v1.1.24, Node 22+,
and for the devnet test [Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).

```bash
just build       # on-chain blueprint, then the off-chain library
just test        # Aiken tests, off-chain unit tests, then a devnet end-to-end run
just frontend    # the web app on preprod (see frontend/README.md)
```

`just test` starts a throwaway Yaci devnet and runs the whole lifecycle with three wallets:
launch Settings, open a lot, buy a slice, pause (a fill is refused while a cancel still goes
through), unpause, buy the rest, and check that the beacon is burned and every payment landed.

### CLI (off-chain)

Copy `off-chain/.env.example` to `off-chain/.env.local` and set a preprod `DEMETER_API_KEY` or
`BLOCKFROST_PROJECT_ID`, plus a test wallet `MNEMONIC`. The root `.env` already sets `CARDANO_NETWORK=preprod`.

```bash
just -f off-chain/Justfile settings-init 25      # operator: launch Settings, 25 bps fee
                                                 # (also writes deployments/preprod.json)
just -f off-chain/Justfile mint-usd 1000         # test stablecoin
just -f off-chain/Justfile create 1000 0.50 0.40 60
just -f off-chain/Justfile lots
just -f off-chain/Justfile fill <lot_id> 100
just -f off-chain/Justfile cancel <lot_id>
just -f off-chain/Justfile pause                 # cancels still work
```

## Tests

- **On-chain (Aiken):** unit tests for every rule in the spec (creation, fills, double
  satisfaction, fees, closing, cancelling, script sellers) and property tests (the price never
  leaves `[floor, start]`, never rises, an exact payment is always accepted, the seller never gets
  less than the floor).
- **Off-chain (Vitest):** the TypeScript maths matches the Aiken tests number for number; datum
  round trips; the beacon name matches the on-chain hash.
- **Devnet (Yaci DevKit):** the end-to-end run above.

- **Attacks:** 56 attacks as tests that must fail ([SECURITY.md](docs/SECURITY.md)), and 16 of them run live against the preprod node by `break-it`.
- **Routed buy and treasury:** planner unit tests, a three-lot routed buy in the devnet run, and treasury builder tests.

Last full `just test` run (13 Dec 2026, on the v3 validator, Aiken v1.1.24, Node 24, Yaci DevKit 0.12): **578 Aiken checks,
0 errors** (83 of them Glide's own: 39 validator, 32 attack, 12 price maths); **54 off-chain unit tests**
(23 Glide, 5 Settings, 16 attack builders, 10 treasury); and the **devnet lifecycle test**, which now
includes a routed buy across three lots (about 7 minutes). CI runs the Aiken checks, the unit tests and
the frontend build on every push. If something on your machine already listens on port 8090 (the devnet's
`cardano-submit-api` default), run `YACI_SUBMIT_API_PORT=8099 just test`.

## Layout

```
on-chain/    Aiken: validators/glide.ak (beacon policy + lot validator), lib/glide/lot.ak (price maths),
             lib/protocol_settings.ak (Settings reader), validators/test_usd.ak (test stablecoin)
off-chain/   MeshJS: src/glide.ts (builders, routed buy, maths, discovery), src/settings.ts, src/cli.ts,
             src/attacks.ts (try to break it), src/treasury.ts (Smart Wallet seller), scripts/ (bench, break-it)
devnet/      Yaci DevKit lifecycle for `just test`
frontend/    Web app (preprod)
spec/        Protocol specification
docs/        PROOF.md (preprod txs), SECURITY.md (attacks), BENCHMARK.md (lots per tx), images/
pitch/       Pitch deck (Glide-pitch.pdf and its HTML source)
blueprint/   CIP-57 blueprint (build output)
```

## Limits

- One lot is one UTxO: two buyers filling the same lot in the same block conflict, and one of
  them rebuilds. Sellers expecting heavy demand can split a block across several lots, and a
  routed buy fills many lots in one transaction.
- The hosted app needs a provider key from each visitor (free at Demeter); there is no backend.
- Seller payments carry the lot's out-ref as an inline datum. A script `payout` address must
  accept that datum; a key address always works.
- With ADA as the payment asset, the fee output must meet the ledger's minimum (about 1 ADA), so
  very small fills cost proportionally more.
- tUSD is an open test token; mainnet use would price lots in a real stablecoin (USDM, USDA, iUSD).
- Neither this code nor the contracts-library (pre-release) has been audited.

## AI usage

Glide was built by Nikhil P N working with an AI coding agent (Claude Code). What the agent wrote,
what the human decided, how each part was checked and where the agent was wrong are in
[AI_USAGE.md](AI_USAGE.md).

## License

Apache-2.0

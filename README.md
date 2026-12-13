# Glide

**Sell a large block of ADA (or any token) over time, at a price that slides down until someone takes it.**

Glide is a Dutch-auction block desk on Cardano. A seller locks a block in a *lot*. The asking
price starts high and falls in a straight line to a floor over a time window the seller picks.
Anyone can buy any slice of the lot at the current price, and the payment lands in the seller's
wallet in the same transaction. The seller can take the rest back at any time, even if the
protocol is paused.

Built for the Cardano DevX Hackathon 2026 on the `cardano-init` stack (Aiken, MeshJS, Yaci
DevKit) with IOG's contracts-library.

**Team:** Exprmnts — Nikhil P N ([@nikhil-pn](https://github.com/nikhil-pn)).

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
| Glide script hash (beacon policy id) | `79712650538fb67c43b96e591371dcd47265581f2f03ba5755ad3f50` |
| Lot address (no stake part) | `addr_test1wpuhzfjs2w8mvlzrh9h9jym3mn28ye2cruhs8wjh2kkn75qwzyxj8` |
| Settings NFT policy id | `f0132a6e2664f55beca9b3646b4f16330db8e2a39f027761077a34b2` |
| Settings address | `addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud` |
| tUSD policy id (test stablecoin) | `def68337867cb4f1f95b6b811fedbfcdd7780d10a95cc072077088ea` |
| Operator (fee address, 1 h apply delay) | `addr_test1qr2hv2e4xdqhrqumvldpl5wcen6xj8m4ne65m28mxeys9gyfp6njxgf3nnrafgjfm43zwx0feaxjddl25ke760rypeysq2mfc2` |
| Seller | `addr_test1qpqyz0sq3ahh3n4c87k53c32q5fd8k4k7nlh9xt0layv7gljfun8mwnfuef4m0mqv8u4plyd07ufzcmczyekgz524npqprt5qs` |
| Buyer | `addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj` |

The whole lifecycle on preprod, with three separate wallets (view on
[Cardanoscan](https://preprod.cardanoscan.io)):

| Step | Transaction |
|------|-------------|
| Mint 5,000 tUSD (seller) | [`9138bb78…d39ddd4b`](https://preprod.cardanoscan.io/transaction/9138bb7801120c57ee9c8773774961d1efa1c4f60fbe804d096b8d58d39ddd4b) |
| Launch Settings (operator: 25 bps fee, 1 h apply delay) | [`930e5b51…77b871d6`](https://preprod.cardanoscan.io/transaction/930e5b51cb378a45be696ca5efba1741c6099b63c2eb0fa24cfc3ab577b871d6) |
| Open lot A: 500 ADA, 0.80 → 0.60 tUSD/ADA over 3 days (seller) | [`eaa455a6…5512eadd`](https://preprod.cardanoscan.io/transaction/eaa455a6fbfe453c840db132c60d49d66fb6bc20a088390462c5aa805512eadd) |
| Open lot B: 100 ADA (seller) | [`7d2f443c…a6a37c14`](https://preprod.cardanoscan.io/transaction/7d2f443c691ba22b88ec92bee0d1db4f5a758cd73c07de8af7d17d97a6a37c14) |
| Open lot C: 40 ADA over 2 hours (seller) | [`ebfc7f08…fbf515c1`](https://preprod.cardanoscan.io/transaction/ebfc7f080becdd1c4e0310657807dc02385376c34975d34fb6e91f6dfbf515c1) |
| Buy 50 ADA from lot A at 0.7999; seller and operator paid in the same tx (buyer) | [`fa16ac68…f5097aff`](https://preprod.cardanoscan.io/transaction/fa16ac68323a4bf8ee8fb22546c3c4fbd6f2cfd37fe56a4e1654c047f5097aff) |
| Buy all of lot C; beacon burned, lot closed (buyer) | [`9dac6d47…d17e4d97`](https://preprod.cardanoscan.io/transaction/9dac6d47716b48329de596160d83848026caf281155fb8b3920dda8bd17e4d97) |
| Cancel lot B; 100 ADA back, beacon burned (seller) | [`55ef60f1…081d5d5b`](https://preprod.cardanoscan.io/transaction/55ef60f1fac85bf07f4cdce2d6a54bec59e6e85b18f1e83ec7b9219a081d5d5b) |

Lot A (`aa3af7d4dded34758749101cd64e1680e3d6e185de7c7fc42e7f3800`) stays open until 16 Dec 2026,
so the web app shows a live lot to buy from.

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

Last full `just test` run (13 Dec 2026, Aiken v1.1.24, Node 24, Yaci DevKit 0.12): 546 Aiken
checks with 0 errors (51 of them Glide's own: 39 validator, 12 price maths), 19 off-chain unit
tests, and the devnet lifecycle test (about 6.5 minutes), all passing.

## Layout

```
on-chain/    Aiken: validators/glide.ak (beacon policy + lot validator), lib/glide/lot.ak (price maths),
             lib/protocol_settings.ak (Settings reader), validators/test_usd.ak (test stablecoin)
off-chain/   MeshJS: src/glide.ts (builders, maths, discovery), src/settings.ts, src/cli.ts
devnet/      Yaci DevKit lifecycle for `just test`
frontend/    Web app (preprod)
spec/        Protocol specification
pitch/       Pitch deck (Glide-pitch.pdf and its HTML source)
blueprint/   CIP-57 blueprint (build output)
```

## Limits

- One lot is one UTxO: two buyers filling the same lot in the same block conflict, and one of
  them rebuilds. Sellers expecting heavy demand can split a block across several lots.
- Seller payments carry the lot's out-ref as an inline datum. A script `payout` address must
  accept that datum; a key address always works.
- With ADA as the payment asset, the fee output must meet the ledger's minimum (about 1 ADA), so
  very small fills cost proportionally more.
- tUSD is an open test token; mainnet use would price lots in a real stablecoin (USDM, USDA, iUSD).
- Neither this code nor the contracts-library (pre-release) has been audited.

## AI usage

This project was built with the help of an AI coding assistant (Claude), which wrote much of the
code, tests and documentation under the team's direction. Design decisions, review and
submission are the team's.

## License

Apache-2.0

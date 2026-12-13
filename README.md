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
| Glide script hash (beacon policy id) | `c8765053c99e898906813156c8f7fae6b406f0c5f227c0e9e9abfd86` |
| Lot address (no stake part) | `addr_test1wry8v5znex0gnzgxsyc4dj8hltntgphschez0s8fax4lmpssy75rr` |
| Settings NFT policy id | `7d9f016000f4976d74e07b756a4bd85751c9b3fd29078e39662b29a6` |
| Settings address | `addr_test1wp7e7qtqqr6fwmt5upah26jtmpt4rjdnl55s0r3evc4jnfsvh2k9s` |
| tUSD policy id (test stablecoin) | `def68337867cb4f1f95b6b811fedbfcdd7780d10a95cc072077088ea` |

Transactions on preprod (view on [Cardanoscan](https://preprod.cardanoscan.io)):

| Step | Transaction |
|------|-------------|
| Launch Settings (25 bps fee) | [`339f67c6…ad4cce54`](https://preprod.cardanoscan.io/transaction/339f67c6fe1b5a93ba8ae238cc045fd86765665bd0615e457a2aa693ad4cce54) |
| Mint 5,000 tUSD | [`9138bb78…d39ddd4b`](https://preprod.cardanoscan.io/transaction/9138bb7801120c57ee9c8773774961d1efa1c4f60fbe804d096b8d58d39ddd4b) |
| Open a lot: 500 ADA, 0.80 → 0.60 tUSD/ADA over 3 days | [`e23ed883…ec7a6e51`](https://preprod.cardanoscan.io/transaction/e23ed8838c6d7c41199ef7f9b5f05721194cb959c446ce8d531ec973ec7a6e51) |
| Buy 50 ADA from that lot at 0.7999 (seller paid, fee paid) | [`c85effb4…bad0fd84`](https://preprod.cardanoscan.io/transaction/c85effb4b769526982121fff1dd711b6c90f2857bcf1597337731d79bad0fd84) |

The demo lot (`efa48ae2ada90b1ae57e0f5e869f6c846bdc0e6ff7105ae47b7c9e32`) stays open until
16 Dec 2026, so the web app shows a live lot to buy from.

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
`BLOCKFROST_PROJECT_ID`, plus a test wallet `MNEMONIC`. Set `CARDANO_NETWORK=preprod` in `.env`.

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
- tUSD is an open test token; mainnet use would price lots in a real stablecoin (USDM, USDA, iUSD).
- Neither this code nor the contracts-library (pre-release) has been audited.

## AI usage

This project was built with the help of an AI coding assistant (Claude), which wrote much of the
code, tests and documentation under the team's direction. Design decisions, review and
submission are the team's.

## License

Apache-2.0

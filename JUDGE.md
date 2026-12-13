# JUDGE.md: the judging criteria, and where the evidence is

Everything below runs on Cardano **preprod**. Nothing here needs a wallet or a key: the hosted app at
https://glide.exprmnts.fun reads the chain through a small server-side forwarder ([`hosting/`](hosting/README.md)),
and a visitor can still paste their own [Demeter](https://demeter.run) key. A 66-second explainer is on
[YouTube](https://youtu.be/stwbIUHGoTc).

**Glide in one line:** a Dutch-auction block desk. A seller locks a block of ADA; the price slides
from a start price to a floor; anyone buys any slice at the price of the moment, and the seller is
paid in the same transaction.

## Technical execution

| Claim | Evidence |
|---|---|
| One multi-purpose Aiken validator: beacon policy + lot spend (`Fill`, `Cancel`) | [`on-chain/validators/glide.ak`](on-chain/validators/glide.ak), [spec](spec/glide.md#validators) |
| Price read at the transaction's earliest valid time; payment and fee rounded up, the price drop rounded down: rounding never favours the buyer | [spec: Prices](spec/glide.md#prices), property tests in `glide.ak` |
| A partial fill re-creates the lot with the same address (stake key included), the same datum byte for byte, and exactly the unsold rest | `glide.ak`, "Robbing the lot" in [SECURITY.md](docs/SECURITY.md#robbing-the-lot) |
| **Routed buy:** one transaction buys across many lots, with no validator change | `off-chain/src/glide.ts` (`planRoute`, `routeFill`), preprod tx [`88dbc2bc…`](https://preprod.cardanoscan.io/transaction/88dbc2bc53065122385ccb07aac8edf91b259b4c095e085baabdeac2c6e9123c) |
| Measured limits: **16 buy-outs or 12 partial fills** per transaction (memory binds first) | [docs/BENCHMARK.md](docs/BENCHMARK.md), `just -f off-chain/Justfile bench-route` |
| No backend: the app finds lots by their beacon token and rebuilds every transaction from chain data | [`frontend/`](frontend/), hosted at https://glide.exprmnts.fun |

## Innovation

- **Selling a block over time, with a floor, with no pool.** Cardano's DEXes price a large order against a pool's own reserves; Glide lets buyers come to a falling price instead, so the size of the sale does not move it.
- **Composable by design.** Every payment carries its lot's out-ref as an inline datum, so lots can be filled together in one transaction (the routed buy) and next to other contracts, without a single-lot rule.
- **Treasury-ready.** A contracts-library Smart Wallet sells through Glide under M-of-N control, with a per-spend limit and a spending window. Working out which of its scripts can safely be a seller found a real trap (below, under Security).
- **Stake stays put.** ADA for sale keeps the seller's stake key, so it keeps earning rewards and keeps its governance vote while it waits.

## Completion

| Required | Where |
|---|---|
| `cardano-init` project, `just build` and `just test` pass | CI badge in the [README](README.md); last full run in [README: Tests](README.md#tests) |
| Deployed to preprod, addresses recorded | [`deployments/preprod.json`](deployments/preprod.json), [`deployments/preprod-treasury.json`](deployments/preprod-treasury.json) |
| Lifecycle with separate wallets | On v3 (current): 8 transactions with operator, seller, buyer and a treasury Smart Wallet; plus 19 on v2, kept as history: [docs/PROOF.md](docs/PROOF.md) |
| Hosted frontend | https://glide.exprmnts.fun (landing, market, buy, buy across lots, sell, my lots, faucet, try to break it) |
| Spec, pitch | [`spec/glide.md`](spec/glide.md), [`pitch/Glide-pitch.pdf`](pitch/Glide-pitch.pdf) |

## Security

- **56 attacks**, each an Aiken test that must fail, each beside a control that passes: [docs/SECURITY.md](docs/SECURITY.md).
- **We reviewed our own deployment and fixed what we found.** A buyer could hang a reference script on a lot to make later fills dearer (griefing, no funds at risk). v3 refuses it, was redeployed, and the whole proof was re-run on v3. The [self-review findings](docs/SECURITY.md#self-review-findings) table lists each finding and its status.
- **16 attacks run live** against the preprod node from the app (*Try to break it*) and from `just -f off-chain/Justfile break-it`: honest buy accepted, all 16 refused ([`docs/break-it.json`](docs/break-it.json)).
- **Double satisfaction:** a payment counts only for the lot whose out-ref it carries; "one payment for two lots" is refused live and in the suite.
- **The operator's powers are bounded:** the fee is capped at 1% on chain, Settings changes wait one hour (propose → apply), and pause never blocks a cancel, because `Cancel` does not read Settings.
- **Smart-wallet sellers:** the wallet's stateless spenders approve any transaction that spends the wallet UTxO, including a permissionless deposit, so using one as a seller would let anyone cancel a treasury's lot and take the ADA. Glide uses the stateful spending-window script instead ([spec](spec/glide.md#threat-model-and-limits)).
- **Not audited.** Neither Glide nor the pre-release contracts-library has been audited; the README lists the known limits.

## Tools (cardano-init + contracts-library)

| Piece | How Glide uses it |
|---|---|
| `cardano-init` | The scaffold: Aiken + MeshJS + Yaci DevKit, wired through the blueprint and `.env`; `just build/test/clean` kept intact |
| contracts-library **Settings** | Pause, fee, fee address; read on chain as a reference input; changes by propose → apply with a 1 h delay |
| **`vesting/linear.vested_quantity`** | The price curve: floored, monotone, bounded |
| **`authorization.is_authorized`** | Sellers can be a key or a script (withdraw-0) |
| **Smart Wallet** | A treasury seller on preprod, with its spending-limit and spending-window scripts |
| **@contracts-library/meshjs** | Settings launch/propose/apply and the Smart Wallet builders off chain |
| **Yaci DevKit** | The devnet lifecycle in `just test`, including a three-lot routed buy |

Feedback to the library: building the treasury seller showed that a Smart Wallet's stateless spender also passes
in a permissionless deposit, so it is not safe as an authorization credential for another contract. We filed it
upstream as [contracts-library #150](https://github.com/input-output-hk/contracts-library/issues/150), with a docs
or code fix suggested.

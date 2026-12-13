# Glide on preprod: proof

Every transaction below is on the Cardano **preprod** test network. Each was
built, signed and submitted by the Glide CLI (`off-chain/src/cli.ts`), and the
CLI checked it on-chain before printing its hash. All of them were re-checked
through the public Koios API on 13 Dec 2026 and had at least 9 confirmations.

Full deployment record: [`deployments/preprod.json`](../deployments/preprod.json).

**Glide is on its third deployment (v3).** v3 adds one check after a
self-review: a lot output may not carry a reference script, at create or on a
partial fill (see [SECURITY.md, self-review findings](SECURITY.md#self-review-findings)).
v3 uses the same Settings, wallets and tUSD as v2, and the whole proof was run
again on v3. The v2 transactions are kept below as history.

## Deployment

| What | Value |
|---|---|
| Glide v3 script hash (also the beacon policy) | `d10f4377ab3282bcf188ea9b4a50c5c3442b4977d718a03763ae3e91` |
| Lot address (v3) | [`addr_test1wrgs7smh4veg90833r4fkjjschp5g26fwlt33gphvwhraygdwv58m`](https://preprod.cardanoscan.io/address/addr_test1wrgs7smh4veg90833r4fkjjschp5g26fwlt33gphvwhraygdwv58m) |
| Glide v2 (retired, history only) | `79712650538fb67c43b96e591371dcd47265581f2f03ba5755ad3f50` at `addr_test1wpuhzfjs2w8mvlzrh9h9jym3mn28ye2cruhs8wjh2kkn75qwzyxj8` |
| Settings NFT policy | `f0132a6e2664f55beca9b3646b4f16330db8e2a39f027761077a34b2` (name `settings`) |
| Settings address | [`addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud`](https://preprod.cardanoscan.io/address/addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud) |
| Test stablecoin (tUSD) policy | `def68337867cb4f1f95b6b811fedbfcdd7780d10a95cc072077088ea` |
| Fee | 25 bps, paid to the operator; changes wait a 1 h apply delay |

The lot address is the Glide script hash with the testnet script-address
header (`70` + `d10f4377…3e91`), so anyone can confirm the two match by
decoding the bech32 address.

## Wallets

Three separate wallets, so no step is a self-trade.

| Role | Address |
|---|---|
| Operator (Settings key, fee address) | `addr_test1qr2hv2e4xdqhrqumvldpl5wcen6xj8m4ne65m28mxeys9gyfp6njxgf3nnrafgjfm43zwx0feaxjddl25ke760rypeysq2mfc2` |
| Seller | `addr_test1qpqyz0sq3ahh3n4c87k53c32q5fd8k4k7nlh9xt0layv7gljfun8mwnfuef4m0mqv8u4plyd07ufzcmczyekgz524npqprt5qs` |
| Buyer | `addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj` |

## v3: the full proof, re-run

| # | Step | What it proves | Tx |
|---|---|---|---|
| 1 | Seller opens lot A: 500 ADA, 0.80 → 0.60 tUSD/ADA over 3 days | Create: beacon minted, Settings read, no reference script on the lot | [`335e62ae…64d6b854`](https://preprod.cardanoscan.io/transaction/335e62aebbabde09759df4ba4e61e18e869aad131b6d9718993f5f8f64d6b854) |
| 2 | Seller opens lot B: 100 ADA, same curve | Create | [`d37a36c9…4a3f0f4b`](https://preprod.cardanoscan.io/transaction/d37a36c91a1da89ae58144259b6ee6fcb0ced143f262817f354309054a3f0f4b) |
| 3 | Seller opens lot C: 60 ADA, 0.78 → 0.70 over 3 days | Create (a cheaper lot for the route) | [`a54b6d14…82ca5ddd`](https://preprod.cardanoscan.io/transaction/a54b6d14b71a03417143a45594ca56111b7fd598e052050e0477cf2e82ca5ddd) |
| 4 | Buyer fills 50 ADA from lot A at 0.799891 | Partial fill: 39.99455 tUSD to the seller + 0.099987 fee in the same tx; lot re-created minus exactly 50 ADA | [`c8ee2c87…8c93b577`](https://preprod.cardanoscan.io/transaction/c8ee2c87c379303e79d0e4cac5ce322d4ec6d6b3a58d94deb5f32e968c93b577) |
| 5 | Buyer buys 120 ADA across two lots in **one** transaction | Routed buy: lot C bought out (beacon burned) + 60 ADA of lot A; 94.7907 tUSD + 0.236977 fee, average 0.789923 | [`d7e89fca…bbea0527`](https://preprod.cardanoscan.io/transaction/d7e89fca6a52f70cde369e10e64a16966c77f4344edc0db94f12840cbbea0527) |
| 6 | Seller cancels lot B | Cancel: 100 ADA back, beacon burned, Settings not read | [`8fd1f990…d65abcd4`](https://preprod.cardanoscan.io/transaction/8fd1f990ba87c0b029611f2a12e1514174eaf95772ff870b14c14f5ed65abcd4) |
| 7 | **Treasury opens a lot**: 100 ADA, 0.80 → 0.60 over 3 days | Script seller (contracts-library Smart Wallet) on v3 | [`7e11d942…aee1d321`](https://preprod.cardanoscan.io/transaction/7e11d942f24d3a32bc3ea1b6873d2173434cf65c956b352976ff584baee1d321) |
| 8 | Operator buys 20 ADA from the treasury's lot at 0.799973 | Fill of a script seller's lot; 15.99946 tUSD to the treasury payout | [`5808bc1e…6270f22f`](https://preprod.cardanoscan.io/transaction/5808bc1ea117cb5d7951b7b5521d4393e96c899dcb1ecf2d6d3a00616270f22f) |

Lot A (`543d0e976ebac79f39030b58a4e5116b8a229541a187335f302e026a`, 390 ADA left)
and the treasury's lot (`393f878ede77e13e0cf5d2dbbfb4db5c5f9a8b0b103b3dc35606ea4e`,
80 ADA left) stay open until 16 Dec 2026, so you can buy from them yourself.

**Try to break it on v3:** `just -f off-chain/Justfile break-it` built an honest
buy of lot A and 16 attacks, including the new *Weigh the lot down*
(reference-script griefing). A preprod node accepted the honest buy and refused
all 16 ([`docs/break-it.json`](break-it.json)). Nothing was signed or sent.

## v2 history

v2 (`79712650…3f50`) was retired for the reference-script gap above. Its
transactions stay on-chain and are listed here unchanged.

### v2 lifecycle

| # | Step | What it proves | Tx |
|---|---|---|---|
| 1 | Mint 5,000 tUSD (seller) | The buyer will pay in a native token, not just ADA | [`9138bb78…d39ddd4b`](https://preprod.cardanoscan.io/transaction/9138bb7801120c57ee9c8773774961d1efa1c4f60fbe804d096b8d58d39ddd4b) |
| 2 | Launch Settings (operator: 25 bps, 1 h delay) | Protocol parameters live in a contracts-library Settings UTxO held by a separate operator | [`930e5b51…77b871d6`](https://preprod.cardanoscan.io/transaction/930e5b51cb378a45be696ca5efba1741c6099b63c2eb0fa24cfc3ab577b871d6) |
| 3 | Open lot A: 500 ADA, 0.80 → 0.60 tUSD/ADA over 3 days | Create: one beacon minted from a spent seed, lot at the script with its terms inline | [`eaa455a6…5512eadd`](https://preprod.cardanoscan.io/transaction/eaa455a6fbfe453c840db132c60d49d66fb6bc20a088390462c5aa805512eadd) |
| 4 | Open lot B: 100 ADA | A second, independent lot | [`7d2f443c…a6a37c14`](https://preprod.cardanoscan.io/transaction/7d2f443c691ba22b88ec92bee0d1db4f5a758cd73c07de8af7d17d97a6a37c14) |
| 5 | Open lot C: 40 ADA over 2 hours | A short auction, to show a full buy-out | [`ebfc7f08…fbf515c1`](https://preprod.cardanoscan.io/transaction/ebfc7f080becdd1c4e0310657807dc02385376c34975d34fb6e91f6dfbf515c1) |
| 6 | Buyer fills 50 ADA from lot A at 0.7999 | Partial fill: seller and operator paid in the same tx, lot re-created minus exactly 50 ADA | [`fa16ac68…f5097aff`](https://preprod.cardanoscan.io/transaction/fa16ac68323a4bf8ee8fb22546c3c4fbd6f2cfd37fe56a4e1654c047f5097aff) |
| 7 | Buyer buys all of lot C | Final fill: beacon burned, the 3 ADA reserve back to the seller, lot closed | [`9dac6d47…d17e4d97`](https://preprod.cardanoscan.io/transaction/9dac6d47716b48329de596160d83848026caf281155fb8b3920dda8bd17e4d97) |
| 8 | Seller cancels lot B | Cancel: 100 ADA back, beacon burned, without reading Settings | [`55ef60f1…081d5d5b`](https://preprod.cardanoscan.io/transaction/55ef60f1fac85bf07f4cdce2d6a54bec59e6e85b18f1e83ec7b9219a081d5d5b) |

v2 lot A (`aa3af7d4dded34758749101cd64e1680e3d6e185de7c7fc42e7f3800`) is
still on-chain at the v2 address; the app and CLI now read v3.

### v2 new features

The routed buy and the treasury seller, on v2.

| # | Step | What it proves | Tx |
|---|---|---|---|
| 9 | Seller opens a 60 ADA lot, 0.78 → 0.70 over 3 days | Create (a second seller lot for the route) | [`c205ac11…831db9dd`](https://preprod.cardanoscan.io/transaction/c205ac11964dc0362fb151108b016e4dcd25e02499d4f94ef0a19c98831db9dd) |
| 10 | Seller opens an 80 ADA lot, 0.82 → 0.72 over 3 days | Create | [`e6e006cc…679ca8d2`](https://preprod.cardanoscan.io/transaction/e6e006cc5a1004b2f6dc2113f1c72c73b1129a512a4d2649a325e01a679ca8d2) |
| 11 | Buyer buys 120 ADA across two lots in **one** transaction | Routed buy: two Fill spends, each paid through its own tagged seller and fee outputs; the 60 ADA lot is bought out (beacon burned), lot A keeps 390 ADA; average 0.7893 tUSD/ADA | [`88dbc2bc…c6e9123c`](https://preprod.cardanoscan.io/transaction/88dbc2bc53065122385ccb07aac8edf91b259b4c095e085baabdeac2c6e9123c) |
| 12 | Operator launches the treasury's M-of-N config Settings | contracts-library Smart Wallet setup | [`ee21b454…18c65d77`](https://preprod.cardanoscan.io/transaction/ee21b454ac16cfe8c85325aa98e1dce202b461ae8ba85c074a158c6d18c65d77) |
| 13 | Mint the treasury Smart Wallet and register its spender scripts | Spending limit (150 ADA per spend) and spending window (3 min) | [`56978af9…ba0115a0`](https://preprod.cardanoscan.io/transaction/56978af9e1491836fe8e362a3c1fdf2e2bb2355191e1cc4384a8461fba0115a0) |
| 14 | Deposit 300 ADA into the treasury |  | [`c2785ce3…d843d933`](https://preprod.cardanoscan.io/transaction/c2785ce392b45d11c1a79341c5b8bba5994737bfba1fbee530060491d843d933) |
| 15 | **Treasury opens a lot**: 100 ADA, 0.80 → 0.60 over 3 days | Script seller: the smart wallet's spending-window script authorises through withdraw-0, so the members signed | [`51c8ef51…85d31329`](https://preprod.cardanoscan.io/transaction/51c8ef5121ce2719919192e0a3cc40544ddc69d4b6dcd530f39adff085d31329) |
| 16 | Another key buys 20 ADA from the treasury's lot | Fill of a script seller's lot; 15.99918 tUSD paid to the payout | [`2a3f4aef…ecc9e111`](https://preprod.cardanoscan.io/transaction/2a3f4aef39fa9ab550d40416eb0a64c42e898d8745072599ca6a6c55ecc9e111) |
| 17 | Treasury opens a 20 ADA lot |  | [`5070cae4…239460a1`](https://preprod.cardanoscan.io/transaction/5070cae453fce52b944e706c54d0377a83ccb1aaea184842d15f0e42239460a1) |
| 18 | **Treasury cancels** that lot | Script seller cancel; beacon burned | [`c56b61ef…96be9080`](https://preprod.cardanoscan.io/transaction/c56b61ef5f2480ab70b0572acf86a1e9e99062b8c59755e746922cc796be9080) |
| 19 | Proceeds deposited back into the treasury | 23 ADA and 15.99918 tUSD | [`b0d01073…e98de7df`](https://preprod.cardanoscan.io/transaction/b0d01073ae265fd66d947f98575e2c84fe5eb87b7c841ce43cbfb713e98de7df) |

Treasury Smart Wallet: `addr_test1wphtfru84zxlu9alx3r52rvawazjm4lxxmy3wghqjmjdfscnzgadr` (script hash `6eb48f87a88dfe17bf3447450d9d77452dd7e636c91722e096e4d4c3`); the Glide seller credential is its spending-window script `6e95b2ef8f5799abca18662e72b6bbdd29cf1c7952f78e2b76749ea4`. Full record: [`deployments/preprod-treasury.json`](../deployments/preprod-treasury.json).

## Verify it yourself

You need no key for these.

**Is every transaction confirmed?** Ask Koios (free, public):

```bash
curl -s -X POST https://preprod.koios.rest/api/v1/tx_status \
  -H 'Content-Type: application/json' \
  -d '{"_tx_hashes":[
    "9138bb7801120c57ee9c8773774961d1efa1c4f60fbe804d096b8d58d39ddd4b",
    "930e5b51cb378a45be696ca5efba1741c6099b63c2eb0fa24cfc3ab577b871d6",
    "eaa455a6fbfe453c840db132c60d49d66fb6bc20a088390462c5aa805512eadd",
    "7d2f443c691ba22b88ec92bee0d1db4f5a758cd73c07de8af7d17d97a6a37c14",
    "ebfc7f080becdd1c4e0310657807dc02385376c34975d34fb6e91f6dfbf515c1",
    "fa16ac68323a4bf8ee8fb22546c3c4fbd6f2cfd37fe56a4e1654c047f5097aff",
    "9dac6d47716b48329de596160d83848026caf281155fb8b3920dda8bd17e4d97",
    "55ef60f1fac85bf07f4cdce2d6a54bec59e6e85b18f1e83ec7b9219a081d5d5b"]}'
```

Each entry should show `num_confirmations` above zero.

**Is the deployed script the one in this repo?** Build it and compare:

```bash
just build                      # writes blueprint/plutus.json
```

The blueprint holds the unparameterised script. The preprod hash above is that
script with the Settings NFT policy and name (from `deployments/preprod.json`)
applied as parameters; the off-chain code does the same step in
`off-chain/src/glide.ts`.

**What lots are open right now?** With a free preprod key in
`off-chain/.env.local`:

```bash
CARDANO_NETWORK=preprod just -f off-chain/Justfile lots
```

Or open the lot address on Cardanoscan and look for UTxOs carrying a token of
policy `d10f4377…3e91`: each one is a live v3 lot.

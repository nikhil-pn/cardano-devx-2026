# Glide on preprod: proof

Every transaction below is on the Cardano **preprod** test network. Each was
built, signed and submitted by the Glide CLI (`off-chain/src/cli.ts`), and the
CLI checked it on-chain before printing its hash. All of them were re-checked
through the public Koios API on 13 Dec 2026 and had between 31 and 130
confirmations.

Full deployment record: [`deployments/preprod.json`](../deployments/preprod.json).

## Deployment

| What | Value |
|---|---|
| Glide script hash (also the beacon policy) | `79712650538fb67c43b96e591371dcd47265581f2f03ba5755ad3f50` |
| Lot address | [`addr_test1wpuhzfjs2w8mvlzrh9h9jym3mn28ye2cruhs8wjh2kkn75qwzyxj8`](https://preprod.cardanoscan.io/address/addr_test1wpuhzfjs2w8mvlzrh9h9jym3mn28ye2cruhs8wjh2kkn75qwzyxj8) |
| Settings NFT policy | `f0132a6e2664f55beca9b3646b4f16330db8e2a39f027761077a34b2` (name `settings`) |
| Settings address | [`addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud`](https://preprod.cardanoscan.io/address/addr_test1wrcpx2nwyej02klv4xekg660zcesmw8z5w0syampqaarfvsdl7dud) |
| Test stablecoin (tUSD) policy | `def68337867cb4f1f95b6b811fedbfcdd7780d10a95cc072077088ea` |
| Fee | 25 bps, paid to the operator; changes wait a 1 h apply delay |

The lot address is the Glide script hash with the testnet script-address
header (`70` + `79712650…3f50`), so anyone can confirm the two match by
decoding the bech32 address.

## Wallets

Three separate wallets, so no step is a self-trade.

| Role | Address |
|---|---|
| Operator (Settings key, fee address) | `addr_test1qr2hv2e4xdqhrqumvldpl5wcen6xj8m4ne65m28mxeys9gyfp6njxgf3nnrafgjfm43zwx0feaxjddl25ke760rypeysq2mfc2` |
| Seller | `addr_test1qpqyz0sq3ahh3n4c87k53c32q5fd8k4k7nlh9xt0layv7gljfun8mwnfuef4m0mqv8u4plyd07ufzcmczyekgz524npqprt5qs` |
| Buyer | `addr_test1qphkqac3j0cfw6j8566xwk0u72ugqq8nqkpgegze564lpx258l3xa4flgy345na0ajprxl8zpz0tpm90eqctkt2gdf5s2rxcuj` |

## The lifecycle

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

Lot A (`aa3af7d4dded34758749101cd64e1680e3d6e185de7c7fc42e7f3800`) stays open
until 16 Dec 2026, so you can buy from it yourself.

## New features

<!-- Rows for the routed multi-lot buy and the smart-wallet (treasury) seller
     go here once their preprod txs are final. Same columns as above. -->

| # | Step | What it proves | Tx |
|---|---|---|---|
| 9 | _routed buy across several lots in one tx_ | _to be filled_ | _pending_ |
| 10 | _lot opened by a contracts-library smart wallet (treasury seller)_ | _to be filled_ | _pending_ |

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
policy `79712650…3f50`: each one is a live lot.

# Glide frontend

A browser app for Glide on preprod: browse open lots with a live price, buy a slice, open and
cancel your own lots, and mint the test stablecoin. It is a thin UI over the off-chain library in
`../off-chain` (`GlideContract`, `quoteFill`, `fill`, `createLot`, `cancel`, `listLots`,
`mintTestUsd`); every transaction is built by that library and signed by your CIP-30 wallet.

## Run

From the repo root:

```bash
just frontend
```

This builds the off-chain library (`off-chain/dist`), installs the frontend's dependencies if
needed, and starts the Vite dev server on http://localhost:5173 (the next free port if that one is
taken). It needs Node 22+ and `just`.

Other recipes, from `frontend/`: `just build` (type-check + production build into `dist/`),
`just test` (type-check), `just clean`.

What it needs to show anything:

1. **A deployment file.** The app reads the protocol's Settings deployment from
   `deployments/preprod.json` at the repo root, at build/dev-server start:
   `{ "network": "preprod", "settings": { "seedUtxo": { "txHash", "outputIndex" }, "authKeyHash", "applyDelay" } }`.
   Other fields are ignored. Without the file the app says Glide is not deployed yet.
2. **A Blockfrost-compatible provider key**, from `.env.local` (below) or pasted into the app.
3. **A CIP-30 wallet** (Eternl, Lace, ...) set to preprod, for anything that signs. Without one
   you can still browse.

## Configuration

Copy `.env.example` to `.env.local` (git-ignored). All variables are optional.

| Variable | Meaning |
|----------|---------|
| `VITE_DEMETER_API_KEY` | Demeter key; used as `https://<key>.cardano-preprod.blockfrost-m1.demeter.run/api/v0`. |
| `VITE_BLOCKFROST_PROJECT_ID` | Blockfrost project id for preprod (starts with `preprod`); sent as the `project_id` header to `https://cardano-preprod.blockfrost.io/api/v0`. |
| `VITE_PROVIDER_URL` | Any Blockfrost-compatible base URL that takes no key (a proxy, or a devnet indexer). Wins over the two keys. |
| `VITE_DEPLOYMENT_FILE` | Path (relative to `frontend/`) of the deployment file to read instead of `../deployments/preprod.json`. |

If none of the provider variables is set, the app asks for a key and keeps it in that browser's
`localStorage` (it can be changed from the error banner if the provider rejects it).

`VITE_*` values are compiled into the JavaScript bundle, so anyone who can load a built copy of the
app can read a key set there. For a shared deployment, leave them empty and let each user paste
their own key.

**Devnet.** Point `VITE_DEPLOYMENT_FILE` at a file with `"network": "devnet"`. The app then reads
the chain through `VITE_PROVIDER_URL`, or else `INDEXER_URL` from the repo's root `.env` (written by
`just -f devnet/Justfile dev`), and derives the devnet's slot clock from it. Browser wallets
generally cannot connect to a local devnet, so this mode is mostly useful for browsing.

## Screens

- **Protocol bar** (always visible): network, whether the protocol is live or paused, the fee in
  basis points (the on-chain clamp to 1% is applied and shown), the fee address, the glide policy
  id and the Settings address, with preprod explorer links. When paused, a red banner says that
  fills and new lots are stopped and that cancels still work.
- **Market**: every open lot that sells ADA. Each card shows the current price, recomputed every
  second from the lot's terms and this computer's clock, a chart of the price schedule (start to
  floor, then flat) with a marker at now, the ADA available, the minimum tranche, the time until
  the price reaches the floor, the seller's payout address and the lot's UTxO on Cardanoscan.
- **Buy** (from a card): enter an amount in ADA or press *All*. A live estimate updates as you
  type. *Get exact quote* calls `quoteFill`, which prices the fill at the chain's current slot,
  the time the transaction's validity range will start at and the time the script prices it at,
  so the quoted price, payment, fee and total are what you sign for. *Sign and buy* builds the
  fill with `fill`, refuses to continue if the rebuilt total is higher than the quote (possible
  only if the fee was changed in between), then asks the wallet to sign and submits.
- **Sell**: amount, start price, floor price (tUSD per ADA, up to 6 decimals), duration in
  minutes or hours, minimum tranche, and whether the lot keeps your stake key (default on). The
  form runs the same checks as the beacon policy (`assertWellFormed`, amount at least one tranche)
  plus a balance check, and previews the price curve. It explains the 3 ADA reserve that every
  ADA lot holds back and returns when the lot closes. The price starts sliding from the moment
  the transaction is built.
- **My lots**: open lots whose seller is the payment key of your wallet's change address (the key
  a lot opened from this app names). *Cancel lot* returns everything left, reserve included, and
  is never disabled by a pause.
- **Faucet**: your ADA and tUSD balances and a button that mints 1,000 tUSD (the open test
  stablecoin; refused on mainnet).
- **Activity**: each transaction's state (building, signing, submitted, confirmed, failed) with a
  link to it. Lots and balances refresh when a transaction is seen on chain, and every 30 seconds.

## Notes and limits

- The wallet is used through plain CIP-30: Mesh's `TxBuilder` takes the wallet's API object as the
  payer, and `BuiltTx.sign` asks it to sign. Transactions are submitted through the provider.
- A CIP-30 wallet reports only testnet or mainnet, not which testnet. The app refuses a mainnet
  wallet; check that yours is on preprod rather than preview.
- The off-chain library is used from its build output, and Mesh is resolved from
  `../off-chain/node_modules`, so there is one copy of Mesh. `buffer`, `process`, `stream`,
  `events` and `util` are mapped to browser packages in `vite.config.ts`.
- The bundle is large (about 3 MB plus the 2.5 MB Scalus evaluator, which Mesh uses to compute
  script budgets locally).

## Theme and fonts

Dark glass theme: a blurred sticky navbar, panels with a two-ring rim (`--shadow-panel`), sunken
input boxes, a bevelled green action button and a dithered band above the footer. All tokens are
CSS variables at the top of `src/styles.css`. On narrow screens the tabs move to a bottom tab bar.
`?tab=sell|mine|faucet` opens a tab directly.

Fonts are self-hosted from Vercel's [Geist](https://github.com/vercel/geist-font) family (Geist,
Geist Mono and Geist Pixel Square / Grid / Line), under the SIL Open Font License 1.1; the licence
is in `src/fonts/OFL-LICENSE.txt`.

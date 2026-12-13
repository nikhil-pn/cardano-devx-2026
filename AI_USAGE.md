# How AI built Glide

Glide was built by Nikhil P N working with an AI coding agent, [Claude Code](https://claude.com/claude-code)
(Anthropic), running in a terminal on our own Linux machine and driven from a phone.

- **Written by the agent:** the Aiken validators and tests, the MeshJS off-chain library and CLI, the devnet
  test, the routed buy, the treasury Smart Wallet seller, the attack builders, the web app, the pitch deck and
  the docs in this repository, during the hackathon's build window.
- **Done by the human:** choosing the hackathon and the idea, the product calls (sell ADA in blocks, never let a
  pause trap a seller, keep the stake key, a hosted app on our own domain), the visual direction, trying each
  version, and every step only a person can do: signing in to GitHub and Demeter, solving the faucet captcha,
  and submitting the entry.
- **Commits:** made by the agent in small, one-concern steps, under the owner's git name with a `Co-Authored-By` line.
- **Copied, not written:** the `cardano-init` scaffold (gift-card example, Justfiles, devnet wiring), the
  contracts-library Aiken package and `@contracts-library/meshjs`, and the Geist / Geist Pixel fonts (OFL,
  licence in `frontend/src/fonts/`).

Nothing in Glide calls a model at run time. The validator, the off-chain code and the app are deterministic.

## How the idea was picked
The owner ran two idea-picking methods before any code: rules and judging criteria first, then research on the
organiser's goals, Cardano pain points and existing projects, then ideas scored by independent review agents,
one per judging lens. The starting fact was the November 2025 swap where 14.4M ADA went through a thin pool for
about $6M of price impact. "Glide", a Dutch-auction block desk, scored highest; the reviewers' objections
(double satisfaction, rounding, junk tokens in a lot, a pause trapping sellers, fee abuse) became the
validator's rules before it was written.

## How the agent worked
The owner asks in plain words, often voice-typed. The agent reads the library source and docs before using a
piece, writes the spec, then the validator and its tests, then the off-chain code, and proves each step on a
Yaci devnet and then on preprod. For the last day, four coding agents worked in parallel on separate files (the
routed buy, the treasury seller, the attack suite, and *Try to break it*), and the main session reviewed, tested
and committed their work. A fresh agent that was not told what to expect then scored the entry against two rival
entries; its main finding (the reference-script gap) became v3, and its suggestion to report the Smart Wallet trap
became [contracts-library #150](https://github.com/input-output-hk/contracts-library/issues/150).

The [66-second explainer](https://youtu.be/stwbIUHGoTc) was made the same way: the agent wrote the script, voiced
it with ElevenLabs, checked the voice by transcribing it back with Whisper (one line was re-voiced because the
domain came out wrong), animated it as an HTML timeline in the app's own theme with real screenshots, and
rendered it frame by frame in headless Chrome. The numbers on screen are the real preprod transactions.

## How each part was checked
| Part | How it was checked | Where |
|---|---|---|
| Validator rules | Aiken unit and property tests for every rule in the spec | `on-chain/validators/glide.ak` |
| Attacks | 56 attacks, each a test that must fail beside a control that passes. An independent review agent read the validator and found the reference-script gap; the two new tests were run against the old validator first (they got through) and then the fix (refused), and v3 was redeployed | `on-chain/validators/attacks.ak`, [SECURITY.md](docs/SECURITY.md) |
| Live attacks | an honest fill and 16 attacks evaluated by a preprod node against the real validator | `just -f off-chain/Justfile break-it`, [`docs/break-it.json`](docs/break-it.json) |
| Off-chain maths | the TypeScript price and fee maths matched against the Aiken tests number for number | `off-chain/src/glide.test.ts` |
| Whole lifecycle | a devnet run: launch Settings, open, buy, pause (buy refused, cancel allowed), unpause, routed buy across three lots, close | `off-chain/src/glide.integration.test.ts`, `just test` |
| Benchmark | routes of growing size built and evaluated until they hit the ledger's limits; the largest of each kind submitted | [BENCHMARK.md](docs/BENCHMARK.md) |
| On chain | 8 transactions on v3 and 19 on v2, with four separate sellers and buyers; each hash re-checked on Koios | [PROOF.md](docs/PROOF.md) |
| App | headless Chrome screenshots at desktop and phone width after each change, read by eye; the attack panel clicked through | `docs/images/` |
| Every push | CI: Aiken checks, off-chain unit tests, frontend build | `.github/workflows/ci.yml` |

## Where the agent was wrong (and what caught it)
| Mistake | Caught by | Fix |
|---|---|---|
| The first preprod run had one wallet play seller, buyer and operator ("self-trade"), and the Settings apply delay was 0 | an independent review agent scoring the entry | Settings relaunched from a separate operator with a 1 h delay; lifecycle re-run with three wallets |
| The brief for the treasury asked for the Smart Wallet's own script as the seller | the agent reading the library's spec before building | the wallet has no withdraw handler; the stateless spenders would let anyone cancel the lot; the stateful spending-window script is used, and the reason is in the spec |
| The hosted app first opened on a bare "provider needed" form | the owner, on his phone | a landing page with the one-line pitch, an example lot and how a sale works, above the key form |
| The provider form offered Blockfrost first, which no longer gives out keys | trying the hosted site | Demeter first |
| A deploy was first built with a provider key inside the public bundle | Claude Code's own safety check refused the deploy | the bundle is built with no key; with the owner's OK the key went into a Vercel server variable behind a forwarder that allows only Glide's reads, evaluation and submission ([`hosting/`](hosting/README.md)) |

## What the agent did not do
It did not decide what Glide is for or who it serves, solve a human check, or type passwords or codes. Every key
it used is a throwaway preprod key kept outside the repository.

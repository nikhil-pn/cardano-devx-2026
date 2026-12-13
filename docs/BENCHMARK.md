# Routed buy benchmark

How many Glide lots can ONE transaction buy from? Measured on a local Yaci devnet by
`just bench-route` (`off-chain/scripts/bench-route.ts`), with the devnet's protocol limits:
max tx size **16384 bytes**, max **16500000** memory and **10000000000** CPU steps per transaction.

Every row is a real transaction built by `GlideContract.routeFill`: one `Fill` spend per lot, one
tagged seller payment and one tagged fee output per lot, and either a continuing lot output
(partial) or a single `Burn` of every closed beacon (buy-out). The execution units are what
the validator actually used (each redeemer evaluated by Mesh's Scalus evaluator against the
devnet's UTxOs). The largest valid route of each kind was then **submitted and accepted** by the
devnet, so the limit is confirmed by the ledger, not only estimated.

## Result

| Route kind | Lots in one tx | Tx size | Fee | Stopped by |
|---|---:|---:|---:|---|
| Partial fill of every lot | **12** | 13957 B | 2.2355 ADA | memory: 13 lots need 18.4M of 16.5M |
| Buy out every lot (one Burn) | **16** | 11569 B | 2.1611 ADA | memory: 17 lots need 17.4M of 16.5M |

Submitted on the devnet: partial 12 lots, tx `13921292af8e14c8c9e7ca3c821c72951e9ee92ed49d0721d9d03c7aa72f2b48`;
buy-out 16 lots, tx `0378f46df79013d34191f04610ba777bb34cea31ca5b1f8c8edb03cc8827fe22`.
(Devnet transactions; the devnet is thrown away after the run.)

## Partial fill of every lot

| Lots | Tx size, bytes | Fee, ADA | Mem (of limit) | Steps (of limit) | Mem / lot | Steps / lot |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 5827 (36%) | 0.4643 | 566551 (3.4%) | 210929933 (2.1%) | 566551 | 210929933 |
| 2 | 6566 (40%) | 0.5582 | 1275082 (7.7%) | 494750368 (4.9%) | 637541 | 247375184 |
| 3 | 7305 (45%) | 0.6654 | 2124669 (12.9%) | 851114199 (8.5%) | 708223 | 283704733 |
| 4 | 8044 (49%) | 0.7861 | 3116698 (18.9%) | 1280542085 (12.8%) | 779174 | 320135521 |
| 5 | 8783 (54%) | 0.9203 | 4250245 (25.8%) | 1782686920 (17.8%) | 850049 | 356537384 |
| 6 | 9522 (58%) | 1.0678 | 5525772 (33.5%) | 2357722257 (23.6%) | 920962 | 392953709 |
| 7 | 10261 (63%) | 1.2288 | 6942817 (42.1%) | 3005474543 (30.1%) | 991831 | 429353506 |
| 8 | 11001 (67%) | 1.4033 | 8501380 (51.5%) | 3725943778 (37.3%) | 1062672 | 465742972 |
| 9 | 11740 (72%) | 1.5913 | 10203771 (61.8%) | 4519997727 (45.2%) | 1133752 | 502221969 |
| 10 | 12479 (76%) | 1.7923 | 12043984 (73.0%) | 5385380201 (53.9%) | 1204398 | 538538020 |
| 11 | 13218 (81%) | 2.0072 | 14030335 (85.0%) | 6325215154 (63.3%) | 1275485 | 575019559 |
| 12 | 13957 (85%) | 2.2355 | 16157280 (97.9%) | 7337419950 (73.4%) | 1346440 | 611451662 |
| 13 | refused: the scripts need 18424819 memory and 8421994589 steps, more than the 16500000 and 10000000000 a transaction may use | | | | | |

## Buy out every lot

| Lots | Tx size, bytes | Fee, ADA | Mem (of limit) | Steps (of limit) | Mem / lot | Steps / lot |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 5539 (34%) | 0.4529 | 596523 (3.6%) | 204383963 (2.0%) | 596523 | 204383963 |
| 2 | 5940 (36%) | 0.5233 | 1217165 (7.4%) | 439720056 (4.4%) | 608582 | 219860028 |
| 3 | 6341 (39%) | 0.5999 | 1895223 (11.5%) | 714895734 (7.1%) | 631741 | 238298578 |
| 4 | 6742 (41%) | 0.6827 | 2630697 (15.9%) | 1029910997 (10.3%) | 657674 | 257477749 |
| 5 | 7143 (44%) | 0.7717 | 3423587 (20.7%) | 1384765845 (13.8%) | 684717 | 276953169 |
| 6 | 7544 (46%) | 0.8669 | 4273893 (25.9%) | 1779460278 (17.8%) | 712315 | 296576713 |
| 7 | 7947 (49%) | 0.9683 | 5181615 (31.4%) | 2213994296 (22.1%) | 740230 | 316284899 |
| 8 | 8348 (51%) | 1.0759 | 6146753 (37.3%) | 2688367899 (26.9%) | 768344 | 336045987 |
| 9 | 8752 (53%) | 1.1897 | 7169307 (43.5%) | 3202581087 (32.0%) | 796589 | 355842343 |
| 10 | 9156 (56%) | 1.3097 | 8249277 (50.0%) | 3756633860 (37.6%) | 824927 | 375663386 |
| 11 | 9560 (58%) | 1.4360 | 9386663 (56.9%) | 4350526218 (43.5%) | 853333 | 395502383 |
| 12 | 9965 (61%) | 1.5684 | 10581465 (64.1%) | 4984258161 (49.8%) | 881788 | 415354846 |
| 13 | 10366 (63%) | 1.7073 | 11837877 (71.7%) | 5660455166 (56.6%) | 910605 | 435419628 |
| 14 | 10767 (66%) | 1.8524 | 13151705 (79.7%) | 6376491756 (63.8%) | 939407 | 455463696 |
| 15 | 11168 (68%) | 2.0037 | 14522949 (88.0%) | 7132367931 (71.3%) | 968196 | 475491195 |
| 16 | 11569 (71%) | 2.1611 | 15951609 (96.7%) | 7928083691 (79.3%) | 996975 | 495505230 |
| 17 | refused: the scripts need 17437685 memory and 8763639036 steps, more than the 16500000 and 10000000000 a transaction may use | | | | | |

## Reading it

- The cost per lot grows slowly with the route's size: each lot's spend checks its payment by
  summing the outputs tagged with its own out-ref, so it walks every output of the transaction.
- A buy-out is cheaper per lot than a partial fill: there is no continuing lot output to check,
  and one `Burn` redeemer covers every closed beacon.
- Memory is the binding limit, not bytes: the largest routes still use at most 85% of the
  16 KB size limit. The validator is attached inline (about 5 KB of each transaction); a
  reference script would cut bytes but not memory.
- In practice the planner caps a route at 4 lots by default (`maxLots`), far inside these limits;
  the benchmark shows how much headroom that leaves.
- Lots here are 20 ADA at a flat 0.5 tUSD/ADA, 25 bps fee; slices are 10 ADA
  in the partial run. Wallet coin selection can add inputs, which moves the byte count slightly.

Re-run: start a devnet (`just -f devnet/Justfile dev`), then `just -f off-chain/Justfile bench-route`.

//// tUSD: an open mint policy for a test stablecoin, for devnet and preprod
//// demos only. Anyone can mint or burn any amount. It stands in for a real
//// Cardano stablecoin (USDM, USDA, iUSD) so the demo needs no faucet for one.
//// Never use this policy on mainnet.

use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction}

validator test_usd {
  mint(_redeemer: Data, _policy_id: PolicyId, _tx: Transaction) {
    True
  }

  else(_) {
    fail
  }
}

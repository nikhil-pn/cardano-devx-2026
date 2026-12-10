//// Test fixtures shared by the validator tests. Nothing here is used on-chain.

use cardano/address.{Address}
use cardano/assets.{add, from_lovelace, zero}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/settings/types.{SettingsDatum}
use protocol_settings.{GlideParams, ProtocolSettings}

pub const test_settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name = "settings"

/// Stands in for the hash of the `glide` script (its address and its beacon
/// policy id are the same hash).
pub const test_glide_hash =
  #"9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a"

pub const test_seller_key =
  #"aaaa0000aaaa0000aaaa0000aaaa0000aaaa0000aaaa0000aaaa0000"

pub const test_buyer_key =
  #"bbbb0000bbbb0000bbbb0000bbbb0000bbbb0000bbbb0000bbbb0000"

pub const test_fee_key =
  #"fefe0000fefe0000fefe0000fefe0000fefe0000fefe0000fefe0000"

/// The test stablecoin (6 decimals, like USDM / USDA).
pub const test_usd_policy =
  #"55555555555555555555555555555555555555555555555555555555"

pub const test_usd_name = "tUSD"

pub fn test_fee_address() -> Address {
  address.from_verification_key(test_fee_key)
}

/// Default protocol parameters used by the tests: live, 0.25% fee.
pub fn test_params(paused: Bool) -> GlideParams {
  GlideParams { paused, fee_bps: 25, fee_address: test_fee_address() }
}

pub fn mock_output_reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn mock_input(output_reference: OutputReference) -> Input {
  Input {
    output_reference,
    output: Output {
      // A minimal payment address backed by a dummy verification-key hash.
      address: address.from_verification_key(test_buyer_key),
      value: zero,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The Settings UTxO as a reference input: the settings NFT plus ADA, with
/// `params` as the current value.
pub fn mock_settings_input(params: GlideParams) -> Input {
  let current: Data = ProtocolSettings { params }
  Input {
    output_reference: mock_output_reference(99),
    output: Output {
      address: address.from_script(test_settings_policy),
      value: from_lovelace(2_000_000)
        |> add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

/// A transaction carrying the Settings UTxO as a reference input.
pub fn with_settings(tx: Transaction, params: GlideParams) -> Transaction {
  Transaction { ..tx, reference_inputs: [mock_settings_input(params)] }
}

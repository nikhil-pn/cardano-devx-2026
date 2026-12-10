use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// This module only *reads* the Settings UTxO. The Settings validator itself is
// not compiled here and is not in blueprint/plutus.json: it ships precompiled in
// the `@contracts-library/meshjs` npm package, which the off-chain component
// uses to deploy and update it (see off-chain/Justfile).
//
// Glide lots are bound to that deployment's settings NFT through the `glide`
// validator's parameters, never through a datum or redeemer.

/// Protocol parameters governed through the contracts-library Settings
/// protocol (propose, then delayed apply).
pub type GlideParams {
  /// Stops new lots and fills. It never stops a seller's Cancel.
  paused: Bool,
  /// Protocol fee in basis points of each payment, paid by the buyer on top
  /// of the price. Clamped on-chain to `max_fee_bps`.
  fee_bps: Int,
  /// Where the protocol fee goes.
  fee_address: Address,
}

/// The protocol-wide settings stored in the contracts-library Settings UTxO
/// (its datum's `current` field). The library's `settings_typed` validator
/// requires a single-field record (`Constr(0, [_])`), so the parameters are
/// wrapped in one field.
pub type ProtocolSettings {
  params: GlideParams,
}

/// The highest fee the protocol can ever charge, whatever Settings says.
pub const max_fee_bps = 100

/// Read the settings from the transaction's reference input that holds the
/// settings NFT. Fails if that reference input is missing or malformed.
/// `settings_policy` and `settings_token_name` must come from validator
/// parameters, never from a datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> GlideParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings.params
}

/// The fee rate actually applied: never negative, never above `max_fee_bps`.
pub fn effective_fee_bps(params: GlideParams) -> Int {
  if params.fee_bps < 0 {
    0
  } else if params.fee_bps > max_fee_bps {
    max_fee_bps
  } else {
    params.fee_bps
  }
}

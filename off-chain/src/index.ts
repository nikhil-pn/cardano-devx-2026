// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { GlideContract, ProtocolSettings } from "cardano-devx-2026-off-chain";
//
// Node-only helpers (building a wallet from environment variables, persisting
// the Settings deployment) live behind the "cardano-devx-2026-off-chain/node"
// subpath so they never reach a browser bundle.
export * from "./glide.js";
export * from "./settings.js";
export * from "./attacks.js";

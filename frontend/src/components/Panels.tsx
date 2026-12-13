import { effectiveFeeBps, type GlideParams } from "cardano-devx-2026-off-chain";
import { useState } from "react";

import { explorer, type NetworkName, type ProviderKeyKind, type StoredKey } from "../config";
import { fmtTime, fmtUnits, shortHex } from "../format";
import type { WalletInfo, WalletSnapshot } from "../wallet";

function Link({ href, children }: { href: string | null; children: React.ReactNode }) {
  return href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

// ------------------------------------------------------------------ protocol bar

export function ProtocolBar({
  network,
  params,
  paramsError,
  policyId,
  settingsAddress,
  providerLabel,
  loading,
  lastRefresh,
  onRefresh,
}: {
  network: NetworkName;
  params: GlideParams | null;
  paramsError: string | null;
  policyId: string | null;
  settingsAddress: string | null;
  providerLabel: string | null;
  loading: boolean;
  lastRefresh: number | null;
  onRefresh: (() => void) | null;
}) {
  const fee = params ? effectiveFeeBps(params.feeBps) : null;
  return (
    <>
      {params?.paused && (
        <div className="banner danger" role="alert">
          The protocol is paused: fills and new lots are stopped. Sellers can still cancel their lots.
        </div>
      )}
      <div className="protocol-bar mono">
        <div>
          <span className="k">Network</span>
          <span className="v">{network}</span>
        </div>
        <div>
          <span className="k">Protocol</span>
          <span className={`v ${params ? (params.paused ? "bad" : "good") : ""}`}>{params ? (params.paused ? "paused" : "live") : paramsError ? "unknown" : "…"}</span>
        </div>
        <div>
          <span className="k">Fee</span>
          <span className="v">
            {fee !== null ? `${fee.toString()} bps (${(Number(fee) / 100).toFixed(2)}%)` : "–"}
            {params && fee !== params.feeBps ? ` (set ${params.feeBps.toString()}, clamped)` : ""}
          </span>
        </div>
        <div>
          <span className="k">Fee address</span>
          <span className="v">{params ? <Link href={explorer.address(network, params.feeAddress)}>{shortHex(params.feeAddress, 10, 6)}</Link> : "–"}</span>
        </div>
        <div>
          <span className="k">Glide policy</span>
          <span className="v">{policyId ? <Link href={explorer.policy(network, policyId)}>{shortHex(policyId, 8, 6)}</Link> : "–"}</span>
        </div>
        <div>
          <span className="k">Settings</span>
          <span className="v">{settingsAddress ? <Link href={explorer.address(network, settingsAddress)}>{shortHex(settingsAddress, 10, 6)}</Link> : "–"}</span>
        </div>
        <div className="grow" />
        <div className="refresh">
          <span className="dim">{providerLabel ?? "no provider"}</span>
          {lastRefresh && <span className="dim"> · {fmtTime(lastRefresh)}</span>}
          {onRefresh && (
            <button className="btn small" onClick={onRefresh} disabled={loading}>
              {loading ? "Loading…" : "Refresh"}
            </button>
          )}
        </div>
      </div>
      {paramsError && <div className="banner warn">Could not read the Settings UTxO: {paramsError}</div>}
    </>
  );
}

// ------------------------------------------------------------------ provider key

export function ProviderSetup({ network, onSave, error }: { network: NetworkName; onSave: (key: StoredKey) => void; error: string | null }) {
  const [kind, setKind] = useState<ProviderKeyKind>("demeter");
  const [value, setValue] = useState("");
  return (
    <section className="card narrow">
      <h2>Chain provider needed</h2>
      <p className="dim">
        Glide reads lots and builds transactions through a Blockfrost-compatible API. No key is set in the environment
        (<code>VITE_DEMETER_API_KEY</code> or <code>VITE_BLOCKFROST_PROJECT_ID</code>). Paste one for {network} below. It is kept in this
        browser&apos;s localStorage only and sent only to the provider.
      </p>
      {error && <p className="banner-inline danger">{error}</p>}
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSave({ kind, value: value.trim() });
        }}
      >
        <label className="field">
          <span>Provider</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as ProviderKeyKind)}>
            <option value="demeter">Demeter Blockfrost-compatible API key (free at demeter.run)</option>
            <option value="blockfrost">Blockfrost project id (starts with &quot;{network}&quot;)</option>
          </select>
        </label>
        <label className="field">
          <span>Key</span>
          <input type="password" autoComplete="off" className="mono" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === "blockfrost" ? `${network}…` : "Demeter key"} />
        </label>
        <div className="panel-actions">
          <button className="btn primary" type="submit" disabled={!value.trim()}>
            Save key
          </button>
        </div>
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ wallet

export function WalletControl({
  wallets,
  connectedName,
  snapshot,
  problem,
  connecting,
  onConnect,
  onDisconnect,
}: {
  wallets: WalletInfo[];
  connectedName: string | null;
  snapshot: WalletSnapshot | null;
  problem: string | null;
  connecting: boolean;
  onConnect: (id: string) => void;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (connectedName) {
    return (
      <div className="wallet">
        <span className={`dot ${problem ? "bad" : "good"}`} />
        <span className="mono">{snapshot ? shortHex(snapshot.changeAddress, 10, 6) : connectedName}</span>
        <button className="btn small ghost" onClick={onDisconnect}>
          Disconnect
        </button>
      </div>
    );
  }
  return (
    <div className="wallet">
      <button className="btn primary" onClick={() => setOpen((o) => !o)} disabled={connecting}>
        {connecting ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div className="menu" role="menu">
          {wallets.length === 0 && <div className="menu-empty">No CIP-30 wallet found in this browser. Install Eternl, Lace or another Cardano wallet, set to preprod.</div>}
          {wallets.map((w) => (
            <button
              key={w.id}
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onConnect(w.id);
              }}
            >
              {w.icon && <img src={w.icon} alt="" width={18} height={18} />}
              {w.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ faucet

export function Faucet({
  network,
  snapshot,
  tusdUnit,
  canMint,
  busy,
  onMint,
}: {
  network: NetworkName;
  snapshot: WalletSnapshot | null;
  tusdUnit: string | null;
  canMint: boolean;
  busy: boolean;
  onMint: () => void;
}) {
  const tusd = snapshot && tusdUnit ? (snapshot.tokens.get(tusdUnit) ?? 0n) : null;
  return (
    <section className="card narrow">
      <h2>Test tUSD faucet</h2>
      <p className="dim">
        tUSD is a test stablecoin with an open minting policy (6 decimals). It exists so lots on {network} have something to be paid in. It is
        worthless and the policy is never used on mainnet. Each mint gives your wallet 1,000 tUSD; you pay only the network fee.
      </p>
      <dl className="stats single">
        <div>
          <dt>ADA balance</dt>
          <dd className="mono">{snapshot ? fmtUnits(snapshot.lovelace) : "–"}</dd>
        </div>
        <div>
          <dt>tUSD balance</dt>
          <dd className="mono">{tusd !== null ? fmtUnits(tusd) : "–"}</dd>
        </div>
        <div>
          <dt>tUSD unit</dt>
          <dd className="mono">{tusdUnit ? <Link href={explorer.policy(network, tusdUnit.slice(0, 56))}>{shortHex(tusdUnit, 10, 8)}</Link> : "–"}</dd>
        </div>
      </dl>
      <p className="dim">Need test ADA? Use the Cardano testnet faucet for preprod.</p>
      <div className="panel-actions">
        <button className="btn primary" onClick={onMint} disabled={!canMint || busy}>
          {busy ? "Waiting for wallet…" : "Mint 1,000 tUSD"}
        </button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ activity

export type Activity = {
  id: number;
  label: string;
  status: "building" | "signing" | "submitted" | "confirmed" | "failed";
  txHash?: string;
  error?: string;
  at: number;
};

export function ActivityLog({ items, network }: { items: Activity[]; network: NetworkName }) {
  if (items.length === 0) return null;
  return (
    <section className="activity">
      <h3>Activity</h3>
      <ul>
        {items.map((a) => (
          <li key={a.id} className={`act ${a.status}`}>
            <span className="act-status mono">{a.status}</span>
            <span className="act-label">{a.label}</span>
            {a.txHash && (
              <span className="mono">
                <Link href={explorer.tx(network, a.txHash)}>{shortHex(a.txHash, 10, 6)}</Link>
              </span>
            )}
            {a.error && <span className="act-error">{a.error}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

import { type BuiltTx, type Cip30WalletApi, type NetworkInput } from "@meshsdk/core";
import {
  type AssetId,
  GlideContract,
  type GlideParams,
  glideScript,
  hasBundledBlueprint,
  isAda,
  type Lot,
  priceAt,
  settingsRefFor,
  testUsd,
} from "cardano-devx-2026-off-chain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { BuyPanel } from "./components/BuyPanel";
import { LotCard } from "./components/LotCard";
import { type Activity, ActivityLog, Faucet, ProtocolBar, ProviderSetup, WalletControl } from "./components/Panels";
import { SellForm } from "./components/SellForm";
import {
  chooseProvider,
  type Deployment,
  type DeploymentState,
  envProviderConfigured,
  loadStoredKey,
  readDeployment,
  resolveNetwork,
  saveStoredKey,
  type StoredKey,
} from "./config";
import { errorText, fmtUnits, pricePerAda, shortHex } from "./format";
import { enableWallet, listWallets, readWallet, wasEnabled, type WalletSnapshot } from "./wallet";

const deploymentState: DeploymentState = readDeployment();
const blueprintBundled = hasBundledBlueprint();
const TUSD = blueprintBundled ? testUsd() : null;
const TUSD_ASSET: AssetId | null = TUSD ? { policyId: TUSD.policyId, assetName: TUSD.assetName } : null;
const WALLET_STORAGE = "glide.wallet";
const REFRESH_MS = 30_000;

/** A payer stand-in for browsing without a wallet: reads work, builds refuse. */
const READ_ONLY_WALLET = {
  async getChangeAddress(): Promise<string> {
    throw new Error("Connect a wallet first");
  },
};

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function App() {
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          <span className="name">Glide</span>
          <span className="sub">Dutch-auction block desk on Cardano</span>
        </div>
        <div id="wallet-slot" />
      </header>
      {!blueprintBundled ? (
        <Blocker title="No validator blueprint in this build">
          The off-chain library was built without <code>blueprint/plutus.json</code>. Run <code>just build</code> at the repo root (on-chain
          first, then off-chain), then <code>just frontend</code> again.
        </Blocker>
      ) : deploymentState.kind === "missing" ? (
        <Blocker title="Glide is not deployed on this network yet">
          This app reads the protocol&apos;s Settings deployment from <code>{deploymentState.file}</code>, which does not exist yet. It is written
          once the Settings UTxO has been launched on preprod. Until then there is nothing on chain to show.
        </Blocker>
      ) : deploymentState.kind === "invalid" ? (
        <Blocker title="The deployment file is not valid">
          <code>{deploymentState.file}</code>: {deploymentState.reason}
        </Blocker>
      ) : (
        <Desk deployment={deploymentState.deployment} />
      )}
      <footer className="foot dim">
        Glide is test software on a test network. The contracts and the contracts-library Settings it uses are not audited.
      </footer>
    </div>
  );
}

function Blocker({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="main">
      <section className="card narrow blocker">
        <h2>{title}</h2>
        <p>{children}</p>
      </section>
    </main>
  );
}

type Tab = "market" | "sell" | "mine" | "faucet";

type WalletState = { id: string; name: string; api: Cip30WalletApi; problem: string | null };

function Desk({ deployment }: { deployment: Deployment }) {
  const now = useNow();
  const network = deployment.network;
  const [tab, setTab] = useState<Tab>("market");
  const [storedKey, setStoredKey] = useState<StoredKey | null>(() => loadStoredKey());

  // ---- provider + network
  const choice = useMemo(() => chooseProvider(network, storedKey), [network, storedKey]);
  const provider = choice && "provider" in choice ? choice.provider : null;
  const providerError = choice && "error" in choice ? choice.error : null;
  const [networkInput, setNetworkInput] = useState<NetworkInput | null>(network === "devnet" ? null : network);
  const [networkError, setNetworkError] = useState<string | null>(null);
  useEffect(() => {
    if (network !== "devnet" || !provider) return;
    resolveNetwork(network, provider).then(setNetworkInput, (e) => setNetworkError(errorText(e)));
  }, [network, provider]);

  // ---- static protocol identity (no chain access needed)
  const settingsRef = useMemo(() => settingsRefFor(deployment.settings, 0), [deployment]);
  const policyId = useMemo(() => glideScript(settingsRef).hash, [settingsRef]);

  // ---- wallet
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const contract = useMemo(() => {
    if (!provider || !networkInput) return null;
    const payer = wallet && !wallet.problem ? wallet.api : READ_ONLY_WALLET;
    return new GlideContract({ provider, network: networkInput, wallet: payer, settings: settingsRef });
  }, [provider, networkInput, wallet, settingsRef]);

  const refreshWallet = useCallback(
    async (w: WalletState | null = wallet) => {
      if (!w || w.problem || !networkInput) {
        setSnapshot(null);
        return;
      }
      try {
        setSnapshot(await readWallet(w.api, networkInput));
      } catch (e) {
        setWalletError(`Could not read the wallet: ${errorText(e)}`);
      }
    },
    [wallet, networkInput],
  );

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setWalletError(null);
      try {
        const api = await enableWallet(id);
        const netId = await api.getNetworkId();
        const name = listWallets().find((w) => w.id === id)?.name ?? id;
        const problem =
          netId !== 0
            ? `Your wallet is on mainnet. Switch ${name} to the ${network} testnet to use Glide here.`
            : null;
        const w = { id, name, api, problem };
        setWallet(w);
        localStorage.setItem(WALLET_STORAGE, id);
        await refreshWallet(w);
      } catch (e) {
        setWalletError(`Could not connect: ${errorText(e)}`);
      } finally {
        setConnecting(false);
      }
    },
    [network, refreshWallet],
  );

  const disconnect = useCallback(() => {
    setWallet(null);
    setSnapshot(null);
    localStorage.removeItem(WALLET_STORAGE);
  }, []);

  // Reconnect a wallet that already granted access, once the network is known.
  const triedReconnect = useRef(false);
  useEffect(() => {
    if (triedReconnect.current || !networkInput) return;
    triedReconnect.current = true;
    const id = localStorage.getItem(WALLET_STORAGE);
    if (id) void wasEnabled(id).then(async (ok) => {
      if (ok) await connect(id);
    });
  }, [networkInput, connect]);

  // ---- chain data
  const [params, setParams] = useState<GlideParams | null>(null);
  const [paramsError, setParamsError] = useState<string | null>(null);
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [lotsError, setLotsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [providerDown, setProviderDown] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!contract) return;
    setLoading(true);
    // Mesh's address queries swallow HTTP errors (they return no UTxOs), so a
    // rejected key would look like "no lots". Probe the provider first.
    try {
      await contract.provider.get("blocks/latest");
      setProviderDown(null);
    } catch (e) {
      setProviderDown(errorText(e));
      setLastRefresh(Date.now());
      setLoading(false);
      return;
    }
    const [p, l] = await Promise.allSettled([contract.readParams(), contract.listLots()]);
    if (p.status === "fulfilled") {
      setParams(p.value.params);
      setParamsError(null);
    } else {
      setParamsError(errorText(p.reason));
    }
    if (l.status === "fulfilled") {
      setLots(l.value);
      setLotsError(null);
    } else {
      setLotsError(errorText(l.reason));
    }
    setLastRefresh(Date.now());
    setLoading(false);
  }, [contract]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    if (!wallet) return;
    const id = setInterval(() => void refreshWallet(), REFRESH_MS);
    return () => clearInterval(id);
  }, [wallet, refreshWallet]);

  // ---- transactions
  const [activity, setActivity] = useState<Activity[]>([]);
  const nextId = useRef(1);
  const update = (id: number, patch: Partial<Activity>) => setActivity((xs) => xs.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const runTx = useCallback(
    async (label: string, build: () => Promise<BuiltTx>): Promise<string | null> => {
      if (!wallet || wallet.problem) return "Connect a wallet on the right network first.";
      const id = nextId.current++;
      setActivity((xs) => [{ id, label, status: "building" as const, at: Date.now() }, ...xs].slice(0, 12));
      try {
        const built = await build();
        update(id, { status: "signing" });
        await built.sign({ signers: [wallet.api] });
        await built.submit();
        update(id, { status: "submitted", txHash: built.txHash });
        built
          .awaitInclusion({ timeoutMs: 300_000 })
          .then(() => {
            update(id, { status: "confirmed" });
            void refresh();
            void refreshWallet();
          })
          .catch((e) => update(id, { error: `Not seen on chain yet: ${errorText(e)}` }));
        return null;
      } catch (e) {
        const message = errorText(e);
        update(id, { status: "failed", error: message });
        return message;
      }
    },
    [wallet, refresh, refreshWallet],
  );

  // ---- derived
  const [selected, setSelected] = useState<Lot | null>(null);
  const adaLots = useMemo(
    () =>
      (lots ?? [])
        .filter((l) => isAda(l.datum.sell))
        .sort((a, b) => Number(pricePerAda(priceAt(a.datum, now), a.datum.priceDenom) - pricePerAda(priceAt(b.datum, now), b.datum.priceDenom))),
    [lots, now],
  );
  const myLots = useMemo(
    () => (lots ?? []).filter((l) => snapshot?.paymentKeyHash && l.datum.seller.kind === "key" && l.datum.seller.hash === snapshot.paymentKeyHash),
    [lots, snapshot],
  );
  const totalAvailable = adaLots.reduce((s, l) => s + l.available, 0n);
  // Keep the open buy panel on the latest version of its lot (a partial fill moves it to a new UTxO).
  const selectedLive = selected ? ((lots ?? []).find((l) => l.datum.lotId === selected.datum.lotId) ?? null) : null;
  useEffect(() => {
    // The lot sold out or was cancelled since it was opened here.
    if (selected && lots && !selectedLive) setSelected(null);
  }, [selected, lots, selectedLive]);

  const walletProblem = wallet?.problem ?? null;
  const needsKey = !provider && !envProviderConfigured(network);
  const walletProps = wallet ? { api: wallet.api, snapshot } : null;

  return (
    <>
      <WalletPortal>
        <WalletControl
          wallets={listWallets()}
          connectedName={wallet?.name ?? null}
          snapshot={snapshot}
          problem={walletProblem}
          connecting={connecting}
          onConnect={(id) => void connect(id)}
          onDisconnect={disconnect}
        />
      </WalletPortal>

      <ProtocolBar
        network={network}
        params={params}
        paramsError={contract && !providerDown ? paramsError : null}
        policyId={policyId}
        settingsAddress={settingsRef.address}
        providerLabel={choice && "label" in choice ? choice.label : null}
        loading={loading}
        lastRefresh={lastRefresh}
        onRefresh={contract ? () => void refresh() : null}
      />
      {walletProblem && <div className="banner warn">{walletProblem}</div>}
      {walletError && <div className="banner warn">{walletError}</div>}
      {networkError && <div className="banner warn">Could not read the devnet clock: {networkError}</div>}
      {providerDown && (
        <div className="banner danger">
          The chain provider did not answer: {providerDown}.{" "}
          {choice && "source" in choice && choice.source === "browser" ? (
            <button
              className="btn small"
              onClick={() => {
                saveStoredKey(null);
                setStoredKey(null);
                setProviderDown(null);
              }}
            >
              Change key
            </button>
          ) : (
            "Check the provider settings in frontend/.env.local."
          )}
        </div>
      )}

      <main className="main">
        {needsKey || providerError ? (
          <ProviderSetup
            network={network}
            error={providerError}
            onSave={(k) => {
              saveStoredKey(k);
              setStoredKey(k);
            }}
          />
        ) : (
          <>
            <nav className="tabs" role="tablist">
              {(
                [
                  ["market", `Market${lots ? ` (${adaLots.length})` : ""}`],
                  ["sell", "Sell"],
                  ["mine", `My lots${wallet && snapshot ? ` (${myLots.length})` : ""}`],
                  ["faucet", "Faucet"],
                ] as [Tab, string][]
              ).map(([t, label]) => (
                <button key={t} role="tab" aria-selected={tab === t} className={`tab${tab === t ? " active" : ""}`} onClick={() => setTab(t)}>
                  {label}
                </button>
              ))}
              <div className="grow" />
              {snapshot && (
                <span className="balances mono dim">
                  {fmtUnits(snapshot.lovelace)} ADA · {TUSD ? fmtUnits(snapshot.tokens.get(TUSD.unit) ?? 0n) : "–"} tUSD
                </span>
              )}
            </nav>

            {tab === "market" && (
              <section>
                <p className="intro">
                  Each lot is a block of ADA whose asking price slides down to the seller&apos;s floor. Buy any slice of at least the minimum
                  tranche at the current price; the seller is paid in the same transaction. There is no pool, so the price you see does not move
                  with the size you buy.
                  {lots && adaLots.length > 0 && (
                    <span className="mono"> {fmtUnits(totalAvailable, { minFrac: 0 })} ADA on offer across {adaLots.length} lots.</span>
                  )}
                </p>
                {lotsError && <div className="banner warn">Could not load lots: {lotsError}</div>}
                {!lots && !lotsError && !providerDown && <p className="dim">Loading lots…</p>}
                {lots && adaLots.length === 0 && <p className="empty">No open lots. Open one from the Sell tab.</p>}
                <div className="lot-grid">
                  {adaLots.map((lot) => (
                    <LotCard
                      key={`${lot.utxo.input.txHash}#${lot.utxo.input.outputIndex}`}
                      lot={lot}
                      now={now}
                      network={network}
                      tusdUnit={TUSD?.unit ?? null}
                      mine={!!snapshot?.paymentKeyHash && lot.datum.seller.hash === snapshot.paymentKeyHash}
                      actions={
                        <button className="btn primary small" onClick={() => setSelected(lot)} disabled={params?.paused}>
                          Buy
                        </button>
                      }
                    />
                  ))}
                </div>
              </section>
            )}

            {tab === "sell" && (
              <SellForm
                now={now}
                contract={contract}
                params={params}
                wallet={wallet ? { snapshot } : null}
                walletProblem={walletProblem}
                quoteAsset={TUSD_ASSET}
                runTx={runTx}
              />
            )}

            {tab === "mine" && (
              <section>
                {!wallet ? (
                  <p className="empty">Connect a wallet to see the lots it opened.</p>
                ) : myLots.length === 0 ? (
                  <p className="empty">
                    No open lots from {snapshot?.paymentKeyHash ? shortHex(snapshot.paymentKeyHash, 8, 6) : "this wallet"}. Lots are matched by the
                    payment key of the wallet&apos;s change address, which is the key a lot opened here names as its seller.
                  </p>
                ) : (
                  <>
                    <p className="intro">Cancel returns everything left in a lot, including the 3 ADA reserve. It works even while the protocol is paused.</p>
                    <div className="lot-grid">
                      {myLots.map((lot) => (
                        <LotCard
                          key={`${lot.utxo.input.txHash}#${lot.utxo.input.outputIndex}`}
                          lot={lot}
                          now={now}
                          network={network}
                          tusdUnit={TUSD?.unit ?? null}
                          mine
                          actions={
                            <button
                              className="btn danger small"
                              disabled={!contract || !!walletProblem}
                              onClick={() => void runTx(`Cancel lot ${shortHex(lot.datum.lotId, 6, 4)}`, () => contract!.cancel(lot))}
                            >
                              Cancel lot
                            </button>
                          }
                        />
                      ))}
                    </div>
                  </>
                )}
              </section>
            )}

            {tab === "faucet" && (
              <Faucet
                network={network}
                snapshot={snapshot}
                tusdUnit={TUSD?.unit ?? null}
                canMint={!!contract && !!wallet && !walletProblem}
                busy={activity.some((a) => a.label.startsWith("Mint") && (a.status === "building" || a.status === "signing"))}
                onMint={() => void runTx("Mint 1,000 tUSD", () => contract!.mintTestUsd(1_000_000_000n))}
              />
            )}

            <ActivityLog items={activity} network={network} />
          </>
        )}
      </main>

      {selectedLive && contract && (
        <BuyPanel
          lot={selectedLive}
          now={now}
          contract={contract}
          params={params}
          wallet={walletProps}
          walletProblem={walletProblem}
          tusdUnit={TUSD?.unit ?? null}
          runTx={runTx}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

/** Renders the wallet control into the top bar. */
function WalletPortal({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("wallet-slot")), []);
  return slot ? createPortal(children, slot) : null;
}

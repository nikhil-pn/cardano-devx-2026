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
import { Explainer, HowItWorks, Landing, ONE_LINER } from "./components/Landing";
import { RoutePanel } from "./components/RoutePanel";
import { BreakIt } from "./components/BreakIt";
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

const REPO_URL = "https://github.com/nikhil-pn/cardano-devx-2026";

/** Glide's dotted pixel mark: a block of dots sliding down a step, one lit. */
export function Mark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={(size * 18) / 16} viewBox="0 0 16 18" aria-hidden="true" focusable="false">
      <g fill="currentColor">
        <rect x="1" y="0" width="3" height="3" />
        <rect x="7" y="2" width="3" height="3" />
        <rect x="1" y="6" width="3" height="3" />
        <rect x="7" y="8" width="3" height="3" />
        <rect x="1" y="12" width="3" height="3" />
      </g>
      <rect x="13" y="14" width="3" height="3" fill="var(--lime)" />
    </svg>
  );
}

export function App() {
  return (
    <div className="app">
      <svg className="svgdefs" aria-hidden="true" focusable="false">
        <defs>
          <filter id="fractal-noise-glass" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.12 0.12" numOctaves={1} result="warp" />
            <feDisplacementMap xChannelSelector="R" yChannelSelector="G" scale={30} in="SourceGraphic" in2="warp" />
          </filter>
        </defs>
      </svg>
      <header className="navwrap">
        <div className="wrap">
          <div className="navrow">
            <a href="./" className="mark" aria-label="Glide, home">
              <Mark />
              <span className="wordmark">glide</span>
            </a>
            <div id="nav-slot" />
            <div className="nav-right">
              <a className="nav-icon" href={REPO_URL} target="_blank" rel="noreferrer" aria-label="Source code on GitHub">
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path
                    fill="currentColor"
                    d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"
                  />
                </svg>
              </a>
              <div id="wallet-slot" />
            </div>
          </div>
        </div>
        <div className="glasshost" aria-hidden="true">
          <div className="glassclip">
            <div className="glass-effect" />
          </div>
        </div>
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
      <SiteFooter />
    </div>
  );
}

function SiteFooter() {
  const goTo = (tab: Tab) => window.dispatchEvent(new CustomEvent<Tab>("glide:tab", { detail: tab }));
  return (
    <footer className="site-foot">
      <div className="band" aria-hidden="true">
        <div className="dither">
          <div className="dither-src" />
        </div>
      </div>
      <div className="wrap">
        <div className="foot-cols">
          <div>
            <div className="band-mark">
              <Mark size={14} />
              <span className="name">glide</span>
            </div>
            <p className="foot-desc">
              Sell ADA in blocks at a price that slides to your floor. Test software on a test network: the contracts and the contracts-library
              Settings it uses are not audited.
            </p>
          </div>
          <nav className="foot-col" aria-label="Product">
            <h2 className="lbl">Product</h2>
            <button onClick={() => goTo("market")}>Market</button>
            <button onClick={() => goTo("sell")}>Sell</button>
            <button onClick={() => goTo("mine")}>My lots</button>
            <button onClick={() => goTo("faucet")}>Faucet</button>
          </nav>
          <nav className="foot-col" aria-label="Network">
            <h2 className="lbl">Network</h2>
            <a href="https://docs.cardano.org/cardano-testnets/environments" target="_blank" rel="noreferrer">
              Cardano preprod
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              Source code
            </a>
          </nav>
        </div>
        <div className="footrow">
          <span className="lbl">© {new Date().getFullYear()} Glide · Cardano DevEx Hackathon</span>
          <a className="lbl" href={REPO_URL} target="_blank" rel="noreferrer">
            github.com/nikhil-pn/cardano-devx-2026
          </a>
        </div>
      </div>
    </footer>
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
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    return t === "sell" || t === "mine" || t === "faucet" ? t : "market";
  });
  useEffect(() => {
    const onTab = (e: Event) => {
      setTab((e as CustomEvent<Tab>).detail);
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    window.addEventListener("glide:tab", onTab);
    return () => window.removeEventListener("glide:tab", onTab);
  }, []);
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
          <Landing>
            <ProviderSetup
              network={network}
              error={providerError}
              onSave={(k) => {
                saveStoredKey(k);
                setStoredKey(k);
              }}
            />
          </Landing>
        ) : (
          <>
            <TabNav
              tab={tab}
              onTab={setTab}
              items={[
                ["market", `Market${lots ? ` (${adaLots.length})` : ""}`],
                ["sell", "Sell"],
                ["mine", `My lots${wallet && snapshot ? ` (${myLots.length})` : ""}`],
                ["faucet", "Faucet"],
              ]}
            />

            {tab === "market" && (
              <Hero
                featured={adaLots[0] ?? null}
                lotCount={adaLots.length}
                totalAvailable={totalAvailable}
                feeBps={params ? params.feeBps : null}
                paused={!!params?.paused}
                loading={!lots && !lotsError}
                now={now}
                network={network}
                tusdUnit={TUSD?.unit ?? null}
                onBuy={setSelected}
              />
            )}
            {tab === "market" && <HowItWorks />}
            {tab === "market" && <Explainer />}

            <div className="tabs">
              <span className="lbl">{TAB_TITLES[tab]}</span>
              <div className="grow" />
              {snapshot && (
                <span className="balances mono dim">
                  {fmtUnits(snapshot.lovelace)} ADA · {TUSD ? fmtUnits(snapshot.tokens.get(TUSD.unit) ?? 0n) : "–"} tUSD
                </span>
              )}
            </div>

            {tab === "market" && (
              <section>
                <p className="intro">
                  Each lot is a block of ADA whose asking price slides down to the seller&apos;s floor. Buy any slice of at least the minimum
                  tranche at the current price; the seller is paid in the same transaction. There is no pool, so the price you see does not move
                  with the size you buy.
                  {lots && adaLots.length > 0 && (
                    <span className="mono"> {fmtUnits(totalAvailable, { minFrac: 0 })} ADA on offer across {adaLots.length} {adaLots.length === 1 ? "lot" : "lots"}.</span>
                  )}
                </p>
                {lotsError && <div className="banner warn">Could not load lots: {lotsError}</div>}
                {!lots && !lotsError && !providerDown && <p className="dim">Loading lots…</p>}
                {lots && adaLots.length === 0 && <p className="empty">No open lots. Open one from the Sell tab.</p>}
                {lots && adaLots.length > 0 && contract && (
                  <RoutePanel
                    lots={adaLots}
                    now={now}
                    contract={contract}
                    params={params}
                    wallet={walletProps}
                    walletProblem={walletProblem}
                    tusd={TUSD_ASSET}
                    tusdUnit={TUSD?.unit ?? null}
                    runTx={runTx}
                  />
                )}
                <div className="lot-grid">
                  {adaLots.map((lot) => (
                    <LotCard
                      key={`${lot.utxo.input.txHash}#${lot.utxo.input.outputIndex}`}
                      lot={lot}
                      now={now}
                      network={network}
                      tusdUnit={TUSD?.unit ?? null}
                      mine={!!snapshot?.paymentKeyHash && lot.datum.seller.hash === snapshot.paymentKeyHash}
                      cta={
                        <button className="btn primary" onClick={() => setSelected(lot)} disabled={params?.paused}>
                          Buy
                        </button>
                      }
                    />
                  ))}
                </div>
                {contract && networkInput && (
                  <BreakIt contract={contract} network={networkInput} payerAddress={snapshot?.changeAddress ?? null} />
                )}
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

const TAB_TITLES: Record<Tab, string> = {
  market: "Open lots",
  sell: "Open a lot",
  mine: "Your lots",
  faucet: "Test stablecoin",
};

const TAB_ICONS: Record<Tab, React.ReactNode> = {
  market: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M12 3 3 8l9 5 9-5-9-5Z" />
      <path d="m3 13 9 5 9-5" />
    </svg>
  ),
  sell: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  ),
  mine: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M16 12.5h2M3 9h18" />
    </svg>
  ),
  faucet: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z" />
    </svg>
  ),
};

/** Desktop: pill nav portalled into the glass bar. Mobile: fixed bottom tab bar. */
function TabNav({ tab, onTab, items }: { tab: Tab; onTab: (t: Tab) => void; items: [Tab, string][] }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("nav-slot")), []);
  const desktop = (
    <nav className="nav" aria-label="Primary" role="tablist">
      {items.map(([t, label]) => (
        <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : undefined} onClick={() => onTab(t)}>
          {label}
        </button>
      ))}
    </nav>
  );
  return (
    <>
      {slot && createPortal(desktop, slot)}
      <nav className="tabbar" aria-label="Sections">
        <ul className="tabbar-row">
          {items.map(([t, label]) => (
            <li key={t}>
              <button className={tab === t ? "active" : undefined} aria-current={tab === t ? "page" : undefined} onClick={() => onTab(t)}>
                <span className="tab-ico">{TAB_ICONS[t]}</span>
                <span className="tab-lbl">{label.replace(/ \(\d+\)$/, "")}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

function Hero({
  featured,
  lotCount,
  totalAvailable,
  feeBps,
  paused,
  loading,
  now,
  network,
  tusdUnit,
  onBuy,
}: {
  featured: Lot | null;
  lotCount: number;
  totalAvailable: bigint;
  feeBps: bigint | null;
  paused: boolean;
  loading: boolean;
  now: number;
  network: Deployment["network"];
  tusdUnit: string | null;
  onBuy: (lot: Lot) => void;
}) {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div>
        <h1 id="hero-title" className="hero-h1" aria-label="Buy ADA in blocks, at a price that slides.">
          <span aria-hidden="true">
            Buy ADA in <span className="px-grid">blocks</span>, at a price that <span className="px-square">slides.</span>
          </span>
        </h1>
        <p className="landing-sub">{ONE_LINER}</p>
        <ul className="ws">
          <li>
            -- <b>No pool</b>, so the price does not move with your size.
          </li>
          <li>
            -- The seller is <b>paid</b> in the same transaction.
          </li>
          <li>
            -- Sellers <b>cancel</b> any time, even while the protocol is paused.
          </li>
        </ul>
        <div className="hero-meta">
          <span className={`chip ${paused ? "chip-down" : "chip-data"}`}>{paused ? "Protocol paused" : "Protocol live"}</span>
          <span className="chip">
            {lotCount} {lotCount === 1 ? "lot" : "lots"} · {fmtUnits(totalAvailable, { minFrac: 0 })} ADA
          </span>
          {feeBps !== null && <span className="chip">Fee {(Number(feeBps) / 100).toFixed(2)}%</span>}
        </div>
      </div>
      <div className="hero-side">
        {featured ? (
          <LotCard
            lot={featured}
            now={now}
            network={network}
            tusdUnit={tusdUnit}
            featured
            cta={
              <button className="btn primary" onClick={() => onBuy(featured)} disabled={paused}>
                {paused ? "Paused" : "Buy at this price"}
              </button>
            }
          />
        ) : (
          <div className="card empty">{loading ? "Loading lots…" : "No open lots yet. Open one from Sell."}</div>
        )}
      </div>
    </section>
  );
}

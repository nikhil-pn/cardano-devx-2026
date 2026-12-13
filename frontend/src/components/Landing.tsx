import { useEffect, useState, type ReactNode } from "react";

// The landing shown before a chain provider is set: what Glide is in one
// sentence, an animated example lot (made-up numbers, no chain reads), how a
// sale works in three steps, and then the provider form that opens the live
// market. Everything here is static, so it renders with no key at all.

const START = 0.8;
const FLOOR = 0.6;
const CYCLE_MS = 9000;

function useCycle(): number {
  const [t, setT] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setT(0.45);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      setT(((now - t0) % CYCLE_MS) / CYCLE_MS);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return t;
}

// Price falls over the first 75% of the window, then holds at the floor.
function priceAt(t: number): number {
  const k = Math.min(t / 0.75, 1);
  return START - (START - FLOOR) * k;
}

const BUYS = [0.18, 0.42, 0.63];

function DemoLot() {
  const t = useCycle();
  const price = priceAt(t);
  const sold = BUYS.filter((b) => t >= b).length;
  const available = 450 - sold * 100;
  const W = 300;
  const H = 96;
  const x = (u: number) => 6 + u * (W - 12);
  const y = (p: number) => 10 + ((START - p) / (START - FLOOR)) * (H - 26);
  const line = `M${x(0)},${y(START)} L${x(0.75)},${y(FLOOR)} L${x(1)},${y(FLOOR)}`;
  return (
    <article className="card lot landing-demo" aria-label="Example lot (illustration)">
      <header className="lot-hd">
        <span className="lbl">Example lot</span>
        <span className="lbl">ADA / tUSD</span>
      </header>
      <div className="lot-body">
        <div className="tfield">
          <div className="tfield-head">
            <span className="lbl">Price now</span>
            <span className="lot-trend mono down">sliding to floor {FLOOR.toFixed(2)}</span>
          </div>
          <div className="tfield-row">
            <div className="lot-price">
              {price.toFixed(4)}
              <span className="unit"> tUSD/ADA</span>
            </div>
          </div>
          <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" height={H} aria-hidden="true">
            <path d={line} fill="none" stroke="var(--muted)" strokeWidth="1.5" />
            {BUYS.map((b, i) => (
              <circle key={i} cx={x(b)} cy={y(priceAt(b))} r="4" fill={t >= b ? "var(--data)" : "transparent"} stroke="var(--data)" strokeWidth="1" />
            ))}
            <circle cx={x(t)} cy={y(price)} r="4.5" fill="var(--lime)" />
          </svg>
        </div>
        <div className="swap-switch-row" aria-hidden="true">
          <span className="swap-switch">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M8 3v10M4 9l4 4 4-4" />
            </svg>
          </span>
        </div>
        <div className="tfield">
          <div className="tfield-head">
            <span className="lbl">Available</span>
            <span className="lbl">{sold} of 3 buyers filled</span>
          </div>
          <div className="tfield-row">
            <div className="lot-price">{available}</div>
            <span className="cur">
              <span className="cur-dot ada" aria-hidden="true">
                A
              </span>
              ADA
            </span>
          </div>
        </div>
        <p className="landing-demo-note mono dim">Illustration. Live lots load once a provider is set below.</p>
      </div>
    </article>
  );
}

const STEPS: [string, string, string][] = [
  ["01", "Open a lot", "Lock a block of ADA with a start price, a floor, an end time and a smallest slice."],
  ["02", "The price slides", "The asking price falls in a straight line to the floor. Nobody can move it by trading."],
  ["03", "Anyone buys a slice", "A buyer pays the price of the moment. The seller is paid in that same transaction."],
];

export const VIDEO_ID = "stwbIUHGoTc";

/** The 66-second explainer, loaded from YouTube only when the visitor presses play. */
export function Explainer() {
  const [play, setPlay] = useState(false);
  return (
    <section id="explainer" className="landing-video" aria-label="Glide in 66 seconds">
      <span className="lbl">Glide in 66 seconds</span>
      <div className="landing-video-frame">
        {play ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${VIDEO_ID}?autoplay=1&rel=0`}
            title="Glide in 66 seconds"
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <button type="button" className="landing-video-poster" onClick={() => setPlay(true)} aria-label="Play the Glide explainer video">
            <img src={`https://i.ytimg.com/vi/${VIDEO_ID}/hqdefault.jpg`} alt="" loading="lazy" />
            <span className="landing-video-play" aria-hidden="true">▶</span>
          </button>
        )}
      </div>
      <p className="dim mono landing-video-note">
        Also on <a href={`https://youtu.be/${VIDEO_ID}`} target="_blank" rel="noreferrer">YouTube</a>.
      </p>
    </section>
  );
}

export function HowItWorks() {
  return (
    <section className="landing-steps" aria-label="How a sale works">
      {STEPS.map(([n, title, body]) => (
        <div key={n} className="landing-step">
          <span className="landing-step-n">{n}</span>
          <h3>{title}</h3>
          <p>{body}</p>
        </div>
      ))}
    </section>
  );
}

export const ONE_LINER =
  "Glide is a Dutch-auction desk on Cardano: the price starts high and falls to the seller's floor, and anyone can buy any slice of the block at the price of the moment.";

export function Landing({ children }: { children: ReactNode }) {
  return (
    <>
      <section className="hero landing" aria-labelledby="landing-title">
        <div>
          <span className="chip chip-data">Live on Cardano preprod</span>
          <h1 id="landing-title" className="hero-h1 landing-h1" aria-label="Sell ADA in big blocks, at a price that slides.">
            <span aria-hidden="true">
              Sell ADA in big <span className="px-grid">blocks</span>, at a price that <span className="px-square">slides.</span>
            </span>
          </h1>
          <p className="landing-sub">{ONE_LINER}</p>
          <ul className="ws">
            <li>
              -- <b>No pool</b>, so a big sale does not crash the price.
            </li>
            <li>
              -- The seller is <b>paid</b> in the same transaction.
            </li>
            <li>
              -- Sellers <b>cancel</b> any time, even while the protocol is paused.
            </li>
          </ul>
          <div className="hero-meta">
            <a className="btn primary" href="#open-market">
              Open the live market
            </a>
            <a className="btn ghost" href="https://github.com/nikhil-pn/cardano-devx-2026" target="_blank" rel="noreferrer">
              Read the code
            </a>
            <a className="btn ghost" href="#explainer">
              Watch 66 s
            </a>
          </div>
        </div>
        <div className="hero-side">
          <DemoLot />
        </div>
      </section>

      <HowItWorks />
      <Explainer />

      <section id="open-market" className="landing-open">
        <span className="lbl">Open the live market</span>
        <p className="dim landing-open-note">
          The app reads the chain straight from a provider, with no backend. Paste a free{" "}
          <a href="https://demeter.run" target="_blank" rel="noreferrer">
            Demeter
          </a>{" "}
          Blockfrost-compatible key for preprod to see the live lots, then connect a wallet to buy or sell.
        </p>
        {children}
      </section>
    </>
  );
}

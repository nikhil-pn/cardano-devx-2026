// Same-origin read/evaluate/submit proxy for the hosted Glide demo. It holds
// a free Demeter (Blockfrost-compatible) preprod key in a server-side env var,
// so visitors see live lots without pasting a key. Only the calls Glide makes
// are forwarded; everything else is refused.
const GET_PREFIXES = ["addresses/", "assets/", "txs/", "blocks/", "epochs/", "network", "genesis", "scripts/", "accounts/", "pools/"];
const POST_PATHS = ["tx/submit", "utils/txs/evaluate", "utils/txs/evaluate/utxos"];

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

module.exports = async (req, res) => {
  const key = process.env.DEMETER_KEY;
  if (!key) return res.status(503).json({ error: "shared endpoint not configured" });
  const path = String(req.query.p || "").replace(/^\/+/, "");
  if (path.includes("..")) return res.status(400).json({ error: "bad path" });
  const ok =
    (req.method === "GET" && GET_PREFIXES.some((p) => path.startsWith(p))) ||
    (req.method === "POST" && POST_PATHS.includes(path));
  if (!ok) return res.status(403).json({ error: "not allowed on the shared endpoint" });
  const qs = new URLSearchParams(req.query);
  qs.delete("p");
  const url = `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/${path}${qs.toString() ? "?" + qs : ""}`;
  const init = { method: req.method, headers: {} };
  if (req.method === "POST") {
    init.body = await readBody(req);
    init.headers["content-type"] = req.headers["content-type"] || "application/cbor";
  }
  const upstream = await fetch(url, init);
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.status(upstream.status);
  res.setHeader("content-type", upstream.headers.get("content-type") || "application/json");
  res.setHeader("cache-control", "no-store");
  res.send(buf);
};

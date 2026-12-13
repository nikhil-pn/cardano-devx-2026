# Hosting (glide.exprmnts.fun)

The hosted app is the static `frontend/` build plus one small Vercel function, `api/bf.js`.

- The function holds a free Demeter (Blockfrost-compatible) **preprod** key in a server-side environment
  variable (`DEMETER_KEY`), so visitors see the live lots without pasting a key. The key is never in the
  browser bundle.
- It forwards only what Glide uses: chain reads (`addresses/`, `assets/`, `txs/`, `blocks/`, `epochs/`,
  `network`, `genesis`, `scripts/`, `accounts/`, `pools/`), transaction evaluation and transaction
  submission. Every other path gets 403.
- The frontend uses it only as the **last** fallback (`VITE_SHARED_PROVIDER_URL=/api/bf`); a key in
  `frontend/.env.local` or one pasted in the app always wins.

Build and deploy:

```bash
cd frontend && VITE_SHARED_PROVIDER_URL=/api/bf just build     # no provider key in the bundle
cp -r dist/* <deploy-dir>/ && cp -r ../hosting/api ../hosting/vercel.json <deploy-dir>/
vercel deploy --prod <deploy-dir>                               # DEMETER_KEY set as a Vercel env var
```

import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const offChain = resolve(repoRoot, "off-chain");

// The off-chain library is used straight from its build output (../off-chain/dist,
// made by `just -f off-chain/Justfile build`). Its dependencies, Mesh among them,
// stay in ../off-chain/node_modules, so the frontend and the library share one
// copy of Mesh instead of installing a second one here.
const OFF_CHAIN_ENTRY = resolve(offChain, "dist/index.js");
const MESH_CORE = resolve(offChain, "node_modules/@meshsdk/core");

const DEPLOYMENT_MODULE = "virtual:glide-deployment";
const RESOLVED_DEPLOYMENT_MODULE = `\0${DEPLOYMENT_MODULE}`;

/**
 * Serves the Settings deployment as a module, read at build/dev time from
 * deployments/preprod.json at the repo root (or VITE_DEPLOYMENT_FILE). When the
 * file is absent the module exports null and the app shows "not deployed yet".
 */
function glideDeployment(file: string): Plugin {
  // Shown in the UI; repo-relative so no local path ends up in the bundle.
  const shown = relative(repoRoot, file);
  return {
    name: "glide-deployment",
    resolveId(id) {
      return id === DEPLOYMENT_MODULE ? RESOLVED_DEPLOYMENT_MODULE : undefined;
    },
    configureServer(server) {
      // Reload the app when the file appears, changes or goes away. (It is not
      // added with addWatchFile: in dev that makes the page import the file, which
      // fails while it does not exist.)
      server.watcher.add(file);
      const onFs = (changed: string) => {
        if (resolve(changed) !== file) return;
        const graph = server.environments.client.moduleGraph;
        const mod = graph.getModuleById(RESOLVED_DEPLOYMENT_MODULE);
        if (mod) graph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", onFs);
      server.watcher.on("change", onFs);
      server.watcher.on("unlink", onFs);
    },
    load(id) {
      if (id !== RESOLVED_DEPLOYMENT_MODULE) return undefined;
      if (!existsSync(file)) {
        return `export default null;\nexport const deploymentFile = ${JSON.stringify(shown)};\nexport const deploymentError = null;`;
      }
      let json: unknown = null;
      let error: string | null = null;
      try {
        json = JSON.parse(readFileSync(file, "utf-8"));
      } catch (e) {
        error = `Could not parse ${shown}: ${(e as Error).message}`;
      }
      return (
        `export default ${JSON.stringify(json)};\n` +
        `export const deploymentFile = ${JSON.stringify(shown)};\n` +
        `export const deploymentError = ${JSON.stringify(error)};`
      );
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, here, "VITE_");
  // The repo's shared connection seam (../.env): a local devnet writes INDEXER_URL
  // there. Only used when the deployment file names a devnet network.
  const rootEnv = loadEnv(mode, repoRoot, "INDEXER_URL");
  const deploymentFile = env.VITE_DEPLOYMENT_FILE
    ? resolve(here, env.VITE_DEPLOYMENT_FILE)
    : resolve(repoRoot, "deployments/preprod.json");

  return {
    plugins: [
      react(),
      glideDeployment(deploymentFile),
    ],
    resolve: {
      alias: [
        { find: /^cardano-devx-2026-off-chain$/, replacement: OFF_CHAIN_ENTRY },
        { find: /^@meshsdk\/core$/, replacement: MESH_CORE },
        // Mesh and the Cardano SDK under it import Node's `buffer` and `process`.
        // Point every import of them, including those inside ../off-chain/node_modules,
        // at the browser packages installed here (src/polyfills.ts sets the globals).
        { find: /^buffer\/?$/, replacement: resolve(here, "node_modules/buffer/index.js") },
        { find: /^process(\/browser(\.js)?)?$/, replacement: resolve(here, "node_modules/process/browser.js") },
        // cbor (used by Mesh's providers) subclasses stream.Transform at load time.
        { find: /^stream\/?$/, replacement: resolve(here, "node_modules/stream-browserify/index.js") },
        { find: /^events\/?$/, replacement: resolve(here, "node_modules/events/events.js") },
        { find: /^util\/?$/, replacement: resolve(here, "node_modules/util/util.js") },
      ],
    },
    define: {
      global: "globalThis",
      __ROOT_INDEXER_URL__: JSON.stringify((rootEnv.INDEXER_URL ?? "").trim()),
    },
    server: {
      port: 5173,
      fs: { allow: [repoRoot] },
    },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 8000,
    },
  };
});

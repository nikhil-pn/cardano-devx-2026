// Globals that Mesh and the Cardano SDK expect from Node. Imported first by main.tsx.
import { Buffer } from "buffer";
import process from "process";

const g = globalThis as unknown as { Buffer?: typeof Buffer; process?: typeof process };
g.Buffer ??= Buffer;
g.process ??= process;

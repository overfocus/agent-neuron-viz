import { defineConfig, type Plugin } from "vite";
import path from "node:path";
import { createBridge } from "./bridge/api.ts";
import { findEngine, findRoot } from "./bridge/engine.ts";

// The agent-neuron checkout and its Rust engine: see bridge/engine.ts.
const root = findRoot();
const engine = findEngine(root) ?? path.join(root, "rust-engine/target/debug/neuron-engine");
// The demos checkout whose runs/current.json `?attach` follows.
const demos = path.resolve(process.env.AGENT_NEURON_DEMOS ?? "../agent-neuron-demos");

function mcpBridge(): Plugin {
  const bridge = createBridge({ root, engine, demos });
  return {
    name: "agent-neuron-mcp-bridge",
    configureServer(server) {
      server.middlewares.use(bridge.middleware);
      server.httpServer?.on("close", () => void bridge.close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(bridge.middleware);
    },
  };
}

export default defineConfig({
  plugins: [mcpBridge()],
  build: { chunkSizeWarningLimit: 900 },
  server: { port: Number(process.env.PORT ?? 5180), strictPort: false },
});

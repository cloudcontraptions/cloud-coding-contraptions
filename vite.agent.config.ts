import { defineConfig } from "vite";

// The VM agent: one dependency-free ES module for Node, delivered to each session VM.
export default defineConfig({
  build: {
    target: "node24",
    outDir: "out/agent",
    emptyOutDir: true,
    minify: true,
    ssr: "src/agent/cli.ts",
    rollupOptions: { output: { format: "es", entryFileNames: "ccc-agent.mjs" } },
  },
  ssr: { noExternal: true, target: "node" },
});

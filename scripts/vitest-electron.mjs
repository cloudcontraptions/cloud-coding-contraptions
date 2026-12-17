// Runs Vitest under Electron's own Node (ELECTRON_RUN_AS_NODE), so native modules such as
// better-sqlite3, rebuilt for Electron, load in tests exactly as they do in the app.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const vitestPkg = require.resolve("vitest/package.json");
const vitest = join(dirname(vitestPkg), require(vitestPkg).bin.vitest);

const child = spawn(electronPath, [vitest, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});

// ccc-agent: runs on each session VM. The app calls its commands over SSH and reads JSON back.
import { runCommand } from "./commands";
import { nodeSystem } from "./system";

const result = await runCommand(nodeSystem(), process.argv.slice(2));
if (result.output) process.stdout.write(result.output);
process.exitCode = result.code;

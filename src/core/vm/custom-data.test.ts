import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { build, type Rolldown } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair } from "../ssh/keys";
import { buildCustomData, CUSTOM_DATA_MAX_BYTES, encodeCustomData } from "./custom-data";

interface WriteFile {
  path: string;
  content: string;
  encoding?: string;
  permissions?: string;
  owner?: string;
}
interface CloudConfig {
  ssh_deletekeys: boolean;
  ssh_genkeytypes: string[];
  ssh_keys: Record<string, string>;
  ssh_authorized_keys: string[];
  ssh_pwauth: boolean;
  disable_root: boolean;
  write_files: WriteFile[];
  runcmd: string[][];
}

let agent: string;
const hostKey = generateKeyPair("ccc-k7p2x9qa-host");
const sessionKey = generateKeyPair("ccc-k7p2x9qa");

beforeAll(async () => {
  // The real agent bundle, so the size check means something.
  const result = await build({
    configFile: join(process.cwd(), "vite.agent.config.ts"),
    logLevel: "silent",
    build: { write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === "chunk");
  agent = chunk && chunk.type === "chunk" ? chunk.code : "";
  expect(agent.length).toBeGreaterThan(1000);
}, 60_000);

function make(): { text: string; config: CloudConfig } {
  const text = buildCustomData({ hostKey, sessionPublicKey: sessionKey.publicKey, agent });
  const [first, ...rest] = text.split("\n");
  expect(first).toBe("#cloud-config");
  return { text, config: JSON.parse(rest.join("\n")) as CloudConfig };
}

function file(config: CloudConfig, path: string): WriteFile & { text: string } {
  const f = config.write_files.find((w) => w.path === path);
  if (!f) throw new Error(`no ${path}`);
  const text =
    f.encoding === "gz+b64"
      ? gunzipSync(Buffer.from(f.content, "base64")).toString("utf8")
      : f.content;
  return { ...f, text };
}

describe("custom data", () => {
  // Spec 0001 AC-6: only the app's host key, and only the session's key for dev
  it("replaces the image's host keys with the app's, and generates none", () => {
    const { config } = make();
    expect(config.ssh_deletekeys).toBe(true);
    expect(config.ssh_genkeytypes).toEqual([]);
    expect(config.ssh_keys).toEqual({
      ed25519_private: hostKey.privateKey,
      ed25519_public: hostKey.publicKey,
    });
    expect(config.ssh_authorized_keys).toEqual([sessionKey.publicKey]);
    expect(config.ssh_pwauth).toBe(false);
    expect(config.disable_root).toBe(true);
  });

  // Spec 0001 AC-6: sshd lets in only dev, by public key, with only the app's host key
  it("configures sshd for dev by public key only", () => {
    const { config } = make();
    const sshd = file(config, "/etc/ssh/sshd_config.d/10-ccc.conf").text.split("\n");
    for (const line of [
      "HostKey /etc/ssh/ssh_host_ed25519_key",
      "AllowUsers dev",
      "AuthenticationMethods publickey",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "PermitRootLogin no",
    ]) {
      expect(sshd).toContain(line);
    }
    expect(sshd.filter((l) => l.startsWith("HostKey "))).toHaveLength(1);
  });

  // Spec 0001 AC-7: no swap, and secrets live in a tmpfs folder only dev can read
  it("turns swap off and makes /run/ccc on every boot", () => {
    const { config } = make();
    expect(file(config, "/etc/tmpfiles.d/ccc.conf").text).toBe("d /run/ccc 0700 dev dev -\n");
    const commands = config.runcmd.map((c) => c.join(" "));
    expect(commands).toContain("swapoff -a");
    expect(commands).toContain("systemctl mask --now swap.target");
    expect(commands).toContain("systemd-tmpfiles --create /etc/tmpfiles.d/ccc.conf");
    expect(commands.at(-1)).toBe("bash /usr/local/lib/ccc/setup.sh");
  });

  // Spec 0001 AC-14: the agent is installed, and its idle check runs every 2 minutes from boot
  it("installs the agent and its idle timer, before setup runs", () => {
    const { config } = make();
    expect(file(config, "/usr/local/lib/ccc/ccc-agent.mjs").text).toBe(agent);
    const wrapper = file(config, "/usr/local/bin/ccc-agent");
    expect(wrapper.permissions).toBe("0755");
    expect(wrapper.text).toContain('exec /usr/bin/node /usr/local/lib/ccc/ccc-agent.mjs "$@"');
    const service = file(config, "/etc/systemd/system/ccc-idle.service").text;
    expect(service).toContain("User=dev");
    expect(service).toContain("ExecStart=/usr/local/bin/ccc-agent idle-check");
    const timer = file(config, "/etc/systemd/system/ccc-idle.timer").text;
    expect(timer).toContain("OnBootSec=2min");
    expect(timer).toContain("OnUnitActiveSec=2min");
    const commands = config.runcmd.map((c) => c.join(" "));
    const timerAt = commands.indexOf("systemctl enable --now ccc-idle.timer");
    expect(timerAt).toBeGreaterThan(-1);
    expect(timerAt).toBeLessThan(commands.indexOf("bash /usr/local/lib/ccc/setup.sh"));
  });

  // Spec 0001 AC-7: the custom data never carries a token, whatever is set on the computer
  it("contains no secret, even when secrets are set in the environment", () => {
    const secrets = {
      ANTHROPIC_API_KEY: "sk-ant-api03-EXAMPLEexampleEXAMPLE",
      GH_TOKEN: "github_pat_11EXAMPLE0example_EXAMPLE",
      GITHUB_TOKEN: "ghp_EXAMPLEexampleEXAMPLEexample0000",
      CCC_LIVE_ANTHROPIC_API_KEY: "sk-ant-api03-LIVEexampleLIVE",
    };
    const saved = { ...process.env };
    Object.assign(process.env, secrets);
    try {
      const { text } = make();
      const everything = [
        text,
        ...make().config.write_files.map((f) => file(make().config, f.path).text),
      ].join("\n");
      for (const value of Object.values(secrets)) expect(everything).not.toContain(value);
      expect(everything).not.toContain(sessionKey.privateKey);
      expect(everything).not.toMatch(/sk-ant-|github_pat_|ghp_/);
    } finally {
      process.env = saved;
    }
  });

  it("stays under 60 KB, with LF line endings everywhere", () => {
    const { text, config } = make();
    expect(Buffer.byteLength(text)).toBeLessThan(CUSTOM_DATA_MAX_BYTES);
    expect(CUSTOM_DATA_MAX_BYTES).toBe(60 * 1024);
    expect(text).not.toContain("\r");
    for (const f of config.write_files)
      expect(file(config, f.path).text, f.path).not.toContain("\r");
    expect(readFileSync(join(process.cwd(), "src/core/vm/setup.sh"), "utf8")).not.toContain("\r");
    expect(Buffer.from(encodeCustomData(text), "base64").toString("utf8")).toBe(text);
  });

  it("refuses keys that aren't ed25519 public keys", () => {
    expect(() =>
      buildCustomData({ hostKey, sessionPublicKey: sessionKey.privateKey, agent: "x" }),
    ).toThrow(/public key/);
  });
});

/** bash, or on Windows Git for Windows' bash (next to git), not WSL's. */
function bashPath(): string {
  if (process.platform !== "win32") return "bash";
  const execPath = spawnSync("git", ["--exec-path"]).stdout.toString().trim();
  const bash = resolve(execPath, "..", "..", "..", "bin", "bash.exe");
  if (!existsSync(bash)) throw new Error(`Git for Windows' bash isn't at ${bash}`);
  return bash;
}

describe("setup.sh", () => {
  const script = readFileSync(join(process.cwd(), "src/core/vm/setup.sh"), "utf8");

  // Spec 0001 AC-4: setup writes each step's status for the tab to show
  it("writes each step's status in the agent's format", () => {
    expect(script).toContain("STATUS=/var/lib/ccc/setup-status");
    expect(script).toMatch(/echo "step \$name running" >> "\$STATUS"/);
    expect(script).toMatch(/echo "done ok" >> "\$STATUS"/);
    const steps = [...script.matchAll(/^step ([a-z-]+) /gm)].map((m) => m[1]);
    expect(steps).toEqual([
      "base",
      "environment",
      "node",
      "github-cli",
      "claude-code",
      "memory",
      "docker",
      "python",
      "rust",
    ]);
  });

  // Spec 0001 AC-7: setup never turns swap on
  it("never makes swap", () => {
    expect(script).not.toMatch(/mkswap|swapon \//);
    expect(script).toContain("ResourceDisk.EnableSwap=n");
  });

  it("parses with bash -n", () => {
    const result = spawnSync(bashPath(), ["-n", join(process.cwd(), "src/core/vm/setup.sh")]);
    expect(result.stderr.toString()).toBe("");
    expect(result.status).toBe(0);
  });
});

import { gzipSync } from "node:zlib";
import type { KeyPair } from "../ssh/keys";
import setupScript from "./setup.sh?raw";

/** The session user on every VM. */
export const VM_USER = "dev";

/** Azure allows 64 KB of custom data; this leaves room. */
export const CUSTOM_DATA_MAX_BYTES = 60 * 1024;

export interface CustomDataInput {
  /** The VM's host key, made by the app. The private half goes to the VM, and only there. */
  hostKey: KeyPair;
  /** The session's login key (public half only). */
  sessionPublicKey: string;
  /** The agent bundle (out/agent/ccc-agent.mjs). */
  agent: string;
}

const ED25519_PUBLIC = /^ssh-ed25519 [A-Za-z0-9+/]+=*( \S+)?$/;

const SSHD_CONFIG = `# Cloud Coding Contraptions: only dev, only by key, only with the app's host key.
HostKey /etc/ssh/ssh_host_ed25519_key
AllowUsers ${VM_USER}
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding no
PermitTunnel no
ClientAliveInterval 30
ClientAliveCountMax 4
`;

const AGENT_WRAPPER = `#!/bin/sh
exec /usr/bin/node /usr/local/lib/ccc/ccc-agent.mjs "$@"
`;

const IDLE_SERVICE = `[Unit]
Description=Stop this VM when its session has been idle for its limit

[Service]
Type=oneshot
User=${VM_USER}
ExecStart=/usr/local/bin/ccc-agent idle-check
`;

const IDLE_TIMER = `[Unit]
Description=Check every 2 minutes whether this session is idle

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
AccuracySec=15s

[Install]
WantedBy=timers.target
`;

const TMUX_CONF = `set -g history-limit 100000
set -g mouse on
set -g status off
set -g default-terminal "tmux-256color"
set -sg escape-time 10
set -g focus-events on
set -s extended-keys on
set -as terminal-features "xterm*:extkeys"
`;

function gz64(text: string): string {
  return gzipSync(Buffer.from(text, "utf8"), { level: 9 }).toString("base64");
}

/**
 * The cloud-init custom data for a session VM. It's written as JSON, which cloud-init reads as
 * YAML, after the "#cloud-config" line. It carries the host key, the session's public key, the
 * setup script and the agent, and never a token: the app sends those over SSH once it connects.
 */
export function buildCustomData(input: CustomDataInput): string {
  const { hostKey, sessionPublicKey, agent } = input;
  if (!ED25519_PUBLIC.test(sessionPublicKey))
    throw new Error("The session key must be an ed25519 public key");
  if (!ED25519_PUBLIC.test(hostKey.publicKey))
    throw new Error("The host key must be an ed25519 public key");
  if (!hostKey.privateKey.includes("BEGIN OPENSSH PRIVATE KEY"))
    throw new Error("The host key's private half is missing");

  const config = {
    ssh_deletekeys: true,
    ssh_genkeytypes: [],
    ssh_keys: { ed25519_private: hostKey.privateKey, ed25519_public: hostKey.publicKey },
    ssh_authorized_keys: [sessionPublicKey],
    ssh_pwauth: false,
    disable_root: true,
    write_files: [
      { path: "/etc/ssh/sshd_config.d/10-ccc.conf", permissions: "0644", content: SSHD_CONFIG },
      {
        path: "/etc/tmpfiles.d/ccc.conf",
        permissions: "0644",
        content: `d /run/ccc 0700 ${VM_USER} ${VM_USER} -\n`,
      },
      { path: "/etc/tmux.conf", permissions: "0644", content: TMUX_CONF },
      {
        path: "/usr/local/lib/ccc/ccc-agent.mjs",
        permissions: "0755",
        encoding: "gz+b64",
        content: gz64(agent),
      },
      { path: "/usr/local/bin/ccc-agent", permissions: "0755", content: AGENT_WRAPPER },
      {
        path: "/usr/local/lib/ccc/setup.sh",
        permissions: "0755",
        encoding: "gz+b64",
        content: gz64(setupScript),
      },
      { path: "/etc/systemd/system/ccc-idle.service", permissions: "0644", content: IDLE_SERVICE },
      { path: "/etc/systemd/system/ccc-idle.timer", permissions: "0644", content: IDLE_TIMER },
    ],
    runcmd: [
      ["swapoff", "-a"],
      ["systemctl", "mask", "--now", "swap.target"],
      ["systemd-tmpfiles", "--create", "/etc/tmpfiles.d/ccc.conf"],
      ["install", "-d", "-o", VM_USER, "-g", VM_USER, "-m", "0755", "/var/lib/ccc"],
      // sshd rereads its config per connection; a running daemon needs a reload.
      ["systemctl", "try-reload-or-restart", "ssh.service"],
      // The idle timer starts before setup, so even a VM whose setup fails stops itself.
      ["systemctl", "daemon-reload"],
      ["systemctl", "enable", "--now", "ccc-idle.timer"],
      ["bash", "/usr/local/lib/ccc/setup.sh"],
    ],
  };
  const text = `#cloud-config\n${JSON.stringify(config, null, 1)}\n`;
  const size = Buffer.byteLength(text);
  if (size >= CUSTOM_DATA_MAX_BYTES) {
    throw new Error(`The custom data is ${size} bytes; the limit is ${CUSTOM_DATA_MAX_BYTES}`);
  }
  return text;
}

/** Azure takes custom data base64-encoded. */
export function encodeCustomData(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

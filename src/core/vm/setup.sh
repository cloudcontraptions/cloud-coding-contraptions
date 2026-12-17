#!/bin/bash
# First-boot setup for a Cloud Coding Contraptions session VM (Ubuntu 24.04). cloud-init runs it
# once as root from the custom data. It holds no secrets: the app sends those later over SSH.
#
# Each step appends "step <name> running|ok|failed" to the status file, and the end appends
# "done ok" or "done failed <first failed step>". The app shows the steps in the session's tab.
# One failed step doesn't stop the others. Progress goes to /var/log/ccc-setup.log.
set -uo pipefail

DEV_USER=dev
DEV_HOME=/home/dev
STATUS=/var/lib/ccc/setup-status

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
install -d -o "$DEV_USER" -g "$DEV_USER" -m 0755 /var/lib/ccc
: > "$STATUS"
chmod 0644 "$STATUS"
exec > >(tee -a /var/log/ccc-setup.log) 2>&1
echo "##### ccc setup started $(date -Is)"

FAILED=()
step() {
  local name=$1
  shift
  echo "step $name running" >> "$STATUS"
  echo
  echo "##### $name"
  ( set -e; "$@" )
  local rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "step $name ok" >> "$STATUS"
    echo "##### $name: ok"
  else
    echo "step $name failed" >> "$STATUS"
    echo "##### $name: FAILED ($rc)"
    FAILED+=("$name")
  fi
}
apt_update() { apt-get -o DPkg::Lock::Timeout=900 -o Acquire::Retries=3 update; }
apt_install() { apt-get -o DPkg::Lock::Timeout=900 -o Acquire::Retries=3 install -y --no-install-recommends "$@"; }
codename() { . /etc/os-release && echo "$VERSION_CODENAME"; }
arch() { dpkg --print-architecture; }
as_dev() { sudo -u "$DEV_USER" -H bash -s; }

base_packages() {
  apt_update
  apt_install build-essential pkg-config libssl-dev git git-lfs curl wget ca-certificates gnupg \
    unzip zip xz-utils jq ripgrep fd-find tree tmux htop earlyoom sqlite3 \
    python3 python3-venv python3-pip
  ln -sf "$(command -v fdfind)" /usr/local/bin/fd
}

dev_environment() {
  install -d -o "$DEV_USER" -g "$DEV_USER" "$DEV_HOME/.config" "$DEV_HOME/.config/ccc" \
    "$DEV_HOME/.local" "$DEV_HOME/.local/bin" "$DEV_HOME/work"
  # Each cargo build uses at most three quarters of the vCPUs, so one session can't freeze its VM.
  local jobs=$(( $(nproc) * 3 / 4 ))
  [ "$jobs" -ge 2 ] || jobs=2
  cat > "$DEV_HOME/.config/ccc/env.sh" <<ENV
# Tool paths and build limits. Sourced by ~/.profile and the top of ~/.bashrc, so
# non-interactive shells (Claude Code's included) get them too.
[ -n "\${CCC_ENV:-}" ] && return 0
export CCC_ENV=1
export PATH="\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH"
export CARGO_BUILD_JOBS=$jobs
ENV
  local line='. "$HOME/.config/ccc/env.sh"'
  grep -qxF "$line" "$DEV_HOME/.bashrc" || sed -i "1i $line" "$DEV_HOME/.bashrc"
  grep -qxF "$line" "$DEV_HOME/.profile" || sed -i "1i $line" "$DEV_HOME/.profile"
  chown "$DEV_USER:$DEV_USER" "$DEV_HOME/.config/ccc/env.sh" "$DEV_HOME/.bashrc" "$DEV_HOME/.profile"
}

node_24() {
  # Node 24 runs the agent, and repos use it too.
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL --retry 3 https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  chmod a+r /etc/apt/keyrings/nodesource.gpg
  echo "deb [arch=$(arch) signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt_update
  apt_install nodejs
  node --version
}

github_cli() {
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL --retry 3 https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
  chmod a+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(arch) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list
  apt_update
  apt_install gh
}

claude_code() {
  as_dev <<'SH'
set -euo pipefail
. "$HOME/.config/ccc/env.sh"
command -v claude > /dev/null || curl -fsSL --retry 3 https://claude.ai/install.sh | bash
claude --version
SH
}

memory_limits() {
  # No swap anywhere: memory holding tokens must never reach a disk.
  swapoff -a
  if [ -f /etc/waagent.conf ]; then
    sed -i 's/^ResourceDisk.EnableSwap=.*/ResourceDisk.EnableSwap=n/' /etc/waagent.conf
  fi
  [ -z "$(swapon --show --noheadings)" ]
  cat > /etc/sysctl.d/90-ccc.conf <<'CONF'
# File watchers (dev servers, cargo watch).
fs.inotify.max_user_watches = 1048576
fs.inotify.max_user_instances = 1024
CONF
  sysctl --system > /dev/null
  # Stop the biggest build job before memory runs out, instead of letting the VM freeze.
  # Never pick sshd, tmux, systemd, Docker or Claude Code.
  cat > /etc/default/earlyoom <<'CONF'
EARLYOOM_ARGS="-r 3600 -m 6 --prefer ^(rustc|cc1|cc1plus|ld|ld\.lld|lld|cargo|java|node)$ --avoid ^(sshd|tmux.*|systemd.*|dockerd|containerd.*|claude|[0-9]+\.[0-9]+\.[0-9]+)$"
CONF
  systemctl enable earlyoom
  systemctl restart earlyoom
}

docker_engine() {
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL --retry 3 https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(arch) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(codename) stable" \
    > /etc/apt/sources.list.d/docker.list
  apt_update
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  mkdir -p /etc/docker
  cat > /etc/docker/daemon.json <<'CONF'
{
  "log-driver": "local",
  "log-opts": { "max-size": "20m", "max-file": "3" }
}
CONF
  systemctl enable docker
  systemctl restart docker
  usermod -aG docker "$DEV_USER"
}

python_uv() {
  as_dev <<'SH'
set -euo pipefail
. "$HOME/.config/ccc/env.sh"
command -v uv > /dev/null || curl -LsSf --retry 3 https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
uv --version
SH
}

rust() {
  as_dev <<'SH'
set -euo pipefail
. "$HOME/.config/ccc/env.sh"
if ! command -v rustup > /dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf --retry 3 https://sh.rustup.rs \
    | sh -s -- -y --no-modify-path --profile default --default-toolchain stable
fi
rustc --version
SH
}

step base base_packages
step environment dev_environment
step node node_24
step github-cli github_cli
step claude-code claude_code
step memory memory_limits
step docker docker_engine
step python python_uv
step rust rust

echo
echo "##### ccc setup finished $(date -Is)"
if [ ${#FAILED[@]} -eq 0 ]; then
  echo "done ok" >> "$STATUS"
else
  echo "done failed ${FAILED[0]}" >> "$STATUS"
fi
[ ${#FAILED[@]} -eq 0 ]

#!/usr/bin/env bash
set -euo pipefail

# Idempotent Ubuntu 24.04 LTS bootstrap for a Hetzner CX23 running Coolify v4.
# Security model:
#   - Zero public HTTP/HTTPS/admin ports (all web & ops traffic enters via outbound cloudflared tunnel)
#   - NO Tailscale on the host VM (keeps VM completely isolated from your private tailnet)
#   - Optional SSH access restricted to ADMIN_ALLOW_IPS (comma-separated static public IPs/CIDRs, e.g. Exit Node IP)
#
# Usage:
#   sudo ADMIN_ALLOW_IPS="203.0.113.10/32" ADMIN_USER="deploy" ./infra/hetzner/bootstrap.sh

if [ "$(id -u)" -ne 0 ]; then
  echo "Error: run this script as root (e.g. sudo ./infra/hetzner/bootstrap.sh)" >&2
  exit 1
fi

if [ -f /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "==> Detected OS: ${PRETTY_NAME:-unknown}"
  if [ "${ID:-}" != "ubuntu" ] && [ "${ID:-}" != "debian" ]; then
    echo "Error: this bootstrap script targets Ubuntu 24.04 LTS (or Debian)." >&2
    exit 1
  fi
fi

ADMIN_USER="${ADMIN_USER:-}"
ADMIN_ALLOW_IPS="${ADMIN_ALLOW_IPS:-}"
SWAP_SIZE="${SWAP_SIZE:-2G}"
SKIP_COOLIFY="${SKIP_COOLIFY:-false}"

export DEBIAN_FRONTEND=noninteractive

echo "==> Installing base packages & security updates"
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  fail2ban \
  jq \
  ufw \
  unattended-upgrades

# Enable automatic security updates
cat <<'EOF' > /etc/apt/apt.conf.d/20auto-upgrades
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

# Optional non-root sudo user inheriting root's authorized_keys
if [ -n "${ADMIN_USER}" ]; then
  if ! id "${ADMIN_USER}" >/dev/null 2>&1; then
    echo "==> Creating admin user ${ADMIN_USER}"
    useradd -m -s /bin/bash -G sudo "${ADMIN_USER}"
    if [ -f /root/.ssh/authorized_keys ]; then
      install -d -m 700 -o "${ADMIN_USER}" -g "${ADMIN_USER}" "/home/${ADMIN_USER}/.ssh"
      install -m 600 -o "${ADMIN_USER}" -g "${ADMIN_USER}" /root/.ssh/authorized_keys "/home/${ADMIN_USER}/.ssh/authorized_keys"
    fi
    echo "${ADMIN_USER} ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-${ADMIN_USER}"
    chmod 440 "/etc/sudoers.d/90-${ADMIN_USER}"
  else
    echo "==> Admin user ${ADMIN_USER} already exists"
  fi
fi

echo "==> Hardening SSH daemon"
cat <<'EOF' > /etc/ssh/sshd_config.d/99-stockchain-hardening.conf
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
X11Forwarding no
MaxAuthTries 4
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
if sshd -t; then
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
else
  echo "Error: sshd config validation failed; removing hardening drop-in" >&2
  rm -f /etc/ssh/sshd_config.d/99-stockchain-hardening.conf
  exit 1
fi

echo "==> Ensuring ${SWAP_SIZE} swap cushion for CX23 (4 GB RAM)"
if ! swapon --show | grep -q '/swapfile'; then
  if [ ! -f /swapfile ]; then
    fallocate -l "${SWAP_SIZE}" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
fi
if ! grep -q '^/swapfile ' /etc/fstab; then
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Applying kernel tuning (/etc/sysctl.d/99-stockchain.conf)"
cat <<'EOF' > /etc/sysctl.d/99-stockchain.conf
vm.swappiness=10
vm.vfs_cache_pressure=50
net.core.somaxconn=4096
EOF
sysctl --system >/dev/null

echo "==> Configuring Docker daemon log rotation & live-restore"
mkdir -p /etc/docker
DAEMON_JSON="/etc/docker/daemon.json"
if [ -f "${DAEMON_JSON}" ]; then
  TMP_JSON="$(mktemp)"
  jq '. + {
    "log-driver": "json-file",
    "log-opts": ((.["log-opts"] // {}) + {"max-size": "10m", "max-file": "3"}),
    "live-restore": true
  }' "${DAEMON_JSON}" > "${TMP_JSON}"
  mv "${TMP_JSON}" "${DAEMON_JSON}"
else
  cat <<'EOF' > "${DAEMON_JSON}"
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  },
  "live-restore": true
}
EOF
fi
chmod 644 "${DAEMON_JSON}"

echo "==> Enabling fail2ban for SSH"
cat <<'EOF' > /etc/fail2ban/jail.d/sshd-stockchain.local
[sshd]
enabled = true
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban

echo "==> Configuring UFW firewall (zero public HTTP/HTTPS/dashboard ports)"
ufw --force default deny incoming
ufw --force default allow outgoing
if [ -n "${ADMIN_ALLOW_IPS}" ]; then
  IFS=',' read -r -a ALLOW_ARR <<< "${ADMIN_ALLOW_IPS}"
  for cidr in "${ALLOW_ARR[@]}"; do
    clean_cidr="$(printf '%s' "${cidr}" | xargs)"
    if [ -n "${clean_cidr}" ]; then
      ufw allow from "${clean_cidr}" to any port 22 proto tcp comment "Stockchain admin SSH"
    fi
  done
  echo "    Allowed TCP/22 strictly from: ${ADMIN_ALLOW_IPS}"
else
  ufw allow 22/tcp comment "Temporary SSH (restrict via Hetzner Cloud Firewall!)"
  echo "WARNING: ADMIN_ALLOW_IPS is empty; TCP/22 remains allowed in UFW."
  echo "         Restrict TCP/22 in Hetzner Cloud Firewall (or re-run with ADMIN_ALLOW_IPS=<your-ip>/32)."
fi
ufw --force enable

echo "==> Installing weekly Docker image/build-cache prune timer (protects 40 GB NVMe)"
cat <<'EOF' > /etc/systemd/system/stockchain-docker-prune.service
[Unit]
Description=Prune unused Docker images and build cache older than 7 days
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/bin/docker image prune -af --filter "until=168h"
ExecStart=/usr/bin/docker builder prune -af --filter "until=168h"
EOF

cat <<'EOF' > /etc/systemd/system/stockchain-docker-prune.timer
[Unit]
Description=Weekly Docker prune for Hetzner CX23 disk hygiene

[Timer]
OnCalendar=Sun *-*-* 04:00:00
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now stockchain-docker-prune.timer

if [ "${SKIP_COOLIFY}" = "true" ]; then
  echo "==> SKIP_COOLIFY=true; skipping Coolify v4 installation"
elif [ -d /data/coolify/source ]; then
  echo "==> Coolify v4 already installed at /data/coolify/source"
else
  echo "==> Installing Coolify v4"
  curl -fsSL https://cdn.coollabs.io/coolify/install.sh | bash
fi

if systemctl is-active --quiet docker; then
  systemctl reload docker 2>/dev/null || true
fi

echo ""
echo "Bootstrap complete!"
echo "Next steps (see infra/coolify/README.md):"
echo "  1. Apply Hetzner Cloud Firewall: DENY ALL inbound TCP except optional TCP/22 from your static IP."
echo "  2. Create Cloudflare Tunnel + Access app (ops-coolify.0nchain.dev, ops-grafana.0nchain.dev)."
echo "  3. Complete initial Coolify setup via SSH port-forward: ssh -L 8000:127.0.0.1:8000 <user>@<server>"
echo "     then immediately switch Coolify Instance URL to https://ops-coolify.0nchain.dev."
echo "  4. Deploy platform.compose.yml, infra/monitoring, stockchain-api, and stockchain-indexer."

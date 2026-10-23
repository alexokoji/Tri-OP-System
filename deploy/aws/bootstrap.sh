#!/usr/bin/env bash
# Prepares a brand-new Ubuntu 24.04 server for Tri-OP: swap space, Docker, Git and the AWS command line.
# Use it either as the "User data" of the EC2 launch screen (it then runs by itself at first boot) or by hand:  sudo bash bootstrap.sh
# Safe to run twice. It does not touch Tri-OP itself; install.sh does that.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
export DEBIAN_FRONTEND=noninteractive
exec > >(tee -a /var/log/triop-bootstrap.log) 2>&1
echo "== Tri-OP bootstrap $(date -u +%FT%TZ)"

# 2 GB of swap so building the app and the database fit on a 1 GB server.
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-triop.conf; sysctl -p /etc/sysctl.d/99-triop.conf
fi

apt-get update -y
apt-get install -y docker.io docker-compose-v2 git curl unzip cron ca-certificates
systemctl enable --now docker cron
# Security updates install themselves.
apt-get install -y unattended-upgrades

# AWS command line (used for the nightly backup; it signs in with the server's IAM role, no keys are stored).
if ! command -v aws >/dev/null; then
  arch=$(uname -m); [ "$arch" = aarch64 ] && pkg=awscli-exe-linux-aarch64.zip || pkg=awscli-exe-linux-x86_64.zip
  tmp=$(mktemp -d); curl -fsSL "https://awscli.amazonaws.com/$pkg" -o "$tmp/aws.zip"
  unzip -q "$tmp/aws.zip" -d "$tmp" && "$tmp/aws/install"; rm -rf "$tmp"
fi

# The default login user may run Docker.
for u in ubuntu ec2-user; do id "$u" >/dev/null 2>&1 && usermod -aG docker "$u" || true; done
echo "== Done. Log out and back in once so the Docker permission applies, then follow the guide from step 6."

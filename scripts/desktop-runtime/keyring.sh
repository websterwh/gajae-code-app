#!/usr/bin/env bash
set -euo pipefail
# Never unlock or replace a developer's existing keyring.
export HOME="$(mktemp -d)"
export XDG_RUNTIME_DIR="$HOME/runtime" XDG_DATA_HOME="$HOME/data" XDG_CONFIG_HOME="$HOME/config"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME"
openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets
gnome-keyring-daemon --start --components=secrets
node --import tsx --test server/modules/automation/native-session.integration.ts

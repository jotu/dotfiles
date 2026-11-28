#!/usr/bin/env bash
# Run approved, preinstalled candidate packages without discovering host settings.
# Usage: bash tests/run-pi-mcp-integration.sh /absolute/package-install-directory
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
packages="${1:?Pass a directory containing the reviewed candidate node_modules}"
packages="$(cd -- "$packages" && pwd)"
node_bin="$(command -v node)"
mkdir -p "$repo_root/.vscode"
run_dir="$(mktemp -d "$repo_root/.vscode/pi-mcp-integration.XXXXXX")"
trap 'rm -rf "$run_dir"' EXIT
mkdir -p "$run_dir/home" "$run_dir/tmp" "$run_dir/agent" "$run_dir/config"
env -i HOME="$run_dir/home" TMPDIR="$run_dir/tmp" \
  XDG_CONFIG_HOME="$run_dir/config" PI_CODING_AGENT_DIR="$run_dir/agent" \
  PI_MCP_CONFIG_MODE=exclusive MCP_UI_VIEWER=none \
  MCP_TEST_PACKAGE_DIR="$packages" MCP_TEST_RUN_DIR="$run_dir" \
  PATH="$(dirname -- "$node_bin"):/usr/bin:/bin:/usr/sbin:/sbin" \
  "$node_bin" "$repo_root/tests/run-with-deadline.mjs" 120000 \
    "$node_bin" --test "$repo_root/tests/test-pi-mcp-integration.mjs" "$repo_root/tests/test-pi-subagent-mcp-integration.mjs"

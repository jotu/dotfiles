#!/usr/bin/env bash
# Use an explicitly approved, installed Pi SDK; never install or discover host resources.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
sdk="${1:?Pass the approved installed Pi SDK package directory}"
sdk="$(cd -- "$sdk" && pwd)"
node_bin="$(command -v node)"
mkdir -p "$repo_root/.vscode"
run_dir="$(mktemp -d "$repo_root/.vscode/pi-tool-results.XXXXXX")"
trap 'rm -rf "$run_dir"' EXIT
mkdir -p "$run_dir/home" "$run_dir/tmp" "$run_dir/agent" "$run_dir/config"
env -i HOME="$run_dir/home" TMPDIR="$run_dir/tmp" \
  XDG_CONFIG_HOME="$run_dir/config" PI_CODING_AGENT_DIR="$run_dir/agent" \
  TOOL_RESULTS_TEST_SDK="$sdk" TOOL_RESULTS_TEST_RUN_DIR="$run_dir" \
  PATH="$(dirname -- "$node_bin"):/usr/bin:/bin:/usr/sbin:/sbin" \
  "$node_bin" "$repo_root/tests/run-with-deadline.mjs" 120000 \
    "$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types --test \
    "$repo_root/tests/test-pi-untrusted-tool-results-integration.mjs"

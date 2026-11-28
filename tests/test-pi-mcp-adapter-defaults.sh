#!/usr/bin/env bash
# Verify the managed MCP adapter default keeps user data and user choices.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
template="$repo_root/dot_pi/agent/modify_private_mcp-adapter.json"
data='{"chezmoi":{"os":"darwin","arch":"arm64"},"work":{"enable":false}}'
render() {
  printf '%s' "$1" | chezmoi execute-template --source "$repo_root" --with-stdin \
    --override-data "$data" --file "$template"
}
check() { jq -e "$2" <<<"$1" >/dev/null || { echo "Unexpected output: $1" >&2; exit 1; }; }

check "$(render '')" '.settings.semanticSearch == false'
check "$(render '{"mcpServers":{"fixture":{"command":"fixture-cmd"}},"settings":{"hostConfigDiscovery":"off"}}')" \
  '.settings.semanticSearch == false and .settings.hostConfigDiscovery == "off" and .mcpServers.fixture.command == "fixture-cmd"'
check "$(render '{"settings":{"semanticSearch":{"allowedServers":["fixture"]}}}')" \
  '.settings.semanticSearch.allowedServers == ["fixture"]'
check "$(render '{"settings":{"semanticSearch":false}}')" '.settings.semanticSearch == false'
check "$(render '// comment
{"mcpServers":{}}')" '.settings.semanticSearch == false'
once=$(render '{"mcpServers":{"a":{}}}')
[ "$(render "$once")" = "$once" ] || { echo 'Rendering is not idempotent.' >&2; exit 1; }
printf 'MCP adapter defaults passed.\n'

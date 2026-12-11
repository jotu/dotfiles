#!/usr/bin/env bash
# Check oMLX profile boundaries without a configured home or network access.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT
for profile in 'darwin false' 'darwin true'; do
  read -r os work <<< "$profile"
  data=$(jq -c --arg os "$os" --argjson work "$work" --arg src "$repo_root" \
    '. + {chezmoi: {os: $os, arch: "arm64", sourceDir: $src}} | .work.enable = $work' \
    "$repo_root/tests/fixtures/chezmoi-data.json")
  render() { chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --override-data "$data" --file "$1"; }
  render "$repo_root/dot_config/mise/conf.d/00-tasks-omlx.toml.tmpl" >"$tmp_dir/base.toml"
  chezmoi --config /dev/null --config-format toml execute-template --with-stdin \
    '{{ .chezmoi.stdin | fromToml | toJson }}' <"$tmp_dir/base.toml" >"$tmp_dir/base.json"
  render "$repo_root/.chezmoitemplates/pi-settings.json.tmpl" >"$tmp_dir/settings.json"
  printf '%s' '{"customKey":"keep","providers":{"example":{"baseUrl":"http://127.0.0.1:1234"},"omlx":{"models":[{"id":"old-local"}]}}}' |
    chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --with-stdin --override-data "$data" \
      --file "$repo_root/dot_pi/agent/modify_private_models.json" >"$tmp_dir/models.json"
  jq -e '.customKey == "keep" and .providers.example.baseUrl == "http://127.0.0.1:1234"' "$tmp_dir/models.json" >/dev/null
  printf '' | chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --with-stdin --override-data "$data" \
    --file "$repo_root/dot_pi/agent/modify_private_models.json" >"$tmp_dir/fresh-models.json"
  if [[ "$work" == true ]]; then
    jq -e '.providers == {}' "$tmp_dir/fresh-models.json" >/dev/null
  else
    jq -e '.providers.omlx.models | length == 4' "$tmp_dir/fresh-models.json" >/dev/null
  fi
  render "$repo_root/.chezmoiignore" >"$tmp_dir/ignore"
  if [[ "$os" == darwin ]]; then
    jq -e '.tasks | has("omlx:model:install") and has("omlx:start") and has("omlx:restart")' "$tmp_dir/base.json" >/dev/null
    if grep -Fxq '.pi/agent/models.json' "$tmp_dir/ignore"; then
      echo 'Pi models.json unexpectedly ignored' >&2
      exit 1
    fi
    if [[ "$work" == true ]]; then
      jq -e '(.tasks | has("omlx:install") | not) and (.tasks."omlx:model:install".usage | contains("qwen3-14b-4bit"))' "$tmp_dir/base.json" >/dev/null
      jq -e '.providers | has("omlx") | not' "$tmp_dir/models.json" >/dev/null
      jq -e '[.enabledModels[] | select(startswith("omlx/"))] | length == 0' "$tmp_dir/settings.json" >/dev/null
    else
      jq -e '(.tasks | has("omlx:install")) and (.tasks."omlx:model:install".usage | contains("qwen3.5-9b-4bit"))' "$tmp_dir/base.json" >/dev/null
      jq -e '[.providers.omlx.models[].id] == ["qwen3.5-9b-4bit", "qwen3.5-4b-4bit", "gpt-oss-20b-mxfp4-q4", "Qwen4-35B-A3B-3bit-text"]' "$tmp_dir/models.json" >/dev/null
      jq -e '[.enabledModels[] | select(startswith("omlx/"))] | length == 0' "$tmp_dir/settings.json" >/dev/null
      jq -e '.providers.omlx.models[] | select(.id == "Qwen4-35B-A3B-3bit-text") | .input == ["text"] and .contextWindow == 32768 and .maxTokens == 2048' "$tmp_dir/models.json" >/dev/null
      printf '%s' '{"version":1,"custom":"keep","models":{"other":{"custom":"keep"},"Qwen4-35B-A3B-3bit-text":{"custom":"keep","trust_remote_code":true,"external_engine":"splash"}}}' |
        chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --with-stdin --override-data "$data" \
          --file "$repo_root/dot_omlx/modify_private_model_settings.json" >"$tmp_dir/omlx-model-settings.json"
      jq -e '.version == 1 and .custom == "keep" and .models.other.custom == "keep" and (.models["Qwen4-35B-A3B-3bit-text"] | .custom == "keep" and .qwen4_ple_ssd_offload == true and .trust_remote_code == false and .external_engine == "splash" and .max_context_window == 32768)' "$tmp_dir/omlx-model-settings.json" >/dev/null
      printf '' | chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --with-stdin --override-data "$data" \
        --file "$repo_root/dot_omlx/modify_private_model_settings.json" >"$tmp_dir/omlx-model-settings-fresh.json"
      jq -e '.version == 3 and .models["Qwen4-35B-A3B-3bit-text"].trust_remote_code == false' "$tmp_dir/omlx-model-settings-fresh.json" >/dev/null
    fi
  fi
done

# Applying personal Pi settings removes local cycle entries but preserves other settings.
data=$(jq -c --arg src "$repo_root" \
  '. + {chezmoi: {os: "darwin", arch: "arm64", sourceDir: $src}} | .work.enable = false' \
  "$repo_root/tests/fixtures/chezmoi-data.json")
mkdir -p "$tmp_dir/personal/.pi/agent"
printf '%s' '{"customKey":"keep","enabledModels":["omlx/qwen3.5-9b-4bit"]}' >"$tmp_dir/personal/.pi/agent/settings.json"
chezmoi --config /dev/null --config-format toml --source "$repo_root" --destination "$tmp_dir/personal" \
  --persistent-state "$tmp_dir/personal-state" --cache "$tmp_dir/personal-cache" --override-data "$data" apply "$tmp_dir/personal/.pi/agent/settings.json"
jq -e '.customKey == "keep" and ([.enabledModels[] | select(startswith("omlx/"))] | length == 0) and (.enabledModels | index("github-copilot/gpt-6.1-terra") != null)' "$tmp_dir/personal/.pi/agent/settings.json" >/dev/null

# Applying personal oMLX settings preserves unrelated models and restricts permissions.
mkdir -p "$tmp_dir/personal/.omlx"
printf '%s' '{"version":1,"models":{"other":{"custom":"keep"}}}' >"$tmp_dir/personal/.omlx/model_settings.json"
chezmoi --config /dev/null --config-format toml --source "$repo_root" --destination "$tmp_dir/personal" \
  --persistent-state "$tmp_dir/personal-state" --cache "$tmp_dir/personal-cache" --override-data "$data" apply "$tmp_dir/personal/.omlx/model_settings.json"
model_target="$tmp_dir/personal/.omlx/model_settings.json"
if stat -f '%Lp' "$model_target" >/dev/null 2>&1; then
  mode=$(stat -f '%Lp' "$model_target")
else
  mode=$(stat -c '%a' "$model_target")
fi
[[ "$mode" == 600 ]]
jq -e '.models.other.custom == "keep" and (.models["Qwen4-35B-A3B-3bit-text"] | .qwen4_ple_ssd_offload == true and .trust_remote_code == false and .max_context_window == 32768)' "$model_target" >/dev/null

# Applying a work profile must keep unrelated providers and private file mode.
data=$(jq -c --arg src "$repo_root" \
  '. + {chezmoi: {os: "darwin", arch: "arm64", sourceDir: $src}} | .work.enable = true' \
  "$repo_root/tests/fixtures/chezmoi-data.json")
mkdir -p "$tmp_dir/destination/.pi/agent"
printf '\357\273\277' >"$tmp_dir/destination/.pi/agent/models.json"
printf '%s\n' '{ // Pi accepts a BOM and JSON comments.' '"providers":{"example":{"apiKey":"test-only-placeholder"},"omlx":{"models":[]}}}' >>"$tmp_dir/destination/.pi/agent/models.json"
chmod 600 "$tmp_dir/destination/.pi/agent/models.json"
chezmoi --config /dev/null --config-format toml --source "$repo_root" --destination "$tmp_dir/destination" \
  --persistent-state "$tmp_dir/chezmoi-state" --cache "$tmp_dir/cache" --override-data "$data" apply "$tmp_dir/destination/.pi/agent/models.json"
target="$tmp_dir/destination/.pi/agent/models.json"
if stat -f '%Lp' "$target" >/dev/null 2>&1; then
  mode=$(stat -f '%Lp' "$target")
else
  mode=$(stat -c '%a' "$target")
fi
[[ "$mode" == 600 ]]
jq -e '.providers.example.apiKey == "test-only-placeholder" and (.providers | has("omlx") | not)' \
  "$tmp_dir/destination/.pi/agent/models.json" >/dev/null
printf 'oMLX profile boundaries passed.\n'

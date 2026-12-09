#!/usr/bin/env bash
# Render the platform-specific templates and validate their structured output.
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

for command_name in chezmoi yq jq; do
  command -v "$command_name" >/dev/null 2>&1 || {
    printf 'ERROR: %s is required for platform rendering checks.\n' "$command_name" >&2
    exit 1
  }
done
have_zsh=true
command -v zsh >/dev/null 2>&1 || {
  have_zsh=false
  printf 'NOTICE: zsh not found; skipping zsh -n validation of rendered shell files.\n' >&2
}

tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

validate_toml() { yq -p toml -o json '.' "$1" >/dev/null; }
validate_json() { yq -p json -o json '.' "$1" >/dev/null; }

# Assert a yq expression is true for a TOML or JSON file: check_expr <format> <file> <expr> <message>
check_expr() {
  local format="$1" file="$2" expr="$3" message="$4"
  [[ "$(yq -p "$format" -o json "$expr" "$file")" == true ]] || fail "$message ($expr)"
}
check_toml() { check_expr toml "$@"; }
check_json() { check_expr json "$@"; }
# refuse <file> <text> <message>: the rendered file must not contain the literal text.
refuse() { ! grep -Fq -- "$2" "$1" || fail "$3 ($2)"; }

# Rendered content of risk-carrying templates is approved in tests/golden (fixture
# data only, never private values). Refresh with UPDATE_GOLDEN=1 and review the
# diff. Cosmetic templates (themes, prompts, picker configs) are not approved;
# test-all-templates-render.sh still proves they render.
# Masked in the golden of 00-base only: the exact x.y.z of the pins Renovate
# updates (github:*/go:*/npm:* tool pins, node, python, yarn, and the Pi agent
# version), so routine bumps need no approval. Their format is asserted below.
golden_dir="$repo_root/tests/golden"
fixture="$repo_root/tests/fixtures/chezmoi-data.json"
base='dot_config/mise/conf.d/00-base.toml.tmpl'
semver='"[0-9]+\.[0-9]+\.[0-9]+"'
mask_pins() {
  sed -E "s/^((\"(github|go|npm):[^\"]+\"|node|python|yarn|version) = )$semver\$/\1\"<semver>\"/"
}

# override_data <work true|false>: fixture data for macOS on Apple Silicon.
override_data() {
  jq -c --argjson work "$1" '.chezmoi = {os: "darwin", arch: "arm64"} | .work.enable = $work' "$fixture"
}

# render <work> <source> <output> [raw]: $HOME becomes <HOME>; pins masked for 00-base unless raw.
render() {
  local work="$1" source="$2" output="$3" text
  text=$(chezmoi execute-template --source "$repo_root" --override-data "$(override_data "$work")"     --file "$repo_root/$source")
  text=${text//"$HOME"/<HOME>}
  if [[ "$source" == "$base" && -z "${4:-}" ]]; then
    printf '%s\n' "$text" | mask_pins >"$output"
  else
    printf '%s\n' "$text" >"$output"
  fi
}

# golden <work> <source> [validator]: render once into $rendered, validate, diff against approval.
golden() {
  local work="$1" source="$2" validator="${3:-}" name
  name="$(printf '%s' "$source" | tr '/ ' '__').work-$work"
  rendered="$tmp_dir/$name"
  render "$work" "$source" "$rendered"
  # Pi skill exclusions come from the host's installed skills, so they are not approved.
  if [[ "$validator" == json-host ]]; then
    yq -p json -o json -i 'del(.skills)' "$rendered"
    validator=json
  fi
  case "$validator" in
    toml) validate_toml "$rendered" ;;
    json) validate_json "$rendered" ;;
    zsh) if $have_zsh; then zsh -n "$rendered"; fi ;;
  esac
  if [[ -n "${UPDATE_GOLDEN:-}" ]]; then
    mkdir -p "$golden_dir"
    cp "$rendered" "$golden_dir/$name"
  else
    [[ -f "$golden_dir/$name" ]] || fail "missing golden $name (run with UPDATE_GOLDEN=1)"
    diff -u "$golden_dir/$name" "$rendered" || fail "$source differs from tests/golden/$name"
  fi
}

# Mise merges conf.d files, so negatives and task checks run on the combined set.
mise_parts=(
  "$base"
  dot_config/mise/conf.d/00-tasks-identity.toml.tmpl
  dot_config/mise/conf.d/00-tasks-gh-extensions.toml.tmpl
  dot_config/mise/conf.d/00-tasks-pi.toml.tmpl
  dot_config/mise/conf.d/00-tasks-omlx.toml.tmpl
)
for work in true false; do
  base_output="$tmp_dir/mise-combined.work-$work.toml"
  : >"$base_output"
  for part in "${mise_parts[@]}"; do
    golden "$work" "$part" toml
    cat "$rendered" >>"$base_output"
  done
  validate_toml "$base_output"
  # Explicit negatives: these must never reappear, whatever the golden says.
  refuse "$base_output" amd64 'no Intel-only entries'
  refuse "$base_output" voxtype 'voxtype is retired'
  refuse "$base_output" pipx:thefuck 'thefuck comes from Homebrew'
  refuse "$base_output" 'brew "mise"' 'retired integration stays removed'
  refuse "$base_output" Omarchy 'retired integration stays removed'
  refuse "$base_output" tuios 'retired integration stays removed'
  refuse "$base_output" pi:plan-mode:sync 'retired integration stays removed'
  refuse "$base_output" herdr:pi:install 'retired integration stays removed'
  refuse "$base_output" proton: 'retired integration stays removed'
  refuse "$base_output" pi:addy: 'retired integration stays removed'
  check_toml "$base_output" '[.hooks.postinstall[].task] | map(select(. == "pi:shared-skills:install")) | length == 0' 'postinstall does not reconcile shared skills'
  check_toml "$base_output" '[.hooks.postinstall[].task] | map(select(. == "pi:subagent:sync")) | length == 0' 'global postinstall does not sync subagent'
  check_toml "$base_output" '[.hooks.postinstall[].task] | map(select(. == "we:skills:update")) | length == 0' 'postinstall does not update work skills'
  check_toml "$base_output" "(.tasks | has(\"we:skills:update\")) == $work" 'work-only we task follows the work profile'
  if [[ "$work" == true ]]; then
    yq -p toml -oy '.tasks."we:skills:update".run' "$base_output" >"$tmp_dir/we-task"
    PATH=/usr/bin:/bin bash "$tmp_dir/we-task"
    mkdir -p "$tmp_dir/bin"
    printf '#!/bin/sh\nprintf "%%s\\n" "$*" > "$WE_TEST_OUTPUT"\n' >"$tmp_dir/bin/we"
    chmod +x "$tmp_dir/bin/we"
    WE_TEST_OUTPUT="$tmp_dir/we-args" PATH="$tmp_dir/bin:/usr/bin:/bin" bash "$tmp_dir/we-task"
    [[ "$(<"$tmp_dir/we-args")" == 'skills update' ]] || fail 'we receives skills update'
  fi
  # Smart zone is pinned and built-in MCP stays off for both profiles.
  golden "$work" .chezmoitemplates/pi-settings.json.tmpl json-host
  check_json "$rendered" '(.packages[0] == "git:github.com/jotu/pi-smart-zone@v0.1.2")' 'managed smart-zone release pin'
  check_json "$rendered" "([.packages[] | select(. == \"npm:@wileai/pi-codex-connector@0.3.1\")] | length) == $([[ $work == true ]] && echo 1 || echo 0)" 'codex connector follows work profile'
  check_json "$rendered" '(.extensions | length == 1) and (.extensions[0] == "-builtin:mcp")' 'built-in MCP disabled'
done

# Pinned Pi version must stay an exact semver (masked in the golden above).
render false "$base" "$tmp_dir/unmasked.toml" raw
pi_version=$(yq -p toml -oy '.tools."npm:@earendil-works/pi-coding-agent".version' "$tmp_dir/unmasked.toml")
[[ "$pi_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'pi exact version pin'

golden false .chezmoitemplates/pi-models.json.tmpl json
golden false dot_config/worktrunk/config.toml.tmpl toml
for source in dot_zshrc.tmpl dot_zshenv.tmpl dot_config/zsh/aliases.zsh.tmpl dot_config/zsh/completions.zsh.tmpl; do
  golden false "$source" zsh
  case "$source" in dot_zshrc.tmpl | dot_zshenv.tmpl)
    refuse "$rendered" amd64 'no Intel-only entries'
    refuse "$rendered" voxtype 'voxtype is retired' ;;
  esac
done
golden false dot_config/shell/aliases.tmpl
refuse "$rendered" 'MINIMUM_RELEASE_AGE=0' 'mup must follow the release-age delay'

# Sofka is cosmetic except for this behavior switch, so it has no golden.
render false dot_config/sofka/config.toml.tmpl "$tmp_dir/sofka.toml"
check_toml "$tmp_dir/sofka.toml" '.readonly == false' 'sofka allows mutating actions'

# Keep the focused oMLX profile checks usable in CI without Zsh.
bash "$repo_root/tests/test-omlx-profile.sh"

# The settings modify template must keep Pi-owned keys and let managed keys win.
modify_template="$repo_root/dot_pi/agent/modify_settings.json"
modify() { # modify <work> <stdin text>
  printf '%s' "$2" | chezmoi execute-template --source "$repo_root" --with-stdin \
    --override-data "$(override_data "$1")" --file "$modify_template"
}
merged_output="$tmp_dir/settings-merged.json"
modify false '{"lastChangelogVersion":"9.9.9","defaultProjectTrust":"always","compaction":{"enabled":false}}' >"$merged_output"
fresh_output="$tmp_dir/settings-fresh.json"
modify false '' >"$fresh_output"
validate_json "$merged_output"
validate_json "$fresh_output"
check_json "$merged_output" '.lastChangelogVersion == "9.9.9"' 'Pi-owned keys must survive'
check_json "$merged_output" '.defaultProjectTrust == "ask"' 'managed keys must win'
check_json "$merged_output" '.compaction.enabled == true' 'managed nested keys must win'
check_json "$fresh_output" 'has("lastChangelogVersion") | not' 'fresh installs contain only managed keys'
check_json "$fresh_output" '.defaultProvider == "github-copilot"' 'fresh default provider'
check_json "$fresh_output" '(.packages | length == 1) and (.packages[0] == "git:github.com/jotu/pi-smart-zone@v0.1.2")' 'fresh install has one pinned smart-zone package'
work_merged_output="$tmp_dir/settings-work-merged.json"
modify true '{"lastChangelogVersion":"9.9.9","packages":[{"source":"npm:pi-chatgpt-limit@0.3.1"},{"source":"npm:pi-mcp-adapter@7.0.1"},"npm:pi-mcp-adapter",{"source":"npm:kept@1"},"git:keep","git:github.com/jotu/pi-smart-zone@v0.1.1",{"source":"https://github.com/jotu/pi-smart-zone.git@v0.1.2","extensions":[]},"git:github.com/jotu/pi-smart-zone-other"]}' >"$work_merged_output"
validate_json "$work_merged_output"
check_json "$work_merged_output" '.lastChangelogVersion == "9.9.9"' 'work Pi-owned keys must survive'
package_check='(.packages | length == 5) and (.packages[0] == "git:github.com/jotu/pi-smart-zone@v0.1.2") and (.packages[1] == "npm:@wileai/pi-codex-connector@0.3.1") and (.packages[2].source == "npm:kept@1") and (.packages[3] == "git:keep") and (.packages[4] == "git:github.com/jotu/pi-smart-zone-other")'
check_json "$work_merged_output" "$package_check" 'managed release replaces old sources; unrelated packages survive'
modify true "$(<"$work_merged_output")" >"$tmp_dir/settings-remerged.json"
check_json "$tmp_dir/settings-remerged.json" "$package_check" 'package merge is idempotent'

# Work-only connector is replaced by the pin and removed when work is disabled.
for work in true false; do
  modify "$work" '{"packages":[{"source":"npm:@wileai/pi-codex-connector@0.1.0","extensions":[]}]}' >"$tmp_dir/connector-merge.json"
  jq -e --argjson work "$work" '([.packages[] | select((if type == "object" then .source else . end) | startswith("npm:@wileai/pi-codex-connector"))] | length) == (if $work then 1 else 0 end)' "$tmp_dir/connector-merge.json" >/dev/null || fail 'connector migration follows work profile'
done

# Preserve unrelated sources exactly, including their resource filters and order.
other_packages='[{"source":"git:github.com/other/pi-smart-zone@v2","extensions":[],"skills":["+skills/example"]},"git:github.com/jotu/pi-smart-zone-other@v1","npm:pi-smart-zone@1.0.0","/local/pi-smart-zone"]'
package_fixture=$(jq -cn --argjson other "$other_packages" '{packages: ($other + [{source: "git:github.com/jotu/pi-smart-zone@v0.1.1", extensions: []}])}')
for work in true false; do
  modify "$work" "$package_fixture" >"$tmp_dir/scoped-packages.json"
  jq -e --argjson other "$other_packages" --argjson work "$work" '(.packages[0] == "git:github.com/jotu/pi-smart-zone@v0.1.2") and (.packages[(if $work then 2 else 1 end):] == $other)' "$tmp_dir/scoped-packages.json" >/dev/null || fail 'smart-zone migration must preserve unrelated package entries'
done

printf 'macOS platform templates rendered and validated.\n'

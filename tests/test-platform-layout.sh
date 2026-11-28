#!/usr/bin/env bash
# Validate repository file boundaries without applying the dotfiles.
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

contains() {
  local file="$1"
  local text="$2"
  grep -Fq -- "$text" "$repo_root/$file" || fail "$file does not contain: $text"
}

not_contains() {
  local file="$1"
  local text="$2"
  ! grep -Fq -- "$text" "$repo_root/$file" || fail "$file unexpectedly contains: $text"
}

absent() {
  [ ! -e "$repo_root/$1" ] || fail "$1 should be removed"
}

# These scripts are repository tooling and must remain executable shell.
bash -n "$repo_root/bootstrap"
bash -n "$repo_root/tests/test-platform-layout.sh"
bash -n "$repo_root/tests/test-pi-skills.sh"
not_contains bootstrap 'omarchy_ai_commands='
contains bootstrap 'This macOS bootstrap supports Apple Silicon only.'
contains bootstrap 'curl -fsSL https://mise.run | sh'
contains bootstrap 'mise bootstrap packages apply --dry-run'
not_contains bootstrap 'omarchy refresh applications'

# Chezmoi templates are checked with template-control lines removed and inline
# template expressions replaced by a harmless shell word. Full rendering tests
# should run on a host with Chezmoi and private machine data configured.
check_templated_bash() {
  local source="$1"
  local rendered
  rendered=$(mktemp)
  trap 'rm -f "$rendered"' RETURN
  sed -E \
    '/^[[:space:]]*\{\{[-]?[^}]*\}\}[[:space:]]*$/d; s/\{\{[-]?[^}]*\}\}/test/g' \
    "$repo_root/$source" >"$rendered"
  bash -n "$rendered" || fail "$source is not valid Bash after template controls are removed"
  rm -f "$rendered"
  trap - RETURN
}

check_templated_zsh() {
  local source="$1"
  local rendered
  if ! command -v zsh >/dev/null 2>&1; then
    return 0
  fi
  rendered=$(mktemp)
  trap 'rm -f "$rendered"' RETURN
  sed -E \
    '/^[[:space:]]*\{\{[-]?[^}]*\}\}[[:space:]]*$/d; s/\{\{[-]?[^}]*\}\}/test/g' \
    "$repo_root/$source" >"$rendered"
  zsh -n "$rendered" || fail "$source is not valid Zsh after template controls are removed"
  rm -f "$rendered"
  trap - RETURN
}

absent dot_bashrc.tmpl
absent dot_config/bash/completions.bash.tmpl
check_templated_bash dot_config/shell/aliases.tmpl
absent run_onchange_before_install-applications-omarchy.sh.tmpl
check_templated_bash run_onchange_after_sync-pi-subagent.sh.tmpl
check_templated_zsh dot_zshenv.tmpl
check_templated_zsh dot_zshrc.tmpl
check_templated_zsh dot_config/zsh/aliases.zsh.tmpl
check_templated_zsh dot_config/zsh/completions.zsh.tmpl
check_templated_zsh dot_config/zsh/daily.zsh.tmpl

contains .github/workflows/scorecard.yml 'fail_on_publish_error: true'
contains .chezmoiignore 'renovate.json'
not_contains .chezmoiignore '.zshrc'
not_contains bootstrap 'omarchy pkg add zsh'
absent dot_config/bash/completions.bash.tmpl
not_contains dot_zshrc.tmpl 'eq .chezmoi.os "linux"'
contains dot_aerospace.toml "if.app-id = 'com.apple.MobileSMS'"
contains dot_aerospace.toml "if.app-id = 'org.whispersystems.signal-desktop'"
absent dot_config/voxtype/config.toml.tmpl
not_contains dot_aerospace.toml 'voxtype'
# Runtime diagnostics are exercised for both profiles by test-profile-diagnostics.sh.
contains dot_omlx/modify_private_settings.json 'memory_guard_tier" "aggressive"'
contains .chezmoiignore '.omlx/'
not_contains .chezmoiignore '.pi/agent/models.json'
contains .chezmoiignore 'MISSION.md'
contains .chezmoiignore 'RESOURCES.md'
contains .chezmoiignore 'NOTES.md'
contains .chezmoiignore 'GLOSSARY.md'
contains .chezmoiignore 'assets/'
contains .chezmoiignore 'lessons/'
contains .chezmoiignore 'learning-records/'
contains .chezmoiignore 'reference/'
absent run_onchange_after_fix-thefuck-compat-darwin.sh.tmpl
absent dot_config/systemd/user/ssh-agent.service.tmpl
[ ! -e "$repo_root/run_onchange_before_install-packages-darwin.sh.tmpl" ] || fail 'the Darwin package script should be removed'
not_contains private_dot_gnupg/gpg-agent.conf.tmpl 'amd64'
not_contains dot_config/mise/tasks/proton/cli/executable_install 'Darwin:x86_64'
bash -n "$repo_root/dot_config/mise/tasks/proton/cli/executable_install"
bash -n "$repo_root/dot_config/mise/tasks/proton/cli/executable_update"
contains dot_config/mise/tasks/proton/cli/executable_install 'version="2.7.1"'
contains dot_config/mise/tasks/proton/cli/executable_install 'expected_sha256='
contains dot_config/mise/tasks/proton/cli/executable_install 'curl --fail --silent --show-error'
contains dot_config/mise/tasks/proton/cli/executable_update 'pass-cli update "$@"'
absent run_after_enable-ssh-agent.sh.tmpl
not_contains private_dot_ssh/config.tmpl 'eq .chezmoi.os "darwin"'
not_contains bootstrap 'omarchy install'
contains run_onchange_after_sync-pi-subagent.sh.tmpl 'command -v pi >/dev/null 2>&1'
grep -Eq '^"github:max-sixty/worktrunk" = "[0-9]+\.[0-9]+\.[0-9]+"$' "$repo_root/dot_config/mise/conf.d/00-base.toml.tmpl" || fail 'Worktrunk must be pinned to an exact version'
for pin in '"github:ByteNess/aws-vault"' '"npm:@openai/codex"'; do
  grep -Eq "^$pin = \"[0-9]+\.[0-9]+\.[0-9]+\"\$" "$repo_root/dot_config/mise/conf.d/00-base.toml.tmpl" || fail "$pin must be pinned to an exact version"
done
not_contains bootstrap 'omarchy pkg add worktrunk'
contains dot_pi/agent/extensions/worktrunk.ts 'agent_start'
contains dot_pi/agent/extensions/worktrunk.ts 'agent_settled'
contains dot_pi/agent/extensions/worktrunk.ts 'session_shutdown'
not_contains dot_pi/agent/extensions/worktrunk.ts 'pi.on("agent_end"'
absent dot_config/mise/scripts/executable_install-pi-plan-mode
contains dot_config/mise/scripts/executable_manage-matt-pi-skills.tmpl 'MISE_INSTALLED_TOOLS'
contains dot_config/mise/scripts/executable_install-pi-subagent 'MISE_TOOL_INSTALL_PATH'
contains dot_config/mise/scripts/executable_install-pi-subagent 'command -v pi'
for skill in grill-me grill-with-docs grilling; do
  not_contains .chezmoiremove ".pi/agent/skills/$skill"
done
contains dot_pi/agent/AGENTS.md '/skill:grill-with-docs'
contains dot_pi/agent/AGENTS.md 'Preserve focused commits on the branch'
contains dot_pi/agent/AGENTS.md 'direct integration into unprotected `main`'
contains docs/pi.md 'mise run pi:matt:skills:update'
not_contains docs/pi.md 'mise run pi:worktrunk:install'
contains docs/pi.md 'This setup uses standard Pi only.'
contains docs/platform-ownership.md 'mise also trusts the same config path in that repository'
contains dot_config/mise/scripts/executable_manage-matt-pi-skills.tmpl 'skills/engineering and skills/productivity'
contains dot_pi/agent/agents/scout.md 'name: scout'
contains dot_pi/agent/prompts/implement-and-review.md 'subagent tool'
# Rex defaults remain unchanged until the user adds a specific customization.
[ -f "$repo_root/dot_config/rex/init.lua" ] || fail 'missing Rex Lua configuration'
if grep -Evq '^[[:space:]]*(--.*)?$' "$repo_root/dot_config/rex/init.lua" ||
  grep -Eq '^[[:space:]]*--\[' "$repo_root/dot_config/rex/init.lua"; then
  fail 'Rex baseline should contain only line comments and blank lines'
fi
# Rex status is built into current Pi; leave old installed copies for explicit review.
absent dot_pi/agent/extensions/rex-agent-state.ts
not_contains .chezmoiremove '.pi/agent/extensions/rex-agent-state.ts'
not_contains dot_pi/agent/AGENTS.md 'rex-agent-state.ts'
contains docs/pi.md 'rex skill status'
contains docs/pi.md 'PI_PROGRAM_STATUS'
absent dot_pi/agent/extensions/joyful-workflow.ts
for skill in joyful-code-review joyful-implementation joyful-planning joyful-principles joyful-verification joyful-workflow; do
  absent "dot_pi/agent/skills/$skill"
done
not_contains dot_pi/agent/AGENTS.md 'Joyful'
not_contains dot_pi/agent/prompts/review.md.tmpl 'joyful'
not_contains README.md 'Joyful'
contains dot_pi/agent/prompts/review.md.tmpl '/skill:code-review'
contains dot_pi/agent/prompts/review.md.tmpl '/skill:go-code-review'
contains dot_pi/agent/AGENTS.md '/skill:go-code-review'
contains dot_pi/agent/skills/go-code-review/SKILL.md 'name: go-code-review'
contains dot_pi/agent/skills/go-code-review/SKILL.md 'Standards and Spec'
contains dot_pi/agent/AGENTS.md 'Default to the Matt workflow'
for skill in api-and-interface-design frontend-ui-engineering observability-and-instrumentation security-and-hardening browser-testing-with-devtools ci-cd-and-automation code-simplification deprecation-and-migration documentation-and-adrs doubt-driven-development performance-optimization shipping-and-launch source-driven-development; do
  not_contains dot_pi/agent/skills/using-agent-skills/SKILL.md "$skill"
done
for agent in security-auditor test-engineer web-performance-auditor; do
  [ -f "$repo_root/dot_pi/agent/agents/$agent.md" ] || fail "missing retained specialist agent: $agent"
done
contains GLOSSARY.md '**Pi skill**'
contains GLOSSARY.md '**Specialist agent**'
for f in dot_config/mise/conf.d/*.toml.tmpl; do not_contains "$f" 'eq .chezmoi.os "darwin"'; done
contains dot_config/gh-work/hosts.yml.tmpl 'else if and (hasKey . "work")'
not_contains dot_zshrc.tmpl 'GITHUB_TOKEN'
not_contains dot_zshrc.tmpl 'GH_TOKEN'
test -f dot_local/bin/executable_mise-github.tmpl
# Profile selection and scoped token access are exercised with fixture credentials.
not_contains dot_zshenv.tmpl 'export MISE_GITHUB_TOKEN='

# Relative Markdown links in the README and docs must resolve to existing files.
while IFS= read -r -d '' doc; do
  doc_dir="$(dirname "$doc")"
  while IFS= read -r link; do
    target="${link%%#*}"
    case "$target" in '' | http*://* | mailto:*) continue ;; esac
    [ -e "$doc_dir/$target" ] || fail "${doc#"$repo_root"/} links to missing file: $link"
  done < <(grep -oE '\]\([^)]+\)' "$doc" | sed -E 's/^\]\((.*)\)$/\1/')
done < <(find "$repo_root/README.md" "$repo_root/docs" -name '*.md' -not -path '*/research/*' -print0)

printf 'Platform layout checks passed.\n'

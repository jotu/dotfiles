#!/usr/bin/env bash
# Render Zsh configuration and exercise startup without host tools or credentials.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
command -v zsh >/dev/null || { echo 'SKIP: zsh is unavailable'; exit 0; }
zsh_bin=$(command -v zsh)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home/.local/bin" "$tmp/tools"
data=$(jq -c '.work.enable = false' "$repo_root/tests/fixtures/chezmoi-data.json")
for file in zshenv zshrc; do
  chezmoi --config /dev/null --config-format toml execute-template --override-data "$data" \
    --file "$repo_root/dot_$file.tmpl" >"$tmp/home/.$file"
done
# Noninteractive children must retain their caller's build environment.
env -i HOME="$tmp/home" ZDOTDIR="$tmp/home" PATH=/usr/bin:/bin \
  LDFLAGS=-L/project/lib CPPFLAGS=-I/project/include \
  "$zsh_bin" -d -c '[[ $LDFLAGS == -L/project/lib && $CPPFLAGS == -I/project/include ]]'
# Keep interactive startup away from installed host plugins and completions.
printf '%s\n' 'export BREW_HOME="$HOME/empty-brew-prefix"' >>"$tmp/home/.zshenv"
# Only activation exposes gh. Never query the host Keychain or real Homebrew.
cat >"$tmp/home/.local/bin/mise" <<'MOCK'
#!/bin/sh
[ "$*" = 'activate zsh' ] || exit 1
printf 'export PATH="%s:/usr/bin:/bin"\n' "$TEST_TOOLS"
MOCK
printf '#!/bin/sh\nprintf called >"$TEST_MARKER"\nexit 1\n' >"$tmp/tools/security"
cp "$tmp/tools/security" "$tmp/tools/gh"
cp "$tmp/tools/security" "$tmp/home/.local/bin/security"
printf '#!/bin/sh\nexit 0\n' >"$tmp/home/.local/bin/brew"
chmod +x "$tmp/home/.local/bin/"* "$tmp/tools/"*
for work in true false; do
  rm -f "$tmp/called"
  data=$(jq -c --argjson work "$work" '.work.enable = $work' "$repo_root/tests/fixtures/chezmoi-data.json")
  chezmoi --config /dev/null --config-format toml execute-template --override-data "$data" \
    --file "$repo_root/dot_zshrc.tmpl" >"$tmp/home/.zshrc"
  env -i HOME="$tmp/home" ZDOTDIR="$tmp/home" PATH="$tmp/home/.local/bin:/usr/bin:/bin" \
    TEST_TOOLS="$tmp/tools" TEST_MARKER="$tmp/called" TERM=dumb \
    "$zsh_bin" -d -i -c '[[ -z ${GITHUB_TOKEN+x} && -z ${GH_TOKEN+x} ]]' </dev/null
  for token in GH_TOKEN GITHUB_TOKEN; do
    # Preserve explicitly inherited tokens without consulting gh or the Keychain.
    env -i HOME="$tmp/home" ZDOTDIR="$tmp/home" PATH="$tmp/home/.local/bin:/usr/bin:/bin" \
      TEST_TOOLS="$tmp/tools" TEST_MARKER="$tmp/called" TERM=dumb "$token=inherited-fixture" TEST_TOKEN="$token" \
      "$zsh_bin" -d -i -c '[[ ${(P)TEST_TOKEN} == inherited-fixture ]]' </dev/null
  done
  [ ! -e "$tmp/called" ] || { echo 'Shell startup consulted a credential store.' >&2; exit 1; }
done
printf 'Shell startup passed.\n'

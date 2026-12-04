#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
wrapper="$repo_root/dot_config/mise/scripts/executable_sync-global-pi-subagent"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
home="$tmp/home"
mkdir -p "$home/.config/mise/conf.d" "$home/.config/mise/scripts" "$tmp/bin" "$tmp/project"
config="$home/.config/mise/conf.d/00-base.toml"
printf '[tools."npm:@earendil-works/pi-coding-agent"]\nversion = "1.7.0"\n' >"$config"
# Variables in these fixture scripts expand when the fixtures run.
# shellcheck disable=SC2016
printf '#!/bin/sh\n[ "$PWD" = / ] && [ -z "${MISE_TOOL_INSTALL_PATH:-}" ] && [ "$*" = "where npm:@earendil-works/pi-coding-agent@1.7.0" ] || exit 1\n[ "${FAIL_WHERE:-0}" = 0 ] || exit 1\nprintf "%%s\\n" "$HOME/global-pi"\n' >"$tmp/bin/mise"
# shellcheck disable=SC2016
printf '#!/bin/sh\nprintf "%%s\\n" "$MISE_TOOL_INSTALL_PATH" > "$HOME/result"\n' >"$home/.config/mise/scripts/install-pi-subagent"
chmod +x "$tmp/bin/mise"
printf '[tools]\n"npm:@earendil-works/pi-coding-agent" = "9.9.9"\n' >"$tmp/project/mise.toml"
cd "$tmp/project"
env -i HOME="$home" PATH="$tmp/bin:/usr/bin:/bin" MISE_TOOL_INSTALL_PATH="$tmp/project-pi" bash "$wrapper"
test "$(<"$home/result")" = "$home/global-pi"
rm "$home/result"
if env -i HOME="$home" PATH="$tmp/bin:/usr/bin:/bin" FAIL_WHERE=1 bash "$wrapper"; then exit 1; fi
test ! -e "$home/result"
printf '[tools."npm:@earendil-works/pi-coding-agent"]\nversion = "latest"\n' >"$config"
if env -i HOME="$home" PATH="$tmp/bin:/usr/bin:/bin" bash "$wrapper"; then exit 1; fi
test ! -e "$home/result"
printf 'Global Pi resolution tests passed.\n'

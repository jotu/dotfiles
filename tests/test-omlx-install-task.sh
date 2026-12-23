#!/usr/bin/env bash
# Run the rendered omlx:install task against fake brew and git commands.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
data=$(jq -c '.work.enable = false | .chezmoi = {os: "darwin", arch: "arm64"}' "$repo_root/tests/fixtures/chezmoi-data.json")
chezmoi --config /dev/null --config-format toml execute-template --source "$repo_root" --override-data "$data" \
  --file "$repo_root/dot_config/mise/conf.d/00-tasks-omlx.toml.tmpl" >"$tmp/base.toml"
yq -p toml -oy -r '.tasks."omlx:install".run' "$tmp/base.toml" >"$tmp/task.sh"
pinned=$(sed -n 's/.*tap_commit="\([0-9a-f]*\)".*/\1/p' "$tmp/task.sh")
# Keep the reviewed formula in sync with the stable runtime.
[ "$pinned" = 6581c2b4ccdc914665674c2d2575adae214b8942 ] || { echo 'Expected the reviewed oMLX 0.8.8 formula.' >&2; exit 1; }
cat >"$tmp/bin/brew" <<'MOCK'
#!/bin/sh
[ -z "${MISE_GITHUB_TOKEN+x}" ] || { echo 'Mise token must not reach Homebrew' >&2; exit 1; }
case "$1" in
  tap) printf 'jundot/omlx\n' ;;
  --repository) printf '%s\n' "$FAKE_TAP_DIR" ;;
  list) [ "$2" = --versions ] && printf 'omlx 0.8.0\n'; exit 0 ;;
  install)
    [ "$*" = 'install --formula jundot/omlx/omlx' ] || exit 1
    [ "$HOMEBREW_NO_AUTO_UPDATE:$HOMEBREW_NO_INSTALL_CLEANUP:$HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK" = '1:1:1' ] || exit 1
    [ "$(cat "$FAKE_HEAD")" = "$FAKE_PINNED" ] || exit 1
    printf '%s\n' "$*" >>"$FAKE_LOG" ;;
  *) printf 'unexpected brew command: %s\n' "$*" >&2; exit 1 ;;
esac
MOCK
cat >"$tmp/bin/git" <<'MOCK'
#!/bin/sh
shift 2
case "$1" in
  status) printf '%s' "$FAKE_DIRTY" ;;
  rev-parse) cat "$FAKE_HEAD" ;;
  fetch) printf 'fetch\n' >>"$FAKE_LOG" ;;
  checkout) printf '%s\n' "$FAKE_PINNED" >"$FAKE_HEAD"; printf 'checkout\n' >>"$FAKE_LOG" ;;
esac
MOCK
chmod +x "$tmp/bin/"*
run_task() {
  : >"$tmp/log"; printf '%s\n' "$2" >"$tmp/head"
  env -i PATH="$tmp/bin:/usr/bin:/bin" FAKE_TAP_DIR="$tmp/tap" FAKE_DIRTY="$1" FAKE_HEAD="$tmp/head" \
    FAKE_PINNED="$pinned" FAKE_LOG="$tmp/log" MISE_GITHUB_TOKEN=test-only-placeholder sh "$tmp/task.sh"
}
# A dirty tap is rejected before any change.
if run_task ' M Formula/omlx.rb' "$pinned" >"$tmp/out" 2>&1; then echo 'Dirty tap must fail.' >&2; exit 1; fi
grep -q 'local changes' "$tmp/out"
[ ! -s "$tmp/log" ] || { echo 'A dirty tap must not be changed.' >&2; exit 1; }
# A clean tap at another commit is moved to the pin before reporting the version.
run_task '' deadbeef >"$tmp/out"
diff -u <(printf '%s\n' fetch checkout 'install --formula jundot/omlx/omlx') "$tmp/log"
grep -q "pinned at $pinned" "$tmp/out"
grep -q 'omlx 0.8.0' "$tmp/out"
# An already pinned tap still reconciles an older installation without fetching.
run_task '' "$pinned" >"$tmp/out"
diff -u <(printf '%s\n' 'install --formula jundot/omlx/omlx') "$tmp/log"
printf 'oMLX install task checks passed.\n'

#!/usr/bin/env bash
# Exercise scoped Mise authentication with fixture credentials and tools only.
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/bin"
cat >"$tmp/bin/gh" <<'MOCK'
#!/bin/sh
[ "$*" = 'auth token --hostname github.com' ] || exit 1
printf called >"$GH_CALLED"
[ "$GH_CONFIG_DIR" = "$EXPECTED_PROFILE" ] || exit 1
printf 'fixture-token\n'
MOCK
cat >"$tmp/bin/mise" <<'MOCK'
#!/bin/sh
[ "$MISE_GITHUB_TOKEN" = "$EXPECTED_TOKEN" ] || exit 1
# A token fetched from gh must not leak into variables that gh and git read.
if [ -n "${EXPECT_NO_GH_VARS:-}" ]; then
  [ -z "${GH_TOKEN+x}" ] && [ -z "${GITHUB_TOKEN+x}" ] || exit 1
fi
[ "$#" -eq 2 ] && [ "$1" = run ] && [ "$2" = fixture ] || exit 1
exit "${MISE_EXIT:-0}"
MOCK
chmod +x "$tmp/bin/gh" "$tmp/bin/mise"
for work in false true; do
  profile=personal
  [ "$work" = false ] || profile=work
  data=$(jq -c --argjson work "$work" '.work.enable = $work' "$repo_root/tests/fixtures/chezmoi-data.json")
  chezmoi --config /dev/null --config-format toml execute-template --override-data "$data" \
    --file "$repo_root/dot_local/bin/executable_mise-github.tmpl" >"$tmp/mise-github"
  env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" \
    EXPECTED_PROFILE="$tmp/home/.config/gh-$profile" EXPECTED_TOKEN=fixture-token EXPECT_NO_GH_VARS=1 \
    bash "$tmp/mise-github" run fixture
  env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" GH_CONFIG_DIR='~/explicit profile' \
    EXPECTED_PROFILE="$tmp/home/explicit profile" EXPECTED_TOKEN=fixture-token \
    bash "$tmp/mise-github" run fixture
  data=$(jq -c --arg profile "$profile" '.github.configDir[$profile] = "~/custom profile"' <<<"$data")
  chezmoi --config /dev/null --config-format toml execute-template --override-data "$data" \
    --file "$repo_root/dot_local/bin/executable_mise-github.tmpl" >"$tmp/mise-github"
  env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" GH_HOST=enterprise.example \
    EXPECTED_PROFILE="$tmp/home/custom profile" EXPECTED_TOKEN=fixture-token \
    bash "$tmp/mise-github" run fixture
  # Literal metacharacters must not be evaluated when rendered into the script.
  # shellcheck disable=SC2088,SC2016
  literal_path='~/literal-$UNSET_FIXTURE-'"'quoted'"
  data=$(jq -c --arg profile "$profile" --arg path "$literal_path" '.github.configDir[$profile] = $path' <<<"$data")
  chezmoi --config /dev/null --config-format toml execute-template --override-data "$data" \
    --file "$repo_root/dot_local/bin/executable_mise-github.tmpl" >"$tmp/mise-github"
  env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" \
    EXPECTED_PROFILE="$tmp/home/${literal_path#\~/}" EXPECTED_TOKEN=fixture-token \
    bash "$tmp/mise-github" run fixture
  # Inherited tokens win without consulting gh.
  for token in GITHUB_TOKEN GH_TOKEN MISE_GITHUB_TOKEN; do
    env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" "$token=inherited-fixture" \
      EXPECTED_TOKEN=inherited-fixture bash "$tmp/mise-github" run fixture
  done
done
# An inherited token wins over GH_CONFIG_DIR, never consults gh, and warns.
rm -f "$tmp/gh-called"
env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" \
  GITHUB_TOKEN=inherited-fixture GH_CONFIG_DIR="$tmp/home/other" EXPECTED_TOKEN=inherited-fixture \
  bash "$tmp/mise-github" run fixture 2>"$tmp/warn"
[ ! -e "$tmp/gh-called" ] || { echo 'gh was consulted despite an inherited token.' >&2; exit 1; }
grep -q 'GH_CONFIG_DIR is ignored' "$tmp/warn"
# Preserve Mise's exit status and the documented token precedence.
status=0
env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" \
  MISE_GITHUB_TOKEN=first GH_TOKEN=second GITHUB_TOKEN=third EXPECTED_TOKEN=first MISE_EXIT=23 \
  bash "$tmp/mise-github" run fixture || status=$?
[ "$status" -eq 23 ] || { echo "Mise exit status was not preserved: $status" >&2; exit 1; }
# Inherited shell tracing must not print credentials.
env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" SHELLOPTS=xtrace \
  GITHUB_TOKEN=trace-fixture EXPECTED_TOKEN=trace-fixture \
  bash "$tmp/mise-github" run fixture >"$tmp/trace" 2>&1
if grep -q 'trace-fixture' "$tmp/trace"; then
  echo 'Credential leaked in shell trace.' >&2
  exit 1
fi
# Failed authentication must not launch Mise or expose a token.
if env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" GH_CALLED="$tmp/gh-called" EXPECTED_PROFILE=wrong \
  EXPECTED_TOKEN=fixture-token bash "$tmp/mise-github" run fixture >"$tmp/out" 2>&1; then
  echo 'Missing credentials must fail.' >&2
  exit 1
fi
grep -q 'Unable to obtain a GitHub token' "$tmp/out"
grep -qF "($tmp/home/" "$tmp/out"
# Empty gh output and a missing gh binary also fail without launching Mise.
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/gh-empty"
mkdir -p "$tmp/empty-bin" "$tmp/nogh"
cp "$tmp/bin/mise" "$tmp/empty-bin/mise"; cp "$tmp/bin/gh-empty" "$tmp/empty-bin/gh"; chmod +x "$tmp/empty-bin/"*
if env -i HOME="$tmp/home" PATH="$tmp/empty-bin:/usr/bin:/bin" bash "$tmp/mise-github" run fixture >/dev/null 2>&1; then
  echo 'Empty token must fail.' >&2; exit 1
fi
if env -i HOME="$tmp/home" PATH="$tmp/nogh:/usr/bin:/bin" bash "$tmp/mise-github" run fixture >/dev/null 2>&1; then
  echo 'Missing gh must fail.' >&2; exit 1
fi
status=0
env -i HOME="$tmp/home" PATH="$tmp/bin:/usr/bin:/bin" bash "$tmp/mise-github" >/dev/null 2>&1 || status=$?
[ "$status" -eq 2 ] || { echo 'No arguments must exit 2.' >&2; exit 1; }
if grep -q 'fixture-token' "$tmp/out"; then
  echo 'Credential leaked in output.' >&2
  exit 1
fi
printf 'Scoped Mise authentication passed.\n'

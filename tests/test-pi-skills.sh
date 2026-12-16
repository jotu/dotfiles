#!/usr/bin/env bash
# Exercise Pi skill reconciliation without touching the real global skill set.
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
command -v chezmoi >/dev/null 2>&1 || {
  printf 'ERROR: chezmoi is required for Pi skill template tests.\n' >&2
  exit 1
}
script_template="$repo_root/dot_config/mise/scripts/executable_manage-matt-pi-skills.tmpl"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

mkdir -p "$tmp_dir/bin" "$tmp_dir/home/.pi/agent/skills"

render_manager() {
  local work_enabled="$1" output="$2"
  chezmoi execute-template \
    --source "$repo_root" \
    --override-data "{\"work\":{\"enable\":$work_enabled}}" \
    --file "$script_template" >"$output"
  chmod +x "$output"
}

personal_script="$tmp_dir/manage-matt-pi-skills-personal"
work_script="$tmp_dir/manage-matt-pi-skills-work"
render_manager false "$personal_script"
render_manager true "$work_script"
node - "$repo_root" "$tmp_dir" "$personal_script" <<'EOF_NODE'
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const [repoRoot, tmpDir, personalScript] = process.argv.slice(2);
// Derive the managed list from the rendered personal script; it must not be duplicated here.
const managedBlock = fs.readFileSync(personalScript, "utf8").match(/^matt_skills=\(\n([\s\S]*?)^\)/m)?.[1];
assert.ok(managedBlock, "rendered manager must declare matt_skills");
const managedEntries = managedBlock.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
const invalidEntries = managedEntries.filter((line) => !/^[a-z][a-z0-9-]*$/.test(line));
assert.deepEqual(invalidEntries, [], "managed skill entries must be plain skill names");
const sharedSkills = managedEntries;
assert.ok(sharedSkills.length >= 20, `expected at least 20 managed skills, found ${sharedSkills.length}`);
assert.ok(sharedSkills.includes("pr"), "personal profile must manage the shared PR skill");
const templatePath = path.join(repoRoot, ".chezmoitemplates/pi-settings.json.tmpl");
const sharedHome = path.join(tmpDir, "shared-home");
for (const name of sharedSkills) {
  const skillPath = path.join(sharedHome, ".agents/skills", name, "SKILL.md");
  fs.mkdirSync(path.dirname(skillPath), { recursive: true });
  fs.writeFileSync(skillPath, "fixture\n");
}
const renderSettings = (home, workEnabled = false) => JSON.parse(execFileSync("chezmoi", [
  "execute-template",
  "--source",
  repoRoot,
  "--override-data",
  JSON.stringify({ work: { enable: workEnabled }, chezmoi: { homeDir: home } }),
  "--file",
  templatePath,
], { encoding: "utf8" }));
const sharedSettings = renderSettings(sharedHome);
const darwinSettings = JSON.parse(execFileSync("chezmoi", [
  "execute-template",
  "--source",
  repoRoot,
  "--override-data",
  JSON.stringify({ work: { enable: false }, chezmoi: { homeDir: sharedHome, os: "darwin" } }),
  "--file",
  templatePath,
], { encoding: "utf8" }));
const nodePin = fs.readFileSync(path.join(repoRoot, "mise.toml"), "utf8").match(/^node\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(nodePin, "repository Node version must be pinned");
const globalMise = fs.readFileSync(path.join(repoRoot, "dot_config/mise/conf.d/00-base.toml.tmpl"), "utf8");
const globalNodePin = globalMise.match(/^node\s*=\s*"([^"]+)"/m)?.[1];
assert.equal(globalNodePin, nodePin, "global and repository Node pins must match");
assert.deepEqual(darwinSettings.npmCommand, ["mise", "exec", `node@${nodePin}`, "--", "npm"],
  "Pi's macOS npm command must use the repository's pinned Node version");
const expected = sharedSkills.map((name) => `-${sharedHome}/.pi/agent/skills/${name}`);
const missing = expected.filter((entry) => !sharedSettings.skills?.includes(entry));
assert.deepEqual(missing, [], "shared skills must exclude their native Pi copies");
const workPr = path.join(sharedHome, ".pi/agent/skills/pr/SKILL.md");
fs.mkdirSync(path.dirname(workPr), { recursive: true });
fs.writeFileSync(workPr, "work fixture\n");
const workSettings = renderSettings(sharedHome, true);
assert.ok(workSettings.skills.includes(`-${sharedHome}/.agents/skills/pr`),
  "work Pi PR skill must take precedence over a shared PR skill");
assert.ok(!workSettings.skills.includes(`-${sharedHome}/.pi/agent/skills/pr`),
  "work profile must preserve its own Pi PR skill");
assert.deepEqual(expected.filter((entry) => !entry.endsWith("/pr") && !workSettings.skills.includes(entry)), [],
  "work profile must exclude other shared Matt skills");
const packageSources = (settings) => settings.packages?.map((pkg) => typeof pkg === "string" ? pkg : pkg.source);
const managedPackages = ["git:github.com/jotu/pi-smart-zone@v0.1.2"];
assert.deepEqual(packageSources(sharedSettings), managedPackages, "personal Pi managed packages");
assert.deepEqual(packageSources(workSettings), [...managedPackages, "npm:@wileai/pi-codex-connector@0.3.1"], "work Pi managed packages");
const freshSettings = renderSettings(path.join(tmpDir, "fresh-home"));
assert.deepEqual(freshSettings.skills, [], "fresh installs must keep native Pi skills discoverable");
EOF_NODE
: >"$tmp_dir/bin/pi"
chmod +x "$tmp_dir/bin/pi"

cat >"$tmp_dir/bin/npx" <<'EOF_NPX'
#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" list "* ]]; then
  printf '%s\n' "${FAKE_SKILLS_JSON:-[]}"
else
  printf '%s\n' "$*" >>"$FAKE_LOG"
fi
EOF_NPX
chmod +x "$tmp_dir/bin/npx"

run_reconcile() {
  local manager_script="$1" mise_installed_tools="$2" mode="${3:-install}"
  local fake_skills_json="${FAKE_SKILLS_JSON:-}"
  if [ -z "$fake_skills_json" ]; then
    fake_skills_json='[{"name":"ask-matt","source":"mattpocock/skills"}]'
  fi
  FAKE_LOG="$tmp_dir/skills.log" \
    FAKE_SKILLS_JSON="$fake_skills_json" \
    PATH="$tmp_dir/bin:$PATH" \
    HOME="$tmp_dir/home" \
    MISE_INSTALLED_TOOLS="$mise_installed_tools" \
    bash "$manager_script" "$mode"
}

run_update() {
  local manager_script="$1"
  local fake_skills_json="${FAKE_SKILLS_JSON:-}"
  if [ -z "$fake_skills_json" ]; then
    fake_skills_json='[{"name":"ask-matt","source":"mattpocock/skills"}]'
  fi
  FAKE_LOG="$tmp_dir/skills.log" \
    FAKE_SKILLS_JSON="$fake_skills_json" \
    PATH="$tmp_dir/bin:$PATH" \
    HOME="$tmp_dir/home" \
    bash "$manager_script" update
}

: >"$tmp_dir/skills.log"
run_reconcile "$personal_script" '[]'
test "$(grep -c ' add ' "$tmp_dir/skills.log")" = 1
test "$(grep -c ' update ' "$tmp_dir/skills.log" || true)" = 0
grep -Fq ' --agent pi --global --yes' "$tmp_dir/skills.log"
grep -Fq ' pr ' "$tmp_dir/skills.log"
grep -Eq 'github\.com/mattpocock/skills/tree/[0-9a-f]{40} ' "$tmp_dir/skills.log"
! grep -Fq 'resolving-merge-conflicts' "$tmp_dir/skills.log"

: >"$tmp_dir/skills.log"
run_reconcile "$work_script" '[]'
test "$(grep -c ' add ' "$tmp_dir/skills.log")" = 1
grep -Fq ' --agent pi --global --yes' "$tmp_dir/skills.log"
test "$(grep -c ' pr ' "$tmp_dir/skills.log" || true)" = 0

: >"$tmp_dir/skills.log"
run_reconcile "$personal_script" '[{"name":"node","version":"22.0.0"}]'
test "$(grep -c ' add ' "$tmp_dir/skills.log")" = 1
grep -Fq ' --skill ask-matt ' "$tmp_dir/skills.log"
grep -Fq ' code-review ' "$tmp_dir/skills.log"

: >"$tmp_dir/skills.log"
run_reconcile "$personal_script" '[]' refresh
test "$(grep -c ' add ' "$tmp_dir/skills.log")" = 1
grep -Fq ' --skill ask-matt ' "$tmp_dir/skills.log"
grep -Fq ' code-review ' "$tmp_dir/skills.log"

: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"ask-matt","source":"another/repository"}]' run_reconcile "$personal_script" '[]'
test "$(grep -c 'ask-matt' "$tmp_dir/skills.log" || true)" = 0
test "$(grep -c ' update ' "$tmp_dir/skills.log" || true)" = 0

: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"ask-matt","source":"mattpocock/skills","sourceUrl":"https://github.com/other/skills"}]' run_reconcile "$personal_script" '[{"name":"node"}]'
test "$(grep -c 'ask-matt' "$tmp_dir/skills.log" || true)" = 0

: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"ask-matt","source":"mattpocock/skills"},{"name":"ask-matt","source":"another/repository"}]' run_reconcile "$personal_script" '[]'
test "$(grep -c 'ask-matt' "$tmp_dir/skills.log" || true)" = 0

mkdir -p "$tmp_dir/home/.agents/skills/ask-matt"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"other","source":"another/repository"}]' run_reconcile "$personal_script" '[]'
test "$(grep -c 'ask-matt' "$tmp_dir/skills.log" || true)" = 0
rmdir "$tmp_dir/home/.agents/skills/ask-matt"

: >"$tmp_dir/skills.log"
run_update "$personal_script"
test "$(grep -c ' add ' "$tmp_dir/skills.log")" = 1
test "$(grep -c ' update ' "$tmp_dir/skills.log" || true)" = 0
grep -Fq ' --skill ask-matt --agent pi --global --yes' "$tmp_dir/skills.log"

: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"pr","source":"mattpocock/skills"}]' run_update "$work_script"
test "$(grep -c ' pr ' "$tmp_dir/skills.log" || true)" = 0

socratic_script="$repo_root/dot_config/mise/scripts/executable_manage-socratic-tutor-skill"
socratic_run() {
  FAKE_LOG="$tmp_dir/skills.log" PATH="$tmp_dir/bin:$PATH" HOME="$tmp_dir/home" \
    FAKE_SKILLS_JSON="${FAKE_SKILLS_JSON:-[]}" MISE_INSTALLED_TOOLS="${MISE_INSTALLED_TOOLS:-[]}" \
    bash "$socratic_script" "$1"
}
: >"$tmp_dir/skills.log"
socratic_run install
grep -Fq ' --skill socratic-tutor --agent pi --global --yes' "$tmp_dir/skills.log"
grep -Eq 'github\.com/janestreet/agent_skills/tree/[0-9a-f]{40} ' "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"socratic-tutor","source":"janestreet/agent_skills"}]' socratic_run install
test ! -s "$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"socratic-tutor","source":"janestreet/agent_skills"}]' MISE_INSTALLED_TOOLS='[{"name":"node"}]' socratic_run install
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"socratic-tutor","source":"janestreet/agent_skills"}]' socratic_run refresh
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"socratic-tutor","source":"janestreet/agent_skills"}]' socratic_run update
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"socratic-tutor","source":"janestreet/agent_skills","sourceUrl":"https://github.com/other/skills"}]' socratic_run install
test ! -s "$tmp_dir/skills.log"
mkdir -p "$tmp_dir/home/.agents/skills/socratic-tutor"
socratic_run install
test ! -s "$tmp_dir/skills.log"

artifact_script="$repo_root/dot_config/mise/scripts/executable_manage-gh-pr-artifact-skill"
artifact_run() {
  FAKE_LOG="$tmp_dir/skills.log" PATH="$tmp_dir/bin:$PATH" HOME="$tmp_dir/home" \
    FAKE_SKILLS_JSON="${FAKE_SKILLS_JSON:-[]}" MISE_INSTALLED_TOOLS="${MISE_INSTALLED_TOOLS:-[]}" \
    bash "$artifact_script" "$1"
}
: >"$tmp_dir/skills.log"
artifact_run install
grep -Fq ' --skill gh-pr-artifact --agent pi --global --yes' "$tmp_dir/skills.log"
grep -Eq 'github\.com/github/gh-pr-artifact/tree/[0-9a-f]{40} ' "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"gh-pr-artifact","source":"github/gh-pr-artifact"}]' artifact_run install
test ! -s "$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"gh-pr-artifact","source":"github/gh-pr-artifact"}]' MISE_INSTALLED_TOOLS='[{"name":"node"}]' artifact_run install
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"gh-pr-artifact","source":"github/gh-pr-artifact"}]' artifact_run refresh
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"gh-pr-artifact","source":"github/gh-pr-artifact"}]' artifact_run update
test -s "$tmp_dir/skills.log"
: >"$tmp_dir/skills.log"
FAKE_SKILLS_JSON='[{"name":"gh-pr-artifact","source":"github/gh-pr-artifact","sourceUrl":"https://github.com/other/skills"}]' artifact_run install
test ! -s "$tmp_dir/skills.log"
mkdir -p "$tmp_dir/home/.agents/skills/gh-pr-artifact"
artifact_run install
test ! -s "$tmp_dir/skills.log"

printf 'Pi skill reconciliation checks passed.\n'

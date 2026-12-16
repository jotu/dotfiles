import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const config = JSON.parse(await readFile(new URL("../renovate.json", import.meta.url), "utf8"));
const fixture = JSON.parse(await readFile(new URL("./fixtures/chezmoi-data.json", import.meta.url), "utf8"));
const template = await readFile(new URL("../dot_config/mise/conf.d/00-base.toml.tmpl", import.meta.url), "utf8");
const packageName = "@earendil-works/pi-coding-agent";
const root = fileURLToPath(new URL("../", import.meta.url));
const templatePath = `${root}dot_config/mise/conf.d/00-base.toml.tmpl`;

function piManager() {
  const managers = config.customManagers.filter((manager) =>
    manager.customType === "regex" && manager.depNameTemplate === packageName && manager.datasourceTemplate === "npm"
  );
  assert.equal(managers.length, 1, "one npm manager should own the Pi pin");
  const manager = managers[0];
  assert.ok(manager.managerFilePatterns.some((pattern) =>
    pattern.startsWith("/") && pattern.endsWith("/") &&
    new RegExp(pattern.slice(1, -1)).test("dot_config/mise/conf.d/00-base.toml.tmpl")
  ));
  assert.equal(manager.matchStrings.length, 1);
  return new RegExp(manager.matchStrings[0], "g");
}

test("Renovate extracts one exact Pi version from the managed template", () => {
  const matches = [...template.matchAll(piManager())];
  assert.equal(matches.length, 1);
  assert.match(matches[0].groups.currentValue, /^\d+\.\d+\.\d+$/);
});

test("Pi version extraction stays inside its table and supports the next pin", () => {
  const pattern = piManager();
  const fixture = '[tools."npm:@earendil-works/pi-coding-agent"]\r\nversion = "1.7.0"\r\npostinstall = "sync"\r\n[tools.other]\r\nversion = "9.0.0"';
  assert.equal([...fixture.matchAll(pattern)][0]?.groups.currentValue, "1.7.0");
  const missing = '[tools."npm:@earendil-works/pi-coding-agent"]\npostinstall = "sync"\n[tools.other]\nversion = "9.0.0"';
  assert.equal([...missing.matchAll(pattern)].length, 0);
});

test("Pi has an explicit non-automerge grouping rule", () => {
  const rules = config.packageRules.filter((rule) => rule.matchPackageNames?.includes(packageName));
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].matchManagers, ["custom.regex"]);
  assert.equal(rules[0].groupName, "Pi coding agent");
  assert.equal(rules[0].automerge, false);
});

test("Renovate tracks Yarn Berry and all skill CLI pins", async () => {
  const yarn = config.customManagers.find((manager) => manager.description === "Update Yarn's exact mise version pin");
  assert.equal(yarn.packageNameTemplate, "@yarnpkg/cli-dist");
  assert.equal(yarn.datasourceTemplate, "npm");
  assert.equal([...template.matchAll(new RegExp(yarn.matchStrings[0], "g"))].length, 1);

  const skills = config.customManagers.find((manager) => manager.depNameTemplate === "skills");
  for (const path of ["dot_config/mise/scripts/executable_manage-matt-pi-skills.tmpl", "dot_config/mise/scripts/executable_manage-socratic-tutor-skill", "dot_config/mise/scripts/executable_manage-gh-pr-artifact-skill"]) {
    assert.ok(skills.managerFilePatterns.some((pattern) => new RegExp(pattern.slice(1, -1)).test(path)), `${path} is tracked`);
    const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.equal([...source.matchAll(new RegExp(skills.matchStrings[0], "g"))].length, 1);
  }
});

test("Renovate updates both hk package references and keeps the CLI pin aligned", async () => {
  const manager = config.customManagers.find((item) => item.description === "Update hk's Pkl package pin");
  assert.ok(manager);
  assert.ok(manager.managerFilePatterns.some((pattern) => new RegExp(pattern.slice(1, -1)).test("hk.pkl")));
  const pkl = await readFile(new URL("../hk.pkl", import.meta.url), "utf8");
  const mise = await readFile(new URL("../mise.toml", import.meta.url), "utf8");
  const matches = [...pkl.matchAll(new RegExp(manager.matchStrings[0], "g"))];
  assert.equal(matches.length, 1);
  const version = matches[0].groups.currentValue;
  assert.match(pkl, new RegExp(`hk@${version.replaceAll(".", "\\.")}#/Config\\.pkl`));
  assert.equal(mise.match(/^hk\s*=\s*"([^"]+)"/m)?.[1], version);
  const replacement = manager.autoReplaceStringTemplate.replaceAll("{{{newValue}}}", "2.99.0");
  const updated = pkl.replace(new RegExp(manager.matchStrings[0]), replacement);
  assert.match(updated, /releases\/download\/v2\.99\.0\/hk@2\.99\.0#\/Config\.pkl/);
  assert.ok(config.packageRules.some((rule) => rule.groupName === "hk" && rule.matchDepNames?.includes("hk")));
});

test("rendered profiles pin Pi only where Mise owns it", () => {
  for (const os of ["darwin"]) {
    for (const work of [false, true]) {
      const data = JSON.stringify({ ...fixture, chezmoi: { os, arch: "arm64" }, work: { ...fixture.work, enable: work } });
      const toml = execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--source", root, "--override-data", data, "--file", templatePath], { encoding: "utf8" });
      const parsed = JSON.parse(execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--with-stdin", "{{ .chezmoi.stdin | fromToml | toJson }}"], { input: toml, encoding: "utf8" }));
      const pi = parsed.tools[`npm:${packageName}`];
      assert.match(pi.version, /^\d+\.\d+\.\d+$/);
      assert.equal(pi.postinstall, undefined, "Pi upgrades must not implicitly synchronize subagents");
    }
  }
});

test("Renovate tracks every pinned credential-bearing tool in the global Mise config", () => {
  const extract = (description) => {
    const manager = config.customManagers.find((item) => item.description === description);
    assert.ok(manager, description);
    return [...template.matchAll(new RegExp(manager.matchStrings[0], "g"))].map((match) => ({
      name: match.groups.packageName ?? match.groups.depName,
      version: match.groups.currentValue,
    }));
  };
  const github = extract("Update GitHub-release-backed mise tools and their documentation");
  const npm = extract("Update exact npm tool pins in the global Mise config");
  const pinned = (list, name) => list.find((item) => item.name === name)?.version;
  assert.match(pinned(github, "max-sixty/worktrunk"), /^\d+\.\d+\.\d+$/);
  assert.match(pinned(github, "ByteNess/aws-vault"), /^\d+\.\d+\.\d+$/);
  assert.match(pinned(npm, "@openai/codex"), /^\d+\.\d+\.\d+$/);
});

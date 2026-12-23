import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, "dot_config/mise/conf.d");
const fixture = JSON.parse(readFileSync(join(root, "tests/fixtures/chezmoi-data.json"), "utf8"));

function renderedTask(work, taskName = "mup") {
  const data = JSON.stringify({ ...fixture, chezmoi: { os: "darwin", arch: "arm64" }, work: { ...fixture.work, enable: work } });
  const tasks = [];
  for (const name of readdirSync(configDir).filter((name) => name.endsWith(".toml.tmpl") || name.endsWith(".toml"))) {
    const toml = execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--source", root, "--override-data", data, "--file", join(configDir, name)], { encoding: "utf8" });
    const parsed = JSON.parse(execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--with-stdin", "{{ .chezmoi.stdin | fromToml | toJson }}"], { input: toml, encoding: "utf8" }));
    if (parsed.tasks?.[taskName]) tasks.push(parsed.tasks[taskName]);
  }
  assert.equal(tasks.length, 1, `exactly one rendered ${taskName} task`);
  return tasks[0];
}

function runTask(task, failAt, brewAvailable = true) {
  const dir = mkdtempSync(join(tmpdir(), "tools-update-test-"));
  try {
    const log = join(dir, "log");
    const home = join(dir, "test home");
    mkdirSync(home);
    writeFileSync(log, "");
    writeFileSync(join(dir, "mise"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_LOG"\n[ "$PWD" -ef "$HOME" ] && [ "$*" != "$FAIL_AT" ]\n', { mode: 0o755 });
    if (brewAvailable) writeFileSync(join(dir, "brew"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    assert.ok(!task.depends?.length && !task.depends_post?.length, "orchestration must not use parallel dependencies");
    const commands = Array.isArray(task.run) ? task.run : [task.run];
    assert.ok(commands.every((command) => typeof command === "string"), "task must have executable run commands");
    let status = 0;
    for (const command of commands) {
      const result = spawnSync("bash", ["-e", "-c", command], { cwd: dir, env: { HOME: home, PATH: `${dir}:/usr/bin:/bin`, FAKE_LOG: log, FAIL_AT: failAt ?? "" }, encoding: "utf8" });
      assert.ifError(result.error);
      status = result.status;
      if (status !== 0) break;
    }
    return { status, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [alias, taskName] of [["mup", "mup"], ["bud", "packages:status"], ["bug", "packages:upgrade"]]) test(`${alias} selects the managed task from home without changing the caller directory`, () => {
  const dir = mkdtempSync(join(tmpdir(), "managed-update-alias-test-"));
  try {
    const home = join(dir, "test home");
    mkdirSync(home);
    const aliases = join(dir, "aliases");
    const data = JSON.stringify({ ...fixture, chezmoi: { os: "darwin", arch: "arm64" }, work: { ...fixture.work, enable: false } });
    writeFileSync(aliases, execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--source", root, "--override-data", data, "--file", join(root, "dot_config/shell/aliases.tmpl")]));
    const launcher = alias === "mup" ? "mise-github" : "mise";
    for (const command of ["mise", "mise-github"]) {
      writeFileSync(join(dir, command), command === launcher
        ? '#!/bin/sh\nprintf "%s\\n" "$@"\n'
        : '#!/bin/sh\nprintf "Unexpected update launcher\\n" >&2\nexit 99\n', { mode: 0o755 });
    }
    writeFileSync(join(dir, "brew"), '#!/bin/sh\nprintf "Unexpected direct Homebrew call\\n" >&2\nexit 99\n', { mode: 0o755 });
    const result = spawnSync("bash", ["-e", "-O", "expand_aliases", "-c", `source "$1"\n${alias}\nprintf "%s\\n" "$PWD"`, "bash", aliases], {
      cwd: dir, env: { HOME: home, PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n"), ["-C", home, "run", taskName, realpathSync(dir)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR artifact extension reconciles the pinned source without replacing conflicts", () => {
  const task = renderedTask(false, "gh:pr-artifact:install");
  const dir = mkdtempSync(join(tmpdir(), "gh-artifact-test-"));
  try {
    const log = join(dir, "log");
    writeFileSync(join(dir, "gh"), '#!/bin/sh\nif [ "$*" = "extension list" ]; then printf "%s\\n" "$FAKE_LIST"; exit "${LIST_STATUS:-0}"; fi\nprintf "%s\\n" "$*" >> "$FAKE_LOG"\nexit "${INSTALL_STATUS:-0}"\n', { mode: 0o755 });
    const run = (list, extra = {}) => {
      writeFileSync(log, "");
      const result = spawnSync("bash", ["-e", "-c", task.run], { env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, FAKE_LOG: log, FAKE_LIST: list, ...extra }, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return { calls: readFileSync(log, "utf8").trim(), stderr: result.stderr };
    };
    const expected = "extension install github/gh-pr-artifact --pin v0.5.1 --force";
    assert.equal(run("").calls, expected);
    assert.equal(run("gh pr-artifact github/gh-pr-artifact v0.4.0").calls, expected);
    assert.equal(run("gh pr-artifact github/gh-pr-artifact v0.5.1").calls, expected);
    assert.equal(run("gh pr-artifact other/gh-pr-artifact v1.0.0").calls, "");
    assert.equal(run("", { LIST_STATUS: "1" }).calls, "");
    assert.match(run("", { INSTALL_STATUS: "1" }).stderr, /WARNING/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const work of [false, true]) {
  for (const [taskName, expected] of [["packages:status", "bootstrap packages status"], ["packages:upgrade", "bootstrap packages upgrade"]]) {
    test(`${taskName} stays inside managed declarations without real Homebrew (${work ? "work" : "personal"})`, () => {
      const task = renderedTask(work, taskName);
      assert.deepEqual(runTask(task, undefined, false), { status: 0, calls: [expected] });
      assert.deepEqual(runTask(task, expected, false), { status: 1, calls: [expected] });
    });
  }

  test(`mup runs from home, orders refreshes, and stops on failure (${work ? "work" : "personal"})`, () => {
    const task = renderedTask(work);
    const expected = ["up", "install npm:@earendil-works/pi-coding-agent", "run gh:pr-artifact:install", "run pi:matt:skills:refresh", "run pi:socratic-tutor:refresh", "run pi:gh-pr-artifact:refresh", ...(work ? ["run we:skills:update"] : []), "run pi:subagent:sync", "run pi:smart-zone:update", "run omlx:install"];
    assert.deepEqual(runTask(task), { status: 0, calls: expected });
    assert.deepEqual(runTask(task, undefined, false), { status: 0, calls: expected.slice(0, -1) });
    for (let i = 0; i < expected.length; i++) {
      const result = runTask(task, expected[i]);
      assert.notEqual(result.status, 0, `${expected[i]} failure must propagate`);
      assert.deepEqual(result.calls, expected.slice(0, i + 1), "later operations must not run after failure");
    }
  });

  test(`smart-zone update targets only the managed package from an isolated directory (${work ? "work" : "personal"})`, () => {
    const task = renderedTask(work, "pi:smart-zone:update");
    const dir = mkdtempSync(join(tmpdir(), "smart-zone-update-test-"));
    try {
      const log = join(dir, "log");
      writeFileSync(join(dir, "pi"), '#!/bin/sh\nprintf "%s\\n%s\\n" "$*" "$PWD" > "$FAKE_LOG"\nexit "${FAKE_STATUS:-0}"\n', { mode: 0o755 });
      for (const code of [0, 7]) {
        const result = spawnSync("bash", ["-e", "-c", task.run], { cwd: dir, env: { ...process.env, HOME: dir, TMPDIR: dir, PATH: `${dir}:${process.env.PATH}`, FAKE_LOG: log, FAKE_STATUS: String(code) }, encoding: "utf8" });
        assert.ifError(result.error);
        assert.equal(result.status, code, "Pi failures must propagate");
        const [args, cwd] = readFileSync(log, "utf8").trim().split("\n");
        assert.equal(args, "update git:github.com/jotu/pi-smart-zone");
        assert.notEqual(cwd, dir, "must not update a caller's project package");
        assert.ok(cwd.startsWith(`${dir}/`), "use an isolated temporary directory");
        assert.ok(!readdirSync(dir).includes(cwd.slice(dir.length + 1)), "temporary directory must be removed");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`smart-zone migration preserves the old extension and handles failures (${work ? "work" : "personal"})`, () => {
    const task = renderedTask(work, "pi:smart-zone:update");
    const dir = mkdtempSync(join(tmpdir(), "smart-zone-migration-test-"));
    try {
      const extensions = join(dir, ".pi/agent/extensions");
      const legacy = join(extensions, "smart-zone.ts");
      const backups = join(dir, ".pi/agent/backups/smart-zone");
      mkdirSync(extensions, { recursive: true });
      writeFileSync(join(extensions, "other.ts"), "unrelated");
      writeFileSync(join(dir, "pi"), '#!/bin/sh\nexit "${FAKE_STATUS:-0}"\n', { mode: 0o755 });
      const run = (options = {}) => spawnSync("bash", ["-e", "-c", task.run], {
        cwd: dir, env: { ...process.env, HOME: dir, TMPDIR: dir, PATH: `${dir}:${process.env.PATH}`, PI_OFFLINE: "", PI_CODING_AGENT_DIR: "", ...options }, encoding: "utf8"
      });
      writeFileSync(legacy, "custom local changes");
      assert.equal(run({ FAKE_STATUS: "7" }).status, 7);
      assert.equal(readFileSync(legacy, "utf8"), "custom local changes", "failed update must leave old extension intact");
      assert.equal(run({ PI_OFFLINE: "TrUe" }).status, 0);
      assert.equal(readFileSync(legacy, "utf8"), "custom local changes", "offline update must not migrate");
      assert.notEqual(run({ PI_CODING_AGENT_DIR: join(dir, "alternate") }).status, 0);
      assert.equal(readFileSync(legacy, "utf8"), "custom local changes", "alternate Pi directory must not migrate the default extension");
      assert.equal(run().status, 0);
      assert.equal(existsSync(legacy), false);
      let entries = readdirSync(backups);
      assert.equal(entries.length, 1);
      assert.equal(readFileSync(join(backups, entries[0], "smart-zone.ts"), "utf8"), "custom local changes");
      assert.equal(readFileSync(join(extensions, "other.ts"), "utf8"), "unrelated");
      assert.equal(run().status, 0);
      assert.equal(readdirSync(backups).length, 1, "repeat runs do not create extra backups");
      symlinkSync("missing-target", legacy);
      assert.equal(run().status, 0);
      entries = readdirSync(backups);
      assert.equal(entries.length, 2);
      const link = entries.map((entry) => join(backups, entry, "smart-zone.ts")).find((path) => lstatSync(path).isSymbolicLink());
      assert.equal(readlinkSync(link), "missing-target", "preserve symlinks, including dangling links");
      mkdirSync(legacy);
      assert.notEqual(run().status, 0, "unexpected directory must not be moved");
      assert.ok(lstatSync(legacy).isDirectory());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

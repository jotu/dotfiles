import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, "dot_config/mise/conf.d");
const fixture = JSON.parse(readFileSync(join(root, "tests/fixtures/chezmoi-data.json"), "utf8"));

function renderedTask(work, taskName = "tools:update") {
  const data = JSON.stringify({ ...fixture, chezmoi: { os: "darwin", arch: "arm64" }, work: { ...fixture.work, enable: work } });
  const tasks = [];
  for (const name of readdirSync(configDir).filter((name) => name.endsWith(".toml.tmpl"))) {
    const toml = execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--source", root, "--override-data", data, "--file", join(configDir, name)], { encoding: "utf8" });
    const parsed = JSON.parse(execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "execute-template", "--with-stdin", "{{ .chezmoi.stdin | fromToml | toJson }}"], { input: toml, encoding: "utf8" }));
    if (parsed.tasks?.[taskName]) tasks.push(parsed.tasks[taskName]);
  }
  assert.equal(tasks.length, 1, `exactly one rendered ${taskName} task`);
  return tasks[0];
}

function runTask(task, failAt) {
  const dir = mkdtempSync(join(tmpdir(), "tools-update-test-"));
  try {
    const log = join(dir, "log");
    writeFileSync(log, "");
    writeFileSync(join(dir, "mise"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_LOG"\n[ "$*" != "$FAIL_AT" ]\n', { mode: 0o755 });
    assert.ok(!task.depends?.length && !task.depends_post?.length, "orchestration must not use parallel dependencies");
    const commands = Array.isArray(task.run) ? task.run : [task.run];
    assert.ok(commands.every((command) => typeof command === "string"), "task must have executable run commands");
    let status = 0;
    for (const command of commands) {
      const result = spawnSync("bash", ["-e", "-c", command], { cwd: dir, env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}`, FAKE_LOG: log, FAIL_AT: failAt ?? "" }, encoding: "utf8" });
      assert.ifError(result.error);
      status = result.status;
      if (status !== 0) break;
    }
    return { status, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const work of [false, true]) {
  test(`tools:update orders refreshes and stops on failure (${work ? "work" : "personal"})`, () => {
    const task = renderedTask(work);
    const expected = ["up", "run pi:matt:skills:refresh", "run pi:socratic-tutor:refresh", ...(work ? ["run we:skills:update"] : []), "run pi:subagent:sync", "run pi:smart-zone:update"];
    assert.deepEqual(runTask(task), { status: 0, calls: expected });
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
}

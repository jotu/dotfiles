// Offline owner tests launch only short-lived synthetic Node programs, never Alloy.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runScenarios } from "./run-alloy-routing-native.mjs";

async function fixture(t) {
  const base = path.resolve(".scratch/alloy-routing");
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(path.join(base, "owner-test-"));
  const worker = fork(new URL("./run-alloy-routing-native.mjs", import.meta.url), ["--owner"], { cwd: home, env: { HOME: home, PATH: "/usr/bin:/bin" }, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const closed = once(worker, "exit");
  const messages = [];
  worker.on("message", (value) => messages.push(value));
  const send = (value) => { if (worker.connected) worker.send(value, () => {}); };
  async function wait(predicate) {
    const deadline = Date.now() + 12000;
    while (!predicate() && Date.now() < deadline) await sleep(20);
    assert(predicate(), "Timed out waiting for synthetic owner");
  }
  t.after(async () => {
    send({ type: "stop" });
    await Promise.race([closed, sleep(12000, undefined, { ref: false })]);
    assert.notEqual(worker.exitCode, null, "Retain artifacts: owner shutdown unconfirmed");
    await rm(home, { recursive: true });
  });
  const start = (code = 'setTimeout(() => process.exit(0), 9000)') => send({ type: "start", binary: process.execPath, home, logFile: path.join(home, "synthetic.log"), args: ["-e", code] });
  return { home, worker, closed, messages, wait, send, start, stopped: () => messages.find((value) => value.event === "stopped") };
}

test("cancellation during cleanup blocks the next scenario and success", async () => {
  const controller = new AbortController();
  const visited = [];
  await assert.rejects(runScenarios(["first", "second"], async (scenario) => {
    visited.push(scenario);
    await sleep(0);
    controller.abort(new Error("cancelled during cleanup"));
    return { scenario };
  }, controller.signal), /cancelled during cleanup/);
  assert.deepEqual(visited, ["first"]);
});

test("stop before start prevents a late native child", async (t) => {
  const owner = await fixture(t);
  owner.send({ type: "stop" }); owner.start();
  await owner.closed;
  assert.equal(owner.stopped().pid, null);
  assert.equal(owner.messages.some((value) => value.event === "spawned"), false);
});

test("log creation failure reports failure without spawning a child", async (t) => {
  const owner = await fixture(t);
  owner.send({ type: "start", binary: process.execPath, home: owner.home, logFile: path.join(owner.home, "missing/log"), args: [] });
  await owner.closed;
  assert.match(owner.stopped().failure, /ENOENT/);
  assert.equal(owner.stopped().pid, null);
});

test("spawn failure reaches confirmed shutdown", async (t) => {
  const owner = await fixture(t);
  owner.send({ type: "start", binary: path.join(owner.home, "missing-binary"), home: owner.home, logFile: path.join(owner.home, "synthetic.log"), args: [] });
  await owner.closed;
  assert.match(owner.stopped().failure, /Spawn failed: ENOENT/);
  assert.equal(owner.stopped().exited, true);
});

test("unexpected child exit is not a successful native run", async (t) => {
  const owner = await fixture(t); owner.start("process.exit(3)");
  await owner.closed;
  assert.equal(owner.stopped().failure, "Alloy exited unexpectedly");
  assert.equal(owner.stopped().exitCode, 3);
});

test("coordinator loss terminates the owned child", async (t) => {
  const owner = await fixture(t); owner.start();
  await owner.wait(() => owner.messages.some((value) => value.event === "spawned"));
  const pid = owner.messages.find((value) => value.event === "spawned").pid;
  owner.worker.disconnect(); await owner.closed;
  assert.equal(owner.worker.exitCode, 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("an ignored TERM escalates, without masquerading as a graceful exit", { timeout: 12000 }, async (t) => {
  const owner = await fixture(t);
  owner.start('process.on("SIGTERM", () => {}); console.log("ready"); setTimeout(() => process.exit(0), 9000)');
  await owner.wait(() => owner.messages.some((value) => value.event === "spawned"));
  let ready = false;
  const deadline = Date.now() + 2000;
  while (!ready && Date.now() < deadline) { ready = (await readFile(path.join(owner.home, "synthetic.log"), "utf8")).includes("ready"); if (!ready) await sleep(20); }
  assert(ready, "Synthetic signal handler not ready");
  owner.send({ type: "stop" }); await owner.closed;
  assert.equal(owner.stopped().exited, true);
  assert.equal(owner.stopped().exitCode, null);
  assert.equal(owner.stopped().signal, "SIGKILL");
  assert.deepEqual(owner.stopped().signals, ["SIGTERM", "SIGKILL"]);
});

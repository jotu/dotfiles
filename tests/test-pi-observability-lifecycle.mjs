import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, existsSync, appendFileSync } from "node:fs";
import { fork, execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const gib = 1024 ** 3;
const quote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "observability-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true }));
  const modelDir = path.join(root, ".omlx-o11y/models", model);
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(path.join(modelDir, ".omlx-revision"), "synthetic-pinned-revision\n");
  writeFileSync(path.join(root, ".omlx-o11y/model_settings.json"), JSON.stringify({ models: { [model]: {
    max_context_window: 8192, max_tokens: 1024, enable_thinking: false, trust_remote_code: false, external_engine: null,
  } } }));
  for (let i = 1; i <= 3; i++) writeFileSync(path.join(modelDir, `model-0000${i}-of-00003.safetensors`), "fixture");
  const metrics = path.join(root, "metrics.json");
  const setMetrics = (value = {}) => {
    writeFileSync(metrics + ".new", JSON.stringify({ available: 24 * gib, swap: 512 * 1024**2, pressure: 80, ...value }));
    renameSync(metrics + ".new", metrics);
  };
  setMetrics();
  const pidFile = path.join(root, "server.pid");
  const commands = {};
  for (const name of ["vm_stat", "memory_pressure", "sysctl", "lsof"]) {
    const file = path.join(root, name);
    writeFileSync(file, `#!${process.execPath}\nconst fs=require('node:fs');const m=JSON.parse(fs.readFileSync(${JSON.stringify(metrics)},'utf8'));\n` + {
      vm_stat: "console.log('Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nPages free: '+Math.floor(m.available/16384)+'.\\nPages inactive: 0.');",
      memory_pressure: "console.log('System-wide memory free percentage: '+m.pressure+'%');",
      sysctl: "console.log('total = 2048.00M  used = '+(m.swap/1024**2)+'M  free = 1024.00M (encrypted)');",
      lsof: `console.log('p'+(m.listenerPid??fs.readFileSync(${JSON.stringify(pidFile)},'utf8')));`,
    }[name], { mode: 0o700 });
    commands[name] = file;
  }
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const serverFile = path.join(root, "server.mjs");
  writeFileSync(serverFile, `import http from 'node:http';import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));\nsetTimeout(()=>process.exit(0),20000).unref(); // Independent fixture cleanup if the supervisor regresses.\nhttp.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:${JSON.stringify(model)}}],inheritedCanary:Object.hasOwn(process.env,'OMLX_LIFECYCLE_TEST_SECRET')}));}).listen(${port},'127.0.0.1');\n`);
  return { root, port, setMetrics, pidFile, serverFile, config: {
    model, port, home: root, commands, revision: "synthetic-pinned-revision",
    startScript: `exec ${quote(process.execPath)} ${quote(serverFile)}`,
    timings: { pollMs: 50, readinessMs: 3000, lifetimeMs: 10000, stopGraceMs: 250 },
  } };
}

const model = "o11y-1-flash-4bit-mlx";
const modulePath = "../dot_pi/agent/extensions/observability-local/runtime.mjs";
const repo = path.resolve(import.meta.dirname, "..");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "typebox") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent("export const Type={Object:(properties,options)=>({properties,...options}),Union:anyOf=>({anyOf}),Literal:literal=>({const:literal})};") };
    return next(specifier, context);
  },
});
async function extension(t, config, confirm = async () => true, hasUI = true, notification = () => {}) {
  const root = mkdtempSync(path.join(tmpdir(), "observability-extension-"));
  t.after(() => rmSync(root, { recursive: true }));
  const data = JSON.parse(readFileSync(path.join(repo, "tests/fixtures/chezmoi-data.json"), "utf8"));
  data.work.enable = true;
  data.chezmoi = { os: "darwin", arch: "arm64", homeDir: root, sourceDir: repo };
  const rendered = execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "--source", repo,
    "--destination", root, "--persistent-state", path.join(root, "state"), "--cache", path.join(root, "cache"),
    "--override-data", JSON.stringify(data), "execute-template", "--file", path.join(repo, "dot_pi/agent/extensions/observability-local/index.ts.tmpl")], { encoding: "utf8" });
  for (const file of ["runtime.mjs", "supervisor.mjs"]) writeFileSync(path.join(root, file), readFileSync(new URL("../dot_pi/agent/extensions/observability-local/" + file, import.meta.url)));
  writeFileSync(path.join(root, "index.ts"), rendered);
  const { registerObservabilityLocal } = await import(pathToFileURL(path.join(root, "index.ts")).href);
  const handlers = new Map();
  const notices = [];
  let tool;
  registerObservabilityLocal({ on: (name, handler) => handlers.set(name, handler), registerTool: (value) => { tool = value; } }, config);
  const ctx = { hasUI, ui: { confirm, notify: (text) => { notices.push(text); notification(text); } } };
  const event = async (name, value = {}) => handlers.get(name)?.(value, ctx);
  t.after(() => event("session_shutdown"));
  return { event, notices, rendered, call: (action = "ensure", signal) => tool.execute("fixture", { action }, signal, undefined, ctx) };
}
async function existingServer(t, models = [model]) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return server.address().port;
}

test("owned process defaults keep the approved limits and an explicit environment allowlist", async () => {
  const { defaultTimings, serverEnvironment } = await import(modulePath);
  assert.equal(defaultTimings.lifetimeMs, 30 * 60000);
  const env = serverEnvironment("/synthetic/home");
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH", "TMPDIR", "LC_ALL", "HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_DISABLE_IMPLICIT_TOKEN", "NO_PROXY", "no_proxy"].sort());
  for (const key of ["HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_DISABLE_IMPLICIT_TOKEN"]) assert.equal(env[key], "1");
  assert.equal(env.NO_PROXY, "127.0.0.1,localhost");
});

test("an existing exact-model server is reused without consent or shutdown", async (t) => {
  const { createReviewServer } = await import(modulePath);
  const port = await existingServer(t);
  const session = createReviewServer({ model, port });
  t.after(() => session.stop());
  const result = await session.ensure({ confirm: () => assert.fail("Existing servers need no start consent") });
  assert.deepEqual(result, { mode: "reused", model });
  assert.deepEqual(await session.stop(), { mode: "unchanged", model });
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/models`)).status, 200);
});

test("a trickling loopback response cannot keep a readiness probe alive indefinitely", { timeout: 3500 }, async (t) => {
  const { probeModel } = await import(modulePath);
  let timer;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.write('{"data":[');
    timer = setInterval(() => response.write(" "), 20);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    clearInterval(timer);
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await assert.rejects(probeModel(model, server.address().port), /timed out/);
});

test("an approved start is owned, reused across slices, and stopped idempotently", async (t) => {
  const { createReviewServer, probeModel } = await import(modulePath);
  const setup = await fixture(t);
  setup.setMetrics({ swap: 1.5 * gib }); // Retained swap alone must not block a healthy baseline.
  const session = createReviewServer(setup.config);
  t.after(() => session.stop());
  assert.deepEqual(await session.ensure({ confirm: async () => true }), { mode: "started", model });
  assert.deepEqual(await session.ensure({ confirm: () => assert.fail("An owned server needs no second start") }), { mode: "owned", model });
  assert.deepEqual(await session.stop(), { mode: "stopped", model });
  assert.equal(await probeModel(model, setup.port), false);
  assert.deepEqual(await session.stop(), { mode: "unchanged", model });
});

test("a slow owned metadata endpoint can become ready without cancelling approved startup", { timeout: 7000 }, async (t) => {
  const { probeModel } = await import(modulePath);
  const setup = await fixture(t);
  const probes = path.join(setup.root, "metadata-probes");
  writeFileSync(setup.serverFile, "let metadataProbes = 0;\n" + readFileSync(setup.serverFile, "utf8")
    .replace("res.writeHead", `fs.writeFileSync(${JSON.stringify(probes)}, String(++metadataProbes)); if (metadataProbes === 1) return; res.writeHead`));
  setup.config.timings = { ...setup.config.timings, probeMs: 50, readinessMs: 2500 };
  let approvals = 0;
  const session = await extension(t, setup.config, async () => { approvals++; return true; });
  await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
  try {
    assert.equal((await session.call()).details.mode, "started");
    assert.equal(approvals, 1);
    assert.deepEqual(session.notices, []);
    assert.ok(Number(readFileSync(probes, "utf8")) >= 2, "Recovery must retry a timed-out probe");
  } finally {
    await session.call("stop");
  }
  assert.equal(await probeModel(model, setup.port), false);
});

test("an owned startup failure reports its cause instead of blaming confirmation", { timeout: 7000 }, async (t) => {
  const { probeModel } = await import(modulePath);
  const setup = await fixture(t);
  writeFileSync(setup.serverFile, readFileSync(setup.serverFile, "utf8").replace("http.createServer((req,res)=>{", "http.createServer((req,res)=>{ return;"));
  setup.config.timings = { ...setup.config.timings, probeMs: 50, readinessMs: 500 };
  let approvals = 0;
  const session = await extension(t, setup.config, async () => { approvals++; return true; });
  await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
  await assert.rejects(session.call(), /readiness timed out/);
  assert.equal(approvals, 1);
  assert.match(session.notices[0], /readiness timed out/);
  await session.call("stop");
  assert.equal(await probeModel(model, setup.port), false);
});

for (const metrics of [{ available: gib }, { pressure: 9 }, { swap: 769 * 1024**2 }]) {
  test(`resource safeguards stay active while owned metadata probes time out (${Object.keys(metrics)[0]})`, { timeout: 7000 }, async (t) => {
    const { probeModel } = await import(modulePath);
    const setup = await fixture(t);
    const metricsFile = path.join(setup.root, "metrics.json");
    const changeMetrics = `
      const next = {...JSON.parse(fs.readFileSync(${JSON.stringify(metricsFile)}, 'utf8')), ...${JSON.stringify(metrics)}};
      fs.writeFileSync(${JSON.stringify(metricsFile + ".new")}, JSON.stringify(next));
      fs.renameSync(${JSON.stringify(metricsFile + ".new")}, ${JSON.stringify(metricsFile)});
      return;
    `;
    writeFileSync(setup.serverFile, readFileSync(setup.serverFile, "utf8")
      .replace("http.createServer((req,res)=>{", `http.createServer((req,res)=>{${changeMetrics}`));
    setup.config.timings = { ...setup.config.timings, probeMs: 50 };
    const session = await extension(t, setup.config);
    await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
    await assert.rejects(session.call(), /Resource stop/);
    assert.match(session.notices[0], /Resource stop/);
    await session.call("stop");
    const pid = Number(readFileSync(setup.pidFile, "utf8"));
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "The resource stop must terminate the owned child");
    assert.equal(await probeModel(model, setup.port), false);
  });
}

test("a different-model server blocks startup and remains untouched", async (t) => {
  const { createReviewServer } = await import(modulePath);
  const port = await existingServer(t, ["another-model"]);
  const session = createReviewServer({ model, port });
  await assert.rejects(session.ensure({ confirm: () => assert.fail("Occupied ports must not prompt") }), /different-model/);
  await session.stop();
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/models`)).status, 200);
});

test("declined consent never starts a process", async (t) => {
  const { createReviewServer } = await import(modulePath);
  const setup = await fixture(t);
  const session = createReviewServer(setup.config);
  await assert.rejects(session.ensure({ confirm: async () => false }), /not approved/);
  assert.equal(existsSync(setup.pidFile), false);
});

test("cancellation revokes a late confirmation without starting a process", async (t) => {
  const { createReviewServer } = await import(modulePath);
  const setup = await fixture(t);
  const session = createReviewServer(setup.config);
  let approve;
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const starting = session.ensure({ confirm: () => { open(); return new Promise((resolve) => { approve = resolve; }); } });
  const rejected = assert.rejects(starting, /cancelled/);
  await opened;
  await session.stop();
  approve(true);
  await rejected;
  assert.equal(existsSync(setup.pidFile), false);
});

test("concurrent requests share one confirmed owned start", async (t) => {
  const { createReviewServer } = await import(modulePath);
  const setup = await fixture(t);
  const session = createReviewServer(setup.config);
  t.after(() => session.stop());
  let confirmations = 0;
  const confirm = async () => { confirmations++; return true; };
  assert.deepEqual((await Promise.all([session.ensure({ confirm }), session.ensure({ confirm })])).map((result) => result.mode), ["started", "owned"]);
  assert.equal(confirmations, 1);
});

for (const [label, change, error] of [
  ["startup reserve", (setup) => setup.setMetrics({ available: 3 * gib }), /checkpoint size plus 4 GiB/],
  ["unknown metrics", (setup) => writeFileSync(setup.config.commands.vm_stat, "#!/bin/sh\nprintf invalid"), /measurements unavailable/],
  ["unsafe settings", (setup) => writeFileSync(path.join(setup.root, ".omlx-o11y/model_settings.json"), JSON.stringify({ models: { [model]: { trust_remote_code: true } } })), /safe settings missing/],
  ["wrong checkpoint revision", (setup) => writeFileSync(path.join(setup.root, ".omlx-o11y/models", model, ".omlx-revision"), "different"), /safe settings missing/],
]) {
  test(`${label} blocks before confirmation or startup`, async (t) => {
    const { createReviewServer } = await import(modulePath);
    const setup = await fixture(t);
    change(setup);
    const session = createReviewServer(setup.config);
    await assert.rejects(session.ensure({ confirm: () => assert.fail("Preflight must block first") }), error);
    assert.equal(existsSync(setup.pidFile), false);
  });
}

for (const [label, metrics] of [
  ["new swap", { swap: 769 * 1024**2 }],
  ["available RAM", { available: gib }],
  ["pressure", { pressure: 9 }],
]) {
  test(`${label} crossing its runtime threshold stops the owned server`, { timeout: 6000 }, async (t) => {
    const { createReviewServer, probeModel } = await import(modulePath);
    const setup = await fixture(t);
    let failed;
    const failure = new Promise((resolve) => { failed = resolve; });
    const session = createReviewServer({ ...setup.config, onFailure: failed });
    t.after(() => session.stop());
    await session.ensure({ confirm: async () => true });
    setup.setMetrics(metrics);
    assert.match(await failure, /Resource stop/);
    await assert.rejects(session.ensure(), /Resource stop/);
    assert.equal(await probeModel(model, setup.port), false);
  });
}

test("a lifetime deadline stops the owned server without stopping another listener", { timeout: 10000 }, async (t) => {
  const { createReviewServer, probeModel } = await import(modulePath);
  const unrelated = await existingServer(t);
  const setup = await fixture(t);
  let failed;
  const failure = new Promise((resolve) => { failed = resolve; });
  const session = createReviewServer({ ...setup.config, timings: { ...setup.config.timings, lifetimeMs: 3000 }, onFailure: failed });
  t.after(() => session.stop());
  await session.ensure({ confirm: async () => true });
  assert.match(await failure, /maximum lifetime/);
  await session.stop();
  assert.equal(await probeModel(model, setup.port), false);
  assert.equal(await probeModel(model, unrelated), true);
});

test("uncertain port ownership fails closed and stops only the spawned child", async (t) => {
  const { createReviewServer, probeModel } = await import(modulePath);
  const setup = await fixture(t);
  setup.setMetrics({ listenerPid: 1 });
  const session = createReviewServer(setup.config);
  t.after(() => session.stop());
  await assert.rejects(session.ensure({ confirm: async () => true }), /not the owned child/);
  assert.equal(await probeModel(model, setup.port), false);
});

test("an unready owned server times out and releases its resources", { timeout: 15000 }, async (t) => {
  const { createReviewServer, probeModel } = await import(modulePath);
  const setup = await fixture(t);
  writeFileSync(setup.serverFile, `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(setup.pidFile)},String(process.pid));setTimeout(()=>process.exit(0),20000);`);
  const session = createReviewServer({ ...setup.config, timings: { ...setup.config.timings, readinessMs: 1000 } });
  t.after(() => session.stop());
  await assert.rejects(session.ensure({ confirm: async () => true }), /readiness timed out/);
  const pid = Number(readFileSync(setup.pidFile, "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "The unready child must exit, not merely leave its port closed");
  assert.equal(await probeModel(model, setup.port), false);
});

test("an owned child ignoring SIGTERM is still stopped within the grace policy", { timeout: 6000 }, async (t) => {
  const { createReviewServer, probeModel } = await import(modulePath);
  const setup = await fixture(t);
  appendFileSync(setup.serverFile, "process.on('SIGTERM',()=>{});\n");
  const session = createReviewServer(setup.config);
  t.after(() => session.stop());
  await session.ensure({ confirm: async () => true });
  assert.deepEqual(await session.stop(), { mode: "stopped", model });
  assert.equal(await probeModel(model, setup.port), false);
});

test("a killed coordinator disconnects IPC and the supervisor stops its server", { timeout: 7000 }, async (t) => {
  const { probeModel } = await import(modulePath);
  const setup = await fixture(t);
  const file = path.join(setup.root, "coordinator.mjs");
  writeFileSync(file, `import {createReviewServer} from ${JSON.stringify(new URL(modulePath, import.meta.url).href)};\nconst session=createReviewServer(${JSON.stringify(setup.config)});await session.ensure({confirm:async()=>true});process.send('ready');setInterval(()=>{},1000);`);
  const coordinator = fork(file, [], { execArgv: [], env: { HOME: setup.root, PATH: "/usr/bin:/bin", OMLX_LIFECYCLE_TEST_SECRET: "synthetic-canary" }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  t.after(() => { if (coordinator.exitCode === null && coordinator.signalCode === null) coordinator.kill("SIGTERM"); });
  await new Promise((resolve, reject) => { coordinator.once("message", resolve); coordinator.once("error", reject); coordinator.once("exit", () => reject(new Error("Synthetic coordinator failed before readiness"))); });
  const metadata = await (await fetch(`http://127.0.0.1:${setup.port}/v1/models`)).json();
  assert.equal(metadata.inheritedCanary, false, "The model process must not inherit coordinator credentials");
  coordinator.kill("SIGKILL");
  for (let i = 0; i < 40; i++) {
    const ready = await probeModel(model, setup.port).catch((error) => {
      if (error.code === "ECONNRESET") return true; // Retry a connection interrupted by shutdown.
      throw error;
    });
    if (!ready) return;
    await sleep(50);
  }
  assert.fail("Supervisor left its server running after coordinator disconnect");
});

test("the tool requires an explicit manual skill and keeps an owned server until final settlement", async (t) => {
  const { probeModel } = await import(modulePath);
  const setup = await fixture(t);
  let approvals = 0;
  const session = await extension(t, setup.config, async (title, message, options) => {
    t.assert.snapshot({ title, message, timeout: options.timeout });
    assert.ok(options.signal instanceof AbortSignal);
    approvals++;
    return true;
  });
  await assert.rejects(session.call(), /No active/);
  await session.event("input", { source: "extension", text: "/skill:observability-review injected" });
  await assert.rejects(session.call(), /No active/);
  await session.event("input", { source: "interactive", text: "/skill:observability-review Check routing" });
  assert.equal((await session.call()).details.mode, "started");
  await session.event("agent_end"); // Retry/compaction can continue after this event.
  assert.equal(await probeModel(model, setup.port), true);
  assert.equal((await session.call()).details.mode, "owned");
  assert.equal(approvals, 1);
  await session.event("agent_settled", { aborted: false });
  assert.equal(await probeModel(model, setup.port), false);
  await assert.rejects(session.call(), /No active/);
});

for (const [name, event] of [
  ["agent_settled", { aborted: true }], ["session_tree", {}], ["session_shutdown", {}],
  ["input", { source: "interactive", text: "another question" }],
]) {
  test(`${name} revokes the review and stops its owned server`, async (t) => {
    const { probeModel } = await import(modulePath);
    const setup = await fixture(t);
    const session = await extension(t, setup.config);
    await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
    await session.call();
    await session.event(name, event);
    assert.equal(await probeModel(model, setup.port), false);
    await assert.rejects(session.call(), /No active/);
  });
}

test("headless reviews can reuse existing servers but cannot approve a new start", async (t) => {
  const { probeModel } = await import(modulePath);
  const port = await existingServer(t);
  const session = await extension(t, { model, port }, () => assert.fail("Headless confirmation must not run"), false);
  await session.event("input", { source: "rpc", text: "/skill:observability-review Check a fixture" });
  assert.equal((await session.call()).details.mode, "reused");
  await session.event("agent_settled");
  assert.equal(await probeModel(model, port), true);
  const setup = await fixture(t);
  const absent = await extension(t, setup.config, () => assert.fail("Headless confirmation must not run"), false);
  await absent.event("input", { source: "rpc", text: "/skill:observability-review Check a fixture" });
  await assert.rejects(absent.call(), /confirmation unavailable/);
  assert.equal(existsSync(setup.pidFile), false);
});

test("new input revokes a pending tool confirmation despite late approval", async (t) => {
  const setup = await fixture(t);
  let approve;
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const session = await extension(t, setup.config, () => { open(); return new Promise((resolve) => { approve = resolve; }); });
  await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
  const starting = assert.rejects(session.call(), /cancelled|aborted/i);
  await opened;
  await session.event("input", { source: "interactive", text: "another question" });
  approve(true);
  await starting;
  assert.equal(existsSync(setup.pidFile), false);
  await assert.rejects(session.call(), /No active/);
});

test("resource failure revokes tool access and notifies without an automatic restart", { timeout: 12000 }, async (t) => {
  const { probeModel } = await import(modulePath);
  const setup = await fixture(t);
  let approvals = 0;
  const session = await extension(t, setup.config, async () => { approvals++; return true; }, true,
    () => { throw new Error("Synthetic notification failure"); });
  await session.event("input", { source: "interactive", text: "/skill:observability-review Check a fixture" });
  await session.call();
  writeFileSync(setup.config.commands.vm_stat, "#!/bin/sh\nprintf invalid");
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !session.notices.length) await sleep(50);
  assert.match(session.notices[0], /measurements unavailable/);
  await assert.rejects(session.call(), /No active/); // Notification failure cannot preserve permission.
  await session.call("stop");
  assert.equal(approvals, 1);
  assert.equal(await probeModel(model, setup.port), false);
});

test("the rendered extension and Mise use exactly the same foreground startup", async (t) => {
  const session = await extension(t, { model });
  const embedded = JSON.parse(session.rendered.match(/startScript: (".*"),/)[1]);
  const data = JSON.parse(readFileSync(path.join(repo, "tests/fixtures/chezmoi-data.json"), "utf8"));
  data.work.enable = true;
  const toml = execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "--source", repo,
    "--override-data", JSON.stringify(data), "execute-template", "--file", path.join(repo, "dot_config/mise/conf.d/00-tasks-omlx.toml.tmpl")], { encoding: "utf8" });
  const startup = JSON.parse(execFileSync("yq", ["-p=toml", "-o=json", '.tasks."omlx:start".run'], { input: toml, encoding: "utf8" }));
  assert.equal(embedded.trim(), startup.split("\n").map((line) => line.startsWith("  ") ? line.slice(2) : line).join("\n").trim());
});

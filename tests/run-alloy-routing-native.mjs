// Opt-in native oracle. No downloads, inherited configuration, or non-loopback endpoints.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fork, spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, open, readFile, writeFile, lstat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { scenarios, fragment, expectedTrace, scenarioFingerprint, referenceBinarySHA256 } from "./lib/alloy-routing.mjs";

const archiveSHA256 = "338001ea00a716f9515447cf491aded9e0ef8c26392e83fa991da737c7dda8c3";
const binarySHA256 = referenceBinarySHA256;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const exec = promisify(execFile);
const env = (home) => ({ HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home, LC_ALL: "C" });

if (process.argv[2] === "--owner") await own();
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

export async function runScenarios(items, execute, signal) {
  const results = [];
  for (const item of items) {
    signal.throwIfAborted();
    const result = await execute(item);
    signal.throwIfAborted(); // Cancellation during cleanup must block the next scenario.
    results.push(result);
  }
  return results;
}

async function own() {
  let child, log, startup, stopping = false, finish, timeout;
  const alive = () => child && child.exitCode === null && child.signalCode === null;
  const stop = (failure = null) => finish ??= (async () => {
    stopping = true;
    await startup?.catch(() => {});
    clearTimeout(timeout);
    const signals = [];
    try {
      if (alive()) { child.kill("SIGTERM"); signals.push("SIGTERM"); }
      let deadline = Date.now() + 6000;
      while (alive() && Date.now() < deadline) await sleep(50);
      if (alive()) { child.kill("SIGKILL"); signals.push("SIGKILL"); }
      deadline = Date.now() + 3000;
      while (alive() && Date.now() < deadline) await sleep(50);
    } catch (error) { failure = `Owned signal failed: ${error.code}`; }
    await log?.close();
    const result = { event: "stopped", failure, pid: child?.pid ?? null, exited: !alive(), exitCode: child?.exitCode ?? null, signal: child?.signalCode ?? null, signals };
    if (process.connected) process.send(result, () => { if (process.connected) process.disconnect(); });
    process.exitCode = failure || alive() ? 1 : 0;
  })();
  process.on("disconnect", () => void stop("Coordinator disconnected"));
  process.on("SIGTERM", () => void stop("Owner received SIGTERM"));
  process.on("SIGINT", () => void stop("Owner received SIGINT"));
  process.on("message", (message) => {
    if (message.type === "stop") { void stop(); return; }
    if (message.type !== "start" || startup || stopping) return;
    startup = (async () => {
      const { binary, home, args, logFile } = message;
      log = await open(logFile, "wx", 0o600);
      if (stopping) return;
      child = spawn(binary, args, { cwd: home, env: env(home), stdio: ["ignore", log.fd, log.fd] });
      child.on("error", (error) => void stop(`Spawn failed: ${error.code}`));
      child.on("exit", () => { if (!stopping) void stop("Alloy exited unexpectedly"); });
      timeout = setTimeout(() => void stop("Native test exceeded 60 seconds"), 60000);
      if (process.connected) process.send({ event: "spawned", pid: child.pid });
    })();
    void startup.catch((error) => stop(error.message));
  });
}

async function reservePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function run(binary, root, scenario, signal) {
  const directory = path.join(root, scenario.id);
  const home = path.join(directory, "home");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const observed = new Map([...scenario.destinations, ...scenario.predicates.map((_, i) => `witness${i}`)].map((name) => [name, new Set()]));
  let sinkError;
  const sink = createServer(async (request, response) => {
    try {
      const match = /^\/([^/]+)\/v1\/logs$/.exec(request.url);
      assert.equal(request.method, "POST");
      assert(match && observed.has(match[1]), "Unexpected destination");
      assert.match(request.headers["content-type"] ?? "", /^application\/json/);
      assert(!request.headers["content-encoding"], "Compression must be disabled");
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; assert(size <= 1024 ** 2); chunks.push(chunk); }
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      for (const resource of payload.resourceLogs ?? []) for (const scope of resource.scopeLogs ?? []) for (const record of scope.logRecords ?? []) {
        const id = record.body?.stringValue;
        assert(scenario.records.some((r) => r.id === id), "Unknown record");
        assert(!observed.get(match[1]).has(id), "Unexpected duplicate record");
        observed.get(match[1]).add(id);
      }
      response.writeHead(200, { "Content-Type": "application/json" }); response.end("{}");
    } catch (error) { sinkError = error.message; response.writeHead(400); response.end("Invalid synthetic payload"); }
  });
  let sinkPort, uiPort, inputPort, worker, closed, outcome, pid, failure, config;
  const controller = new AbortController();
  const cancel = () => { controller.abort(new Error("Coordinator cancelled")); if (worker?.connected) worker.send({ type: "stop" }, () => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const trace = (record) => ({
    predicates: scenario.predicates.map((_, i) => observed.get(`witness${i}`).has(record.id)),
    destinations: scenario.destinations.filter((name) => observed.get(name).has(record.id)),
  });
  try {
    signal.throwIfAborted();
    await new Promise((resolve, reject) => { sink.once("error", reject); sink.listen(0, "127.0.0.1", resolve); });
    sinkPort = sink.address().port;
    uiPort = await reservePort();
    do { inputPort = await reservePort(); } while (inputPort === uiPort);
    config = `otelcol.receiver.otlp "input" {\n  http { endpoint = "127.0.0.1:${inputPort}" }\n  output { logs = [otelcol.processor.batch.logs.input] }\n}\n${fragment(scenario, true)}`;
    for (const name of observed.keys()) config += `otelcol.exporter.otlphttp "${name}" {\n  encoding = "json"\n  client {\n    endpoint = "http://127.0.0.1:${sinkPort}/${name}"\n    compression = "none"\n    timeout = "3s"\n  }\n  sending_queue { enabled = false }\n  retry_on_failure { enabled = false }\n}\n`;
    const file = path.join(directory, "synthetic.alloy");
    await writeFile(file, config, { mode: 0o600 });
    controller.signal.throwIfAborted();
    worker = fork(new URL(import.meta.url), ["--owner"], { cwd: home, env: env(home), execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"] });
    closed = once(worker, "exit");
    worker.on("message", (message) => {
      if (message.event === "spawned") pid = message.pid;
      if (message.event === "stopped") { outcome = message; controller.abort(new Error(message.failure ?? "Native owner stopped")); }
    });
    worker.once("exit", () => controller.abort(new Error("Native owner exited")));
    worker.send({ type: "start", binary, home, logFile: path.join(directory, "alloy.log"), args: ["run", "--disable-reporting", "--server.http.enable-pprof=false", "--server.http.disable-support-bundle", `--server.http.listen-addr=127.0.0.1:${uiPort}`, `--storage.path=${path.join(directory, "storage")}`, file] });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      controller.signal.throwIfAborted();
      try {
        const response = await fetch(`http://127.0.0.1:${uiPort}/-/ready`, { redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300)]) });
        if (response.ok) { ready = true; break; }
        await response.body?.cancel();
      } catch { controller.signal.throwIfAborted(); }
      await sleep(100);
    }
    assert(ready, "Native Alloy did not become ready; inspect its task-local log");
    const listeners = (await exec("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-F", "pn"], { env: env(home), cwd: home, timeout: 2000 })).stdout;
    assert.deepEqual([...listeners.matchAll(/^p(\d+)$/gm)].map((match) => Number(match[1])), [pid]);
    assert.deepEqual([...new Set([...listeners.matchAll(/^n(.+)$/gm)].map((match) => match[1]))].sort(), [`127.0.0.1:${inputPort}`, `127.0.0.1:${uiPort}`].sort(), "All owned listeners must be the two approved loopback endpoints");
    const attributes = (object) => Object.entries(object).map(([key, value]) => ({ key, value: { stringValue: value } }));
    const resourceLogs = scenario.records.map((record) => ({
      resource: { attributes: attributes(Object.hasOwn(record, "stage") ? { "drive.stage.id": record.stage } : {}) },
      scopeLogs: [{ scope: { name: "synthetic-routing-test" }, logRecords: [{ body: { stringValue: record.id }, attributes: attributes(Object.fromEntries(["loggerName", "logger"].filter((key) => Object.hasOwn(record, key)).map((key) => [key, record[key]]))) }] }],
    }));
    const response = await fetch(`http://127.0.0.1:${inputPort}/v1/logs`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resourceLogs }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
    assert.equal(response.status, 200);
    const acknowledgment = await response.json();
    assert(["{}", '{"partialSuccess":{}}'].includes(JSON.stringify(acknowledgment)), "Receiver reported partial rejection or an unexpected acknowledgment");
    for (let i = 0; i < 50; i++) {
      controller.signal.throwIfAborted();
      if (scenario.records.every((record) => JSON.stringify(trace(record)) === JSON.stringify(expectedTrace(scenario, record)))) break;
      await sleep(100);
    }
  } catch (error) { failure = error.message; }
  finally {
    if (worker?.connected) worker.send({ type: "stop" }, () => {});
    if (closed) await Promise.race([closed, sleep(12000, undefined, { ref: false })]);
    sink.closeAllConnections();
    if (sink.listening) await new Promise((resolve) => sink.close(resolve));
    signal.removeEventListener("abort", cancel);
  }
  if (!worker && failure) throw new Error(failure);
  assert(outcome?.exited && !outcome.failure, "Native owned shutdown unconfirmed");
  assert.equal(outcome.exitCode, 0, "Native Alloy shutdown was not graceful");
  for (const port of [uiPort, inputPort, sinkPort]) {
    try { const response = await fetch(`http://127.0.0.1:${port}/`, { redirect: "error", signal: AbortSignal.timeout(300) }); await response.body?.cancel(); throw new Error(`Port ${port} remains open`); }
    catch (error) { if (!error.cause || error.cause.code !== "ECONNREFUSED") throw error; }
  }
  if (failure) throw new Error(failure);
  assert(!sinkError, sinkError);
  for (const record of scenario.records) assert.deepEqual(trace(record), expectedTrace(scenario, record), `Native mismatch: ${scenario.id}/${record.id}`);
  return { scenario: scenario.id, scenarioFingerprint: scenarioFingerprint(scenario), configSHA256: digest(config), records: scenario.records.map((record) => ({ ...record, ...trace(record) })), cleanup: { ...outcome, pid, listenersClosed: true } };
}

async function main() {
  assert.equal(process.platform, "darwin"); assert.equal(process.arch, "arm64");
  const binary = path.resolve(process.argv[2] ?? "MISSING-APPROVED-BINARY");
  assert((await lstat(binary)).isFile());
  assert.equal(digest(await readFile(binary)), binarySHA256, "Use only the explicitly reviewed reference binary");
  const base = path.resolve(".scratch/alloy-routing");
  await mkdir(base, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(path.join(base, "native-"));
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("Native test cancelled"));
  process.on("SIGTERM", cancel); process.on("SIGINT", cancel);
  let results = [], failure = null;
  try {
    try {
      results = await runScenarios(scenarios(), (scenario) => run(binary, root, scenario, controller.signal), controller.signal);
      for (const result of results) console.log(JSON.stringify({ event: "native-pass", scenario: result.scenario, records: result.records.length, predicateChecks: result.records.length * 5, cleanup: result.cleanup }));
    } catch (error) { failure = error.message; process.exitCode = 1; }
    const receipt = () => JSON.stringify({ version: "v1.9.2", source: "30277f7c6a6c8363a6c7715e17431dbabf93ac69", archiveSHA256, binarySHA256, results, failure }, null, 2);
    await writeFile(path.join(root, "receipt.json"), receipt());
    if (controller.signal.aborted) { failure = "Native test cancelled"; process.exitCode = 1; await writeFile(path.join(root, "receipt.json"), receipt()); }
    console.log(JSON.stringify({ root, failure }));
  } finally {
    process.off("SIGTERM", cancel); process.off("SIGINT", cancel);
  }
}

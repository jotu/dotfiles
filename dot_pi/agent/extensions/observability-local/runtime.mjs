import http from "node:http";
import { execFile, fork } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const GiB = 1024 ** 3;
const systemCommands = { vm_stat: "/usr/bin/vm_stat", memory_pressure: "/usr/bin/memory_pressure", sysctl: "/usr/sbin/sysctl", lsof: "/usr/sbin/lsof" };
export const defaultTimings = { pollMs: 1000, probeMs: 2000, readinessMs: 90000, lifetimeMs: 30 * 60000, stopGraceMs: 5000 };

export function serverEnvironment(home) {
  return {
    HOME: home, PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: "/tmp", LC_ALL: "C",
    HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_DISABLE_IMPLICIT_TOKEN: "1",
    NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
  };
}

export async function command(config, name, args) {
  return (await exec((config.commands ?? systemCommands)[name], args, {
    cwd: "/", env: serverEnvironment(config.home), timeout: 2000, maxBuffer: 16384,
  })).stdout;
}

export async function readMemory(config) {
  try {
    const [vm, pressure, swap] = await Promise.all([
      command(config, "vm_stat", []), command(config, "memory_pressure", ["-Q"]), command(config, "sysctl", ["-n", "vm.swapusage"]),
    ]);
    const page = Number(vm.match(/page size of (\d+) bytes/)[1]);
    const free = Number(vm.match(/^Pages free:\s+(\d+)\./m)[1]);
    const inactive = Number(vm.match(/^Pages inactive:\s+(\d+)\./m)[1]);
    const swapMatch = swap.match(/used\s*=\s*(\d+(?:\.\d+)?)\s*([KMG])/);
    const result = {
      available: (free + inactive) * page,
      swap: Number(swapMatch[1]) * { K: 1024, M: 1024**2, G: GiB }[swapMatch[2]],
      pressure: Number(pressure.match(/System-wide memory free percentage:\s*(\d+)%/)[1]),
    };
    if (!page || Object.values(result).some((value) => !Number.isFinite(value) || value < 0) || result.pressure > 100) throw new Error();
    return result;
  } catch {
    throw new Error("Memory measurements unavailable; leave startup blocked");
  }
}

export function checkMemory(memory, baselineSwap) {
  if (memory.available < 2 * GiB || memory.pressure < 10 || memory.swap > baselineSwap + 256 * 1024**2) {
    throw new Error("Resource stop: available RAM below 2 GiB, pressure-free below 10%, or new swap above 256 MiB");
  }
}

export async function preflight(config) {
  const base = path.join(config.home, ".omlx-o11y");
  let checkpointBytes = 0;
  try {
    const revision = (await readFile(path.join(base, "models", config.model, ".omlx-revision"), "utf8")).trim();
    if (!config.revision || revision !== config.revision) throw new Error();
    const settings = JSON.parse(await readFile(path.join(base, "model_settings.json"), "utf8")).models[config.model];
    if (!(settings.max_context_window > 0 && settings.max_context_window <= 8192 && settings.max_tokens > 0 && settings.max_tokens <= 1024) ||
      settings.enable_thinking !== false || settings.trust_remote_code !== false || settings.external_engine !== null) throw new Error();
    for (let i = 1; i <= 3; i++) {
      const shard = await stat(path.join(base, "models", config.model, `model-0000${i}-of-00003.safetensors`));
      if (!shard.isFile() || !shard.size) throw new Error();
      checkpointBytes += shard.size;
    }
  } catch {
    throw new Error("Managed work model or safe settings missing; review setup manually (no download or settings repair)");
  }
  const memory = await readMemory(config);
  checkMemory(memory, memory.swap);
  if (memory.available < checkpointBytes + 4 * GiB) throw new Error("Startup needs checkpoint size plus 4 GiB available RAM");
  return { ...memory, checkpointBytes };
}

function abortable(promise, signal) {
  signal?.throwIfAborted();
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("Review startup cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// A literal loopback address, no redirects/proxies, and bounded metadata only.
export function probeModel(model, port = 8000, signal, timeoutMs = defaultTimings.probeMs) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: "/v1/models", agent: false, signal }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (part) => {
        body += part;
        if (Buffer.byteLength(body) > 65536) request.destroy(new Error("Loopback model metadata exceeds the limit"));
      });
      response.on("error", reject);
      response.on("end", () => {
        try {
          if (response.statusCode !== 200 || !JSON.parse(body).data?.some((entry) => entry.id === model)) {
            throw new Error("Port is occupied by an unready or different-model server; leave it untouched");
          }
          resolve(true);
        } catch {
          reject(new Error("Port is occupied by an unready or different-model server; leave it untouched"));
        }
      });
    });
    const deadline = setTimeout(() => request.destroy(Object.assign(new Error("Loopback model probe timed out"), { code: "ETIMEDOUT" })), timeoutMs);
    request.once("close", () => clearTimeout(deadline));
    request.on("error", (error) => error.code === "ECONNREFUSED" ? resolve(false) : reject(error));
  });
}

// Configuration is extension-owned, never tool arguments. Tests substitute OS
// commands and a synthetic child, without a model, downloads, or host settings.
export function createReviewServer(options) {
  const config = { home: homedir(), port: 8000, ...options, timings: { ...defaultTimings, ...options.timings } };
  const { model, port } = config;
  let owned;
  let pending;
  let epoch = 0;
  let queue = Promise.resolve();
  let failure;

  function fail(reason) {
    failure = reason;
    try { options.onFailure?.(reason); } catch { /* Notification cannot prevent worker cleanup. */ }
  }
  async function stop() {
    epoch++;
    pending?.abort();
    const child = owned;
    if (!child) return { mode: "unchanged", model };
    child.intentional = true;
    if (!child.stopping) {
      child.stopping = (async () => {
        if (child.process.connected) child.process.send({ type: "stop" }, () => {});
        let timer;
        try {
          await Promise.race([child.closed, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Owned shutdown unconfirmed; inspect manually before retrying")), config.timings.stopGraceMs + 7500);
          })]);
        } finally { clearTimeout(timer); }
      })();
    }
    await child.stopping;
    if (owned === child) owned = undefined;
    return { mode: "stopped", model };
  }

  async function ensure({ confirm, signal } = {}, requestedEpoch) {
    if (requestedEpoch !== epoch) throw new Error("Review startup cancelled");
    const operation = new AbortController();
    pending = operation;
    const combined = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
    try {
      combined.throwIfAborted();
      if (failure) throw new Error(failure);
      if (await probeModel(model, port, combined)) return { mode: owned ? "owned" : "reused", model };
      if (owned) throw new Error("Owned server is no longer ready");
      const memory = await preflight(config);
      combined.throwIfAborted();
      if (!confirm || !(await abortable(Promise.resolve().then(() => confirm(memory, combined)), combined))) throw new Error("Server start not approved");
      combined.throwIfAborted();
      // A user may have started a server while the confirmation was open.
      if (await probeModel(model, port, combined)) return { mode: "reused", model };
      combined.throwIfAborted();
      const worker = fork(new URL("./supervisor.mjs", import.meta.url), [], {
        cwd: "/", env: serverEnvironment(config.home), execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const child = { process: worker, intentional: false };
      owned = child;
      let readyResolve;
      let readyReject;
      const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
      child.closed = new Promise((resolve) => {
        const closed = () => {
          if (!child.intentional && !failure) fail("Owned local supervisor exited; dispatch is blocked");
          readyReject(new Error(failure ?? "Owned server stopped before readiness"));
          resolve();
        };
        worker.once("exit", closed);
        worker.once("error", closed);
      });
      worker.on("message", (message) => {
        if (message?.type === "ready") readyResolve();
        if (message?.type === "failed") {
          fail(String(message.reason).slice(0, 256));
          readyReject(new Error(failure));
        }
      });
      worker.send({ type: "start", config: {
        model, port, home: config.home, revision: config.revision, startScript: config.startScript, commands: config.commands, timings: config.timings,
      } }, (error) => { if (error) readyReject(new Error("Owned supervisor could not start")); });
      await abortable(ready, AbortSignal.any([combined, AbortSignal.timeout(config.timings.readinessMs + 5000)]));
      combined.throwIfAborted();
      return { mode: "started", model };
    } catch (error) {
      await stop();
      // onFailure revokes the review, which also aborts the pending tool call.
      // Preserve the server failure instead of misreporting that as declined consent.
      if (failure) throw new Error(failure);
      throw error;
    } finally {
      if (pending === operation) pending = undefined;
    }
  }
  return {
    ensure(args) {
      const requestedEpoch = epoch;
      const result = queue.then(() => ensure(args, requestedEpoch));
      queue = result.catch(() => {});
      return result;
    },
    stop,
  };
}

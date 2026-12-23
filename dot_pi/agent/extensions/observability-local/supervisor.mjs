// Separate from Pi so IPC disconnect can clean up after the coordinator exits.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { checkMemory, command, preflight, probeModel, readMemory, serverEnvironment } from "./runtime.mjs";

let server;
let stopping = false;
let shutdownPromise;
let lease;
let config;
let started = false;

function send(message) {
  if (process.connected) process.send(message, () => {});
}
function alive() {
  return server?.pid && server.exitCode === null && server.signalCode === null;
}
async function shutdown(reason) {
  if (shutdownPromise) return shutdownPromise;
  stopping = true;
  clearTimeout(lease);
  if (reason) send({ type: "failed", reason });
  shutdownPromise = (async () => {
    if (alive()) {
      const exited = new Promise((resolve) => { server.once("exit", resolve); server.once("error", resolve); });
      // Only this ChildProcess handle is signalled: never a PID found by port.
      server.kill("SIGTERM");
      let timer;
      try {
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, config.timings.stopGraceMs); })]);
      } finally { clearTimeout(timer); }
      if (alive()) {
        server.kill("SIGKILL");
        await exited;
      }
    }
    process.exitCode = reason ? 1 : 0;
    if (process.connected) process.disconnect();
  })();
  return shutdownPromise;
}

async function run() {
  // Recheck after consent, before allocating the model. The relative swap
  // budget belongs to this start, not historical swap retained by macOS.
  const initial = await preflight(config);
  if (stopping) return;
  server = spawn("/bin/sh", ["-c", config.startScript], {
    cwd: "/", env: serverEnvironment(config.home), stdio: "ignore",
  });
  server.once("error", () => { void shutdown("Owned server failed to start"); });
  server.once("exit", () => { if (!stopping) void shutdown("Owned server exited; dispatch is blocked"); });
  const deadline = Date.now() + config.timings.readinessMs;
  while (!stopping) {
    checkMemory(await readMemory(config), initial.swap);
    if (stopping) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Owned server readiness timed out");
    let ready = false;
    try {
      ready = await probeModel(config.model, config.port, undefined, Math.min(config.timings.probeMs, remaining));
    } catch (error) {
      // Only a probe timeout during this approved owned start is transient.
      // Existing listeners and wrong-model/invalid responses still fail closed.
      if (error.code !== "ETIMEDOUT") throw error;
    }
    if (stopping) return;
    if (ready) {
      const owners = await command(config, "lsof", ["-nP", `-iTCP:${config.port}`, "-sTCP:LISTEN", "-F", "p"]);
      const listeners = new Set([...owners.matchAll(/^p(\d+)$/gm)].map((match) => Number(match[1])));
      if (!alive() || listeners.size !== 1 || !listeners.has(server.pid)) {
        throw new Error("Loopback listener is not the owned child; leave that listener untouched");
      }
      if (stopping) return;
      send({ type: "ready" });
      break;
    }
    await sleep(config.timings.pollMs);
  }
  while (!stopping) {
    await sleep(config.timings.pollMs);
    if (!stopping) checkMemory(await readMemory(config), initial.swap);
  }
}

process.on("message", (message) => {
  if (message?.type === "stop") { void shutdown(); return; }
  if (message?.type !== "start" || started || stopping) return;
  started = true;
  config = message.config;
  lease = setTimeout(() => { void shutdown("Owned server reached its 30-minute maximum lifetime"); }, config.timings.lifetimeMs);
  void run().catch((error) => shutdown(error.message));
});
process.on("disconnect", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
process.on("uncaughtException", () => { void shutdown("Owned supervisor failed; dispatch is blocked"); });
process.on("unhandledRejection", () => { void shutdown("Owned supervisor failed; dispatch is blocked"); });

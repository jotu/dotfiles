// POSIX test-process supervisor, not an OS/network sandbox.
// Usage: node run-with-deadline.mjs <milliseconds> <command> [args...]
import { spawn } from "node:child_process";

const [duration, command, ...args] = process.argv.slice(2);
const milliseconds = Number(duration);
if (process.platform === "win32" || !command || !Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
  console.error("Usage (POSIX only): run-with-deadline.mjs <positive milliseconds> <command> [args...]");
  process.exit(2);
}

// The new process group contains the runner and its ordinary fixture children.
const child = spawn(command, args, { detached: true, stdio: "inherit" });
let stopping = false;
function signalGroup(signal) {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}
function stop(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadline);
  signalGroup("SIGTERM");
  // Bound cleanup even when fixtures ignore SIGTERM or an adapter ignores abort.
  setTimeout(() => {
    signalGroup("SIGKILL");
    process.exitCode = code;
  }, 250);
}
const deadline = setTimeout(() => {
  console.error(`Test deadline exceeded (${milliseconds}ms); stopping the isolated process group`);
  stop(124);
}, milliseconds);
child.once("error", (error) => { console.error(error.message); stop(1); });
// 'exit', not 'close': descendants may keep inherited descriptors open.
child.once("exit", (code, signal) => stop(code ?? (signal === "SIGINT" ? 130 : 1)));
process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

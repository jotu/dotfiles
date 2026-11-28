import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const supervisor = fileURLToPath(new URL("./run-with-deadline.mjs", import.meta.url));
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}
async function run(milliseconds, code) {
  const child = spawn(process.execPath, [supervisor, String(milliseconds), process.execPath, "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  // Independent emergency cleanup if the supervisor under test regresses.
  const emergency = setTimeout(() => {
    const leader = stdout.match(/LEADER (\d+)/)?.[1];
    if (leader) { try { process.kill(-Number(leader), "SIGKILL"); } catch {} }
    child.kill("SIGKILL");
  }, 5000);
  try {
    const status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    return { ...status, stdout, stderr };
  } finally { clearTimeout(emergency); }
}

test("supervisor preserves successful output and exit status", async () => {
  const result = await run(1000, "console.log('fixture success')");
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), "fixture success");
  assert.equal(result.stderr, "");
});

test("supervisor preserves a failed test's exit status", async () => {
  const result = await run(1000, "console.error('fixture failure'); process.exit(7)");
  assert.equal(result.code, 7);
  assert.equal(result.stderr.trim(), "fixture failure");
});

test("successful completion still cleans up a leftover fixture child", async () => {
  const result = await run(1000, `
    const { spawn } = require('node:child_process');
    console.log('LEADER', process.pid);
    const fixture = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('DESCENDANT', process.pid); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'inherit'] });
    fixture.stdout.once('data', (data) => { process.stdout.write(data); process.exit(0); });
  `);
  assert.equal(result.code, 0);
  await assertStopped(result);
});

async function assertStopped(result) {
  const pids = [...result.stdout.matchAll(/(?:LEADER|DESCENDANT) (\d+)/g)].map((match) => Number(match[1]));
  assert.equal(pids.length, 2, "both owned processes started");
  const end = Date.now() + 1500;
  while (pids.some(alive) && Date.now() < end) await delay(20);
  assert.deepEqual(pids.filter(alive), [], "no test or fixture process remains");
}

test("deadline kills a hanging test and its termination-resistant fixture child", async () => {
  const result = await run(700, `
    const { spawn } = require('node:child_process');
    process.on('SIGTERM', () => {});
    console.log('LEADER', process.pid);
    spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('DESCENDANT', process.pid); setInterval(() => {}, 1000)"], { stdio: 'inherit' });
    setInterval(() => {}, 1000);
  `);
  assert.equal(result.code, 124);
  assert.match(result.stderr, /deadline exceeded/);
  await assertStopped(result);
});

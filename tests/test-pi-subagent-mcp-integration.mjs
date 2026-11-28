// Opt-in: use the isolated run-pi-mcp-integration.sh runner and reviewed packages.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const packages = process.env.MCP_TEST_PACKAGE_DIR;
const runDir = process.env.MCP_TEST_RUN_DIR;
assert.ok(packages && runDir, "run through the isolated shell runner");
const repo = fileURLToPath(new URL("..", import.meta.url));
const pi = await realpath(join(packages, "node_modules/@earendil-works/pi-coding-agent"));
const adapter = await realpath(join(packages, "node_modules/pi-mcp-adapter"));
const mise = await readFile(join(repo, "dot_config/mise/conf.d/00-base.toml.tmpl"), "utf8");
const settings = await readFile(join(repo, ".chezmoitemplates/pi-settings.json.tmpl"), "utf8");
const pins = [mise.match(/\[tools\."npm:@earendil-works\/pi-coding-agent"\]\s+version = "([^"]+)"/)?.[1], settings.match(/npm:pi-mcp-adapter@(\d+\.\d+\.\d+)/)?.[1]];
for (const [path, pin] of [[pi, pins[0]], [adapter, pins[1]]]) {
  assert.ok(pin, "managed package pin required");
  assert.equal(JSON.parse(await readFile(join(path, "package.json"), "utf8")).version, pin);
}
const exec = promisify(execFile);
const parseLines = (text) => text.trim().split("\n").filter(Boolean).map(JSON.parse);
async function resolvePiAi(piPath) {
  const manifestPath = findPackageJSON("@earendil-works/pi-ai", pathToFileURL(join(piPath, "dist/cli.js")));
  assert.ok(manifestPath, "Pi's AI dependency must be installed");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const entry = manifest.exports?.["."]?.import ?? manifest.main;
  assert.equal(typeof entry, "string", "Pi's AI dependency must expose an import entry");
  return join(dirname(manifestPath), entry);
}

test("resolve the AI dependency from Pi, including nested npm installations", async () => {
  const dir = await mkdtemp(join(runDir, "pi-layout-"));
  const piPath = join(dir, "node_modules/@earendil-works/pi-coding-agent");
  const nested = join(piPath, "node_modules/@earendil-works/pi-ai");
  const sibling = join(dirname(piPath), "pi-ai");
  for (const packageDir of [nested, sibling]) {
    await mkdir(join(packageDir, "dist"), { recursive: true });
    await writeFile(join(packageDir, "package.json"), JSON.stringify({ exports: { ".": { import: "./dist/index.js" } } }));
    await writeFile(join(packageDir, "dist/index.js"), "");
  }
  assert.equal(await resolvePiAi(piPath), join(nested, "dist/index.js"));
});

async function runChild(mode) {
  const dir = await mkdtemp(join(runDir, "subagent-"));
  for (const name of ["agent/agents", "home", "tmp", "config", "workspace"]) await mkdir(join(dir, name), { recursive: true });
  const scout = await readFile(join(repo, "dot_pi/agent/agents/scout.md"), "utf8");
  assert.match(scout, /^tools: read, grep, find, ls, bash$/m, "review this test if scout's tools change");
  await writeFile(join(dir, "agent/agents/scout.md"), scout);
  await writeFile(join(dir, "agent/agents/scout-codemode.md"), scout.replace("name: scout\n", "name: scout-codemode\n").replace("tools: read, grep, find, ls, bash\n", "tools: read, grep, find, ls, bash, codemode\n"));
  await writeFile(join(dir, "agent/settings.json"), JSON.stringify({
    packages: [],
    extensions: ["-builtin:mcp", join(repo, "tests/fixtures/pi-subagent-faux.mjs"), join(adapter, "index.ts"), join(pi, "examples/extensions/subagent/index.ts")],
    compaction: { enabled: false }, retry: { enabled: false },
  }));
  await writeFile(join(dir, "agent/mcp-adapter.json"), JSON.stringify({
    settings: { semanticSearch: false, hostConfigDiscovery: "off", autoAuth: false },
    mcpServers: { fixture: { command: process.execPath, args: [join(repo, "tests/fixtures/mcp-server.cjs"), join(dir, "server.jsonl")] } },
  }));
  const log = join(dir, "events.jsonl");
  const env = {
    HOME: join(dir, "home"), TMPDIR: join(dir, "tmp"), XDG_CONFIG_HOME: join(dir, "config"),
    PI_CODING_AGENT_DIR: join(dir, "agent"), PATH: process.env.PATH,
    FIXTURE_AI: await resolvePiAi(pi), FIXTURE_LOG: log, FIXTURE_MODE: mode,
    NODE_OPTIONS: `--require=${JSON.stringify(join(repo, "tests/fixtures/pi-subagent-fetch-tripwire.cjs"))}`,
  };
  const pending = exec(process.execPath, [join(pi, "dist/cli.js"), "--mode", "json", "-p", "--no-session", "--no-context-files", "--model", "fixture-faux/faux-1", "--tools", "read,subagent", "--exclude-tools", "mcp__*", "synthetic task"], { cwd: join(dir, "workspace"), env, maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  pending.child.stdin.end();
  const { stdout } = await pending;
  const events = parseLines(await readFile(log, "utf8"));
  const calls = parseLines(stdout).filter((event) => event.type === "tool_execution_end" && event.toolName === "subagent");
  assert.equal(calls.length, 1);
  const child = calls[0].result.details.results[0];
  assert.equal(child.status, "completed", child.stderr);
  const server = parseLines(await readFile(join(dir, "server.jsonl"), "utf8"));
  return { events, child, server };
}

for (const mode of ["scout", "codemode"]) {
  test(`child ${mode}: parent exclusion does not carry into the subprocess`, async () => {
    const { events, child, server } = await runChild(mode);
    assert.ok(!events.some((event) => event.event === "fetch-attempt"));
    const parentTools = events.find((event) => event.event === "tools" && !event.child);
    const childTools = events.find((event) => event.event === "tools" && event.child);
    const childRequest = events.find((event) => event.event === "request" && event.child);
    assert.ok(parentTools && childTools && childRequest);
    assert.ok(!parentTools.all.some((tool) => tool.name === "mcp__fixture__echo"));
    assert.ok(childTools.all.some((tool) => tool.name === "mcp__fixture__echo" && tool.exposure === "deferred"));
    assert.deepEqual(childRequest.tools, mode === "scout" ? ["read", "grep", "find", "ls", "bash"] : ["read", "grep", "find", "ls", "bash", "codemode"]);
    assert.ok(server.some((event) => event.event === "started"));
    const result = child.messages.find((message) => message.role === "toolResult");
    assert.ok(result);
    if (mode === "scout") {
      assert.equal(result.toolName, "mcp__fixture__echo");
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /not found/);
      assert.ok(!server.some((event) => event.event === "called"));
    } else {
      assert.ok(childRequest.tools.includes("codemode"));
      assert.equal(result.toolName, "codemode");
      assert.equal(result.isError, false);
      assert.match(JSON.stringify(result.content), /fixture:child-test/);
      assert.equal(server.filter((event) => event.event === "called").length, 1);
    }
  });
}

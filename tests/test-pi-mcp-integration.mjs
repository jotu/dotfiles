// Opt-in integration test. Use run-pi-mcp-integration.sh with reviewed packages.
// A process-group deadline owns cancellation. Individual Node test timeouts
// would let an unfinished async body overlap later tests before finally runs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const packages = process.env.MCP_TEST_PACKAGE_DIR;
const runDir = process.env.MCP_TEST_RUN_DIR;
assert.ok(packages && runDir, "run through the isolated shell runner");
const require = createRequire(join(packages, "fixture.cjs"));
const fixture = fileURLToPath(new URL("./fixtures/mcp-server.cjs", import.meta.url));
const mise = await readFile(new URL("../dot_config/mise/conf.d/00-base.toml.tmpl", import.meta.url), "utf8");
const settings = await readFile(new URL("../.chezmoitemplates/pi-settings.json.tmpl", import.meta.url), "utf8");
const piPin = mise.match(/\[tools\."npm:@earendil-works\/pi-coding-agent"\]\s+version = "([^"]+)"/)?.[1];
const adapterPin = settings.match(/npm:pi-mcp-adapter@(\d+\.\d+\.\d+)/)?.[1];
for (const [name, pin] of [["@earendil-works/pi-coding-agent", piPin], ["pi-mcp-adapter", adapterPin]]) {
  assert.ok(pin, `${name} must have a managed pin`);
  const manifest = JSON.parse(await readFile(join(packages, "node_modules", name, "package.json"), "utf8"));
  assert.equal(manifest.version, pin, `install the managed ${name} candidate before testing`);
}
// This guard is not OS/network isolation and cannot cover every network API.
let fetchAttempts = 0;
globalThis.fetch = async () => { fetchAttempts++; throw new Error("network fetch forbidden in MCP fixture tests"); };
test.after(() => assert.equal(fetchAttempts, 0, "no fetch attempts, including caught failures"));
const { createJiti } = await import(pathToFileURL(require.resolve("jiti")).href);
const jiti = createJiti(join(packages, "fixture.cjs"));
const sdk = await jiti.import("@earendil-works/pi-coding-agent");
const ai = await jiti.import("@earendil-works/pi-ai");
const adapter = await jiti.import("pi-mcp-adapter");

async function openSession({ approveTools = false, broker, blockNested = false, roots, project, workspace, defer = false } = {}) {
  const cwd = workspace ?? await mkdtemp(join(runDir, "workspace-"));
  const agentDir = join(cwd, "agent");
  await mkdir(agentDir, { recursive: true });
  const log = join(cwd, "server.jsonl");
  const config = {
    settings: { semanticSearch: false, hostConfigDiscovery: "off", autoAuth: false, deferWithMissingMetadata: defer },
    mcpServers: { fixture: { command: process.execPath, args: [fixture, log], approveTools, ...(roots === undefined ? {} : { roots }) } },
  };
  const previousCwd = process.cwd();
  const previousMode = process.env.PI_MCP_CONFIG_MODE;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const restore = () => {
    process.chdir(previousCwd);
    if (previousMode === undefined) delete process.env.PI_MCP_CONFIG_MODE;
    else process.env.PI_MCP_CONFIG_MODE = previousMode;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  };
  let session;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (session) {
        await session.abort();
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      }
    } finally {
      try { session?.dispose(); } finally { restore(); }
    }
  };
  try {
    process.env.PI_CODING_AGENT_DIR = agentDir;
    if (project) {
      await writeFile(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: config.mcpServers }));
      await writeFile(join(agentDir, "mcp-adapter.json"), JSON.stringify({ settings: { ...config.settings, projectServers: project.policy }, mcpServers: {} }));
      delete process.env.PI_MCP_CONFIG_MODE;
      process.chdir(cwd);
    }
    const hooks = [];
    const observer = (pi) => {
      pi.on("tool_call", (event) => {
        hooks.push(event.toolName);
        if (blockNested && event.toolName === "mcp__fixture__echo") return { block: true, reason: "fixture hard denial" };
      });
      if (broker) pi.events.on(adapter.MCP_TOOL_APPROVAL_REQUEST_EVENT, (request) => request.claim(() => typeof broker === "function" ? broker() : broker));
    };
    const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    if (project) settingsManager.setProjectTrusted(project.trusted);
    const modelRuntime = await sdk.ModelRuntime.create({ credentials: new ai.InMemoryCredentialStore(), modelsPath: null, modelsStore: new ai.InMemoryModelsStore(), allowModelNetwork: false, refreshOnCreate: false });
    const faux = ai.createFauxCore({});
    const loader = new sdk.DefaultResourceLoader({
      cwd, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [project ? adapter.createMcpAdapter() : adapter.createMcpAdapter({ config }), sdk.createCodemodeExtension({ models: false }), observer],
    });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    ({ session } = await sdk.createAgentSession({ cwd, agentDir, modelRuntime, model: faux.getModel(), settingsManager, sessionManager: sdk.SessionManager.inMemory(cwd), resourceLoader: loader, tools: ["mcp", "codemode"] }));
    await session.bindExtensions({ mode: "print" });
    session.agent.streamFunction = faux.streamSimple;
    return {
      session, cwd, hooks,
      async execute(name, args) {
        faux.setResponses([ai.fauxAssistantMessage(ai.fauxToolCall(name, args), { stopReason: "toolUse" }), ai.fauxAssistantMessage("done")]);
        await session.agent.prompt("synthetic tool call");
        await session.waitForIdle();
        const result = session.messages.filter((message) => message.role === "toolResult").at(-1);
        assert.ok(result, "real Pi pipeline produces a tool result");
        return result;
      },
      async events() {
        try { return (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse); }
        catch (error) { if (error.code === "ENOENT") return []; throw error; }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function waitFor(check, description) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test("cold lazy discovery starts a server, while the warm cache keeps it callable", async () => {
  const cold = await openSession();
  let cwd;
  try {
    cwd = cold.cwd;
    await waitFor(async () => (await cold.events()).some((event) => event.event === "listed"), "cold discovery");
    await waitFor(() => cold.session.getCallableToolNames().includes("mcp__fixture__echo"), "deferred tool registration");
    assert.ok(!cold.session.getActiveToolNames().includes("mcp__fixture__echo"));
    assert.equal((await cold.events()).filter((event) => event.event === "called").length, 0);
  } finally { await cold.close(); }
  const warm = await openSession({ workspace: cwd });
  try {
    await waitFor(() => warm.session.getCallableToolNames().includes("mcp__fixture__echo"), "cached tool registration");
    // Allow scheduled startup work to run before checking for an absence.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const before = (await warm.events()).filter((event) => event.event === "started").length;
    assert.equal(before, 1, "warm cache must not start another fixture server before a call");
    assert.ok(!warm.session.getActiveToolNames().includes("mcp__fixture__echo"));
    assert.match(JSON.stringify(await warm.execute(...proxy)), /fixture:hello/);
    assert.equal((await warm.events()).filter((event) => event.event === "started").length, before + 1);
  } finally { await warm.close(); }
});

test("cold deferred discovery leaves the server stopped until an MCP call", async () => {
  const harness = await openSession({ defer: true });
  try {
    assert.ok(harness.session.getActiveToolNames().includes("mcp"));
    assert.ok(!harness.session.getCallableToolNames().includes("mcp__fixture__echo"));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.deepEqual(await harness.events(), []);
    assert.match(JSON.stringify(await harness.execute(...proxy)), /fixture:hello/);
    assert.equal((await harness.events()).filter((event) => event.event === "called").length, 1);
  } finally { await harness.close(); }
});

const proxy = ["mcp", { server: "fixture", tool: "echo", args: { text: "hello" } }];
const code = ["codemode", { code: 'return await tools.mcp__fixture__echo({ text: "hello" });' }];

test("MCP proxy runs through Pi and returns the fixture response", async () => {
  const harness = await openSession();
  try {
    const result = await harness.execute(...proxy);
    assert.equal(result.isError, false);
    assert.match(JSON.stringify(result.content), /fixture:hello/);
    assert.ok(harness.hooks.includes("mcp__fixture__echo"), "nested MCP call reaches Pi hooks");
    assert.deepEqual((await harness.events()).filter((event) => event.event === "called"), [{ event: "called", name: "echo", args: { text: "hello" } }]);
  } finally { await harness.close(); }
});

for (const [name, call] of [["proxy", proxy], ["codemode", code]]) {
  for (const [policy, options, expected] of [
    ["allows ungated calls", {}, "fixture:hello"],
    ["requires approval in headless sessions", { approveTools: true }, "approval_required"],
    ["honors broker denial even when ungated", { broker: { decision: "deny", reason: "fixture denial" } }, "approval_denied"],
    ["honors an explicit broker grant", { approveTools: true, broker: "allow_once" }, "fixture:hello"],
    ["honors Pi's nested tool denial", { blockNested: true }, "fixture hard denial"],
    ["never lets broker approval override Pi denial", { approveTools: true, broker: "allow_once", blockNested: true }, "fixture hard denial"],
  ]) {
    test(`${name} ${policy}`, async () => {
      const harness = await openSession(options);
      try {
        const result = await harness.execute(...call);
        if (name === "proxy" && ["approval_required", "approval_denied"].includes(expected)) {
          // Adapter reports these in details, not the outer isError flag.
          assert.equal(result.details?.error, expected);
          assert.equal(result.details?.server, "fixture");
          assert.equal(result.details?.tool, "echo");
        }
        if (expected === "fixture hard denial") {
          assert.equal(result.isError, true);
          assert.ok(result.nestedCalls?.calls.some((call) => call.name === "mcp__fixture__echo" && call.status === "error"));
        }
        const expectedText = { approval_required: "requires an interactive session", approval_denied: "fixture denial" }[expected] ?? expected;
        assert.match(JSON.stringify(result), new RegExp(expectedText));
        if (name === "codemode" && ["approval_required", "approval_denied"].includes(expected)) {
          const nested = result.content.filter((block) => block.type === "text").map((block) => {
            try { return JSON.parse(block.text); } catch { return undefined; }
          }).find((value) => value?.isError !== undefined);
          assert.equal(nested?.isError, true, "script receives an error result even if the outer script completes");
        }
        const calls = (await harness.events()).filter((event) => event.event === "called");
        assert.deepEqual(calls, expected === "fixture:hello" ? [{ event: "called", name: "echo", args: { text: "hello" } }] : [], "denied calls never reach the server's tools/call boundary");
        assert.ok(harness.hooks.includes("mcp__fixture__echo"), "nested calls reach Pi hooks");
      } finally { await harness.close(); }
    });
  }
}

test("one-call approval cannot become a grant across proxy and codemode", async () => {
  let requests = 0;
  const harness = await openSession({ approveTools: true, broker: () => ++requests === 1 ? "allow_once" : "abstain" });
  try {
    assert.match(JSON.stringify(await harness.execute(...proxy)), /fixture:hello/);
    const second = await harness.execute(...code);
    assert.match(JSON.stringify(second), /requires an interactive session/);
    assert.doesNotMatch(JSON.stringify(second), /fixture:hello/);
    assert.equal(requests, 2);
    await harness.close();
    assert.deepEqual((await harness.events()).filter((event) => event.event === "called"), [{ event: "called", name: "echo", args: { text: "hello" } }]);
  } finally { await harness.close(); }
});

test("trusted headless project can run only with an explicit global allow policy", async () => {
  const harness = await openSession({ project: { trusted: true, policy: "allow" } });
  try {
    const result = await harness.execute(...proxy);
    assert.match(JSON.stringify(result), /fixture:hello/);
    assert.equal((await harness.events()).filter((event) => event.event === "called").length, 1);
  } finally { await harness.close(); }
});

for (const project of [{ trusted: true }, { trusted: true, policy: "ask" }, { trusted: false, policy: "allow" }]) {
  test(`headless project admission blocks trusted=${project.trusted}, policy=${project.policy}`, async () => {
    const harness = await openSession({ project });
    try {
      const result = await harness.execute(...proxy);
      assert.equal(result.details?.error, "server_disabled");
      assert.equal(result.details?.server, "fixture");
      assert.match(JSON.stringify(result), project.trusted ? /project server approval required/ : /blocked by project trust/);
      assert.doesNotMatch(JSON.stringify(result), /fixture:hello/, "blocked project server cannot return the tool response");
      await harness.close();
      assert.deepEqual(await harness.events(), [], "project denial prevents even server startup");
    } finally { await harness.close(); }
  });
}

for (const roots of [undefined, false]) {
  test(`roots ${roots === false ? "opt-out disables advertisement" : "default reports the session directory"}`, async () => {
    const harness = await openSession({ roots });
    try {
      await harness.execute(...proxy);
      const events = await harness.events();
      assert.equal(events.find((event) => event.event === "initialize")?.rootsEnabled, roots !== false);
      if (roots === false) assert.equal(events.some((event) => event.event === "roots"), false);
      else assert.deepEqual(events.find((event) => event.event === "roots")?.result?.roots, [{ uri: pathToFileURL(harness.cwd).href, name: harness.cwd.split("/").at(-1) }]);
    } finally { await harness.close(); }
  });
}

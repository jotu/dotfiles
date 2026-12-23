import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import * as fs from "node:fs";
import { EventEmitter } from "node:events";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";

const { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = fs;
const repo = path.resolve(import.meta.dirname, "..");
const root = mkdtempSync(path.join(tmpdir(), "pi-observability-test-"));
after(() => rmSync(root, { recursive: true }));
const fixture = JSON.parse(readFileSync(path.join(repo, "tests/fixtures/chezmoi-data.json"), "utf8"));
function chezmoi(work, ...args) { return platformChezmoi(work, { os: "darwin", arch: "arm64" }, ...args); }
function platformChezmoi(work, platform, ...args) {
  const data = { ...fixture, work: { ...fixture.work, enable: work }, chezmoi: { ...platform, homeDir: root, sourceDir: repo } };
  return execFileSync("chezmoi", ["--config", "/dev/null", "--config-format", "toml", "--source", repo,
    "--destination", root, "--persistent-state", path.join(root, "state"), "--cache", path.join(root, "cache"),
    "--override-data", JSON.stringify(data), ...args], { encoding: "utf8" });
}
function render(work, file) {
  return chezmoi(work, "execute-template", "--file", path.join(repo, file));
}
const helperTemplate = "dot_config/mise/scripts/pi-subagent-local-only.ts.tmpl";
const catalog = () => JSON.parse(render(true, ".chezmoitemplates/pi-models.json.tmpl")).providers.omlx;
async function helper() {
  const file = path.join(root, "local-only.ts");
  writeFileSync(file, render(true, helperTemplate));
  return import(pathToFileURL(file).href);
}
function workspace(name) {
  const directory = path.join(root, name);
  mkdirSync(directory);
  return directory;
}

test("the manual skill and specialist are managed only in the work profile", () => {
  const targets = [".pi/agent/agents/observability-specialist.md", ".pi/agent/skills/observability-review/SKILL.md",
    ".pi/agent/skills/observability-review/references/model-diagnosis.md",
    ...["index.ts", "runtime.mjs", "supervisor.mjs"].map((file) => `.pi/agent/extensions/observability-local/${file}`)];
  for (const work of [false, true]) {
    const managed = new Set(chezmoi(work, "managed", "--include", "files").trim().split("\n"));
    assert.ok(!managed.has(".gitattributes"), "repository whitespace rules must not become a home-directory target");
    for (const target of targets) assert.equal(managed.has(target), work, `${target}: work=${work}`);
  }
  const skill = readFileSync(path.join(repo, "dot_pi/agent/skills/observability-review/SKILL.md"), "utf8");
  assert.match(skill, /^disable-model-invocation: true$/m);
  const agent = readFileSync(path.join(repo, "dot_pi/agent/agents/observability-specialist.md"), "utf8");
  assert.match(agent, /^localOnly: true$/m);
  assert.match(agent, /^tools: \[\]$/m);
  assert.match(agent, new RegExp(`^model: omlx/${catalog().models[0].id}$`, "m"));
});

test("the native server lifecycle is excluded outside Apple Silicon macOS", () => {
  for (const platform of [{ os: "linux", arch: "arm64" }, { os: "darwin", arch: "amd64" }]) {
    const managed = platformChezmoi(true, platform, "managed", "--include", "files").trim().split("\n");
    assert.equal(managed.some((file) => file.startsWith(".pi/agent/extensions/observability-local/")), false);
  }
});

test("local dispatch uses a private, loopback-only configuration and no inherited credentials or resources", async () => {
  const { prepareLocalAgent } = await helper();
  const directory = workspace("isolated");
  const model = `omlx/${catalog().models[0].id}`;
  const result = prepareLocalAgent(directory, model, "Review supplied evidence.", "A synthetic question.");
  assert.equal(result.cwd, directory);
  const agentDir = path.join(directory, "agent");
  for (const flag of ["--no-tools", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes", "--offline"]) {
    assert.ok(result.args.includes(flag), flag);
  }
  assert.deepEqual(result.args.slice(0, 2), ["--agent-dir", agentDir]);
  assert.equal(result.env.HOME, directory);
  assert.equal(result.env.PI_CODING_AGENT_DIR, agentDir);
  assert.equal(result.env.PI_OFFLINE, "1");
  assert.deepEqual(Object.keys(result.env).sort(), ["HOME", "NO_PROXY", "PATH", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "TMPDIR", "no_proxy"].sort());
  assert.equal(result.env.NO_PROXY, "127.0.0.1,localhost");
  const models = JSON.parse(readFileSync(path.join(agentDir, "models.json"), "utf8"));
  assert.deepEqual(models, { providers: { omlx: catalog() } });
  assert.equal(new URL(models.providers.omlx.baseUrl).hostname, "127.0.0.1");
  assert.equal(models.providers.omlx.apiKey, "local"); // Public placeholder, never a credential lookup.
  const settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert.deepEqual(settings.packages, []);
  assert.equal(settings.compaction.enabled, false);
  assert.equal(settings.retry.enabled, false);
  assert.equal(settings.cacheWarming, "off");
  assert.equal(settings.defaultProvider, "omlx");
  assert.equal(settings.defaultModel, catalog().models[0].id);
  assert.deepEqual(settings.enabledModels, [model]);
  assert.deepEqual(readdirSync(agentDir).sort(), ["models.json", "settings.json"]);
  for (const file of [agentDir, path.join(agentDir, "models.json"), path.join(agentDir, "settings.json")]) {
    assert.equal(statSync(file).mode & 0o077, 0, file);
  }
});

test("unsupported models and oversized packets fail before writing configuration", async () => {
  const { prepareLocalAgent } = await helper();
  const directory = workspace("rejected");
  for (const model of [undefined, "openai-codex/example", "omlx/missing", "omlx/o11y-1-flash-4bit-mlx:high"]) {
    assert.throws(() => prepareLocalAgent(directory, model, "Review.", "Question."), /local|model/i);
  }
  const model = `omlx/${catalog().models[0].id}`;
  assert.throws(() => prepareLocalAgent(directory, model, "Review.", "x".repeat(4097)), /budget|bytes|slice/i);
  assert.throws(() => prepareLocalAgent(directory, model, "Review.", "\u00e5".repeat(2049)), /budget|bytes|slice/i);
  assert.throws(() => prepareLocalAgent(directory, model, "x".repeat(8192), "Question."), /budget|bytes|slice/i);
  assert.deepEqual(readdirSync(directory), []);
});

test("the specialist prompt and evaluation packet fit the conservative byte budget", async () => {
  const { prepareLocalAgent } = await helper();
  const agent = readFileSync(path.join(repo, "dot_pi/agent/agents/observability-specialist.md"), "utf8");
  const prompt = agent.replace(/^---\n[\s\S]*?\n---\n/, "");
  const evaluation = readFileSync(path.join(repo, "dot_pi/agent/skills/observability-review/references/audit-routing-evaluation.md"), "utf8");
  const packet = evaluation.match(/<!-- packet:start -->\n([\s\S]*?)\n<!-- packet:end -->/)?.[1];
  assert.ok(packet, "evaluation must separate its packet from the expected answers");
  prepareLocalAgent(workspace("evaluation"), `omlx/${catalog().models[0].id}`, prompt, packet);
  assert.match(evaluation, /\| A \| audit \|/);
  assert.match(evaluation, /\| B \| management \|/);
  assert.match(evaluation, /\| C \| management, Cloud \|/);
  assert.match(evaluation, /\| D \| management \|/);
  assert.match(evaluation, /\| E \| audit \|/);
  assert.match(evaluation, /\| F \| management, Cloud \|/);
});

// Opt in with an explicitly reviewed installed package. No SDK code is imported,
// no Pi child is executed, and the synthetic spawn never makes an HTTP request.
test("reviewed upstream patch, tool parsing, and dispatch wiring work without live inference", {
  skip: !process.env.PI_SUBAGENT_TEST_SDK && "Set PI_SUBAGENT_TEST_SDK to a reviewed installed Pi package",
}, async () => {
  const source = path.join(process.env.PI_SUBAGENT_TEST_SDK, "examples/extensions/subagent");
  const staged = workspace("patched-upstream");
  for (const name of ["index.ts", "agents.ts"]) fs.copyFileSync(path.join(source, name), path.join(staged, name));
  execFileSync("patch", ["-s", "-f", "-F", "0", "-p", "1", "-d", staged], {
    input: readFileSync(path.join(repo, "dot_config/mise/scripts/pi-subagent-local-only.patch")),
  });
  for (const name of ["index.ts", "agents.ts"]) {
    execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", "--check", path.join(staged, name)]);
  }
  const agents = readFileSync(path.join(staged, "agents.ts"), "utf8");
  const parse = agents.slice(agents.indexOf("function parseToolList("), agents.indexOf("\nfunction loadAgentsFromDir("));
  const parseTools = vm.runInNewContext(stripTypeScriptTypes(parse) + "\nparseToolList");
  assert.deepEqual(Array.from(parseTools([])), []);
  assert.deepEqual(Array.from(parseTools("read, bash")), ["read", "bash"]);
  assert.equal(parseTools(undefined), undefined);
  assert.match(agents, /localOnly: frontmatter\.localOnly === true/);

  const index = readFileSync(path.join(staged, "index.ts"), "utf8");
  assert.match(index, /import \{ prepareLocalAgent \} from "\.\/local-only\.ts"/);
  const fn = index.slice(index.indexOf("async function runSingleAgent("), index.indexOf("\nconst TaskItem ="));
  const { prepareLocalAgent } = await helper();
  const calls = [];
  const promptDirs = [];
  let stopReason = "stop";
  const dispatch = vm.runInNewContext(stripTypeScriptTypes(fn) + "\nrunSingleAgent", {
    fs, path, os: { tmpdir }, prepareLocalAgent,
    getPiInvocation: (args) => ({ command: "synthetic-pi", args }),
    getFinalOutput: () => "synthetic answer",
    writePromptToTempFile: async (_name, prompt) => {
      const dir = mkdtempSync(path.join(root, "dispatch-"));
      const filePath = path.join(dir, "prompt.md");
      writeFileSync(filePath, prompt, { mode: 0o600 });
      promptDirs.push(dir);
      return { dir, filePath };
    },
    spawn: (command, args, options) => {
      calls.push({ command, args: Array.from(args), options });
      if (options.env) {
        assert.equal(options.cwd, options.env.HOME);
        assert.equal(options.env.PI_OFFLINE, "1");
        assert.deepEqual(JSON.parse(readFileSync(path.join(options.env.PI_CODING_AGENT_DIR, "models.json"))), { providers: { omlx: catalog() } });
      }
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      process.nextTick(() => {
        child.stdout.emit("data", JSON.stringify({ type: "message_end", message: {
          role: "assistant", content: [{ type: "text", text: "synthetic answer" }], stopReason,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } },
        } }) + "\n");
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  const model = `omlx/${catalog().models[0].id}`;
  const run = (agent) => dispatch({ model: "hosted/test", thinkingLevel: "medium" },
    { cwd: repo, agent: { name: "test", source: "user", systemPrompt: "Review supplied evidence.", ...agent } },
    "test", "Synthetic question.", undefined, undefined, undefined, () => ({}));

  assert.equal((await run({ localOnly: true, model, tools: ["read"] })).status, "completed");
  const local = calls.at(-1);
  assert.ok(!local.args.includes("--tools"), "local-only dispatch overrides any agent tool list");
  assert.ok(local.args.includes("--system-prompt"));
  assert.ok(!local.args.includes("--append-system-prompt"));
  assert.ok(local.args.includes("--no-tools"));
  assert.ok(local.args.includes("--no-context-files"));
  assert.ok(local.args.includes("--no-extensions"));
  assert.equal(local.args[local.args.indexOf("--model") + 1], model);
  assert.equal(local.args[local.args.indexOf("--thinking") + 1], "off");
  assert.notEqual(local.options.cwd, repo);
  assert.ok(!Object.hasOwn(local.options.env, "OPENAI_API_KEY"));
  assert.ok(!Object.hasOwn(local.options.env, "NODE_OPTIONS"));

  stopReason = "length";
  const truncated = await run({ localOnly: true, model, tools: [] });
  assert.equal(truncated.status, "failed");
  assert.match(truncated.errorMessage, /truncated/);
  stopReason = "error";
  assert.equal((await run({ localOnly: true, model, tools: [] })).status, "failed");
  const count = calls.length;
  await assert.rejects(run({ localOnly: true, model: "hosted/test", tools: [] }), /managed oMLX model/);
  await assert.rejects(run({ localOnly: true, tools: [] }), /managed oMLX model/);
  assert.equal(calls.length, count, "invalid local models must not spawn or fall back");

  stopReason = "stop";
  assert.equal((await run({ tools: ["read"] })).status, "completed");
  const normal = calls.at(-1);
  assert.equal(normal.options.cwd, repo);
  assert.ok(!Object.hasOwn(normal.options, "env"));
  assert.ok(normal.args.includes("--append-system-prompt"));
  assert.ok(!normal.args.includes("--no-extensions"));
  assert.equal(normal.args[normal.args.indexOf("--model") + 1], "hosted/test");
  assert.equal(normal.args[normal.args.indexOf("--thinking") + 1], "medium");
  assert.equal(normal.args[normal.args.indexOf("--tools") + 1], "read");
  for (const dir of promptDirs) assert.ok(!fs.existsSync(dir), "dispatch must remove its temporary prompt and configuration");
});

test("isolated Pi sends only the supplied context and no tools to a synthetic loopback endpoint", {
  skip: !process.env.PI_SUBAGENT_TEST_SDK && "Set PI_SUBAGENT_TEST_SDK to a reviewed installed Pi package",
}, async () => {
  const { prepareLocalAgent } = await helper();
  const directory = workspace("synthetic-pi");
  const model = `omlx/${catalog().models[0].id}`;
  const prompt = "Analyze supplied evidence. Return one finding.";
  const prepared = prepareLocalAgent(directory, model, prompt, "Synthetic question.");
  writeFileSync(path.join(directory, "AGENTS.md"), "CONTEXT_MUST_NOT_LOAD");
  const promptFile = path.join(directory, "system.md");
  writeFileSync(promptFile, prompt);
  const requests = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => { body += part; });
    request.on("end", () => {
      requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const choice of [
        { index: 0, delta: { role: "assistant", content: "Synthetic answer." }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: "stop" },
      ]) response.write(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", model: catalog().models[0].id, choices: [choice] })}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    // Change only this fixture's endpoint to the ephemeral mock, never port 8000.
    const modelsFile = path.join(prepared.env.PI_CODING_AGENT_DIR, "models.json");
    const models = JSON.parse(readFileSync(modelsFile, "utf8"));
    models.providers.omlx.baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    writeFileSync(modelsFile, JSON.stringify(models));
    const running = promisify(execFile)(process.execPath, [path.join(process.env.PI_SUBAGENT_TEST_SDK, "dist/cli.js"),
      "--mode", "json", "-p", "--no-session", "--model", model,
      ...prepared.args, "--system-prompt", promptFile, "Synthetic question."],
    { cwd: prepared.cwd, env: prepared.env, timeout: 20000 });
    running.child.stdin.end(); // Match the dispatcher's stdio: ["ignore", ...].
    const result = await running.catch((error) => {
      throw new Error(`Synthetic Pi failed (${requests.length} requests): ${error.stdout ?? ""}\n${error.stderr ?? ""}`, { cause: error });
    });
    assert.match(result.stdout, /Synthetic answer/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/chat/completions");
    assert.equal(requests[0].authorization, "Bearer local");
    assert.ok(!requests[0].body.tools?.length);
    // oMLX 0.8.9 rejects non-neutral values of these fields for Splash.
    // Keep this specialist's actual Pi request free of unsupported controls.
    for (const field of ["logit_bias", "no_repeat_ngram_size", "repetition_context_size", "xtc_probability"]) {
      assert.equal(requests[0].body[field], undefined, `Specialist must omit ${field}`);
    }
    const messages = JSON.stringify(requests[0].body.messages);
    assert.match(messages, /Analyze supplied evidence/);
    assert.match(messages, /Synthetic question/);
    assert.doesNotMatch(messages, /CONTEXT_MUST_NOT_LOAD|Global Pi operating rules|available_skills/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

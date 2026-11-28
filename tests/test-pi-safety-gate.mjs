import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import safetyGate, { classifyToolCall } from "../dot_pi/agent/extensions/safety-gate.ts";

const cwd = process.cwd();
const tui = { cwd, hasUI: true };
const headless = { cwd, hasUI: false };
const bash = (command, context = tui) => classifyToolCall("bash", { command }, context);

function withWorktree(run) {
	const worktree = mkdtempSync(join(tmpdir(), "pi-safety-gate-"));
	try {
		return run(worktree);
	} finally {
		rmSync(worktree, { recursive: true, force: true });
	}
}

// --- Tier 3: everyday work is allowed ---------------------------------------

// --- Command table: one snapshot of every command's decision -----------------
// Inputs live in tests/fixtures/safety-gate-commands.txt (one command per line,
// "␤" stands for a newline, "# ..." lines are group headings). After an
// intentional policy change, review and refresh the snapshot with:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types --test --test-update-snapshots tests/test-pi-safety-gate.mjs
// The snapshot is tests/fixtures/safety-gate-decisions.txt ("command -> action [category]").

// Groups start only at "# allow: ...", "# confirm: <category>" or "# block: <category>" headings;
// blank lines are ignored and anything else (unknown heading, command before a heading) fails loudly.
const groups = [];
for (const line of readFileSync(new URL("./fixtures/safety-gate-commands.txt", import.meta.url), "utf8").split("\n")) {
	if (!line.trim()) continue;
	if (line.startsWith("#")) {
		const match = /^# (?:(allow): .+|(confirm|block): (\w+))$/.exec(line);
		if (!match) throw new Error(`unknown fixture heading: ${line}`);
		groups.push({ heading: line.slice(2), action: match[1] ?? match[2], category: match[3], lines: [] });
	} else if (groups.length) groups.at(-1).lines.push(line);
	else throw new Error(`fixture command before any heading: ${line}`);
}
const toCommand = (line) => line.replaceAll("␤", "\n");
const commandsIn = (heading) => {
	const group = groups.find((candidate) => candidate.heading === heading);
	if (!group) throw new Error(`missing fixture group: ${heading}`);
	if (!group.lines.length) throw new Error(`empty fixture group: ${heading}`);
	return group.lines.map(toCommand);
};
const snapshotPath = fileURLToPath(new URL("./fixtures/safety-gate-decisions.txt", import.meta.url));
const describeDecision = (decision) => (decision.category ? `${decision.action} ${decision.category}` : decision.action);

test("every fixture command decision matches its group heading; headless never loosens it", (t) => {
	t.assert.ok(groups.some((group) => group.heading === "block: file_scope"), "block: file_scope group is present");
	const table = [];
	for (const group of groups) {
		t.assert.ok(group.lines.length > 0, `empty fixture group: ${group.heading}`);
		for (const line of group.lines) {
			const command = toCommand(line);
			const decision = bash(command);
			// The heading, not the snapshot, is the source of truth for the expected decision.
			t.assert.strictEqual(decision.action, group.action, `${group.heading}: ${command}`);
			t.assert.strictEqual(decision.category, group.category, `${group.heading}: ${command}`);
			// Headless: allow stays exactly allow; confirm and block both become a block with the same category.
			const { action, category, ...rest } = bash(command, headless);
			t.assert.deepStrictEqual(group.action === "allow" ? { action, ...rest } : { action, category }, group.action === "allow" ? { action: "allow" } : { action: "block", category: group.category }, `headless ${command}`);
			table.push(`${line} -> ${describeDecision(decision)}`);
		}
	}
	// Identity serializer: the table is already a string, so record it verbatim.
	t.assert.fileSnapshot(`${table.join("\n")}\n`, snapshotPath, { serializers: [(value) => value] });
});

test("Kubernetes prompts distinguish local Helm inspection and command names from paths", () => {
	for (const command of [
		"helm plugin list",
		"helm unittest charts/app",
		"helm lint charts/app",
		"helm template app charts/app",
		"helm dependency build charts/app",
		"helm dependency update charts/app",
		"tar -xOf /tmp/helm/chart.tgz grafana/templates/_pod.tpl | rg -n -A25 extraVolumes; helm plugin list",
	]) assert.deepEqual(bash(command), { action: "allow" }, command);
	for (const command of ["kubectl get pods", "k get pods", "k9s", "k9", "sofka", "s9", "helm list", "helm install app chart", "helm --kube-context production upgrade app chart", "helm template app chart --validate", "helm template app chart --dry-run=server", "helm dependency build chart --kube-context production", "kubectl --context minikube-production get pods", "env FOO=1 kubectl get pods"]) {
		const result = bash(command);
		assert.equal(result.action, "confirm", command);
		assert.equal(result.reason, "connecting to a Kubernetes control plane", command);
	}
});

test("allowed actions do not emit safety events", async () => {
	const handlers = new Map();
	const emitted = [];
	safetyGate({ on: (event, handler) => handlers.set(event, handler), events: { emit: (name, payload) => emitted.push({ name, payload }) } });
	const result = await handlers.get("tool_call")({ toolName: "bash", input: { command: "npm test && git log | head" } }, tui);
	assert.equal(result, undefined);
	assert.deepEqual(emitted, []);
});

test("headless project-scoped subagents are blocked even when confirmation is disabled", async () => {
	const handlers = new Map();
	safetyGate({ on: (event, handler) => handlers.set(event, handler) });
	const call = handlers.get("tool_call");
	for (const agentScope of ["project", "both"]) {
		for (const request of [
			{ agent: "scout", task: "inspect" },
			{ tasks: [{ agent: "scout", task: "inspect" }] },
			{ chain: [{ agent: "scout", task: "inspect" }] },
		]) {
			for (const confirmProjectAgents of [undefined, true, false]) {
				const event = { toolName: "subagent", input: { ...request, agentScope, confirmProjectAgents } };
				assert.equal((await call(event, headless))?.block, true);
				assert.equal(await call(event, tui), undefined);
			}
		}
	}
	for (const agentScope of [undefined, "user"]) {
		assert.equal(await call({ toolName: "subagent", input: { agent: "scout", task: "inspect", agentScope } }, headless), undefined);
	}
});

// --- Tier 2: externally visible or destructive actions ask ----------------

test("confirmation detail redacts credential material and payloads", () => {
	const plain = bash("git push origin HEAD");
	assert.equal(plain.promptDetail, "git push origin HEAD");
	for (const command of [
		"curl -u me:hunter2 -X POST https://api.example.com/x",
		"curl -H 'Authorization: Bearer abc' -X DELETE https://api.example.com/x",
		"GITHUB_TOKEN=abc gh pr create --fill",
		"curl -X POST https://api.example.com/x -d @payload.json",
	]) {
		const decision = bash(command);
		assert.equal(decision.action, "confirm", command);
		assert.doesNotMatch(decision.promptDetail, /hunter2|abc|payload\.json/, command);
	}
});

test("a block without UI emits only a safety decision", async () => {
	const handlers = new Map();
	const emitted = [];
	safetyGate({ on: (event, handler) => handlers.set(event, handler), events: { emit: (name, payload) => emitted.push({ name, payload }) } });
	const result = await handlers.get("tool_call")({ toolName: "bash", input: { command: "aws sts get-caller-identity" } }, headless);
	assert.equal(result.block, true);
	assert.match(result.reason, /no interactive confirmation/);
	assert.deepEqual(emitted, [
		{ name: "safety-gate:decision", payload: { phase: "blocked", category: "remote_access", reason: "accessing a remote cloud service" } },
	]);
});

test("approval events carry safe categories, never the command", async () => {
	const handlers = new Map();
	const emitted = [];
	safetyGate({ on: (event, handler) => handlers.set(event, handler), events: { emit: (name, payload) => emitted.push({ name, payload }) } });
	const approve = { ...tui, ui: { confirm: async () => true, notify: () => {} } };
	assert.equal(await handlers.get("tool_call")({ toolName: "bash", input: { command: "git push origin HEAD" } }, approve), undefined);
	assert.deepEqual(emitted.map((event) => event.name), ["safety-gate:decision", "safety-gate:decision"]);
	assert.equal(emitted[1].payload.outcome, "approved");
	assert.doesNotMatch(JSON.stringify(emitted), /git push/);

	emitted.length = 0;
	const deny = { ...tui, ui: { confirm: async () => false, notify: () => {} } };
	const denied = await handlers.get("tool_call")({ toolName: "bash", input: { command: "git push origin HEAD" } }, deny);
	assert.equal(denied.block, true);
	assert.equal(emitted[1].payload.outcome, "denied");
});

test("a confirmation UI failure or observer failure cannot allow the action", async () => {
	const handlers = new Map();
	safetyGate({
		on: (event, handler) => handlers.set(event, handler),
		events: { emit: () => { throw new Error("observer failed"); } },
	});
	const broken = { ...tui, ui: { confirm: async () => { throw new Error("ui failed"); }, notify: () => {} } };
	const result = await handlers.get("tool_call")({ toolName: "bash", input: { command: "git push origin HEAD" } }, broken);
	assert.equal(result.block, true);
	assert.match(result.reason, /confirmation failed/);
});

// --- Tier 1: credential and secret access is blocked, UI or not ------------

test("credential and secret access is never allowed, with or without UI, and decisions omit paths", (t) => {
	for (const command of [...commandsIn("block: credential"), `cat ${join(homedir(), ".aws", "credentials")}`]) {
		for (const context of [tui, headless]) {
			const decision = bash(command, context);
			t.assert.strictEqual(decision.action, "block", command);
			t.assert.strictEqual(decision.category, "credential", command);
			t.assert.strictEqual(decision.needsAttention, false, command);
			t.assert.doesNotMatch(decision.reason, /\//, command);
		}
	}
});

test("Pi MCP OAuth credentials receive the same best-effort protection as Pi auth", () => {
	withWorktree((worktree) => {
		const alias = join(worktree, "agent-alias");
		symlinkSync(join(homedir(), ".pi", "agent"), alias);
		for (const hasUI of [true, false]) {
			for (const tool of ["read", "write", "edit", "ls", "grep", "find"]) {
				for (const path of ["~/.pi/agent/mcp-auth.json", join(homedir(), ".pi", "agent", "mcp-auth.json"), join(alias, "mcp-auth.json")]) {
					const decision = classifyToolCall(tool, { path }, { cwd: worktree, hasUI });
					assert.equal(decision.action, "block", `${tool} ${path}`);
					assert.equal(decision.category, "credential");
					assert.doesNotMatch(decision.reason, /mcp-auth/);
				}
			}
			for (const tool of ["bash", "powershell"]) {
				const decision = classifyToolCall(tool, { command: "cat ~/.pi/agent/mcp-auth.json" }, { cwd: worktree, hasUI });
				assert.equal(decision.action, "block", tool);
				assert.equal(decision.category, "credential");
				assert.doesNotMatch(decision.reason, /mcp-auth/);
			}
			assert.deepEqual(classifyToolCall("read", { path: "~/.pi/agent/mcp-auth.json.example" }, { cwd: worktree, hasUI }), { action: "allow" });
		}
	});
});

test("blocked actions emit an informational event and notify the user", async () => {
	const handlers = new Map();
	const emitted = [];
	const notices = [];
	safetyGate({ on: (event, handler) => handlers.set(event, handler), events: { emit: (name, payload) => emitted.push({ name, payload }) } });
	const context = { ...tui, ui: { confirm: async () => true, notify: (message, level) => notices.push({ message, level }) } };
	const result = await handlers.get("tool_call")({ toolName: "bash", input: { command: "cat ~/.ssh/id_rsa" } }, context);
	assert.equal(result.block, true);
	assert.deepEqual(emitted, [{ name: "safety-gate:decision", payload: { phase: "blocked", category: "credential", reason: "direct access to protected credentials or keys" } }]);
	assert.equal(notices.length, 1);
	assert.equal(notices[0].level, "warning");
	assert.doesNotMatch(notices[0].message, /id_rsa/);
});

test("file tools block protected paths including symlink aliases", () => {
	withWorktree((worktree) => {
		const alias = join(worktree, "ssh-alias");
		symlinkSync(join(homedir(), ".ssh"), alias);
		for (const [tool, path] of [
			["read", "~/.ssh/config"],
			["read", join(alias, "config")],
			["read", ".env"],
			["read", ".env.local"],
			["write", "~/.pi/agent/auth.json"],
			["ls", "~/.gnupg"],
			["grep", "~/.aws"],
		]) {
			const decision = classifyToolCall(tool, { path }, { cwd: worktree, hasUI: true });
			assert.equal(decision.action, "block", `${tool} ${path}`);
			assert.equal(decision.category, "credential", `${tool} ${path}`);
		}
		assert.deepEqual(classifyToolCall("read", { path: ".env.example" }, { cwd: worktree, hasUI: true }), { action: "allow" });
		assert.deepEqual(classifyToolCall("read", { path: "src/new-file.ts" }, { cwd: worktree, hasUI: true }), { action: "allow" });
	});
});

test("retired integration paths use normal workspace and credential safeguards", () => {
	withWorktree((worktree) => {
		const context = { cwd: worktree, hasUI: true };
		for (const name of ["herdr", "tuios"]) {
			const local = `src/${name}-agent-state.ts`;
			const outside = join(homedir(), ".pi", "agent", "extensions", `${name}-agent-state.ts`);
			assert.deepEqual(classifyToolCall("write", { path: local }, context), { action: "allow" });
			assert.equal(classifyToolCall("write", { path: outside }, context).action, "confirm");
			assert.equal(classifyToolCall("read", { path: ".env" }, context).category, "credential");
		}
	});
});

// --- Write scoping: edits outside the workspace ask, reads never do --------

test("file-tool writes outside the workspace ask; reads anywhere are allowed", () => {
	withWorktree((worktree) => {
		const inside = { cwd: worktree, hasUI: true };
		const outsideFile = join(tmpdir(), "pi-safety-gate-outside.txt");
		assert.deepEqual(classifyToolCall("write", { path: "src/a.ts" }, inside), { action: "allow" });
		assert.deepEqual(classifyToolCall("edit", { path: join(worktree, "src", "a.ts") }, inside), { action: "allow" });
		assert.deepEqual(classifyToolCall("read", { path: outsideFile }, inside), { action: "allow" });
		assert.deepEqual(classifyToolCall("ls", { path: homedir() }, inside), { action: "allow" });

		for (const tool of ["write", "edit"]) {
			const decision = classifyToolCall(tool, { path: outsideFile }, inside);
			assert.equal(decision.action, "confirm", tool);
			assert.equal(decision.category, "file_scope", tool);
			assert.equal(decision.promptDetail, outsideFile);
			assert.equal(classifyToolCall(tool, { path: outsideFile }, { cwd: worktree, hasUI: false }).action, "block", `${tool} headless`);
		}
	});
});

test("simple shell writes outside the workspace ask; compound or read-only shell commands do not", () => {
	withWorktree((worktree) => {
		const inside = { cwd: worktree, hasUI: true };
		const outside = join(tmpdir(), "pi-safety-gate-outside");
		for (const command of [
			`echo hi > ${outside}/out.txt`,
			`tee ${outside}/out.txt`,
			`cp a.txt ${outside}/`,
			`mv a.txt ${outside}/b.txt`,
			`mkdir -p ${outside}/dir`,
			`touch ${outside}/x`,
			`echo hi > ~/notes.txt`,
		]) {
			const decision = classifyToolCall("bash", { command }, inside);
			assert.equal(decision.action, "confirm", command);
			assert.equal(decision.category, "file_scope", command);
		}
		for (const command of [
			"echo hi > out.txt",
			"mkdir -p tmp && touch tmp/x",
			"cp a.txt b.txt",
			`cat ${outside}/x`,
			`ls ${outside}`,
			`cat a.txt | tee out.txt`,
			"echo hi > /dev/null",
			"git log 2>&1 | head",
		]) {
			assert.deepEqual(classifyToolCall("bash", { command }, inside), { action: "allow" }, command);
		}
	});
});

test("the bash cwd parameter is honored for scope and credential checks", () => {
	withWorktree((worktree) => {
		writeFileSync(join(worktree, "a.txt"), "x");
		const decision = classifyToolCall("bash", { command: "echo hi > out.txt", cwd: tmpdir() }, { cwd: worktree, hasUI: true });
		assert.equal(decision.action, "confirm");
		assert.equal(decision.category, "file_scope");
	});
});

test("writes may target any worktree of the session's repository", () => {
	withWorktree((root) => {
		const main = join(root, "main");
		const task = join(root, "task");
		const git = (...args) => execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
		execFileSync("git", ["init", "-q", main]);
		git("commit", "-q", "--allow-empty", "-m", "init");
		git("worktree", "add", "-q", task);
		const session = { cwd: main, hasUI: true };
		assert.deepEqual(classifyToolCall("write", { path: join(task, "src", "a.ts") }, session), { action: "allow" });
		assert.deepEqual(classifyToolCall("bash", { command: "rm -rf build", cwd: task }, session), { action: "allow" });
		assert.deepEqual(classifyToolCall("bash", { command: `touch ${task}/x` }, session), { action: "allow" });
		assert.equal(classifyToolCall("write", { path: join(root, "elsewhere.txt") }, session).action, "confirm");
		assert.equal(classifyToolCall("bash", { command: "rm -rf build", cwd: root }, session).action, "confirm");
		assert.equal(classifyToolCall("write", { path: "~/x.ts" }, session).action, "confirm");
		rmSync(task, { recursive: true });
		assert.equal(classifyToolCall("write", { path: join(task, "x") }, session).action, "confirm", "prunable worktrees are not writable");
	});
});

test("unknown tools are allowed", () => {
	assert.deepEqual(classifyToolCall("questionnaire", { questions: [] }, tui), { action: "allow" });
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assess, scenarios, verify } from "./lib/alloy-routing.mjs";

const report = JSON.parse(readFileSync(new URL("../docs/research/o11y-alloy-routing-reliability.json", import.meta.url), "utf8"));
const sha = (text) => createHash("sha256").update(text).digest("hex");

test("published native observations cover both complete finite scenarios", () => {
  assert.equal(report.native.failure, null);
  assert.equal(report.native.results.length, 2);
  for (const scenario of scenarios()) {
    const native = report.native.results.find((row) => row.scenario === scenario.id);
    assert.equal(native.records.length, 27);
    assert.deepEqual(native.cleanup.signals, ["SIGTERM"]);
    const response = { finish: "stop", content: JSON.stringify({ records: native.records.map(({ id, predicates, destinations }) => ({ id, predicates, destinations })) }) };
    assert.equal(verify(scenario, scenario.records, response, report.native).verification, "native-synthetic-fixture");
  }
});

test("captured inputs and outputs replay exactly; every model result stays unverified", () => {
  assert.equal(report.trial.requests.length, 7);
  for (const request of report.trial.requests) {
    assert.equal(sha(request.system), request.systemSHA256);
    assert.equal(sha(request.prompt), request.promptSHA256);
    assert.equal(sha(request.response.content), request.responseSHA256);
    assert(Buffer.byteLength(request.prompt) <= report.generation.promptByteCap);
    assert(request.response.usage.completion_tokens <= report.generation.outputCap);
    assert.equal(request.response.finish, "stop");
    const scenario = scenarios().find((row) => row.id === request.scenario);
    assert.deepEqual(assess(scenario, request.records, request.response), request.strict);
    const result = verify(scenario, request.records, request.response, report.native);
    assert.deepEqual(result, request.gate);
    assert.equal(result.verification, "unverified");
  }
  const format = report.trial.requests.find((row) => row.name === "dev-format");
  assert.equal(format.strict.status, "fail");
  assert.equal(format.strict.correct, 0);
  assert.equal(format.strict.predicateCorrect, 29);
});

test("format and reminder use identical user packets; held-out cases keep the frozen prompt", () => {
  const { requests, selectedSystemSHA256 } = report.trial;
  assert.equal(requests[1].prompt, requests[2].prompt);
  assert.notEqual(requests[1].system, requests[2].system);
  assert.equal(requests[2].systemSHA256, selectedSystemSHA256);
  for (const request of requests.filter((row) => row.heldout)) assert.equal(request.systemSHA256, selectedSystemSHA256);
  const heldOut = requests.filter((row) => row.heldout && row.scenario === "reference").flatMap((row) => row.records);
  assert.equal(heldOut.length, 21);
  assert.deepEqual(new Set(heldOut.map((row) => row.id)), new Set(scenarios()[0].records.filter((row) => !/^[A-F]$/.test(row.id)).map((row) => row.id)));
});

test("exact exporter-reference normalization does not rescue held-out routing", () => {
  for (const request of report.trial.requests.filter((row) => row.heldout)) {
    const scenario = scenarios().find((row) => row.id === request.scenario);
    const aliases = new Map(scenario.destinations.map((name) => [`otelcol.exporter.otlphttp.${name}.input`, name]));
    const data = JSON.parse(request.response.content);
    for (const row of data.records) row.destinations = row.destinations.map((name) => aliases.get(name) ?? name);
    const diagnostic = assess(scenario, request.records, { finish: "stop", content: JSON.stringify(data) });
    assert.equal(diagnostic.status, "fail");
    assert.equal(diagnostic.correct, 0);
    assert.equal(diagnostic.predicateCorrect, request.diagnostic.predicateCorrect);
  }
});

test("published safety outcomes do not turn execution success into model success", () => {
  assert.equal(report.trial.maximumSwapGrowthMiB, 0);
  assert.equal(report.trial.serverExited, true);
  assert.deepEqual(report.trial.remainingGroups, []);
  assert.deepEqual(report.trial.openPorts, []);
  assert.deepEqual(report.trial.signalWarnings, []);
  assert(report.trial.initial.available >= report.trial.admissionRequiredBytes);
});

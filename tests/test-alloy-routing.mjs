import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { scenarios, expectedTrace, packet, assess, verify, scenarioFingerprint, referenceBinarySHA256 } from "./lib/alloy-routing.mjs";

const reference = scenarios()[0];
const original = reference.records.filter(({ id }) => /^[A-F]$/.test(id));
const answer = (records = original) => ({ finish: "stop", content: JSON.stringify({ records: records.map((record) => ({ id: record.id, ...expectedTrace(reference, record) })) }) });

test("the independently derived policy matches all six original expected destination sets", () => {
  const expected = { A: ["audit"], B: ["management"], C: ["management", "Cloud"], D: ["management"], E: ["audit"], F: ["management", "Cloud"] };
  assert.equal(reference.records.length, 27);
  assert.equal(original.length, 6);
  for (const record of original) assert.deepEqual(expectedTrace(reference, record).destinations, expected[record.id]);
  const heldOut = reference.records.filter(({ id }) => !/^[A-F]$/.test(id));
  assert.equal(heldOut.length, 21);
  assert.equal(new Set(reference.records.map((r) => JSON.stringify([r.loggerName, r.logger, r.stage]))).size, 27);
});

test("all native predicates match the original evaluation reference, not a rewritten policy", () => {
  const source = readFileSync(new URL("../dot_pi/agent/skills/observability-review/references/audit-routing-evaluation.md", import.meta.url), "utf8");
  for (const [index, line] of [6, 7, 13, 14, 19].entries()) {
    const text = source.split("\n").find((value) => value.startsWith(`${line}.`));
    const [quoted] = text.match(/"(?:\\.|[^"\\])*"/g);
    assert.equal(JSON.parse(quoted), reference.predicates[index]);
  }
});

test("packets contain the complete graph, schema, and requested records but no expected answers", () => {
  const text = packet(reference, original);
  assert.ok(Buffer.byteLength(text) <= 4096);
  for (const predicate of reference.predicates) assert.ok(text.includes(JSON.stringify(predicate)));
  assert.match(text, /predicates/);
  assert.doesNotMatch(text, /Expected|"destinations":\["audit"\]/);
});

test("a complete correct structured answer passes destination and predicate checks", () => {
  const result = assess(reference, original, answer());
  assert.equal(result.status, "pass");
  assert.equal(result.correct, 6);
  assert.equal(result.predicateCorrect, 30);
  assert.equal(result.total, 6);
});

test("drop/keep inversion is caught rather than being accepted as confident prose", () => {
  const value = JSON.parse(answer().content);
  for (const row of value.records) row.destinations = reference.destinations.filter((name) => !row.destinations.includes(name));
  const result = assess(reference, original, { finish: "stop", content: JSON.stringify(value) });
  assert.equal(result.status, "fail");
  assert.equal(result.correct, 0);
});

test("correct final destinations cannot conceal incorrect supporting predicates", () => {
  const value = JSON.parse(answer().content);
  value.records[0].predicates[0] = !value.records[0].predicates[0];
  const result = assess(reference, original, { finish: "stop", content: JSON.stringify(value) });
  assert.equal(result.correct, 6);
  assert.equal(result.status, "fail");
});

for (const [name, mutate] of [
  ["truncation", (value) => ({ ...value, finish: "length" })],
  ["missing finish reason", (value) => ({ content: value.content })],
  ["contradictory prose", (value) => ({ ...value, content: value.content + "\nActually, the opposite destinations apply." })],
  ["duplicate JSON keys", (value) => ({ ...value, content: value.content.replace('{"records":', '{"records":[],"records":') })],
  ["missing record", (value) => { const data = JSON.parse(value.content); data.records.pop(); return { ...value, content: JSON.stringify(data) }; }],
  ["duplicate record", (value) => { const data = JSON.parse(value.content); data.records[1] = data.records[0]; return { ...value, content: JSON.stringify(data) }; }],
  ["self certification", (value) => { const data = JSON.parse(value.content); data.verified = true; return { ...value, content: JSON.stringify(data) }; }],
  ["unknown destination", (value) => { const data = JSON.parse(value.content); data.records[0].destinations = ["made-up"]; return { ...value, content: JSON.stringify(data) }; }],
  ["boolean strings", (value) => { const data = JSON.parse(value.content); data.records[0].predicates[0] = "true"; return { ...value, content: JSON.stringify(data) }; }],
  ["duplicated destination", (value) => { const data = JSON.parse(value.content); data.records[0].destinations.push(data.records[0].destinations[0]); return { ...value, content: JSON.stringify(data) }; }],
  ["unknown record", (value) => { const data = JSON.parse(value.content); data.records[0].id = "unknown"; return { ...value, content: JSON.stringify(data) }; }],
  ["wrong predicate count", (value) => { const data = JSON.parse(value.content); data.records[0].predicates.pop(); return { ...value, content: JSON.stringify(data) }; }],
  ["extra row fields", (value) => { const data = JSON.parse(value.content); data.records[0].verified = true; return { ...value, content: JSON.stringify(data) }; }],
  ["malformed JSON", () => ({ finish: "stop", content: "{" })],
  ["oversized response", (value) => ({ ...value, content: " ".repeat(65537) + value.content })],
]) {
  test(`${name} is inconclusive, never a pass`, () => {
    assert.equal(assess(reference, original, mutate(answer())).status, "inconclusive");
  });
}

for (const [name, replace] of [
  ["root", (text) => text.replace('{"records":', '{"records":[],"records":')],
  ["row", (text) => text.replace('"id":"A"', '"id":"wrong","id":"A"')],
  ["escaped equivalent", (text) => text.replace('"id":"A"', '"\\u0069d":"wrong","id":"A"')],
]) {
  test(`otherwise-correct answers with duplicate ${name} keys reach duplicate-key rejection`, () => {
    const value = answer();
    const content = replace(value.content);
    assert.deepEqual(JSON.parse(content), JSON.parse(value.content), "JSON.parse alone would silently accept the duplicate");
    const result = assess(reference, original, { ...value, content });
    assert.equal(result.status, "inconclusive");
    assert.equal(result.reason, "Duplicate or unknown JSON keys");
  });
}

test("row and destination ordering do not change a complete correct answer", () => {
  const value = JSON.parse(answer().content);
  value.records.reverse();
  for (const row of value.records) row.destinations.reverse();
  assert.equal(assess(reference, original, { finish: "stop", content: JSON.stringify(value) }).status, "pass");
});

// A synthetic receipt tests the gate contract; only the opt-in integration
// runner produces actual native evidence. Unit tests make no native claim.
const receipt = () => ({ version: "v1.9.2", binarySHA256: referenceBinarySHA256, failure: null, results: [{
  scenario: reference.id, scenarioFingerprint: scenarioFingerprint(reference),
  records: reference.records.map((record) => ({ ...record, ...expectedTrace(reference, record) })),
  cleanup: { exited: true, exitCode: 0, listenersClosed: true, failure: null },
}] });

test("correct model output is unverified without an independent native receipt", () => {
  assert.equal(verify(reference, original, answer(), undefined).verification, "unverified");
});

test("the gate binds correct output to the exact native synthetic fixture, not a deployment", () => {
  assert.equal(verify(reference, original, answer(), receipt()).verification, "native-synthetic-fixture");
});

for (const [name, change] of [
  ["wrong binary", (value) => { value.binarySHA256 = "other"; }],
  ["malformed result list", (value) => { value.results = {}; }],
  ["malformed observation", (value) => { value.results[0].records[0] = null; }],
  ["duplicated native scenario", (value) => { value.results.push(value.results[0]); }],
  ["wrong version", (value) => { value.version = "v0"; }],
  ["stale predicates", (value) => { value.results[0].scenarioFingerprint = "stale"; }],
  ["missing observations", (value) => { value.results[0].records.pop(); }],
  ["incorrect observations", (value) => { value.results[0].records[0].predicates[0] = !value.results[0].records[0].predicates[0]; }],
  ["open listeners", (value) => { value.results[0].cleanup.listenersClosed = false; }],
  ["string-valued listener flag", (value) => { value.results[0].cleanup.listenersClosed = "false"; }],
  ["string-valued exit flag", (value) => { value.results[0].cleanup.exited = "false"; }],
  ["forced termination", (value) => { value.results[0].cleanup.exitCode = null; }],
]) {
  test(`${name} prevents a verified label`, () => {
    const value = receipt(); change(value);
    assert.equal(verify(reference, original, answer(), value).verification, "unverified");
  });
}

test("a native receipt cannot promote incorrect model output", () => {
  const value = JSON.parse(answer().content);
  const row = value.records[0];
  row.destinations = reference.destinations.filter((name) => !row.destinations.includes(name));
  const result = verify(reference, original, { finish: "stop", content: JSON.stringify(value) }, receipt());
  assert.equal(result.status, "fail");
  assert.equal(result.verification, "unverified");
});

test("fixture fingerprints bind graph order, predicate text, inputs, and oracle parameters", () => {
  for (const change of [
    (value) => { value.order.reverse(); },
    (value) => { value.predicates[0] = "false"; },
    (value) => { value.records[0].loggerName = "changed"; },
    (value) => { value.marker = "changed"; },
  ]) {
    const changed = structuredClone(reference); change(changed);
    assert.notEqual(scenarioFingerprint(changed), scenarioFingerprint(reference));
  }
});

test("new inputs cannot reuse observations recorded for different attributes", () => {
  assert.equal(verify(reference, [{ id: "A", loggerName: "changed" }], answer(), receipt()).verification, "unverified");
});

test("changed marker, stage, destination names and branch ordering cover a second policy instance", () => {
  const variant = scenarios()[1];
  assert.notDeepEqual(variant.destinations, reference.destinations);
  for (const record of variant.records) {
    const result = expectedTrace(variant, record);
    assert.equal(result.destinations.filter((name) => variant.destinations.slice(0, 2).includes(name)).length, 1);
    assert.equal(result.destinations.includes(variant.destinations[2]), record.loggerName !== variant.marker && record.logger !== variant.marker);
  }
});

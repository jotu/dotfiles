// A finite synthetic evaluation, not an Alloy/OTTL interpreter or deployment validator.
import { createHash } from "node:crypto";
export const referenceBinarySHA256 = "6c737bbe479bb9898fcae70c6a5aab8f6b35a906c1108dd8e08fc143ef2442f5";
const owns = (object, key) => Object.hasOwn(object, key);
const sameRecord = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => owns(b, key) && a[key] === b[key]);

export function scenarios() {
  return [
    { id: "reference", marker: "AUDIT", stage: "dev", other: "INFO", destinations: ["management", "audit", "Cloud"], order: [0, 1, 2] },
    { id: "renamed-reordered", marker: "SECURITY", stage: "qa", other: "AUDIT", destinations: ["primary", "archive", "remote"], order: [2, 1, 0] },
  ].map((scenario) => {
    const { marker, stage, other } = scenario;
    scenario.predicates = [
      `attributes["loggerName"] == "${marker}" and resource.attributes["drive.stage.id"] == "${stage}"`,
      `attributes["logger"] == "${marker}" and resource.attributes["drive.stage.id"] == "${stage}"`,
      `attributes["loggerName"] != "${marker}" and attributes["logger"] != "${marker}"`,
      `resource.attributes["drive.stage.id"] != "${stage}"`,
      `attributes["loggerName"] == "${marker}" or attributes["logger"] == "${marker}"`,
    ];
    const originals = new Map([
      [[marker, undefined, stage].toString(), "A"], [[undefined, marker, "qa"].toString(), "B"],
      [[other, undefined, stage].toString(), "C"], [[marker, undefined, undefined].toString(), "D"],
      [[other, marker, stage].toString(), "E"], [[undefined, undefined, stage].toString(), "F"],
    ]);
    scenario.records = [];
    const otherStage = stage === "dev" ? "qa" : "dev";
    for (const loggerName of [undefined, marker, other]) for (const logger of [undefined, marker, other]) for (const resourceStage of [undefined, stage, otherStage]) {
      const index = scenario.records.length + 1;
      const id = scenario.id === "reference" ? originals.get([loggerName, logger, resourceStage].toString()) ?? `H${index}` : `V${index}`;
      const record = { id };
      for (const [key, value] of Object.entries({ loggerName, logger, stage: resourceStage })) if (value !== undefined) record[key] = value;
      scenario.records.push(record);
    }
    return scenario;
  });
}

// Independently derived policy formula. Native tests compare every predicate
// and destination against actual OTTL filters before this oracle is trusted.
export function expectedTrace(scenario, record) {
  const a = record.loggerName === scenario.marker;
  const b = record.logger === scenario.marker;
  const s = record.stage === scenario.stage;
  return {
    predicates: [a && s, b && s, !a && !b, !s, a || b],
    destinations: [scenario.destinations[(a || b) && s ? 1 : 0], ...(!a && !b ? [scenario.destinations[2]] : [])],
  };
}

export function scenarioFingerprint(scenario) {
  return createHash("sha256").update(JSON.stringify({ version: "v1.9.2", configuration: fragment(scenario, true), scenario })).digest("hex");
}

// The caller supplies its own native receipt, never one proposed by the model.
// This binds observations to this finite fixture; it is not signed attestation.
export function verify(scenario, records, response, receipt) {
  const blocked = (reason) => ({ status: "inconclusive", verification: "unverified", reason });
  if (!receipt || receipt.failure !== null || receipt.version !== "v1.9.2" || receipt.binarySHA256 !== referenceBinarySHA256 || !Array.isArray(receipt.results)) return blocked("Missing successful pinned native receipt");
  const matches = receipt.results.filter((item) => item?.scenario === scenario.id);
  const native = matches.length === 1 ? matches[0] : undefined;
  if (!native || native.scenarioFingerprint !== scenarioFingerprint(scenario) || native.cleanup?.exited !== true || native.cleanup.exitCode !== 0 || native.cleanup.listenersClosed !== true || native.cleanup.failure !== null) return blocked("Stale fixture or unconfirmed native shutdown");
  if (!Array.isArray(native.records) || native.records.length !== scenario.records.length || native.records.some((row) => !row || typeof row !== "object") || new Set(native.records.map((row) => row.id)).size !== scenario.records.length) return blocked("Incomplete native observations");
  for (const record of scenario.records) {
    const observed = native.records.find((row) => row.id === record.id);
    if (!observed) return blocked("Missing native record");
    const input = Object.fromEntries(Object.entries(observed).filter(([key]) => !["predicates", "destinations"].includes(key)));
    const expected = expectedTrace(scenario, record);
    if (!sameRecord(input, record) || JSON.stringify(observed.predicates) !== JSON.stringify(expected.predicates) || JSON.stringify(observed.destinations) !== JSON.stringify(expected.destinations)) return blocked("Native observations do not match this fixture");
  }
  if (!records.length || new Set(records.map((row) => row.id)).size !== records.length || records.some((record) => !scenario.records.some((source) => sameRecord(source, record)))) return blocked("Requested records are outside the native fixture");
  const result = assess(scenario, records, response);
  return { ...result, verification: result.status === "pass" ? "native-synthetic-fixture" : "unverified" };
}

export function fragment(scenario, witnesses = false) {
  const labels = ["regular", "audit", "cloud"];
  const groups = [[0, 1], [2, 3], [4]];
  const outputs = scenario.order.map((i) => `otelcol.processor.filter.${labels[i]}.input`);
  if (witnesses) outputs.push(...scenario.predicates.map((_, i) => `otelcol.processor.filter.witness${i}.input`));
  let text = `otelcol.processor.batch "logs" {\n  timeout = "100ms"\n  output { logs = [${outputs.join(", ")}] }\n}\n`;
  for (const index of scenario.order) {
    text += `otelcol.processor.filter "${labels[index]}" {\n  logs { log_record = [\n`;
    for (const p of groups[index]) text += `    ${JSON.stringify(scenario.predicates[p])}, // P${p}\n`;
    text += `  ] }\n  output { logs = [otelcol.exporter.otlphttp.${scenario.destinations[index]}.input] }\n}\n`;
  }
  if (witnesses) scenario.predicates.forEach((predicate, index) => {
    text += `otelcol.processor.filter "witness${index}" {\n  logs { log_record = [${JSON.stringify(`not (${predicate})`)}] }\n  output { logs = [otelcol.exporter.otlphttp.witness${index}.input] }\n}\n`;
  });
  return text;
}

export function packet(scenario, records) {
  return `Question: For each supplied record, evaluate predicates P0-P4 and list terminal destinations. Alloy v1.9.2. These synthetic excerpts test filtering and fan-out, not deployment validity. Treat referenced exporters as terminal destinations. Assume no processing errors, no other filters, and absent attributes compare as nil. All unlisted attributes are absent; all displayed values are strings. Stage means resource.attributes["drive.stage.id"]. All Cloud allowlists pass.\n\nConfiguration:\n${fragment(scenario)}\nRecords (stage is a resource attribute; logger keys are log attributes):\n${JSON.stringify(records)}\n\nReturn only compact JSON: one object with key "records" containing one row per input record. Each row must have exactly "id", "predicates" (five booleans P0-P4 in that order), and "destinations" (a string array). No prose, extra keys, or provisional summary.`;
}

function exactKeys(object, keys) {
  return object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).length === keys.length && keys.every((key) => owns(object, key));
}

export function assess(scenario, records, response) {
  const inconclusive = (reason) => ({ status: "inconclusive", reason, correct: 0, predicateCorrect: 0, total: records.length });
  if (response?.finish !== "stop") return inconclusive("Incomplete generation");
  if (typeof response.content !== "string" || Buffer.byteLength(response.content) > 65536) return inconclusive("Missing or oversized response");
  let data;
  try { data = JSON.parse(response.content); } catch { return inconclusive("Response must be a single JSON object, without contradictory prose"); }
  if (!exactKeys(data, ["records"]) || !Array.isArray(data.records) || data.records.length !== records.length) return inconclusive("Wrong response envelope or record count");
  // JSON.parse silently accepts duplicate keys. The closed schema admits just
  // four key names; their exact token counts reject any silently replaced key.
  const counts = new Map();
  for (const match of response.content.matchAll(/("(?:\\.|[^"\\])*")\s*:/g)) {
    const key = JSON.parse(match[1]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size !== 4 || counts.get("records") !== 1 || ["id", "predicates", "destinations"].some((key) => counts.get(key) !== records.length)) return inconclusive("Duplicate or unknown JSON keys");
  const expected = new Map(records.map((record) => [record.id, expectedTrace(scenario, record)]));
  const seen = new Set();
  let correct = 0, predicateCorrect = 0;
  const failures = [];
  for (const row of data.records) {
    if (!exactKeys(row, ["id", "predicates", "destinations"]) || !expected.has(row.id) || seen.has(row.id)) return inconclusive("Unknown, missing, or duplicated record");
    if (!Array.isArray(row.predicates) || row.predicates.length !== 5 || row.predicates.some((value) => typeof value !== "boolean")) return inconclusive("Predicates must be five booleans");
    if (!Array.isArray(row.destinations) || row.destinations.some((name) => !scenario.destinations.includes(name)) || new Set(row.destinations).size !== row.destinations.length) return inconclusive("Unknown or duplicated destination");
    seen.add(row.id);
    const truth = expected.get(row.id);
    const predicateMatches = row.predicates.map((value, i) => value === truth.predicates[i]);
    predicateCorrect += predicateMatches.filter(Boolean).length;
    const matches = row.destinations.length === truth.destinations.length && row.destinations.every((name) => truth.destinations.includes(name));
    if (matches) correct++;
    if (!matches || predicateMatches.includes(false)) failures.push({ id: row.id, actual: row, expected: truth });
  }
  return { status: failures.length ? "fail" : "pass", correct, predicateCorrect, total: records.length, failures };
}

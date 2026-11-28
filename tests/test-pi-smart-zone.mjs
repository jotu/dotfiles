import assert from "node:assert/strict";
import test from "node:test";
import smartZoneExtension from "../dot_pi/agent/extensions/smart-zone.ts";

function setup(tokens, contextWindow) {
  const handlers = new Map();
  smartZoneExtension({ on: (event, handler) => handlers.set(event, handler) });
  const state = { tokens, contextWindow, widget: undefined };
  const context = {
    hasUI: true,
    ui: { setWidget: (key, content, options) => (state.widget = { key, content, options }) },
    getContextUsage: () =>
      state.tokens === undefined
        ? undefined
        : { tokens: state.tokens, contextWindow: state.contextWindow, percent: (state.tokens / state.contextWindow) * 100 },
  };
  const fire = (event) => {
    const handler = handlers.get(event);
    if (!handler) throw new Error(`handler not registered: ${event}`);
    return handler({}, context);
  };
  return { state, fire };
}

test("widget text for token count and context window combinations", async (t) => {
  const cases = [
    [124_999, 200_000], [125_000, 200_000], [150_000, 200_000], [150_001, 200_000],
    [20_479, 40_960], [20_480, 40_960], [30_000, 40_960],
    [100_000, 199_999], [100_000, 200_000], [30_000, 1_000_000],
    [123, undefined], [123, 0], [123, -1], [123, NaN], [123, Infinity],
    [undefined, 40_960], [null, 40_960], [-1, 40_960], [NaN, 40_960], [Infinity, 40_960],
  ];
  const rows = [];
  for (const [tokens, window] of cases) {
    const { state, fire } = setup(tokens, window);
    await fire("turn_end");
    assert.equal(state.widget.key, "smart-zone");
    assert.deepEqual(state.widget.options, { placement: "aboveEditor" });
    rows.push(`${tokens} / ${window} -> ${state.widget.content.join(" | ")}`);
  }
  t.assert.snapshot(rows.join("\n"), { serializers: [(value) => value] });
});

test("lifecycle events refresh, clear stale usage, and clear the widget", async () => {
  const { state, fire } = setup(100_000, 200_000);
  const text = () => state.widget?.content?.[0];

  await fire("session_start");
  assert.match(text(), /^SMART ZONE/);

  state.tokens = 130_000;
  await fire("model_select");
  assert.match(text(), /^FOCUS DRIFT/);

  state.tokens = 160_000;
  await fire("turn_end");
  assert.match(text(), /^REFOCUS/);

  state.tokens = 100_000;
  await fire("session_tree");
  assert.match(text(), /^SMART ZONE/);

  state.contextWindow = 40_960;
  state.tokens = 30_000;
  await fire("model_select");
  assert.equal(text(), "CONTEXT CAPACITY (estimate) · 30,000 / 40,960 tokens (73%) — consider /compact or /new");

  state.contextWindow = 1_000_000;
  await fire("model_select");
  assert.match(text(), /^SMART ZONE/);

  state.contextWindow = 199_999;
  state.tokens = 100_000;
  await fire("turn_end");
  assert.match(text(), /^CONTEXT CAPACITY/);

  state.contextWindow = 200_000;
  await fire("model_select");
  assert.match(text(), /^SMART ZONE/);

  state.tokens = 160_000;
  await fire("turn_end");
  state.tokens = null;
  await fire("session_compact");
  assert.deepEqual(state.widget, { key: "smart-zone", content: ["CONTEXT USAGE PENDING"], options: { placement: "aboveEditor" } });

  await fire("session_shutdown");
  assert.deepEqual(state.widget, { key: "smart-zone", content: undefined, options: undefined });
});

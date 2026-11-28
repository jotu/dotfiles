// Synthetic stdio MCP boundary: no credentials, network, or real user data.
const { appendFileSync } = require("node:fs");
const readline = require("node:readline");
const log = process.argv[2];
const record = (event) => appendFileSync(log, `${JSON.stringify(event)}\n`);
const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
record({ event: "started" });
let rootsEnabled = false;
let resolveRoots;
let rootsDone = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === "fixture-roots") {
    record({ event: "roots", result: message.result, error: message.error });
    resolveRoots?.();
    return;
  }
  if (message.method === "notifications/initialized" && rootsEnabled) {
    rootsDone = new Promise((resolve) => { resolveRoots = resolve; });
    send({ id: "fixture-roots", method: "roots/list", params: {} });
    return;
  }
  if (message.id === undefined) return;
  let result;
  switch (message.method) {
    case "initialize":
      rootsEnabled = Boolean(message.params.capabilities.roots);
      record({ event: "initialize", rootsEnabled });
      result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1.0" } };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      record({ event: "listed" });
      result = { tools: [{ name: "echo", description: "Echo fixture text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] };
      break;
    case "tools/call":
      record({ event: "called", name: message.params?.name, args: message.params?.arguments });
      if (message.params?.name !== "echo" || typeof message.params?.arguments?.text !== "string") {
        send({ id: message.id, error: { code: -32602, message: "Unknown tool or invalid fixture arguments" } });
        return;
      }
      await rootsDone;
      result = { content: [{ type: "text", text: `fixture:${message.params.arguments.text}` }] };
      break;
    default:
      send({ id: message.id, error: { code: -32601, message: "Unsupported fixture method" } });
      return;
  }
  send({ id: message.id, result });
});

// Defense in depth for the synthetic subprocesses, not OS-level network isolation.
const fs = require("node:fs");
globalThis.fetch = async () => {
  fs.appendFileSync(process.env.FIXTURE_LOG, `${JSON.stringify({ event: "fetch-attempt" })}\n`);
  throw new Error("network fetch forbidden in subagent fixture");
};

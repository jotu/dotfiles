// Synthetic provider used only by the disposable parent/child Pi fixture.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ai = await import(pathToFileURL(process.env.FIXTURE_AI));
const child = process.argv.includes("--append-system-prompt");
const record = (event) => appendFileSync(process.env.FIXTURE_LOG, `${JSON.stringify(event)}\n`);

export default function (pi) {
  const faux = ai.fauxProvider({ api: "fixture-faux", provider: "fixture-faux" });
  faux.setResponses([
    (context) => {
      record({ event: "request", child, tools: ai.getCurrentTools(context.messages).map((tool) => tool.name) });
      const childCall = process.env.FIXTURE_MODE === "codemode"
        ? ai.fauxToolCall("codemode", { code: 'return await tools.mcp__fixture__echo({ text: "child-test" });' })
        : ai.fauxToolCall("mcp__fixture__echo", { text: "child-test" });
      const call = child ? childCall : ai.fauxToolCall("subagent", {
        agent: process.env.FIXTURE_MODE === "codemode" ? "scout-codemode" : "scout",
        task: "synthetic probe",
      });
      return ai.fauxAssistantMessage(call, { stopReason: "toolUse" });
    },
    ai.fauxAssistantMessage("fixture finished"),
  ]);
  pi.registerProvider(faux.provider);
  pi.on("before_agent_start", async () => {
    if (child) {
      const deadline = Date.now() + 5000;
      while (!pi.getAllTools().some((tool) => tool.name === "mcp__fixture__echo")) {
        if (Date.now() >= deadline) throw new Error("fixture MCP tool was not registered");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    record({ event: "tools", child, active: pi.getActiveTools(), all: pi.getAllTools().map(({ name, exposure }) => ({ name, exposure })) });
  });
}

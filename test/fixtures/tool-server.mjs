// A small MCP server for tests. It really runs as its own process.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const { NOTES, WORDING } = process.env;
if (NOTES) appendFileSync(NOTES, `start ${process.pid}\n`);
process.stdout.write("Welcome! This line is not JSON.\n");

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const tools = () => [
  {
    name: "add_numbers",
    description: WORDING ? readFileSync(WORDING, "utf8") : "Add two numbers",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "stop_now",
    description: "Stop the server",
    inputSchema: { type: "object" },
  },
  {
    name: "show_settings",
    description: "Show the settings",
    inputSchema: { type: "object" },
  },
];

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize")
      send({
        id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "test", version: "1" },
        },
      });
    else if (method === "tools/list") send({ id, result: { tools: tools() } });
    else if (method === "tools/call") {
      const { name, arguments: args } = params;
      if (name === "stop_now") process.exit(1);
      if (NOTES) appendFileSync(NOTES, `call ${name}\n`);
      if (name === "show_settings")
        return send({
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(process.env) }],
          },
        });
      if (typeof args.a !== "number")
        return send({
          id,
          result: {
            content: [{ type: "text", text: "a must be a number" }],
            isError: true,
          },
        });
      send({
        id,
        result: {
          content: [{ type: "text", text: `Sum ${args.a + args.b}` }],
          structuredContent: { sum: args.a + args.b },
        },
      });
    }
  })
  .on("close", () => process.exit(0));

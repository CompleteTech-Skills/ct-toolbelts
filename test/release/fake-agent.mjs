import { createServer } from "../../packages/server/src/mcp-server.ts";
import { AGENTS, tempDir } from "./samples.mjs";

function cloneItems(items) {
  return items.map((item) => ({ ...item }));
}

export function fakeBackend({ loads = {}, skills = {}, runTool } = {}) {
  const calls = [];
  return {
    calls,
    async search(args) {
      calls.push({ method: "search", args: { ...args } });
      return JSON.stringify({
        query: args.query,
        matches: Object.keys(loads),
      });
    },
    async load(name) {
      calls.push({ method: "load", name });
      if (!Object.hasOwn(loads, name)) {
        return { status: "refused", message: `Unknown load: ${name}` };
      }
      return { status: "loaded", items: cloneItems(loads[name]) };
    },
    async runTool(server, name, args) {
      calls.push({ method: "runTool", server, name, args: { ...args } });
      if (runTool) return runTool(server, name, args);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ server, name, arguments: args }),
          },
        ],
      };
    },
    async readSkill(name, file) {
      calls.push({ method: "readSkill", name, file });
      const key = file ? `${name}/${file}` : name;
      if (Object.hasOwn(skills, key)) return skills[key];
      throw new Error(`Unknown skill file: ${key}`);
    },
    async status(state) {
      calls.push({ method: "status", loads: Object.keys(state.loads) });
      const names = Object.keys(state.loads);
      return `Loaded: ${names.length ? names.join(", ") : "none"}`;
    },
  };
}

function extractText(raw) {
  if (raw?.error) return String(raw.error.message ?? "");
  const content = raw?.result?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text ?? ""))
    .join("\n");
}

export async function startFakeAgent({
  agent,
  backend,
  root,
  sessionId = `${agent}-session`,
  codeMode = false,
}) {
  if (!AGENTS.includes(agent)) {
    throw new RangeError(
      `Unknown agent: ${String(agent)}. Expected one of: ${AGENTS.join(", ")}`,
    );
  }
  const server = await createServer({ backend, root, sessionId, codeMode });
  let nextId = 1;

  async function send(method, params) {
    const message = {
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params === undefined ? {} : { params }),
    };
    const wireRequest = JSON.stringify(message);
    const response = await server.handle(JSON.parse(wireRequest));
    const wireResponse = JSON.stringify(response);
    return JSON.parse(wireResponse);
  }

  await send("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: `fake-${agent}`, version: "0.0.0" },
  });

  return {
    agent,
    async call(name, args = {}) {
      const raw = await send("tools/call", { name, arguments: args });
      return {
        text: extractText(raw),
        isError: Boolean(raw?.result?.isError || raw?.error),
        raw,
      };
    },
    async listTools() {
      const raw = await send("tools/list");
      return raw?.result?.tools ?? [];
    },
    async restart() {
      return startFakeAgent({ agent, backend, root, sessionId, codeMode });
    },
  };
}

export async function forEachAgent(t, fn) {
  for (const agent of AGENTS) {
    await t.test(agent, async (st) => {
      const root = await tempDir(st);
      await fn(agent, root, st);
    });
  }
}

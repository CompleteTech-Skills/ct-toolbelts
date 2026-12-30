/**
 * Disposable, dependency-free MCP stdio fixture for list refresh evaluations.
 * Only handshake-based MCP versions are supported (initialize, then notifications/initialized).
 * Unchanged invocation: node --experimental-strip-types experiments/stdio-list-probe.ts
 * The dummy skill is represented by a synthetic skill:// resource containing SKILL.md text.
 */

import { createInterface } from "node:readline";

type JsonObject = Record<string, unknown>;
type RpcMessage = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

const preferredProtocolVersion = "2025-11-25";
const supportedProtocolVersions = [preferredProtocolVersion, "2025-06-18"];

const controlTools = [
  {
    name: "add_dummy_tool",
    description: "Add the synthetic dummy tool.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "remove_dummy_tool",
    description: "Remove the synthetic dummy tool.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "add_dummy_skill",
    description: "Add the synthetic dummy skill resource.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "remove_dummy_skill",
    description: "Remove the synthetic dummy skill resource.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const skillUri = "skill://dummy/SKILL.md";
const skillText =
  "# Dummy skill\n\nThis synthetic resource represents a skill as the contents of its SKILL.md file.\n";
let dummyToolPresent = false;
let dummySkillPresent = false;
let initialized = false;

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

function send(message: JsonObject): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function log(message: RpcMessage): void {
  const params =
    message.params === undefined
      ? ""
      : ` params=${JSON.stringify(message.params)}`;
  process.stderr.write(
    `${new Date().toISOString()} method=${String(message.method)}${message.id === undefined ? "" : ` id=${JSON.stringify(message.id)}`}${params}\n`,
  );
}

function response(id: unknown, result: JsonObject): void {
  send({ jsonrpc: "2.0", id, result });
}

function failure(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function notify(method: string): void {
  process.stderr.write(`${new Date().toISOString()} outbound=${method}\n`);
  send({ jsonrpc: "2.0", method });
}

function listTools(): JsonObject[] {
  return [
    ...controlTools,
    ...(dummyToolPresent
      ? [
          {
            name: "dummy_tool",
            description:
              "A synthetic tool whose presence is controlled by this probe.",
            inputSchema: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        ]
      : []),
  ];
}

function listResources(): JsonObject[] {
  return dummySkillPresent
    ? [
        {
          uri: skillUri,
          name: "dummy-skill",
          description:
            "Synthetic skill represented by the contents of SKILL.md.",
          mimeType: "text/markdown",
        },
      ]
    : [];
}

function textResult(text: string): JsonObject {
  return { content: [{ type: "text", text }] };
}

function handle(message: RpcMessage): void {
  log(message);
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    if (message.id !== undefined)
      failure(message.id, -32600, "Invalid Request");
    return;
  }

  const method = message.method;
  const params = (
    typeof message.params === "object" && message.params !== null
      ? message.params
      : {}
  ) as JsonObject;
  const hasId = message.id !== undefined;
  if (method === "notifications/initialized") {
    initialized = true;
    return;
  }
  if (method === "exit") {
    input.close();
    return;
  }
  if (!hasId) return;
  if (method === "initialize") {
    response(message.id, {
      protocolVersion:
        supportedProtocolVersions.find(
          (version) => version === params.protocolVersion,
        ) ?? preferredProtocolVersion,
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true, subscribe: false },
      },
      serverInfo: { name: "stdio-list-probe", version: "1.0.0" },
      instructions:
        "Synthetic list-change probe. Skills are resources containing SKILL.md text.",
    });
    return;
  }
  if (method === "ping") {
    response(message.id, {});
    return;
  }
  if (!initialized) {
    failure(message.id, -32002, "Server not initialized");
    return;
  }
  if (method === "tools/list") {
    response(message.id, { tools: listTools() });
  } else if (method === "resources/list") {
    response(message.id, { resources: listResources() });
  } else if (method === "resources/read") {
    if (params.uri !== skillUri || !dummySkillPresent)
      failure(message.id, -32002, "Resource not found");
    else
      response(message.id, {
        contents: [
          { uri: skillUri, mimeType: "text/markdown", text: skillText },
        ],
      });
  } else if (method === "tools/call") {
    const name = params.name;
    let text: string | undefined;
    let changedNotification: string | undefined;
    if (name === "add_dummy_tool") {
      if (dummyToolPresent) text = "dummy tool already present";
      else {
        dummyToolPresent = true;
        text = "dummy tool added";
        changedNotification = "notifications/tools/list_changed";
      }
    } else if (name === "remove_dummy_tool") {
      if (!dummyToolPresent) text = "dummy tool already absent";
      else {
        dummyToolPresent = false;
        text = "dummy tool removed";
        changedNotification = "notifications/tools/list_changed";
      }
    } else if (name === "add_dummy_skill") {
      if (dummySkillPresent) text = "dummy skill already present";
      else {
        dummySkillPresent = true;
        text = "dummy skill added";
        changedNotification = "notifications/resources/list_changed";
      }
    } else if (name === "remove_dummy_skill") {
      if (!dummySkillPresent) text = "dummy skill already absent";
      else {
        dummySkillPresent = false;
        text = "dummy skill removed";
        changedNotification = "notifications/resources/list_changed";
      }
    } else if (name === "dummy_tool" && dummyToolPresent) {
      text = "dummy tool called";
    }
    if (text === undefined)
      failure(message.id, -32602, "Unknown tool or tool is not present");
    else {
      response(message.id, textResult(text));
      if (changedNotification !== undefined) notify(changedNotification);
    }
  } else if (method === "shutdown") {
    response(message.id, {});
  } else {
    failure(message.id, -32601, "Method not found");
  }
}

input.on("line", (line) => {
  try {
    handle(JSON.parse(line) as RpcMessage);
  } catch {
    failure(null, -32700, "Parse error");
  }
});

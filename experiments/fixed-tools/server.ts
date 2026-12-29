// Throwaway MCP server (stdio) that offers the six fixed Tool Belts tools.
// It only proves behaviour. The catalog is made up and nothing touches the network.
//
// BELT_STATE   file that keeps what is loaded, so a new process finds it again
// BELT_LOG     file that gets one JSON line for each message, with a time
// BELT_NATIVE  1 = also list loaded tools under their own names
// BELT_CONTEXT context window used for the load score (default 200000)
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createInterface } from "node:readline";

type Args = Record<string, unknown>;
type Field = { type: "string" | "number"; description: string };
type Tool = {
  kind: "tool";
  name: string;
  about: string;
  category: string;
  fields: Record<string, Field>;
  run: (args: Args) => string;
};
type Skill = {
  kind: "skill";
  name: string;
  about: string;
  category: string;
  text: string;
};
type Belt = {
  kind: "belt";
  name: string;
  about: string;
  category: string;
  items: string[];
};
type State = { loaded: Record<string, string[]>; seen: Record<string, number> };

const items: (Tool | Skill)[] = [
  {
    kind: "tool",
    name: "add_numbers",
    about: "Add two numbers for a report total",
    category: "reports",
    fields: {
      a: { type: "number", description: "First number" },
      b: { type: "number", description: "Second number" },
    },
    run: (args) => String(Number(args.a) + Number(args.b)),
  },
  {
    kind: "tool",
    name: "make_title",
    about: "Turn a topic into a report title",
    category: "reports",
    fields: { topic: { type: "string", description: "Topic of the report" } },
    run: (args) => `Report 7Q: ${String(args.topic)}`,
  },
  {
    kind: "tool",
    name: "count_words",
    about: "Count the words in a text",
    category: "writing",
    fields: { text: { type: "string", description: "Text to count" } },
    run: (args) =>
      `${String(args.text).split(/\s+/).filter(Boolean).length} words, code K4`,
  },
  {
    kind: "tool",
    name: "ticket_status",
    about: "Look up the status of a support ticket",
    category: "support",
    fields: { ticket: { type: "string", description: "Ticket number" } },
    run: (args) => `Ticket ${String(args.ticket)}: waiting for parts, code M9`,
  },
  {
    kind: "skill",
    name: "release-notes",
    about: "How the team writes release notes",
    category: "writing",
    text: "# Release notes\n\nStart release notes with the word KESTREL. List fixes before new features.",
  },
  {
    kind: "skill",
    name: "house-style",
    about: "How to finish a report in the house style",
    category: "reports",
    text: "# House style\n\nEnd every report with the single word HERON on its own line.",
  },
  {
    kind: "skill",
    name: "plain-letters",
    about: "How to write a short, plain letter",
    category: "writing",
    text: "# Plain letters\n\nStart every letter with the word OSPREY.",
  },
];
const belts: Belt[] = [
  {
    kind: "belt",
    name: "report-kit",
    about: "Total the numbers, title and finish a report",
    category: "reports",
    items: ["add_numbers", "make_title", "house-style"],
  },
];

const text = (description: string) => ({ type: "string", description });
const fixedTools = [
  {
    name: "search",
    description:
      "Find skills (styles, formats, how-tos), tools and belts (ready-made sets) that the user can load. When a request needs one you were not given, call this before looking through files or asking.",
    inputSchema: {
      type: "object",
      properties: {
        query: text("Everything the job needs, in plain words"),
        category: text("Optional: reports, writing or support"),
        type: {
          type: "string",
          enum: ["skill", "tool", "belt"],
          description: "Optional",
        },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "load",
    description: "Load a belt, skill or tool by the name that search returned.",
    inputSchema: {
      type: "object",
      properties: { name: text("Name from search") },
      required: ["name"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "unload",
    description:
      "Unload a belt, skill or tool when the job is done. Leave out the name to unload everything.",
    inputSchema: {
      type: "object",
      properties: { name: text("Optional: name that was loaded") },
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "run_tool",
    description: "Run a loaded tool by name.",
    inputSchema: {
      type: "object",
      properties: {
        name: text("Loaded tool"),
        arguments: {
          type: "object",
          description: "The tool's inputs",
          additionalProperties: true,
        },
      },
      required: ["name", "arguments"],
    },
  },
  {
    name: "read_skill",
    description:
      "Read a loaded skill's full instructions before you follow it.",
    inputSchema: {
      type: "object",
      properties: { name: text("Loaded skill") },
      required: ["name"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "status",
    description: "Show what is loaded and the load score.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

// Pi's code mode keeps one line of at most 250 characters, so this must stay short.
const instructions =
  "Finds skills, styles, how-tos, tools and ready-made sets (belts) for the user. If a request needs one you were not given, call search here before looking through files or asking. Load a belt for several needs. Skip it for work you can already do.";

const statePath = process.env.BELT_STATE;
const logPath = process.env.BELT_LOG;
const native = process.env.BELT_NATIVE === "1";
const contextWindow = Number(process.env.BELT_CONTEXT ?? 200000);
const state: State =
  statePath && existsSync(statePath)
    ? (JSON.parse(readFileSync(statePath, "utf8")) as State)
    : { loaded: {}, seen: {} };

const save = () => {
  if (statePath) writeFileSync(statePath, JSON.stringify(state));
};
const log = (direction: string, message: unknown) => {
  if (logPath) {
    const line = {
      time: new Date().toISOString(),
      pid: process.pid,
      direction,
      message,
    };
    appendFileSync(logPath, `${JSON.stringify(line)}\n`);
  }
};
const send = (message: Args) => {
  const full = { jsonrpc: "2.0", ...message };
  log("out", full);
  process.stdout.write(`${JSON.stringify(full)}\n`);
};

const find = (name: string) => items.find((item) => item.name === name);
const isLoaded = (name: string) =>
  Object.values(state.loaded).some((list) => list.includes(name));
const signature = (tool: Tool) =>
  `${tool.name}(${Object.entries(tool.fields)
    .map(([key, field]) => `${key}: ${field.type}`)
    .join(", ")})`;
const describe = (item: Tool | Skill) =>
  item.kind === "tool"
    ? `tool ${signature(item)}: ${item.about}`
    : `skill ${item.name}: ${item.about}`;
// What the agent has been shown stays in the conversation, so it keeps counting.
const show = (name: string, shown: string) => {
  state.seen[name] = Math.max(
    state.seen[name] ?? 0,
    Math.ceil(shown.length / 4),
  );
};

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 3)
    .map((word) => word.replace(/s$/, ""));
const search = (args: Args) => {
  const wanted = words(String(args.query ?? ""));
  const pool = [...belts, ...items].filter(
    (entry) =>
      (!args.category || entry.category === args.category) &&
      (!args.type || entry.kind === args.type) &&
      wanted.some((word) =>
        words(`${entry.name} ${entry.about}`).includes(word),
      ),
  );
  const line = (entry: Belt | Tool | Skill) =>
    entry.kind === "belt"
      ? `belt ${entry.name}: ${entry.about} (${entry.items.length} items)`
      : `${entry.kind} ${entry.name}: ${entry.about}`;
  const foundBelts = pool.filter((entry) => entry.kind === "belt");
  const singles = pool.filter((entry) => entry.kind !== "belt");
  if (!pool.length) return "Nothing found. Try other words.";
  // A belt is always shown when it, or an item in it, matches. The agent never has to ask for one.
  const fits = belts.filter(
    (belt) =>
      foundBelts.includes(belt) ||
      singles.some((entry) => belt.items.includes(entry.name)),
  );
  return [
    ...(fits.length
      ? ["Belts, each loads as one set:", ...fits.map(line)]
      : []),
    ...(singles.length ? ["Single items:", ...singles.map(line)] : []),
  ].join("\n");
};

const load = (name: string) => {
  const names =
    belts.find((belt) => belt.name === name)?.items ??
    (find(name) ? [name] : null);
  if (!names) throw new Error(`Unknown name: ${name}. Use a name from search.`);
  state.loaded[name] = names;
  const lines = names.map((itemName) => {
    const shown = describe(find(itemName)!);
    show(itemName, shown);
    return `- ${shown}`;
  });
  save();
  return `Loaded ${name}:\n${lines.join("\n")}\nUse run_tool for tools. Use read_skill before following a skill.`;
};

const unload = (name: string) => {
  const names = state.loaded[name];
  if (!names) throw new Error(`${name} is not loaded.`);
  delete state.loaded[name];
  save();
  const gone = names.filter((itemName) => !isLoaded(itemName));
  const kept = names.filter(isLoaded);
  const others = Object.keys(state.loaded);
  const note =
    (kept.length ? ` Still loaded elsewhere: ${kept.join(", ")}.` : "") +
    (others.length
      ? ` Also still loaded: ${others.join(", ")}. Call unload without a name to unload everything.`
      : "");
  return `Unloaded ${name}. No longer available: ${gone.join(", ")}.${note} Text already in this conversation stays until a new session.`;
};

const runTool = (name: string, args: Args) => {
  const tool = find(name);
  if (!tool || tool.kind !== "tool") throw new Error(`Unknown tool: ${name}.`);
  if (!isLoaded(name)) throw new Error(`${name} is not loaded. Load it first.`);
  const wrong = Object.entries(tool.fields).filter(
    ([key, field]) => typeof args[key] !== field.type,
  );
  if (wrong.length) {
    const needed = wrong.map(
      ([key, field]) => `${key} (${field.type}): ${field.description}`,
    );
    throw new Error(
      `Wrong inputs for ${signature(tool)}. Needed: ${needed.join("; ")}`,
    );
  }
  return tool.run(args);
};

const readSkill = (name: string) => {
  const skill = find(name);
  if (!skill || skill.kind !== "skill")
    throw new Error(`Unknown skill: ${name}.`);
  if (!isLoaded(name))
    throw new Error(`${name} is not loaded. Do not follow it from memory.`);
  show(name, skill.text);
  save();
  return skill.text;
};

const status = () => {
  const names = Object.keys(state.seen);
  const tokens = Object.values(state.seen).reduce((sum, size) => sum + size, 0);
  const score = (names.length + (5 * 100 * tokens) / contextWindow) / 2;
  const left = names.filter((name) => !isLoaded(name));
  return [
    `Loaded: ${Object.keys(state.loaded).join(", ") || "nothing"}`,
    `Unloaded but still in the conversation: ${left.join(", ") || "nothing"}`,
    `Load score: ${Math.floor(score * 10 + 0.5 + 1e-9) / 10}`,
  ].join("\n");
};

const nativeTools = () =>
  items
    .filter(
      (item): item is Tool =>
        native && item.kind === "tool" && isLoaded(item.name),
    )
    .map((tool) => ({
      name: tool.name,
      description: tool.about,
      inputSchema: {
        type: "object",
        properties: tool.fields,
        required: Object.keys(tool.fields),
      },
    }));

const call = (name: string, args: Args) => {
  const target = String(args.name ?? "");
  if (name === "search") return search(args);
  if (name === "load") return load(target);
  if (name === "unload") {
    const all = Object.keys(state.loaded);
    if (target) return unload(target);
    return all.length ? all.map(unload).join("\n") : "Nothing is loaded.";
  }
  if (name === "run_tool") {
    // Models sometimes send `args`, or the inputs as JSON text. Both are clear enough to accept.
    const given = args.arguments ?? args.args ?? {};
    return runTool(
      target,
      (typeof given === "string" ? JSON.parse(given) : given) as Args,
    );
  }
  if (name === "read_skill") return readSkill(target);
  if (name === "status") return status();
  if (native) return runTool(name, args);
  throw new Error(`Unknown tool: ${name}`);
};

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const handle = (request: {
  id?: number | string;
  method?: string;
  params?: Args;
}) => {
  const { id, method, params = {} } = request;
  if (id === undefined) return;
  if (method === "initialize") {
    const asked = String(params.protocolVersion);
    send({
      id,
      result: {
        protocolVersion: versions.includes(asked) ? asked : versions[0],
        capabilities: { tools: { listChanged: native } },
        serverInfo: { name: "ct-toolbelts", version: "0.0.0-experiment" },
        instructions,
      },
    });
  } else if (method === "ping") {
    send({ id, result: {} });
  } else if (method === "tools/list") {
    send({ id, result: { tools: [...fixedTools, ...nativeTools()] } });
  } else if (method === "tools/call") {
    const name = String(params.name);
    let result: Args;
    try {
      const answer = call(name, (params.arguments ?? {}) as Args);
      result = { content: [{ type: "text", text: answer }] };
    } catch (error) {
      result = {
        content: [{ type: "text", text: (error as Error).message }],
        isError: true,
      };
    }
    const changed =
      native && !result.isError && (name === "load" || name === "unload");
    if (changed) {
      // Notice first, answer second, so the agent can refresh its list in between.
      send({ method: "notifications/tools/list_changed" });
      setTimeout(() => send({ id, result }), 1200);
    } else {
      send({ id, result });
    }
  } else {
    send({
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
};

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  log("in", request);
  handle(request);
});

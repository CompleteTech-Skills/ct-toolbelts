import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const firstName = "overlap-first";
const secondName = "overlap-second";
const selectedTool = { kind: "tool", server: "alpha", name: "lookup" };
const selectedSkill = { kind: "skill", name: "shared-guide" };

function isolatedEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, length) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(length);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => (release = resolve));
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

const fixtures = [
  {
    name: firstName,
    text: [
      "format_version: 1",
      `name: ${firstName}`,
      "version: 1.0.0",
      "description: Synthetic first overlap fixture.",
      "license: CC-BY-4.0",
      "tasks:",
      "  - check a synthetic fixture",
      "category: testing-and-quality",
      "items:",
      "  - kind: skill",
      "    name: shared-guide",
      "    repo: github.com/example-org/synthetic-skills",
      "    path: skills/shared-guide",
      `    commit: ${"a".repeat(40)}`,
      "  - kind: tool",
      "    server: alpha",
      "    package: npm:@example-org/alpha-tools@1.0.0",
      "    tools:",
      "      - name: lookup",
      `        fingerprint: sha256:${"b".repeat(64)}`,
      "      - name: alpha_only",
      `        fingerprint: sha256:${"c".repeat(64)}`,
      "  - kind: tool",
      "    server: beta",
      "    package: npm:@example-org/beta-tools@1.0.0",
      "    tools:",
      "      - name: lookup",
      `        fingerprint: sha256:${"d".repeat(64)}`,
      "",
    ].join("\n"),
  },
  {
    name: secondName,
    text: [
      "format_version: 1",
      `name: ${secondName}`,
      "version: 1.0.0",
      "description: Synthetic second overlap fixture.",
      "license: CC-BY-4.0",
      "tasks:",
      "  - check another synthetic fixture",
      "category: testing-and-quality",
      "items:",
      "  - kind: skill",
      "    name: shared-guide",
      "    repo: github.com/example-org/synthetic-skills",
      "    path: skills/shared-guide",
      `    commit: ${"e".repeat(40)}`,
      "  - kind: tool",
      "    server: alpha",
      "    package: npm:@example-org/alpha-tools@1.0.0",
      "    tools:",
      "      - name: lookup",
      `        fingerprint: sha256:${"f".repeat(64)}`,
      "      - name: alpha_other",
      `        fingerprint: sha256:${"1".repeat(64)}`,
      "  - kind: tool",
      "    server: beta",
      "    package: npm:@example-org/beta-tools@1.0.0",
      "    tools:",
      "      - name: lookup",
      `        fingerprint: sha256:${"2".repeat(64)}`,
      "",
    ].join("\n"),
  },
];

const itemIdentity = (item) =>
  item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;

function itemsForBelt(belt) {
  return belt.items.flatMap((item) =>
    item.kind === "skill"
      ? [{ kind: "skill", name: item.name, shown: `skill ${item.name}` }]
      : item.tools.map((tool) => ({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: `tool ${item.server}/${tool.name}`,
        })),
  );
}

function makeBackend(library) {
  const unloaded = [];
  const runs = [];
  return {
    unloaded,
    runs,
    value: {
      async search() {
        return "synthetic result";
      },
      async load(name) {
        const entry = (await library.list()).entries.find(
          (candidate) => candidate.name === name,
        );
        if (!entry) return { status: "refused", message: "Missing fixture." };
        const parsed = readBelt(entry.text, "local");
        assert.equal(parsed.ok, true);
        return { status: "loaded", items: itemsForBelt(parsed.belt) };
      },
      async unload(items) {
        unloaded.push(items.map(itemIdentity));
      },
      async runTool(server, name, args) {
        runs.push([server, name, args]);
        return { content: [{ type: "text", text: `ran ${server}/${name}` }] };
      },
      async readSkill(name) {
        return `read ${name}`;
      },
      async status() {
        return "synthetic status";
      },
    },
  };
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: `${name}-${Math.random()}`,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callJson(server, name, args = {}) {
  const result = await call(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
}

test("single item unload delivery matches replay across overlapping belts", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "single-unload-event-parity-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "library");
  const sessionRoot = join(root, "session");
  const eventRoot = join(root, "events");
  const library = openBeltLibrary({
    root: libraryRoot,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const stored = [];
  for (const fixture of fixtures) {
    const result = await library.put(fixture.text, "saved");
    assert.equal(result.status, "stored");
    stored.push(result.entry);
  }
  const beforeTexts = await Promise.all(
    stored.map((entry) =>
      readFile(join(libraryRoot, `${entry.id}.json`), "utf8"),
    ),
  );

  const backend = makeBackend(library);
  const eventFiles = isolatedEventFiles();
  const server = await createServer({
    backend: backend.value,
    root: sessionRoot,
    sessionId: "overlap-event-session",
  });
  const events = await openSessionEvents({
    root: eventRoot,
    sessionId: "overlap-event-session",
    files: eventFiles,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const delivery = createCommandEventDelivery(events);

  for (const name of [firstName, secondName]) {
    const before = (await openSession(sessionRoot, "overlap-event-session"))
      .state;
    const result = await callJson(server, "load", { name });
    assert.equal(result.status, "loaded");
    const after = (await openSession(sessionRoot, "overlap-event-session"))
      .state;
    await delivery.record({
      command: "load",
      name,
      cause: "user",
      isBelt: true,
      result: { content: [{ text: JSON.stringify(result) }] },
      before,
      after,
    });
  }

  async function removeThroughServer(name) {
    const before = (await openSession(sessionRoot, "overlap-event-session"))
      .state;
    const result = await callJson(server, "unload", { name });
    const after = (await openSession(sessionRoot, "overlap-event-session"))
      .state;
    await delivery.record({
      command: "unload",
      name,
      result: { content: [{ text: JSON.stringify(result) }] },
      before,
      after,
      ...(name === firstName ? { belts: [firstName] } : {}),
    });
    return result;
  }

  const toolRemoval = await removeThroughServer("alpha/lookup");
  assert.deepEqual(toolRemoval.sharedKept, []);
  assert.deepEqual(backend.unloaded[0], ["tool:alpha/lookup"]);
  const skillRemoval = await removeThroughServer("shared-guide");
  assert.deepEqual(skillRemoval.sharedKept, []);
  assert.deepEqual(backend.unloaded[1], ["skill:shared-guide"]);

  const duplicateRemoval = await call(server, "unload", {
    name: "alpha/lookup",
  });
  assert.equal(duplicateRemoval.isError, true);
  assert.equal(backend.unloaded.length, 2);

  const sameNameSibling = await call(server, "run_tool", {
    name: "beta/lookup",
    arguments: { query: "still here" },
  });
  assert.equal(sameNameSibling.isError, undefined);
  assert.equal(sameNameSibling.content[0].text, "ran beta/lookup");
  assert.deepEqual(backend.runs, [["beta", "lookup", { query: "still here" }]]);

  const beltRemoval = await removeThroughServer(firstName);
  assert.equal(beltRemoval.unloaded, firstName);
  assert.deepEqual(backend.unloaded[2], ["tool:alpha/alpha_only"]);

  const reopened = await openSessionEvents({
    root: eventRoot,
    sessionId: "overlap-event-session",
    files: eventFiles,
    now: () => new Date("2026-12-30T12:00:01.000Z"),
  });
  const replayed = reopened.list();
  assert.deepEqual(replayed, events.list());
  const unloadedItems = replayed
    .filter((event) => event.type === "unload" && event.item.kind !== "belt")
    .map((event) => event.item.id);
  assert.equal(
    unloadedItems.filter((id) => id === "tool:alpha/lookup").length,
    1,
  );
  assert.equal(
    unloadedItems.filter((id) => id === "skill:shared-guide").length,
    1,
  );
  assert.equal(unloadedItems.includes("tool:beta/lookup"), false);

  const replayedMembers = new Set();
  for (const event of replayed) {
    if (event.type === "load" && event.item.kind !== "belt")
      replayedMembers.add(event.item.id);
    if (event.type === "unload" && event.item.kind !== "belt")
      replayedMembers.delete(event.item.id);
  }
  const finalState = (await openSession(sessionRoot, "overlap-event-session"))
    .state;
  const finalMembers = new Set(
    Object.values(finalState.loads).flat().map(itemKey),
  );
  assert.deepEqual([...replayedMembers].sort(), [...finalMembers].sort());
  assert.equal(finalMembers.has("tool:alpha/lookup"), false);
  assert.equal(finalMembers.has("tool:beta/lookup"), true);
  assert.equal(finalMembers.has("skill:shared-guide"), false);

  const afterTexts = await Promise.all(
    stored.map((entry) =>
      readFile(join(libraryRoot, `${entry.id}.json`), "utf8"),
    ),
  );
  assert.deepEqual(afterTexts, beforeTexts);
});

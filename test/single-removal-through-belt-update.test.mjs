import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const beltName = "single-removal-update";
const commit = "0123456789abcdef0123456789abcdef01234567";

function beltText(version, members) {
  return [
    "format_version: 1",
    `name: ${beltName}`,
    `version: ${version}`,
    `description: Synthetic belt revision ${version}.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - exercise removal during publication",
    "category: testing-and-quality",
    "items:",
    ...members.flatMap((name) => [
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/synthetic-skills",
      `    path: skills/${name}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

function makeBackend(library) {
  const calls = [];
  return {
    calls,
    value: {
      async search() {
        return "synthetic search result";
      },
      async load(name) {
        const entry = (await library.list()).entries.find(
          (candidate) => candidate.name === name,
        );
        if (!entry) return { status: "refused", message: "Belt missing." };
        const parsed = readBelt(entry.text, "local");
        if (!parsed.ok)
          return { status: "refused", message: "Belt unreadable." };
        return {
          status: "loaded",
          items: parsed.belt.items.map((item) => ({
            kind: "skill",
            name: item.name,
            shown: `skill ${item.name}: loaded from ${parsed.belt.version}`,
          })),
        };
      },
      async unload(items) {
        calls.push(["unload", items.map(itemKey)]);
      },
      async runTool() {
        throw new Error("No tools in this synthetic belt");
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `Synthetic skill ${name} from the loaded session.`;
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ")}`;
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
  const result = response.result;
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await call(server, name, args));
}

async function runOrder(t, publishBeforeRemoval) {
  const raw = await mkdtemp(join(tmpdir(), "single-removal-update-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "library");
  const sessionRoot = join(root, "session");
  const sessionId = publishBeforeRemoval ? "publish-first" : "remove-first";
  const original = beltText("1.0.0", [
    "remove-me",
    "steady-skill",
    "old-sibling",
  ]);
  const updated = beltText("2.0.0", [
    "steady-skill",
    "replacement-sibling",
    "new-member",
  ]);

  const sessionLibrary = makeLibrary(libraryRoot);
  const publisherLibrary = makeLibrary(libraryRoot);
  const initialPut = await sessionLibrary.put(original, "saved");
  assert.equal(initialPut.status, "stored");
  const backend = makeBackend(sessionLibrary);
  const server = await createServer({
    backend: backend.value,
    root: sessionRoot,
    sessionId,
  });
  const loaded = await callJson(server, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) => item.shown),
    [
      "skill remove-me: loaded from 1.0.0",
      "skill steady-skill: loaded from 1.0.0",
      "skill old-sibling: loaded from 1.0.0",
    ],
  );

  async function publish() {
    const published = await publisherLibrary.put(updated, "saved", {
      replace: true,
    });
    assert.equal(published.status, "stored");
    assert.equal(
      (await publisherLibrary.get(initialPut.entry.id)).text,
      updated,
    );
  }
  async function removeOne() {
    const result = await callJson(server, "unload", {
      name: "skill:remove-me",
    });
    assert.equal(result.unloaded, "skill:remove-me");
    assert.deepEqual(
      result.loads[beltName].map((item) => item.shown),
      [
        "skill steady-skill: loaded from 1.0.0",
        "skill old-sibling: loaded from 1.0.0",
      ],
    );
  }

  if (publishBeforeRemoval) {
    await publish();
    await removeOne();
  } else {
    await removeOne();
    await publish();
  }

  const persisted = await openSession(sessionRoot, sessionId);
  assert.deepEqual(
    persisted.state.loads[beltName].map((item) => item.shown),
    [
      "skill steady-skill: loaded from 1.0.0",
      "skill old-sibling: loaded from 1.0.0",
    ],
  );
  assert.equal(
    await call(server, "read_skill", { name: "steady-skill" }),
    "Synthetic skill steady-skill from the loaded session.",
  );
  assert.deepEqual(backend.calls, [
    ["unload", ["skill:remove-me"]],
    ["readSkill", "steady-skill", undefined],
  ]);

  const freshLibrary = makeLibrary(libraryRoot);
  const fresh = await freshLibrary.get(initialPut.entry.id);
  assert.equal(fresh.text, updated);
  assert.deepEqual(Buffer.from(fresh.text), Buffer.from(updated));
  const parsedFresh = readBelt(fresh.text, "local");
  assert.equal(parsedFresh.ok, true);
  assert.equal(parsedFresh.belt.version, "2.0.0");
  assert.deepEqual(
    parsedFresh.belt.items.map((item) => item.name),
    ["steady-skill", "replacement-sibling", "new-member"],
  );
}

test("single item removal keeps the loaded snapshot across a concurrent belt publication", async (t) => {
  await t.test("publish before removal", async (subtest) => {
    await runOrder(subtest, true);
  });
  await t.test("publish after removal", async (subtest) => {
    await runOrder(subtest, false);
  });
});

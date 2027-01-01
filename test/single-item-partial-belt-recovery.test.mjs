import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { prepareTools } from "../packages/server/src/belt-item-prepare.ts";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const text = `format_version: 1
name: drafts
version: 2.3.1
items:
  - kind: skill
    name: review
    repo: github.com/example/skills
    path: skills/review
    commit: ${"a".repeat(40)}
  - kind: tool
    server: notes
    package: npm:notes@1.0.0
    tools:
      - name: list
        fingerprint: sha256:${"b".repeat(64)}
      - name: preview
        fingerprint: sha256:${"c".repeat(64)}
`;

const review = { kind: "skill", name: "review", shown: "Review drafts" };
const list = {
  kind: "tool",
  server: "notes",
  name: "list",
  shown: "List drafts",
};
const preview = {
  kind: "tool",
  server: "notes",
  name: "preview",
  shown: "Preview a draft",
};
const subset = { drafts: [review, list] };
const independent = { "notes/preview": [preview] };
const previewFailure = [
  {
    label: "notes/preview",
    status: "failed",
    reason: "Tool is missing from the server.",
  },
];

async function saveBelt(dir) {
  const libraryRoot = join(dir, "library");
  const library = openBeltLibrary({
    root: libraryRoot,
    read: (source) => readBelt(source, "local"),
    now: () => new Date("2026-01-01T00:00:00Z"),
  });
  const stored = await library.put(text, "saved");
  assert.equal(stored.status, "stored");
  const file = join(libraryRoot, `${stored.entry.id}.json`);
  const original = await readFile(file);
  return async function checkSaved() {
    const entry = await library.get(stored.entry.id);
    assert.equal(entry.text, text);
    assert.equal(entry.version, "2.3.1");
    assert.deepEqual(await readFile(file), original);
    return entry;
  };
}

async function recoverTool(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "draft-recovery-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const checkSaved = await saveBelt(dir);
  const root = join(dir, "sessions");
  const sessionId = "draft-review";
  const state = async () => (await openSession(root, sessionId)).state;
  const available = new Map([["list", list.shown]]);
  const active = new Set();
  const calls = [];
  const cleanup = [];
  const decisions = [];
  const tools = {
    async load(server, requested) {
      const items = [];
      const missing = [];
      for (const { name } of requested) {
        if (!available.has(name)) {
          missing.push(name);
          continue;
        }
        const key = `${server}/${name}`;
        active.add(key);
        items.push({ kind: "tool", name: key, shown: available.get(name) });
      }
      return { items, missing, held: [] };
    },
    listLoaded: () => [...active],
    isLoaded: (key) => active.has(key),
    unload: (key) => active.delete(key),
  };

  async function load(name) {
    const entry = await checkSaved();
    const parsed = readBelt(entry.text, "local");
    assert.equal(parsed.ok, true);
    const { items } = parsed.belt;
    let requested = items;
    if (name !== entry.name) {
      const group = items[1];
      const tools = group.tools.filter(
        (tool) => `${group.server}/${tool.name}` === name,
      );
      assert.equal(tools.length, 1);
      requested = [{ ...group, tools }];
    }
    return loadBelt(requested, {
      async prepare(item) {
        if (item.kind === "tool") return prepareTools(item, tools);
        return {
          ready: [{ kind: "skill", name: item.name, shown: review.shown }],
          failed: [],
          async release() {},
        };
      },
      async keepRest(failed, ready) {
        decisions.push(structuredClone({ failed, ready }));
        return true;
      },
      async score(ready) {
        const current = await state();
        const loads = { ...current.loads, [name]: ready };
        return describeScore(
          scoreSession({ ...current, loads }, { totalContext: 10000 }),
          {
            estimate: true,
            personPresent: true,
          },
        );
      },
      async confirmScore() {
        assert.fail("Unexpected score confirmation");
      },
    });
  }

  async function reopen() {
    const backend = {
      load,
      async unload(items) {
        cleanup.push(structuredClone(items));
        for (const item of items) {
          if (item.kind === "tool") tools.unload(`${item.server}/${item.name}`);
        }
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return { content: [{ type: "text", text: `ran ${server}/${name}` }] };
      },
      async readSkill(name) {
        calls.push(["readSkill", name]);
        return "Check each draft";
      },
    };
    const server = await createServer({ root, sessionId, backend });
    let id = 0;
    return async (name, args, denied = false) => {
      const response = await server.handle({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { name, arguments: args },
      });
      await checkSaved();
      assert.equal(response.error, undefined);
      const result = response.result;
      const value = result.content[0].text;
      if (denied) {
        assert.equal(result.isError, true);
        assert.equal(value, `${args.name} is not loaded`);
        return;
      }
      assert.equal(result.isError, undefined, value);
      return name === "load" || name === "unload" ? JSON.parse(value) : value;
    };
  }

  async function checkAccess(call, loads) {
    assert.deepEqual((await state()).loads, loads);
    assert.deepEqual(calls, []);
    const expected = [];
    const members = Object.values(loads).flat();
    for (const tool of [list, preview]) {
      const name = `notes/${tool.name}`;
      const allowed = members.some(
        (item) => item.kind === "tool" && item.name === tool.name,
      );
      assert.equal(active.has(name), allowed, name);
      const result = await call(
        "run_tool",
        { name, arguments: { draft: 7 } },
        !allowed,
      );
      if (allowed) {
        assert.equal(result, `ran ${name}`);
        expected.push(["runTool", "notes", tool.name, { draft: 7 }]);
      }
    }
    const allowed = members.some((item) => item.kind === "skill");
    const instructions = await call("read_skill", { name: "review" }, !allowed);
    if (allowed) {
      assert.equal(instructions, "Check each draft");
      expected.push(["readSkill", "review"]);
    }
    assert.deepEqual(calls, expected);
    calls.length = 0;
    assert.deepEqual((await state()).loads, loads);
  }

  await checkSaved();
  const call = await reopen();
  const partial = await call("load", { name: "drafts" });
  assert.equal(partial.status, "loaded");
  assert.deepEqual(partial.failures, previewFailure);
  assert.deepEqual(partial.items, [review, { ...list, name: "notes/list" }]);
  assert.deepEqual(decisions, [
    { failed: previewFailure, ready: subset.drafts },
  ]);
  await checkAccess(call, subset);

  const before = await state();
  const refused = await call("load", { name: "notes/preview" });
  assert.equal(refused.status, "refused");
  assert.deepEqual(refused.failures, previewFailure);
  assert.deepEqual(await state(), before);
  assert.deepEqual([...active], ["notes/list"]);
  await checkAccess(call, subset);

  available.set("preview", preview.shown);
  const recovered = await call("load", { name: "notes/preview" });
  assert.equal(recovered.status, "loaded");
  assert.deepEqual(recovered.failures, []);
  assert.deepEqual(recovered.items, [{ ...preview, name: "notes/preview" }]);
  assert.equal(decisions.length, 1);
  assert.deepEqual(cleanup, []);
  await checkAccess(call, { ...subset, ...independent });

  return { call, reopen, checkAccess, cleanup };
}

for (const { first, last, removed, remaining, names } of [
  {
    first: "drafts",
    last: "tool:notes/preview",
    removed: [review, list],
    remaining: independent,
    names: ["notes/preview"],
  },
  {
    first: "tool:notes/preview",
    last: "drafts",
    removed: [preview],
    remaining: subset,
    names: ["notes/list", "review"],
  },
]) {
  test(`after recovering notes/preview separately, unload ${first} then ${last}`, async (t) => {
    const { call, reopen, checkAccess, cleanup } = await recoverTool(t);
    const result = await call("unload", { name: first });
    assert.equal(result.unloaded, first);
    assert.deepEqual(result.loads, remaining);
    assert.deepEqual(result.stillLoaded, names);
    assert.deepEqual(result.sharedKept, []);
    assert.deepEqual(cleanup, [removed]);
    await checkAccess(call, remaining);

    const reopened = await reopen();
    await checkAccess(reopened, remaining);
    const final = await reopened("unload", { name: last });
    assert.equal(final.unloaded, last);
    assert.deepEqual(final.loads, {});
    assert.deepEqual(final.stillLoaded, []);
    assert.deepEqual(cleanup, [removed, Object.values(remaining).flat()]);
    await checkAccess(await reopen(), {});
  });
}

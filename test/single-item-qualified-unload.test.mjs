import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const beltName = "mixed-collision";

const beltYaml = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.0.0",
  "description: Synthetic mixed belt with two servers and a skill sharing a short name.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - test qualified single-item unload",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: lookup",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/lookup",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha-tools@1.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"b".repeat(64)}`,
  "      - name: status",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta-tools@1.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"d".repeat(64)}`,
  "",
].join("\n");

const allExpectedKeys = [
  "skill:lookup",
  "tool:alpha/lookup",
  "tool:alpha/status",
  "tool:beta/lookup",
];

function beltItemsToLoadedItems(belt) {
  const items = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      items.push({
        kind: "skill",
        name: item.name,
        shown: `skill ${item.name}: Synthetic skill instructions`,
      });
    } else {
      for (const tool of item.tools) {
        items.push({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: `tool ${item.server}/${tool.name}: Synthetic tool description`,
        });
      }
    }
  }
  return items;
}

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

function makeFixtureBackend(beltPath) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic search result";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name !== beltName) {
          return { status: "refused", message: `${name} is not in fixture` };
        }
        const text = await readFile(beltPath, "utf8");
        const parsed = readBelt(text, "local");
        if (!parsed.ok) {
          return { status: "refused", message: `${name} is unreadable` };
        }
        return {
          status: "loaded",
          items: beltItemsToLoadedItems(parsed.belt),
        };
      },
      async unload(items) {
        unloaded.push(items.map((item) => itemKey(item)));
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `ran ${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `synthetic skill ${name}`;
      },
      async status(state) {
        const names = Object.keys(state.loads);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

async function callTool(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await callTool(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

function keysInLoad(state, name) {
  return (state.loads[name] ?? []).map((item) => itemKey(item));
}

test("planUnload requires clarification for ambiguous short name and matches each explicit selector", async (t) => {
  const fixtureRoot = await makeTempDir(t, "qualified-unload-fixture-");
  const sessionRoot = await makeTempDir(t, "qualified-unload-session-");
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  await writeFile(beltPath, beltYaml, "utf8");

  const parsed = readBelt(await readFile(beltPath, "utf8"), "local");
  assert.equal(parsed.ok, true);
  const items = beltItemsToLoadedItems(parsed.belt);

  const session = await openSession(sessionRoot, "planner-session");
  session.state.loads[beltName] = items;
  session.state.inContext = {
    "skill:lookup": { kind: "skill", name: "lookup", tokens: 12 },
    "tool:alpha/lookup": { kind: "tool", name: "alpha/lookup", tokens: 8 },
    "tool:alpha/status": { kind: "tool", name: "alpha/status", tokens: 4 },
    "tool:beta/lookup": { kind: "tool", name: "beta/lookup", tokens: 9 },
  };
  await session.save();

  const snapshot = structuredClone(session.state);

  assert.throws(
    () => planUnload(session.state, "lookup"),
    (error) => {
      assert.match(error.message, /lookup is ambiguous/);
      assert.match(
        error.message,
        /skill:lookup, tool:alpha\/lookup, tool:beta\/lookup/,
      );
      assert.match(error.message, /Use an exact name\./);
      return true;
    },
  );
  assert.deepEqual(session.state, snapshot);

  const cases = [
    {
      selector: "skill:lookup",
      removedKey: "skill:lookup",
      remainingKeys: [
        "tool:alpha/lookup",
        "tool:alpha/status",
        "tool:beta/lookup",
      ],
      stillLoaded: ["alpha/lookup", "alpha/status", "beta/lookup"],
      staysInContext: [{ name: "lookup", kind: "skill", tokens: 12 }],
    },
    {
      selector: "tool:alpha/lookup",
      removedKey: "tool:alpha/lookup",
      remainingKeys: ["skill:lookup", "tool:alpha/status", "tool:beta/lookup"],
      stillLoaded: ["alpha/status", "beta/lookup", "lookup"],
      staysInContext: [{ name: "alpha/lookup", kind: "tool", tokens: 8 }],
    },
    {
      selector: "alpha/lookup",
      removedKey: "tool:alpha/lookup",
      remainingKeys: ["skill:lookup", "tool:alpha/status", "tool:beta/lookup"],
      stillLoaded: ["alpha/status", "beta/lookup", "lookup"],
      staysInContext: [{ name: "alpha/lookup", kind: "tool", tokens: 8 }],
    },
    {
      selector: "tool:beta/lookup",
      removedKey: "tool:beta/lookup",
      remainingKeys: ["skill:lookup", "tool:alpha/lookup", "tool:alpha/status"],
      stillLoaded: ["alpha/lookup", "alpha/status", "lookup"],
      staysInContext: [{ name: "beta/lookup", kind: "tool", tokens: 9 }],
    },
    {
      selector: "beta/lookup",
      removedKey: "tool:beta/lookup",
      remainingKeys: ["skill:lookup", "tool:alpha/lookup", "tool:alpha/status"],
      stillLoaded: ["alpha/lookup", "alpha/status", "lookup"],
      staysInContext: [{ name: "beta/lookup", kind: "tool", tokens: 9 }],
    },
  ];

  for (const entry of cases) {
    const plan = planUnload(session.state, entry.selector);
    assert.deepEqual(
      plan.removed.map((item) => itemKey(item)),
      [entry.removedKey],
      entry.selector,
    );
    assert.deepEqual(
      keysInLoad(plan, beltName),
      entry.remainingKeys,
      entry.selector,
    );
    assert.deepEqual(plan.stillLoaded, entry.stillLoaded, entry.selector);
    assert.deepEqual(plan.sharedKept, [], entry.selector);
    assert.deepEqual(plan.staysInContext, entry.staysInContext, entry.selector);
    assert.deepEqual(session.state, snapshot, entry.selector);
  }
});

test("remove one qualified tool, persist, reopen, exercise survivors, keep belt file unchanged, then unload reduced belt", async (t) => {
  const fixtureRoot = await makeTempDir(t, "qualified-unload-fixture-");
  const sessionRoot = await makeTempDir(t, "qualified-unload-session-");
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  await writeFile(beltPath, beltYaml, "utf8");
  const beltBytesBefore = await readFile(beltPath);

  const firstBackend = makeFixtureBackend(beltPath);
  const firstServer = await createServer({
    backend: firstBackend.value,
    root: sessionRoot,
    sessionId: "qualified-session-tool",
  });

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) =>
      item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
    ),
    allExpectedKeys,
  );

  // Ambiguous unload and tool run are refused without side effects.
  const ambiguousUnload = await callTool(firstServer, "unload", {
    name: "lookup",
  });
  assert.equal(ambiguousUnload.isError, true);
  assert.match(ambiguousUnload.content[0].text, /ambiguous/i);
  assert.match(
    ambiguousUnload.content[0].text,
    /skill:lookup, tool:alpha\/lookup, tool:beta\/lookup/,
  );

  const ambiguousRun = await callTool(firstServer, "run_tool", {
    name: "lookup",
    arguments: {},
  });
  assert.equal(ambiguousRun.isError, true);
  assert.match(ambiguousRun.content[0].text, /ambiguous/i);
  assert.deepEqual(firstBackend.unloaded, []);
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "runTool"),
    [],
  );

  // Remove only tool:alpha/lookup.
  const removedOne = await callJson(firstServer, "unload", {
    name: "tool:alpha/lookup",
  });
  assert.equal(removedOne.unloaded, "tool:alpha/lookup");
  assert.deepEqual(removedOne.sharedKept, []);
  assert.deepEqual(removedOne.stillLoaded, [
    "alpha/status",
    "beta/lookup",
    "lookup",
  ]);
  assert.deepEqual(keysInLoad(removedOne, beltName), [
    "skill:lookup",
    "tool:alpha/status",
    "tool:beta/lookup",
  ]);
  assert.deepEqual(firstBackend.unloaded, [["tool:alpha/lookup"]]);

  // Reopen the session with fresh synthetic callbacks.
  const reopenedBackend = makeFixtureBackend(beltPath);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root: sessionRoot,
    sessionId: "qualified-session-tool",
  });

  // Removed tool stays unavailable.
  const refusedRemoved = await callTool(reopenedServer, "run_tool", {
    name: "alpha/lookup",
    arguments: { key: "gone" },
  });
  assert.equal(refusedRemoved.isError, true);
  assert.match(refusedRemoved.content[0].text, /not loaded/i);
  assert.deepEqual(reopenedBackend.calls, []);

  // Unqualified unload is still ambiguous between skill:lookup and tool:beta/lookup.
  const stillAmbiguousUnload = await callTool(reopenedServer, "unload", {
    name: "lookup",
  });
  assert.equal(stillAmbiguousUnload.isError, true);
  assert.match(
    stillAmbiguousUnload.content[0].text,
    /skill:lookup, tool:beta\/lookup/,
  );
  assert.deepEqual(reopenedBackend.unloaded, []);

  // Surviving items remain callable through synthetic callbacks.
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "alpha/status",
      arguments: {},
    }),
    "ran alpha/status",
  );
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "beta/lookup",
      arguments: { key: "surviving" },
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", {
      name: "lookup",
    }),
    "synthetic skill lookup",
  );
  assert.deepEqual(reopenedBackend.calls, [
    ["runTool", "alpha", "status", {}],
    ["runTool", "beta", "lookup", { key: "surviving" }],
    ["readSkill", "lookup", undefined],
  ]);

  const reopenedSession = await openSession(
    sessionRoot,
    "qualified-session-tool",
  );
  assert.deepEqual(keysInLoad(reopenedSession.state, beltName), [
    "skill:lookup",
    "tool:alpha/status",
    "tool:beta/lookup",
  ]);

  // Original belt definition remains byte-for-byte unchanged.
  assert.deepEqual(await readFile(beltPath), beltBytesBefore);

  // Later whole-belt unload handles only the reduced membership.
  const unloadedBelt = await callJson(reopenedServer, "unload", {
    name: beltName,
  });
  assert.equal(unloadedBelt.unloaded, beltName);
  assert.deepEqual(unloadedBelt.loads, {});
  assert.deepEqual(unloadedBelt.stillLoaded, []);
  assert.deepEqual(unloadedBelt.sharedKept, []);
  assert.deepEqual(reopenedBackend.unloaded, [
    ["skill:lookup", "tool:alpha/status", "tool:beta/lookup"],
  ]);

  const afterBeltUnload = await openSession(
    sessionRoot,
    "qualified-session-tool",
  );
  assert.deepEqual(afterBeltUnload.state.loads, {});

  const refusedAfterUnload = await callTool(reopenedServer, "run_tool", {
    name: "beta/lookup",
    arguments: {},
  });
  assert.equal(refusedAfterUnload.isError, true);
  assert.match(refusedAfterUnload.content[0].text, /not loaded/i);

  const refusedSkillAfterUnload = await callTool(reopenedServer, "read_skill", {
    name: "lookup",
  });
  assert.equal(refusedSkillAfterUnload.isError, true);
  assert.match(refusedSkillAfterUnload.content[0].text, /not loaded/i);

  // Still byte-for-byte unchanged after whole-belt unload.
  assert.deepEqual(await readFile(beltPath), beltBytesBefore);
});

test("remove colliding skill by qualified selector, reopen, exercise both tools, then unload reduced belt", async (t) => {
  const fixtureRoot = await makeTempDir(t, "qualified-unload-fixture-");
  const sessionRoot = await makeTempDir(t, "qualified-unload-session-");
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  await writeFile(beltPath, beltYaml, "utf8");
  const beltBytesBefore = await readFile(beltPath);

  const firstBackend = makeFixtureBackend(beltPath);
  const firstServer = await createServer({
    backend: firstBackend.value,
    root: sessionRoot,
    sessionId: "qualified-session-skill",
  });

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");

  const removedSkill = await callJson(firstServer, "unload", {
    name: "skill:lookup",
  });
  assert.equal(removedSkill.unloaded, "skill:lookup");
  assert.deepEqual(removedSkill.stillLoaded, [
    "alpha/lookup",
    "alpha/status",
    "beta/lookup",
  ]);
  assert.deepEqual(firstBackend.unloaded, [["skill:lookup"]]);

  const reopenedBackend = makeFixtureBackend(beltPath);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root: sessionRoot,
    sessionId: "qualified-session-skill",
  });

  const refusedSkill = await callTool(reopenedServer, "read_skill", {
    name: "lookup",
  });
  assert.equal(refusedSkill.isError, true);
  assert.match(refusedSkill.content[0].text, /not loaded/i);

  // Both same-named tools remain loaded, so unqualified lookup is still ambiguous.
  const stillAmbiguousRun = await callTool(reopenedServer, "run_tool", {
    name: "lookup",
    arguments: {},
  });
  assert.equal(stillAmbiguousRun.isError, true);
  assert.match(stillAmbiguousRun.content[0].text, /ambiguous/i);

  const stillAmbiguousUnload = await callTool(reopenedServer, "unload", {
    name: "lookup",
  });
  assert.equal(stillAmbiguousUnload.isError, true);
  assert.match(
    stillAmbiguousUnload.content[0].text,
    /tool:alpha\/lookup, tool:beta\/lookup/,
  );

  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "alpha/lookup",
      arguments: { side: "alpha" },
    }),
    "ran alpha/lookup",
  );
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "beta/lookup",
      arguments: { side: "beta" },
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "alpha/status",
      arguments: {},
    }),
    "ran alpha/status",
  );
  assert.deepEqual(reopenedBackend.calls, [
    ["runTool", "alpha", "lookup", { side: "alpha" }],
    ["runTool", "beta", "lookup", { side: "beta" }],
    ["runTool", "alpha", "status", {}],
  ]);

  const unloadedBelt = await callJson(reopenedServer, "unload", {
    name: beltName,
  });
  assert.deepEqual(unloadedBelt.loads, {});
  assert.deepEqual(unloadedBelt.stillLoaded, []);
  assert.deepEqual(reopenedBackend.unloaded, [
    ["tool:alpha/lookup", "tool:alpha/status", "tool:beta/lookup"],
  ]);

  assert.deepEqual(await readFile(beltPath), beltBytesBefore);
});

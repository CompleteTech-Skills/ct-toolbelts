import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

test("estimated delivery matches retained session text after reads and unload", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "estimate-delivery-parity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const summary = "skill notes: Ω";
  const instructions = "A🧭";
  const referenceOne = "éab";
  const referenceTwo = "中x";
  const toolOne = "🛠abc";
  const toolTwo = "Ωxy";
  const skill = { kind: "skill", name: "notes", shown: summary };
  const firstTool = {
    kind: "tool",
    server: "alpha",
    name: "lookup",
    shown: toolOne,
  };
  const secondTool = {
    kind: "tool",
    server: "beta",
    name: "lookup",
    shown: toolTwo,
  };
  const backend = {
    async search() {
      return "";
    },
    async load() {
      return { status: "loaded", items: [skill, firstTool, secondTool] };
    },
    async runTool() {
      throw new Error("tool execution is outside this accounting test");
    },
    async readSkill(_name, file) {
      if (file === undefined) return instructions;
      if (file === "references/one.txt") return referenceOne;
      if (file === "references/two.txt") return referenceTwo;
      throw new Error("file is not shipped");
    },
    async status() {
      return "";
    },
  };

  const sessionId = "synthetic-estimate-delivery-session";
  const server = await createServer({ backend, root, sessionId });
  let requestId = 0;
  const call = async (name, args = {}) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++requestId,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(response.error, undefined);
    return response.result;
  };
  const parsed = async (name, args) =>
    JSON.parse((await call(name, args)).content[0].text);
  const usageEvents = [
    { kind: "skill", name: "notes", event: "loaded", text: summary },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      text: toolOne,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      text: toolTwo,
    },
  ];

  const loaded = await parsed("load", { name: "notes-and-tools" });
  assert.deepEqual(
    loaded.items.map(({ kind, name, server }) => ({ kind, name, server })),
    [
      { kind: "skill", name: "notes", server: undefined },
      { kind: "tool", name: "alpha/lookup", server: "alpha" },
      { kind: "tool", name: "beta/lookup", server: "beta" },
    ],
  );

  const assertParity = async (expectedSkillTokens) => {
    const state = (await openSession(root, sessionId)).state;
    const usage = contextUsage({ events: usageEvents });
    assert.equal(usage.basis, "estimated");
    assert.deepEqual(
      usage.items.map(
        ({ kind, name, serverId, tokens, loaded, inContext }) => ({
          key: kind === "skill" ? `skill:${name}` : `tool:${serverId}/${name}`,
          tokens,
          loaded,
          inContext,
        }),
      ),
      [
        {
          key: "skill:notes",
          tokens: expectedSkillTokens,
          loaded: Object.values(state.loads)
            .flat()
            .some((item) => item.kind === "skill"),
          inContext: true,
        },
        {
          key: "tool:alpha/lookup",
          tokens: 1,
          loaded: Object.values(state.loads)
            .flat()
            .some((item) => item.kind === "tool" && item.server === "alpha"),
          inContext: true,
        },
        {
          key: "tool:beta/lookup",
          tokens: 1,
          loaded: Object.values(state.loads)
            .flat()
            .some((item) => item.kind === "tool" && item.server === "beta"),
          inContext: true,
        },
      ],
    );
    assert.equal(state.inContext["skill:notes"].tokens, expectedSkillTokens);
    assert.equal(
      state.inContext["tool:alpha/lookup"].tokens,
      estimateItemSize(toolOne),
    );
    assert.equal(
      state.inContext["tool:beta/lookup"].tokens,
      estimateItemSize(toolTwo),
    );
    return state;
  };

  assert.equal([...summary].length, 14);
  assert.equal([...instructions].length, 2);
  assert.equal([...referenceOne].length, 3);
  assert.equal([...referenceTwo].length, 2);
  assert.equal([...toolOne].length, 4);
  assert.equal([...toolTwo].length, 3);
  assert.equal(estimateItemSize(summary), 4);
  assert.equal(estimateItemSize(toolOne), 1);
  assert.equal(estimateItemSize(toolTwo), 1);
  assert.equal(
    estimateItemSize(summary) +
      estimateItemSize(instructions) +
      estimateItemSize(referenceOne) +
      estimateItemSize(referenceTwo),
    7,
  );
  assert.equal(
    estimateItemSize(summary + instructions + referenceOne + referenceTwo),
    6,
  );
  let state = await assertParity(4);
  assert.equal(
    Object.keys(state.loads).length,
    1,
    "loaded entries are available actions",
  );

  const failedRead = await call("read_skill", {
    name: "notes",
    file: "references/missing.txt",
  });
  assert.equal(failedRead.isError, true);
  assert.equal(
    (await openSession(root, sessionId)).state.inContext["skill:notes"].tokens,
    4,
  );
  state = await assertParity(4);

  assert.equal(
    (await call("read_skill", { name: "notes" })).content[0].text,
    instructions,
  );
  usageEvents.push({
    kind: "skill",
    name: "notes",
    event: "instructions-read",
    text: instructions,
    textMode: "additional",
    part: "instructions",
  });
  state = await assertParity(4);
  assert.equal(state.inContext["skill:notes"].tokens, 4);

  assert.equal(
    (await call("read_skill", { name: "notes", file: "references/one.txt" }))
      .content[0].text,
    referenceOne,
  );
  usageEvents.push({
    kind: "skill",
    name: "notes",
    event: "instructions-read",
    text: referenceOne,
    textMode: "additional",
    part: "file:references/one.txt",
  });
  await assertParity(5);

  assert.equal(
    (await call("read_skill", { name: "notes", file: "references/two.txt" }))
      .content[0].text,
    referenceTwo,
  );
  usageEvents.push({
    kind: "skill",
    name: "notes",
    event: "instructions-read",
    text: referenceTwo,
    textMode: "additional",
    part: "file:references/two.txt",
  });
  state = await assertParity(6);
  assert.equal(state.inContext["skill:notes"].tokens, 6);

  assert.equal(
    (await call("read_skill", { name: "notes", file: "references/one.txt" }))
      .content[0].text,
    referenceOne,
  );
  usageEvents.push({
    kind: "skill",
    name: "notes",
    event: "instructions-read",
    text: referenceOne,
    textMode: "additional",
    part: "file:references/one.txt",
  });
  state = await assertParity(6);
  assert.equal(
    state.inContext["skill:notes"].tokens,
    6,
    "repeated reads add no retained text",
  );

  const unloaded = await parsed("unload", { name: "notes-and-tools" });
  assert.deepEqual(
    unloaded.staysInContext.map(({ name, kind }) => ({ name, kind })),
    [
      { name: "notes", kind: "skill" },
      { name: "alpha/lookup", kind: "tool" },
      { name: "beta/lookup", kind: "tool" },
    ],
  );
  usageEvents.push(
    { kind: "skill", name: "notes", event: "unloaded" },
    { kind: "tool", serverId: "alpha", name: "lookup", event: "unloaded" },
    { kind: "tool", serverId: "beta", name: "lookup", event: "unloaded" },
  );
  state = await assertParity(6);
  assert.deepEqual(
    state.loads,
    {},
    "unloaded items are no longer available actions",
  );
  assert.equal(
    state.inContext["skill:notes"].tokens,
    6,
    "unload retains estimated text",
  );
});

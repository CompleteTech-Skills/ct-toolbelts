import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const sharedToolA = {
  kind: "tool",
  server: "srv-a",
  name: "render",
  shown: "tool render(text): Renders text with backend A",
};

const sharedSkillA = {
  kind: "skill",
  name: "shared-guide-a",
  shown: "skill shared-guide-a: Shared guidance A",
};

const sharedToolB = {
  kind: "tool",
  server: "srv-b",
  name: "render",
  shown: "tool render(text): Renders text with backend B",
};

const sharedSkillB = {
  kind: "skill",
  name: "shared-guide-b",
  shown: "skill shared-guide-b: Shared guidance B",
};

const uniqueToolAlpha = {
  kind: "tool",
  server: "only-a",
  name: "render",
  shown: "tool render(text): Renders text with alpha-only backend",
};

const uniqueSkillAlpha = {
  kind: "skill",
  name: "alpha-notes",
  shown: "skill alpha-notes: Alpha-only guidance",
};

const uniqueToolBeta = {
  kind: "tool",
  server: "only-b",
  name: "render",
  shown: "tool render(text): Renders text with beta-only backend",
};

const uniqueSkillBeta = {
  kind: "skill",
  name: "beta-notes",
  shown: "skill beta-notes: Beta-only guidance",
};

const belts = new Map([
  ["shared-a", [sharedToolA, sharedSkillA]],
  ["shared-b", [sharedToolB, sharedSkillB]],
  ["unique-alpha", [uniqueToolAlpha, uniqueSkillAlpha]],
  ["unique-beta", [uniqueToolBeta, uniqueSkillBeta]],
]);

const skillTexts = new Map([
  ["shared-guide-a", "Inert guidance from shared-guide-a."],
  ["shared-guide-b", "Inert guidance from shared-guide-b."],
  ["alpha-notes", "Inert guidance from alpha-notes."],
  ["beta-notes", "Inert guidance from beta-notes."],
]);

const expectedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function canonicalItemId(item) {
  return item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;
}

function makeSyntheticBackend(label) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    backend: {
      async search(args) {
        calls.push([label, "search", args.query]);
        return `Synthetic results for ${String(args.query)}: shared-a, shared-b`;
      },
      async load(name) {
        calls.push([label, "load", name]);
        const items = belts.get(name);
        if (!items) {
          return {
            status: "refused",
            message: `Unknown synthetic belt: ${name}`,
          };
        }
        return {
          status: "loaded",
          items: structuredClone(items),
        };
      },
      async unload(items) {
        unloaded.push(items.map(canonicalItemId).sort());
      },
      async runTool(server, name, args) {
        calls.push([label, "runTool", `${server}/${name}`, args]);
        return {
          content: [
            {
              type: "text",
              text: `${server}/${name}:${String(args.text ?? "")}`,
            },
          ],
        };
      },
      async readSkill(name, file) {
        calls.push([label, "readSkill", name, file]);
        const text = skillTexts.get(name);
        assert.ok(text, `unexpected skill read: ${name}`);
        return file ? `${text} [${file}]` : text;
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
      async lookUpTool() {
        throw new Error("lookUpTool should not be called");
      },
      async runScript() {
        throw new Error("runScript should not be called");
      },
    },
  };
}

let nextRequestId = 0;

async function send(server, method, params) {
  const id = `req-${++nextRequestId}`;
  const message =
    params === undefined
      ? { jsonrpc: "2.0", id, method }
      : { jsonrpc: "2.0", id, method, params };
  const response = await server.handle(message);
  assert.ok(response);
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

async function callTool(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
}

function textOf(response) {
  return response.result.content[0].text;
}

function assertOkTool(response) {
  assert.equal(response.result.isError, undefined);
  return textOf(response);
}

function assertNotLoaded(response, target) {
  assert.equal(response.result.isError, true);
  assert.equal(textOf(response), `${target} is not loaded`);
}

function assertAmbiguousTool(response, bareName, expectedCandidates) {
  assert.equal(response.result.isError, true);
  const text = textOf(response);
  const prefix = `${bareName} is ambiguous; loaded tool candidates: `;
  assert.ok(text.startsWith(prefix), `unexpected ambiguity message: ${text}`);
  const actualCandidates = text.slice(prefix.length).split(", ").sort();
  assert.deepEqual(actualCandidates, [...expectedCandidates].sort());
}

function assertInitialize(response) {
  const { result } = response;
  assert.equal(result.capabilities.tools.listChanged, false);
  assert.equal(result.instructions, serverInstructions);
  assert.ok(result.instructions.length > 0);
  assert.ok([...result.instructions].length <= 250);
  assert.doesNotMatch(result.instructions, /[\r\n]/);
}

async function assertSixToolsUnchanged(server, expectedTools) {
  const response = await send(server, "tools/list");
  const { tools } = response.result;
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    expectedToolNames,
  );
  assert.deepEqual(tools, expectedTools);
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool.description]),
    expectedTools.map((tool) => [tool.name, tool.description]),
  );
}

async function readPersistedIdentities(root, sessionId) {
  const session = await openSession(root, sessionId);
  const loadNames = Object.keys(session.state.loads).sort();
  const itemIds = Object.values(session.state.loads)
    .flat()
    .map(canonicalItemId)
    .sort();
  const inContextKeys = Object.keys(session.state.inContext).sort();
  return { loadNames, itemIds, inContextKeys };
}

test("six ordinary MCP tools keep persisted identities and descriptions stable across load order and reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-restart-load-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;

  const alphaId = "session-alpha";
  const betaId = "session-beta";

  // Phase 1: open two separate sessions and load the mixed inventory in opposite orders.
  const alphaBackend1 = makeSyntheticBackend("alpha-1");
  const betaBackend1 = makeSyntheticBackend("beta-1");

  const alpha1 = await createServer({
    backend: alphaBackend1.backend,
    root,
    sessionId: alphaId,
    codeMode: false,
  });
  const beta1 = await createServer({
    backend: betaBackend1.backend,
    root,
    sessionId: betaId,
    codeMode: false,
  });

  assertInitialize(await send(alpha1, "initialize", {}));
  assertInitialize(await send(beta1, "initialize", {}));
  await assertSixToolsUnchanged(alpha1, expectedTools);
  await assertSixToolsUnchanged(beta1, expectedTools);

  assert.equal(
    assertOkTool(await callTool(alpha1, "search", { query: "render" })),
    "Synthetic results for render: shared-a, shared-b",
  );
  assert.equal(
    assertOkTool(await callTool(beta1, "search", { query: "render" })),
    "Synthetic results for render: shared-a, shared-b",
  );

  // Alpha loads shared-a, then shared-b, then unique-alpha.
  for (const beltName of ["shared-a", "shared-b", "unique-alpha"]) {
    const reply = JSON.parse(
      assertOkTool(await callTool(alpha1, "load", { name: beltName })),
    );
    assert.equal(reply.status, "loaded");
    await assertSixToolsUnchanged(alpha1, expectedTools);
  }

  // Beta loads unique-beta, then shared-b, then shared-a.
  for (const beltName of ["unique-beta", "shared-b", "shared-a"]) {
    const reply = JSON.parse(
      assertOkTool(await callTool(beta1, "load", { name: beltName })),
    );
    assert.equal(reply.status, "loaded");
    await assertSixToolsUnchanged(beta1, expectedTools);
  }

  // Compare persisted shared identities without requiring incidental storage order.
  const alphaPersisted1 = await readPersistedIdentities(root, alphaId);
  const betaPersisted1 = await readPersistedIdentities(root, betaId);

  assert.deepEqual(alphaPersisted1.loadNames, [
    "shared-a",
    "shared-b",
    "unique-alpha",
  ]);
  assert.deepEqual(betaPersisted1.loadNames, [
    "shared-a",
    "shared-b",
    "unique-beta",
  ]);
  assert.deepEqual(alphaPersisted1.itemIds, [
    "skill:alpha-notes",
    "skill:shared-guide-a",
    "skill:shared-guide-b",
    "tool:only-a/render",
    "tool:srv-a/render",
    "tool:srv-b/render",
  ]);
  assert.deepEqual(betaPersisted1.itemIds, [
    "skill:beta-notes",
    "skill:shared-guide-a",
    "skill:shared-guide-b",
    "tool:only-b/render",
    "tool:srv-a/render",
    "tool:srv-b/render",
  ]);

  // Shared subset matches exactly across load orders.
  const alphaSharedItems = alphaPersisted1.itemIds.filter(
    (id) => !id.includes("alpha") && !id.includes("only-a"),
  );
  const betaSharedItems = betaPersisted1.itemIds.filter(
    (id) => !id.includes("beta") && !id.includes("only-b"),
  );
  assert.deepEqual(alphaSharedItems, betaSharedItems);

  // Phase 2: reopen both sessions in reverse order (beta first, then alpha).
  const betaBackend2 = makeSyntheticBackend("beta-2");
  const alphaBackend2 = makeSyntheticBackend("alpha-2");

  const beta2 = await createServer({
    backend: betaBackend2.backend,
    root,
    sessionId: betaId,
    codeMode: false,
  });
  const alpha2 = await createServer({
    backend: alphaBackend2.backend,
    root,
    sessionId: alphaId,
    codeMode: false,
  });

  assertInitialize(await send(beta2, "initialize", {}));
  assertInitialize(await send(alpha2, "initialize", {}));
  await assertSixToolsUnchanged(beta2, expectedTools);
  await assertSixToolsUnchanged(alpha2, expectedTools);

  assert.equal(
    assertOkTool(await callTool(beta2, "status")),
    `Loaded: shared-a, shared-b, unique-beta\n${ownLine}`,
  );
  assert.equal(
    assertOkTool(await callTool(alpha2, "status")),
    `Loaded: shared-a, shared-b, unique-alpha\n${ownLine}`,
  );

  // Verify skill reads and qualified tool calls in beta2 against beta's history.
  for (const skill of ["shared-guide-a", "shared-guide-b", "beta-notes"]) {
    assert.equal(
      assertOkTool(await callTool(beta2, "read_skill", { name: skill })),
      skillTexts.get(skill),
    );
  }
  assertNotLoaded(
    await callTool(beta2, "read_skill", { name: "alpha-notes" }),
    "alpha-notes",
  );
  for (const qualified of ["srv-a/render", "srv-b/render", "only-b/render"]) {
    assert.equal(
      assertOkTool(
        await callTool(beta2, "run_tool", {
          name: qualified,
          arguments: { text: "beta-check" },
        }),
      ),
      `${qualified}:beta-check`,
    );
  }
  assertNotLoaded(
    await callTool(beta2, "run_tool", {
      name: "only-a/render",
      arguments: { text: "forbidden" },
    }),
    "only-a/render",
  );
  assertAmbiguousTool(
    await callTool(beta2, "run_tool", {
      name: "render",
      arguments: { text: "ambiguous" },
    }),
    "render",
    ["only-b/render", "srv-a/render", "srv-b/render"],
  );

  // Verify skill reads and qualified tool calls in alpha2 against alpha's history.
  for (const skill of ["shared-guide-a", "shared-guide-b", "alpha-notes"]) {
    assert.equal(
      assertOkTool(await callTool(alpha2, "read_skill", { name: skill })),
      skillTexts.get(skill),
    );
  }
  assertNotLoaded(
    await callTool(alpha2, "read_skill", { name: "beta-notes" }),
    "beta-notes",
  );
  for (const qualified of ["srv-a/render", "srv-b/render", "only-a/render"]) {
    assert.equal(
      assertOkTool(
        await callTool(alpha2, "run_tool", {
          name: qualified,
          arguments: { text: "alpha-check" },
        }),
      ),
      `${qualified}:alpha-check`,
    );
  }
  assertNotLoaded(
    await callTool(alpha2, "run_tool", {
      name: "only-b/render",
      arguments: { text: "forbidden" },
    }),
    "only-b/render",
  );
  assertAmbiguousTool(
    await callTool(alpha2, "run_tool", {
      name: "render",
      arguments: { text: "ambiguous" },
    }),
    "render",
    ["only-a/render", "srv-a/render", "srv-b/render"],
  );

  // Phase 3: unload one shared member (shared-a) in alpha only.
  const unloadReply = JSON.parse(
    assertOkTool(await callTool(alpha2, "unload", { name: "shared-a" })),
  );
  assert.equal(unloadReply.unloaded, "shared-a");
  assert.deepEqual([...unloadReply.stillLoaded].sort(), [
    "alpha-notes",
    "only-a/render",
    "shared-guide-b",
    "srv-b/render",
  ]);
  assert.deepEqual(Object.keys(unloadReply.loads).sort(), [
    "shared-b",
    "unique-alpha",
  ]);
  assert.deepEqual(alphaBackend2.unloaded, [
    ["skill:shared-guide-a", "tool:srv-a/render"],
  ]);
  assert.deepEqual(betaBackend2.unloaded, []);
  await assertSixToolsUnchanged(alpha2, expectedTools);
  await assertSixToolsUnchanged(beta2, expectedTools);

  // Phase 4: reopen both sessions again and verify isolation and unchanged descriptions.
  const betaBackend3 = makeSyntheticBackend("beta-3");
  const alphaBackend3 = makeSyntheticBackend("alpha-3");

  const beta3 = await createServer({
    backend: betaBackend3.backend,
    root,
    sessionId: betaId,
    codeMode: false,
  });
  const alpha3 = await createServer({
    backend: alphaBackend3.backend,
    root,
    sessionId: alphaId,
    codeMode: false,
  });

  assertInitialize(await send(beta3, "initialize", {}));
  assertInitialize(await send(alpha3, "initialize", {}));
  await assertSixToolsUnchanged(beta3, expectedTools);
  await assertSixToolsUnchanged(alpha3, expectedTools);

  // Alpha no longer resolves shared-a, but keeps shared-b and unique-alpha.
  assert.equal(
    assertOkTool(await callTool(alpha3, "status")),
    `Loaded: shared-b, unique-alpha\n${ownLine}`,
  );
  assertNotLoaded(
    await callTool(alpha3, "read_skill", { name: "shared-guide-a" }),
    "shared-guide-a",
  );
  assertNotLoaded(
    await callTool(alpha3, "run_tool", {
      name: "srv-a/render",
      arguments: { text: "after-unload" },
    }),
    "srv-a/render",
  );
  for (const skill of ["shared-guide-b", "alpha-notes"]) {
    assert.equal(
      assertOkTool(await callTool(alpha3, "read_skill", { name: skill })),
      skillTexts.get(skill),
    );
  }
  for (const qualified of ["srv-b/render", "only-a/render"]) {
    assert.equal(
      assertOkTool(
        await callTool(alpha3, "run_tool", {
          name: qualified,
          arguments: { text: "alpha-post" },
        }),
      ),
      `${qualified}:alpha-post`,
    );
  }
  assertAmbiguousTool(
    await callTool(alpha3, "run_tool", {
      name: "render",
      arguments: { text: "ambiguous-post" },
    }),
    "render",
    ["only-a/render", "srv-b/render"],
  );

  // Beta still resolves shared-a along with shared-b and unique-beta.
  assert.equal(
    assertOkTool(await callTool(beta3, "status")),
    `Loaded: shared-a, shared-b, unique-beta\n${ownLine}`,
  );
  for (const skill of ["shared-guide-a", "shared-guide-b", "beta-notes"]) {
    assert.equal(
      assertOkTool(await callTool(beta3, "read_skill", { name: skill })),
      skillTexts.get(skill),
    );
  }
  assertNotLoaded(
    await callTool(beta3, "read_skill", { name: "alpha-notes" }),
    "alpha-notes",
  );
  for (const qualified of ["srv-a/render", "srv-b/render", "only-b/render"]) {
    assert.equal(
      assertOkTool(
        await callTool(beta3, "run_tool", {
          name: qualified,
          arguments: { text: "beta-post" },
        }),
      ),
      `${qualified}:beta-post`,
    );
  }
  assertNotLoaded(
    await callTool(beta3, "run_tool", {
      name: "only-a/render",
      arguments: { text: "forbidden-post" },
    }),
    "only-a/render",
  );
  assertAmbiguousTool(
    await callTool(beta3, "run_tool", {
      name: "render",
      arguments: { text: "ambiguous-post" },
    }),
    "render",
    ["only-b/render", "srv-a/render", "srv-b/render"],
  );

  // Confirm persisted identities after the final reopen.
  const alphaPersisted3 = await readPersistedIdentities(root, alphaId);
  const betaPersisted3 = await readPersistedIdentities(root, betaId);

  assert.deepEqual(alphaPersisted3.loadNames, ["shared-b", "unique-alpha"]);
  assert.deepEqual(alphaPersisted3.itemIds, [
    "skill:alpha-notes",
    "skill:shared-guide-b",
    "tool:only-a/render",
    "tool:srv-b/render",
  ]);
  assert.deepEqual(betaPersisted3.loadNames, [
    "shared-a",
    "shared-b",
    "unique-beta",
  ]);
  assert.deepEqual(betaPersisted3.itemIds, [
    "skill:beta-notes",
    "skill:shared-guide-a",
    "skill:shared-guide-b",
    "tool:only-b/render",
    "tool:srv-a/render",
    "tool:srv-b/render",
  ]);

  // Verify the backend never received forbidden or unloaded calls.
  assert.deepEqual(
    alphaBackend3.calls.filter((call) => call[1] === "runTool"),
    [
      ["alpha-3", "runTool", "srv-b/render", { text: "alpha-post" }],
      ["alpha-3", "runTool", "only-a/render", { text: "alpha-post" }],
    ],
  );
  assert.deepEqual(
    betaBackend3.calls.filter((call) => call[1] === "runTool"),
    [
      ["beta-3", "runTool", "srv-a/render", { text: "beta-post" }],
      ["beta-3", "runTool", "srv-b/render", { text: "beta-post" }],
      ["beta-3", "runTool", "only-b/render", { text: "beta-post" }],
    ],
  );
});

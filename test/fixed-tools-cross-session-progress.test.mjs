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

const sharedBeltName = "shared-belt";
const guardTimeoutMs = 5_000;

const firstTool = {
  kind: "tool",
  server: "first",
  name: "alpha_tool",
  shown: "tool alpha_tool(): First session tool",
};

const firstSkill = {
  kind: "skill",
  name: "alpha-skill",
  shown: "skill alpha-skill: First session guide",
};

const secondTool = {
  kind: "tool",
  server: "second",
  name: "beta_tool",
  shown: "tool beta_tool(): Second session tool",
};

const secondSkill = {
  kind: "skill",
  name: "beta-skill",
  shown: "skill beta-skill: Second session guide",
};

const expectedNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const expectedAnnotations = [
  ["search", { readOnlyHint: true }],
  ["load", { destructiveHint: false }],
  ["unload", { destructiveHint: false }],
  ["run_tool", undefined],
  ["read_skill", { readOnlyHint: true }],
  ["status", { readOnlyHint: true }],
];

function createDeferred() {
  let resolve;
  let reject;
  let settled = false;
  const promise = new Promise((res, rej) => {
    resolve = (value) => {
      if (settled) return;
      settled = true;
      res(value);
    };
    reject = (error) => {
      if (settled) return;
      settled = true;
      rej(error);
    };
  });
  return {
    promise,
    resolve,
    reject,
    isSettled: () => settled,
  };
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function summarizeItem(item) {
  return item.kind === "tool"
    ? [item.kind, `${item.server}/${item.name}`]
    : [item.kind, item.name];
}

function makeControlledBackend({ onLoad, skillText }) {
  const calls = [];
  const statusSnapshots = [];
  return {
    calls,
    statusSnapshots,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        throw new Error("search should not be called");
      },
      async load(name) {
        calls.push(["load", name]);
        return onLoad(name);
      },
      async unload(items) {
        calls.push(["unload", items.map(summarizeItem)]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        throw new Error("runTool should not be called");
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return skillText(name, file);
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        statusSnapshots.push(names);
        calls.push(["status", names]);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
      async lookUpTool(args) {
        calls.push(["lookUpTool", args]);
        throw new Error("lookUpTool should not be called");
      },
      async runScript(args) {
        calls.push(["runScript", args]);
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

function assertInitialize(response) {
  const { result } = response;
  assert.equal(result.capabilities.tools.listChanged, false);
  assert.equal(result.instructions, serverInstructions);
  assert.ok(result.instructions.length > 0);
  assert.ok([...result.instructions].length <= 250);
  assert.doesNotMatch(result.instructions, /[\r\n]/);
}

async function assertAdvertisedTools(server, expectedTools) {
  const response = await send(server, "tools/list");
  const { tools } = response.result;
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    expectedNames,
  );
  assert.deepEqual(tools, expectedTools);
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool.annotations]),
    expectedAnnotations,
  );
}

const outcomes = [
  {
    name: "loaded",
    reply: {
      status: "loaded",
      items: [firstTool, firstSkill],
    },
    firstExpectedLoads: [sharedBeltName],
    firstSkillLoaded: true,
  },
  {
    name: "refused",
    reply: {
      status: "refused",
      message: "Approval was refused for first session.",
    },
    firstExpectedLoads: [],
    firstSkillLoaded: false,
  },
  {
    name: "waiting",
    reply: {
      status: "waiting",
      message: "Waiting for approval in first session.",
    },
    firstExpectedLoads: [],
    firstSkillLoaded: false,
  },
];

for (const outcome of outcomes) {
  test(`slow load in first session leaves second usable before resolving as ${outcome.name}`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), `fixed-tools-cross-${outcome.name}-`)),
    );
    t.after(() => rm(root, { recursive: true, force: true }));

    const expectedTools = structuredClone(fixedTools(false));
    const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
    const firstSessionId = `first-session-${outcome.name}`;
    const secondSessionId = `second-session-${outcome.name}`;

    const firstLoadEntered = createDeferred();
    const firstLoadGate = createDeferred();
    t.after(() => {
      if (!firstLoadGate.isSettled()) {
        firstLoadGate.resolve({
          status: "refused",
          message: "Test cleanup released pending load.",
        });
      }
    });

    const firstBackend = makeControlledBackend({
      async onLoad(name) {
        assert.equal(name, sharedBeltName);
        firstLoadEntered.resolve();
        return firstLoadGate.promise;
      },
      async skillText(name) {
        assert.equal(name, firstSkill.name);
        return "First session skill instructions.";
      },
    });

    const secondBackend = makeControlledBackend({
      async onLoad(name) {
        assert.equal(name, sharedBeltName);
        return {
          status: "loaded",
          items: [secondTool, secondSkill],
        };
      },
      async skillText(name) {
        assert.equal(name, secondSkill.name);
        return "Second session skill instructions.";
      },
    });

    const firstServer = await createServer({
      backend: firstBackend.backend,
      root,
      sessionId: firstSessionId,
      codeMode: false,
    });
    const secondServer = await createServer({
      backend: secondBackend.backend,
      root,
      sessionId: secondSessionId,
      codeMode: false,
    });

    assertInitialize(await send(firstServer, "initialize", {}));
    assertInitialize(await send(secondServer, "initialize", {}));
    await assertAdvertisedTools(firstServer, expectedTools);
    await assertAdvertisedTools(secondServer, expectedTools);

    let firstLoadSettled = false;
    const firstLoadPromise = callTool(firstServer, "load", {
      name: sharedBeltName,
    }).finally(() => {
      firstLoadSettled = true;
    });

    await withTimeout(
      firstLoadEntered.promise,
      guardTimeoutMs,
      "first backend load to start",
    );
    assert.equal(firstLoadSettled, false);
    assert.deepEqual(firstBackend.calls, [["load", sharedBeltName]]);

    // While the first load is held, the second session loads the same belt name
    // with different contents, inspects status, reads its skill, and unloads.
    const secondLoadPayload = JSON.parse(
      assertOkTool(
        await callTool(secondServer, "load", { name: sharedBeltName }),
      ),
    );
    assert.equal(secondLoadPayload.status, "loaded");
    assert.deepEqual(
      secondLoadPayload.items.map((item) => [item.kind, item.name]),
      [
        ["tool", "second/beta_tool"],
        ["skill", "beta-skill"],
      ],
    );
    assert.equal(
      assertOkTool(await callTool(secondServer, "status")),
      `Loaded: ${sharedBeltName}\n${ownLine}`,
    );
    assert.equal(
      assertOkTool(
        await callTool(secondServer, "read_skill", { name: secondSkill.name }),
      ),
      "Second session skill instructions.",
    );
    assertNotLoaded(
      await callTool(secondServer, "read_skill", { name: firstSkill.name }),
      firstSkill.name,
    );
    await assertAdvertisedTools(secondServer, expectedTools);

    const secondUnloadPayload = JSON.parse(
      assertOkTool(
        await callTool(secondServer, "unload", { name: sharedBeltName }),
      ),
    );
    assert.equal(secondUnloadPayload.unloaded, sharedBeltName);
    assert.deepEqual(secondUnloadPayload.loads, {});
    assert.deepEqual(secondUnloadPayload.stillLoaded, []);
    assert.equal(
      assertOkTool(await callTool(secondServer, "status")),
      `Loaded: nothing\n${ownLine}`,
    );
    assertNotLoaded(
      await callTool(secondServer, "read_skill", { name: secondSkill.name }),
      secondSkill.name,
    );
    await assertAdvertisedTools(secondServer, expectedTools);

    assert.equal(firstLoadSettled, false);

    // Release the first session's load with this case's reply.
    firstLoadGate.resolve(outcome.reply);
    const firstLoadResponse = await withTimeout(
      firstLoadPromise,
      guardTimeoutMs,
      `first load to settle as ${outcome.name}`,
    );
    const firstLoadPayload = JSON.parse(assertOkTool(firstLoadResponse));
    if (outcome.firstSkillLoaded) {
      assert.equal(firstLoadPayload.status, "loaded");
      assert.deepEqual(
        firstLoadPayload.items.map((item) => [item.kind, item.name]),
        [
          ["tool", "first/alpha_tool"],
          ["skill", "alpha-skill"],
        ],
      );
    } else {
      assert.deepEqual(firstLoadPayload, outcome.reply);
    }

    const expectedFirstStatus = `Loaded: ${outcome.firstExpectedLoads.join(", ") || "nothing"}\n${ownLine}`;
    assert.equal(
      assertOkTool(await callTool(firstServer, "status")),
      expectedFirstStatus,
    );
    if (outcome.firstSkillLoaded) {
      assert.equal(
        assertOkTool(
          await callTool(firstServer, "read_skill", { name: firstSkill.name }),
        ),
        "First session skill instructions.",
      );
    } else {
      assertNotLoaded(
        await callTool(firstServer, "read_skill", { name: firstSkill.name }),
        firstSkill.name,
      );
    }
    assertNotLoaded(
      await callTool(firstServer, "read_skill", { name: secondSkill.name }),
      secondSkill.name,
    );
    await assertAdvertisedTools(firstServer, expectedTools);

    // Reopen both sessions on disk and verify persisted membership and tools.
    const firstReopened = await createServer({
      backend: firstBackend.backend,
      root,
      sessionId: firstSessionId,
      codeMode: false,
    });
    const secondReopened = await createServer({
      backend: secondBackend.backend,
      root,
      sessionId: secondSessionId,
      codeMode: false,
    });

    assertInitialize(await send(firstReopened, "initialize", {}));
    assertInitialize(await send(secondReopened, "initialize", {}));
    await assertAdvertisedTools(firstReopened, expectedTools);
    await assertAdvertisedTools(secondReopened, expectedTools);

    assert.equal(
      assertOkTool(await callTool(firstReopened, "status")),
      expectedFirstStatus,
    );
    if (outcome.firstSkillLoaded) {
      assert.equal(
        assertOkTool(
          await callTool(firstReopened, "read_skill", {
            name: firstSkill.name,
          }),
        ),
        "First session skill instructions.",
      );
    } else {
      assertNotLoaded(
        await callTool(firstReopened, "read_skill", { name: firstSkill.name }),
        firstSkill.name,
      );
    }
    assertNotLoaded(
      await callTool(firstReopened, "read_skill", { name: secondSkill.name }),
      secondSkill.name,
    );

    assert.equal(
      assertOkTool(await callTool(secondReopened, "status")),
      `Loaded: nothing\n${ownLine}`,
    );
    assertNotLoaded(
      await callTool(secondReopened, "read_skill", { name: firstSkill.name }),
      firstSkill.name,
    );
    assertNotLoaded(
      await callTool(secondReopened, "read_skill", { name: secondSkill.name }),
      secondSkill.name,
    );

    assert.deepEqual(firstBackend.statusSnapshots, [
      outcome.firstExpectedLoads,
      outcome.firstExpectedLoads,
    ]);
    assert.deepEqual(
      firstBackend.calls,
      outcome.firstSkillLoaded
        ? [
            ["load", sharedBeltName],
            ["status", [sharedBeltName]],
            ["readSkill", firstSkill.name, undefined],
            ["status", [sharedBeltName]],
            ["readSkill", firstSkill.name, undefined],
          ]
        : [
            ["load", sharedBeltName],
            ["status", []],
            ["status", []],
          ],
    );

    assert.deepEqual(secondBackend.statusSnapshots, [[sharedBeltName], [], []]);
    assert.deepEqual(secondBackend.calls, [
      ["load", sharedBeltName],
      ["status", [sharedBeltName]],
      ["readSkill", secondSkill.name, undefined],
      [
        "unload",
        [
          ["tool", "second/beta_tool"],
          ["skill", "beta-skill"],
        ],
      ],
      ["status", []],
      ["status", []],
    ]);
  });
}

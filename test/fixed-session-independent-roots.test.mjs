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

const sessionId = "same-session";
const beltName = "same-belt";

const inventories = [
  {
    skill: {
      kind: "skill",
      name: "alpha-skill",
      shown: "skill alpha-skill: Alpha root description",
    },
    instructions:
      "Alpha root instructions are deliberately longer and stay local after they are read.",
  },
  {
    skill: {
      kind: "skill",
      name: "beta-skill",
      shown: "skill beta-skill: Beta root description",
    },
    instructions:
      "Beta root instructions are much longer than alpha and stay local after they are read again.",
  },
];

function makeBackend(inventory) {
  return {
    async search() {
      return "";
    },
    async load(name) {
      if (name !== beltName)
        return { status: "refused", message: `${name} is not available` };
      return { status: "loaded", items: [inventory.skill] };
    },
    async unload() {},
    async runTool() {
      return { content: [] };
    },
    async readSkill(name) {
      assert.equal(name, inventory.skill.name);
      return inventory.instructions;
    },
    async status(state) {
      const loaded = Object.values(state.loads).flat();
      return [
        `Loaded: ${Object.keys(state.loads).join(", ") || "none"}`,
        `Skills: ${loaded.map((item) => item.name).join(", ") || "none"}`,
        `Descriptions: ${loaded.map((item) => item.shown).join(" | ") || "none"}`,
        `Usage: ${state.inContext[`skill:${inventory.skill.name}`]?.tokens ?? 0}`,
      ].join("\n");
    },
  };
}

function client(server) {
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(params === undefined ? {} : { params }),
    });
  const call = async (name, args = {}) => {
    const response = await send("tools/call", { name, arguments: args });
    assert.equal(response.error, undefined, response.error?.message);
    return response.result.content[0].text;
  };
  return {
    async catalogue() {
      return (await send("tools/list")).result.tools;
    },
    call,
  };
}

test("identical sessions and belt names stay independent across data roots", async (t) => {
  const roots = await Promise.all([
    mkdtemp(join(tmpdir(), "fixed-session-root-alpha-")),
    mkdtemp(join(tmpdir(), "fixed-session-root-beta-")),
  ]);
  const [alphaRoot, betaRoot] = await Promise.all(
    roots.map((root) => realpath(root)),
  );
  t.after(() =>
    Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    ),
  );

  const expectedTools = fixedTools(false);
  const expectedNames = expectedTools.map((tool) => tool.name);
  const expectedDescriptions = expectedTools.map((tool) => tool.description);
  const expectedUsage = `Own tools: ${ownToolTokens(false)} tokens`;

  async function open(root, inventory) {
    return client(
      await createServer({
        backend: makeBackend(inventory),
        root,
        sessionId,
      }),
    );
  }

  async function assertLocal(server, inventory, { loaded, usage = 0 }) {
    const tools = await server.catalogue();
    assert.equal(tools.length, 6);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      expectedNames,
    );
    assert.deepEqual(
      tools.map((tool) => tool.description),
      expectedDescriptions,
    );

    const status = await server.call("status");
    assert.match(status, new RegExp(`Loaded: ${loaded ? beltName : "none"}`));
    assert.match(
      status,
      new RegExp(`Skills: ${loaded ? inventory.skill.name : "none"}`),
    );
    assert.match(
      status,
      new RegExp(`Descriptions: ${loaded ? inventory.skill.shown : "none"}`),
    );
    assert.match(status, new RegExp(`Usage: ${usage}`));
    assert.match(status, new RegExp(expectedUsage));
  }

  const initialUsage = (inventory) =>
    Math.ceil([...inventory.skill.shown].length / 4);
  const readUsage = (inventory) =>
    Math.ceil(
      ([...inventory.skill.shown].length + [...inventory.instructions].length) /
        4,
    );

  let alpha = await open(alphaRoot, inventories[0]);
  let beta = await open(betaRoot, inventories[1]);
  for (const [server, inventory] of [
    [alpha, inventories[0]],
    [beta, inventories[1]],
  ]) {
    await assertLocal(server, inventory, { loaded: false });
    assert.equal(
      JSON.parse(await server.call("load", { name: beltName })).status,
      "loaded",
    );
    await assertLocal(server, inventory, {
      loaded: true,
      usage: initialUsage(inventory),
    });
  }

  assert.equal(
    await alpha.call("read_skill", { name: inventories[0].skill.name }),
    inventories[0].instructions,
  );
  await assertLocal(alpha, inventories[0], {
    loaded: true,
    usage: readUsage(inventories[0]),
  });
  await assertLocal(beta, inventories[1], {
    loaded: true,
    usage: initialUsage(inventories[1]),
  });

  beta = await open(betaRoot, inventories[1]);
  alpha = await open(alphaRoot, inventories[0]);
  await assertLocal(beta, inventories[1], {
    loaded: true,
    usage: initialUsage(inventories[1]),
  });
  await assertLocal(alpha, inventories[0], {
    loaded: true,
    usage: readUsage(inventories[0]),
  });

  const unloaded = JSON.parse(await alpha.call("unload"));
  assert.deepEqual(unloaded.stillLoaded, []);
  await assertLocal(alpha, inventories[0], {
    loaded: false,
    usage: readUsage(inventories[0]),
  });

  beta = await open(betaRoot, inventories[1]);
  await assertLocal(beta, inventories[1], {
    loaded: true,
    usage: initialUsage(inventories[1]),
  });
  assert.equal(
    await beta.call("read_skill", { name: inventories[1].skill.name }),
    inventories[1].instructions,
  );
  await assertLocal(beta, inventories[1], {
    loaded: true,
    usage: readUsage(inventories[1]),
  });
});

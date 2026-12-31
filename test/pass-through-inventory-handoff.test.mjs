import test from "node:test";
import assert from "node:assert/strict";
import {
  createPassThrough,
  serversFromConfig,
} from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

const AGENTS = ["claude-code", "codex", "antigravity", "pi"];

function buildInventory(agent, serverNames) {
  const entries = {};
  for (const name of serverNames) {
    entries[name] = {
      url: `https://example.invalid/${name}`,
      env: { SYNTHETIC_TOKEN: "placeholder" },
    };
  }
  return agent === "codex" ? { mcp_servers: entries } : { mcpServers: entries };
}

async function createCatalogFixtures() {
  const alphaShared = {
    name: "search",
    description: "Search alpha records by query string.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term" },
        limit: { type: "integer" },
      },
      required: ["query"],
    },
  };
  const alphaOmitted = {
    name: "delete_record",
    description: "Delete a record from alpha (omitted from belt).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  };
  const betaShared = {
    name: "search",
    description: "Search beta documents by tag list.",
    inputSchema: {
      type: "object",
      properties: {
        tags: { type: "array", items: { type: "string" } },
        exact: { type: "boolean" },
      },
      required: ["tags"],
    },
  };
  const gammaUnrelated = {
    name: "ping",
    description: "Unrelated server tool that must not be connected.",
    inputSchema: { type: "object" },
  };

  const catalogs = {
    alpha: [alphaShared, alphaOmitted],
    beta: [betaShared],
    gamma: [gammaUnrelated],
  };

  const belt = new Map([
    [
      "alpha",
      [
        {
          name: alphaShared.name,
          fingerprint: await toolFingerprint(alphaShared),
        },
      ],
    ],
    [
      "beta",
      [
        {
          name: betaShared.name,
          fingerprint: await toolFingerprint(betaShared),
        },
      ],
    ],
  ]);

  const expectedSummaries = new Map([
    [
      "alpha/search",
      `search input schema: ${JSON.stringify(alphaShared.inputSchema)}\nDescription: ${alphaShared.description}`,
    ],
    [
      "beta/search",
      `search input schema: ${JSON.stringify(betaShared.inputSchema)}\nDescription: ${betaShared.description}`,
    ],
  ]);

  return { catalogs, belt, expectedSummaries };
}

async function runHandoff(agent, serverNames, catalogs, belt) {
  const inventory = serversFromConfig(
    agent,
    buildInventory(agent, serverNames),
  );
  const connected = [];
  const reviewed = [];
  const calls = [];
  const approvals = [];

  const pass = createPassThrough({
    async connect(server) {
      connected.push(server);
      const tools = catalogs[server];
      if (!tools) throw new Error(`Unexpected server: ${server}`);
      return {
        async listTools() {
          return tools;
        },
        async callTool(name, args) {
          calls.push([server, name, args]);
          throw new Error("callTool must not be called during summary handoff");
        },
        onToolsChanged() {},
      };
    },
    async review(server, tool, expectedFingerprint) {
      reviewed.push({
        qualified: `${server}/${tool.name}`,
        expectedFingerprint,
      });
      return "load";
    },
    async approve(server, tool, args) {
      approvals.push([server, tool.name, args]);
      throw new Error("approve must not be called during summary handoff");
    },
  });

  const summaries = new Map();
  for (const ref of inventory) {
    assert.equal(ref.origin, "agent");
    assert.deepEqual(Object.keys(ref).sort(), ["name", "origin"]);
    const requested = belt.get(ref.name);
    if (!requested) continue;
    const loaded = await pass.load(ref.name, requested);
    assert.deepEqual(loaded.missing, []);
    assert.deepEqual(loaded.held, []);
    for (const item of loaded.items) {
      assert.equal(item.kind, "tool");
      assert.equal(summaries.has(item.name), false);
      summaries.set(item.name, item.shown);
    }
  }

  return { inventory, summaries, connected, reviewed, calls, approvals };
}

function sortedEntries(map) {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

test("inventory handoff produces identical qualified tool summaries for all four agents regardless of server order", async () => {
  const { catalogs, belt, expectedSummaries } = await createCatalogFixtures();
  const expectedEntries = sortedEntries(expectedSummaries);

  let baseline;
  for (const agent of AGENTS) {
    const forward = await runHandoff(agent, ["alpha", "beta"], catalogs, belt);
    const reversed = await runHandoff(agent, ["beta", "alpha"], catalogs, belt);

    assert.deepEqual(
      forward.inventory.map((ref) => ref.name),
      ["alpha", "beta"],
    );
    assert.deepEqual(
      reversed.inventory.map((ref) => ref.name),
      ["beta", "alpha"],
    );

    assert.deepEqual(sortedEntries(forward.summaries), expectedEntries);
    assert.deepEqual(sortedEntries(reversed.summaries), expectedEntries);
    assert.equal(forward.summaries.has("alpha/delete_record"), false);
    assert.equal(reversed.summaries.has("alpha/delete_record"), false);

    assert.deepEqual([...forward.connected].sort(), ["alpha", "beta"]);
    assert.deepEqual([...reversed.connected].sort(), ["alpha", "beta"]);
    assert.deepEqual(forward.reviewed.map((entry) => entry.qualified).sort(), [
      "alpha/search",
      "beta/search",
    ]);
    assert.deepEqual(reversed.reviewed.map((entry) => entry.qualified).sort(), [
      "alpha/search",
      "beta/search",
    ]);

    assert.deepEqual(forward.calls, []);
    assert.deepEqual(reversed.calls, []);
    assert.deepEqual(forward.approvals, []);
    assert.deepEqual(reversed.approvals, []);

    assert.equal(
      JSON.stringify(forward.inventory).includes("placeholder"),
      false,
    );
    assert.equal(
      JSON.stringify(reversed.inventory).includes("placeholder"),
      false,
    );

    if (!baseline) {
      baseline = sortedEntries(forward.summaries);
    } else {
      assert.deepEqual(sortedEntries(forward.summaries), baseline);
    }
  }
});

test("refreshed inventory with an extra unrelated server matches by qualified identity without connecting to it", async () => {
  const { catalogs, belt, expectedSummaries } = await createCatalogFixtures();
  const initial = await runHandoff("codex", ["alpha", "beta"], catalogs, belt);
  const refreshed = await runHandoff(
    "codex",
    ["gamma", "beta", "alpha"],
    catalogs,
    belt,
  );

  assert.deepEqual(
    refreshed.inventory.map((ref) => ref.name),
    ["gamma", "beta", "alpha"],
  );
  assert.deepEqual(
    sortedEntries(refreshed.summaries),
    sortedEntries(initial.summaries),
  );
  assert.deepEqual(
    sortedEntries(refreshed.summaries),
    sortedEntries(expectedSummaries),
  );
  assert.equal(refreshed.summaries.has("gamma/ping"), false);
  assert.equal(refreshed.summaries.has("alpha/delete_record"), false);
  assert.deepEqual([...refreshed.connected].sort(), ["alpha", "beta"]);
  assert.equal(refreshed.connected.includes("gamma"), false);
  assert.deepEqual(refreshed.reviewed.map((entry) => entry.qualified).sort(), [
    "alpha/search",
    "beta/search",
  ]);
  assert.deepEqual(refreshed.calls, []);
  assert.deepEqual(refreshed.approvals, []);
});

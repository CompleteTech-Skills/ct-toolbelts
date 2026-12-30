import assert from "node:assert/strict";
import test from "node:test";
import {
  createToolBackend,
  withTools,
} from "../packages/server/src/tool-backend.ts";

test("combined search returns skill results while a user server misses its deadline", async () => {
  const tools = createToolBackend({
    servers: new Map([
      [
        "stalled",
        {
          kind: "program",
          program: {
            command: process.execPath,
            args: ["-e", "process.stdin.resume()"],
            env: {},
          },
        },
      ],
    ]),
    surroundings: {},
    ask: async () => "unavailable",
    grants: { find: async () => undefined, save: async () => {} },
    fingerprints: { get: async () => undefined, set: async () => {} },
    timeoutMs: 500,
    searchTimeoutMs: 25,
    scannersEnabled: false,
  });
  let skillSearchStarted = false;
  const skills = {
    search: async () => {
      skillSearchStarted = true;
      return "skill result";
    },
  };

  try {
    const started = Date.now();
    const result = await withTools(skills, tools).search({
      query: "needle",
      type: "all",
    });
    assert.ok(Date.now() - started < 400);
    assert.equal(skillSearchStarted, true);
    assert.match(result, /skill result/u);
    assert.match(result, /Servers not searched: stalled: search timed out/u);
  } finally {
    await tools.close();
  }
});

test("slashless skill names are not routed to a similarly named user server", async () => {
  const tools = createToolBackend({
    servers: new Map([
      [
        "sum",
        {
          kind: "program",
          program: {
            command: process.execPath,
            args: ["-e", "process.stdin.resume()"],
            env: {},
          },
        },
      ],
    ]),
    surroundings: {},
    ask: async () => "unavailable",
    grants: { find: async () => undefined, save: async () => {} },
    fingerprints: { get: async () => undefined, set: async () => {} },
    timeoutMs: 500,
    scannersEnabled: false,
  });
  const skillResult = {
    status: "loaded",
    items: [{ kind: "skill", name: "sums" }],
  };
  const skills = {
    search: async () => "",
    load: async (name) => {
      assert.equal(name, "sums");
      return skillResult;
    },
  };

  try {
    assert.equal(tools.owns("sums"), false);
    assert.equal(await withTools(skills, tools).load("sums"), skillResult);
  } finally {
    await tools.close();
  }
});

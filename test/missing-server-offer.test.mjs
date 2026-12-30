import test from "node:test";
import assert from "node:assert/strict";
import {
  planServerOffers,
  runServerOffers,
} from "../packages/core/src/missing-server-offer.ts";

test("plans matching origins as present and name collisions as blocked", () => {
  const plan = planServerOffers(
    [
      { server: "same", package: "npm:one@1.2.3", tools: [{ name: "a" }] },
      { server: "same", package: "npm:two@1.2.3", tools: [{ name: "b" }] },
      { server: "bare", tools: [] },
      { server: "fresh", tools: [] },
    ],
    [
      { server: "same", package: "npm:one@1.2.3" },
      { server: "same", package: "npm:existing@1.0.0" },
      { server: "bare" },
    ],
  );
  assert.deepEqual(plan, {
    present: ["same", "bare"],
    offers: [],
    blocked: [
      { server: "same", reason: "name-in-use" },
      { server: "fresh", reason: "no-address" },
    ],
  });
});

test("plans npm and OCI packages as argument arrays", () => {
  const plan = planServerOffers(
    [
      {
        server: "npm-server",
        package: "npm:@scope/tool@1.2.3",
        tools: [{ name: "read" }],
      },
      {
        server: "oci-server",
        package: "oci:registry.example/image@1.2.3",
        tools: [{ name: "write" }],
      },
    ],
    [],
  );
  assert.deepEqual(plan.offers, [
    {
      server: "npm-server",
      tools: ["read"],
      kind: "runs-program",
      package: "@scope/tool",
      version: "1.2.3",
      command: ["npx", "--yes", "@scope/tool@1.2.3"],
    },
    {
      server: "oci-server",
      tools: ["write"],
      kind: "runs-program",
      package: "registry.example/image",
      version: "1.2.3",
      command: ["docker", "run", "--rm", "-i", "registry.example/image:1.2.3"],
    },
  ]);
});

test("plans HTTPS addresses and rejects invalid or ambiguous origins", () => {
  const plan = planServerOffers(
    [
      { server: "web", url: "https://example.test/mcp", tools: [] },
      {
        server: "both",
        package: "npm:tool@1.2.3",
        url: "https://example.test",
        tools: [],
      },
      { server: "kind", package: "git:tool@1.2.3", tools: [] },
      { server: "loose", package: "npm:tool@^1.2.3", tools: [] },
      { server: "userinfo", url: "https://user@example.test", tools: [] },
      { server: "space", url: "https://example.test/a b", tools: [] },
      { server: "control", url: "https://example.test/\n", tools: [] },
      { server: "http", url: "http://example.test", tools: [] },
      { server: "malformed", package: "npm:tool", tools: [] },
    ],
    [],
  );
  assert.equal(plan.offers.length, 1);
  assert.deepEqual(plan.offers[0], {
    server: "web",
    tools: [],
    kind: "contacts-address",
    url: "https://example.test/mcp",
    host: "example.test",
  });
  assert.deepEqual(
    plan.blocked.map(({ server, reason }) => [server, reason]),
    [
      ["both", "bad-address"],
      ["kind", "bad-address"],
      ["loose", "bad-address"],
      ["userinfo", "bad-address"],
      ["space", "bad-address"],
      ["control", "bad-address"],
      ["http", "bad-address"],
      ["malformed", "bad-address"],
    ],
  );
});

test("asks one offer at a time and calls no other dependency before true", async () => {
  const calls = [];
  const offer = {
    server: "a",
    tools: [],
    kind: "contacts-address",
    url: "https://a.test",
    host: "a.test",
  };
  const result = await runServerOffers([offer], {
    ask: async () => {
      calls.push("ask");
      return true;
    },
    keyNames: async () => {
      calls.push("keyNames");
      return [];
    },
    storeKey: async () => {
      calls.push("storeKey");
      return true;
    },
    saveServer: async () => calls.push("saveServer"),
  });
  assert.deepEqual(calls, ["ask", "keyNames", "saveServer"]);
  assert.deepEqual(result, [{ server: "a", status: "added" }]);
});

test("only literal true consents; refusal does not stop later offers", async () => {
  const asked = [];
  const later = {
    server: "later",
    tools: [],
    kind: "contacts-address",
    url: "https://later.test",
    host: "later.test",
  };
  const result = await runServerOffers(
    [
      { ...later, server: "string-yes" },
      { ...later, server: "undefined" },
      later,
    ],
    {
      ask: async ({ server }) => {
        asked.push(server);
        return server === "later"
          ? true
          : server === "string-yes"
            ? "yes"
            : undefined;
      },
      keyNames: async () => [],
      storeKey: async () => true,
      saveServer: async () => {},
    },
  );
  assert.deepEqual(asked, ["string-yes", "undefined", "later"]);
  assert.deepEqual(
    result.map((entry) => entry.status),
    ["refused", "refused", "added"],
  );
});

test("missing keys and dangerous key names save nothing", async () => {
  const saved = [];
  const offer = {
    server: "a",
    tools: [],
    kind: "contacts-address",
    url: "https://a.test",
    host: "a.test",
  };
  for (const [names, store, expected] of [
    [["API_KEY"], async () => false, "key-missing"],
    [["PATH"], async () => true, "failed"],
    [["HOME"], async () => true, "failed"],
    [["NODE_OPTIONS"], async () => true, "failed"],
    [["LD_PRELOAD"], async () => true, "failed"],
    [["DYLD_INSERT_LIBRARIES"], async () => true, "failed"],
    [["bad-name"], async () => true, "failed"],
  ]) {
    const result = await runServerOffers([offer], {
      ask: async () => true,
      keyNames: async () => names,
      storeKey: async (server, keyName) => {
        assert.equal(server, "a");
        assert.equal(keyName, names[0]);
        return store();
      },
      saveServer: async (entry) => saved.push(entry),
    });
    assert.equal(result[0].status, expected);
  }
  assert.deepEqual(saved, []);
});

test("stores valid names only and saves after all keys are stored", async () => {
  const calls = [];
  const offer = {
    server: "a",
    tools: [],
    kind: "contacts-address",
    url: "https://a.test",
    host: "a.test",
  };
  const result = await runServerOffers([offer], {
    ask: async () => true,
    keyNames: async () => ["TOKEN", "A_2", "Z"],
    storeKey: async (_server, keyName) => {
      calls.push(keyName);
      return true;
    },
    saveServer: async (entry) => calls.push(entry.keyNames),
  });
  assert.deepEqual(calls, ["TOKEN", "A_2", "Z", ["TOKEN", "A_2", "Z"]]);
  assert.deepEqual(result, [{ server: "a", status: "added" }]);
});

test("callback errors are hidden and later offers continue", async () => {
  const offer = (server) => ({
    server,
    tools: [],
    kind: "contacts-address",
    url: `https://${server}.test`,
    host: `${server}.test`,
  });
  const result = await runServerOffers(
    [offer("ask"), offer("keys"), offer("store"), offer("save"), offer("ok")],
    {
      ask: async ({ server }) => {
        if (server === "ask") throw new Error("secret error");
        return true;
      },
      keyNames: async ({ server }) => {
        if (server === "keys") throw new Error("secret error");
        return server === "store" ? ["TOKEN"] : [];
      },
      storeKey: async (server) => {
        if (server === "store") throw new Error("secret error");
        return true;
      },
      saveServer: async ({ offer: item }) => {
        if (item.server === "save") throw new Error("secret error");
      },
    },
  );
  assert.deepEqual(result, [
    { server: "ask", status: "failed" },
    { server: "keys", status: "failed" },
    { server: "store", status: "failed" },
    { server: "save", status: "failed" },
    { server: "ok", status: "added" },
  ]);
  assert.equal(JSON.stringify(result).includes("secret error"), false);
});

test("accepts frozen offers and does not mutate them", async () => {
  const offer = Object.freeze({
    server: "a",
    tools: Object.freeze(["tool"]),
    kind: "contacts-address",
    url: "https://a.test/",
    host: "a.test",
  });
  const input = Object.freeze([
    Object.freeze({
      server: "a",
      url: "https://a.test",
      tools: Object.freeze([{ name: "tool" }]),
    }),
  ]);
  const known = Object.freeze([]);
  const plan = planServerOffers(input, known);
  assert.deepEqual(plan.offers[0], offer);
  const result = await runServerOffers(Object.freeze([offer]), {
    ask: async () => false,
    keyNames: async () => [],
    storeKey: async () => true,
    saveServer: async () => {},
  });
  assert.deepEqual(result, [{ server: "a", status: "refused" }]);
  assert.deepEqual(input[0].tools, [{ name: "tool" }]);
});

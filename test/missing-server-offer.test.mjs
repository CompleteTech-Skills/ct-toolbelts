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

test("package offers follow belt SemVer, name, length and OCI tag restrictions", () => {
  const valid = [
    "npm:@scope/tool@1.2.3-alpha.1+build.01",
    "oci:registry.example:5000/team/my__image@1.2.3-rc.1",
    `oci:image@1.2.3-${"a".repeat(122)}`,
  ];
  const invalid = [
    "npm:tool@1.2.3-01",
    "npm:tool@1.2.3-alpha.01",
    "npm:Tool@1.2.3",
    "npm:~tool@1.2.3",
    "npm:tool@1.2.3\n",
    "oci:registry.example/image@1.2.3+build",
    "oci:registry.example/Image@1.2.3",
    "oci:registry.example//image@1.2.3",
    "oci:image_@1.2.3",
    `oci:image@1.2.3-${"a".repeat(123)}`,
    `npm:${"a".repeat(250)}@1.2.3`,
  ];
  for (const [values, expected] of [
    [valid, "offers"],
    [invalid, "blocked"],
  ]) {
    for (const value of values) {
      const plan = planServerOffers(
        [{ server: "a", package: value, tools: [] }],
        [],
      );
      assert.equal(plan[expected].length, 1, value);
    }
  }
});

test("URL offers enforce the original belt URI restrictions and parser check", () => {
  const valid = ["https://example.test", "https://[::1]:443/a%20b?q=x/y#part"];
  const invalid = [
    "https:example.com",
    "https:///example.com",
    "https://user@example.test",
    "https://example.test/invalid%xy",
    "https://example.test/é",
    "https://example.test/\\path",
    "https://-example.test",
    "https://256.1.1.1/",
    "https://example.test:65536",
    `https://example.test/${"a".repeat(2048)}`,
  ];
  for (const [values, expected] of [
    [valid, "offers"],
    [invalid, "blocked"],
  ]) {
    for (const value of values) {
      const plan = planServerOffers(
        [{ server: "a", url: value, tools: [] }],
        [],
      );
      assert.equal(plan[expected].length, 1, value);
    }
  }
});

test("saved URL offers match on replan using validated canonical URLs", async () => {
  for (const url of [
    "https://EXAMPLE.test:443",
    "https://example.test/a/../b",
  ]) {
    const input = [{ server: "a", url, tools: [] }];
    const known = [];
    const plan = planServerOffers(input, known);
    const result = await runServerOffers(plan.offers, {
      ask: async () => true,
      keyNames: async () => [],
      storeKey: async () => true,
      saveServer: async ({ offer }) =>
        known.push({ server: offer.server, url: offer.url }),
    });
    assert.equal(result[0].status, "added");
    assert.deepEqual(planServerOffers(input, known), {
      present: ["a"],
      offers: [],
      blocked: [],
    });
    assert.deepEqual(
      planServerOffers(
        [{ ...input[0], url: known[0].url }],
        [{ server: "a", url }],
      ).present,
      ["a"],
    );
  }
  assert.equal(
    planServerOffers(
      [{ server: "a", url: "https:example.test", tools: [] }],
      [{ server: "a", url: "https:example.test" }],
    ).blocked[0].reason,
    "bad-address",
  );
  assert.equal(
    planServerOffers(
      [{ server: "a", url: "https://example.test", tools: [] }],
      [{ server: "a", url: "https:example.test" }],
    ).blocked[0].reason,
    "name-in-use",
  );
});

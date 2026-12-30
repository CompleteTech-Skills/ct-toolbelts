import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";

const skill = (name = "writer") => ({
  kind: "skill",
  name,
  repo: `org/${name}`,
  path: `skills/${name}`,
  commit: "abc123",
});

const toolServer = (server = "local-tools", extra = {}) => ({
  kind: "tool",
  server,
  tools: [
    { name: "first", fingerprint: "sha256:first" },
    { name: "second", fingerprint: "sha256:second" },
  ],
  ...extra,
});

const facts = (overrides = {}) => ({
  repoAccess: () => "readable",
  serverPresent: () => true,
  ...overrides,
});

test("mixed items keep order, identity, and report each unavailable item once", () => {
  const items = [
    skill(),
    toolServer("missing"),
    toolServer("addressed", { package: "npm:tools@1.2.3" }),
  ];
  const result = checkAvailability(
    items,
    facts({ serverPresent: () => false }),
  );

  assert.deepEqual(result.available, [items[0], items[2]]);
  assert.equal(result.unavailable.length, 1);
  assert.equal(result.unavailable[0].item, items[1]);
  assert.equal(result.unavailable[0].label, "missing");
  assert.deepEqual(result.unavailable[0].tools, ["first", "second"]);
  assert.equal(result.unavailable[0].reason, "server-without-address");
  assert.deepEqual(result.choices, ["load-rest", "cancel"]);
});

test("all available items offer load-all and cancel", () => {
  const items = [
    skill(),
    toolServer("addressed", { url: "https://example.test/mcp" }),
  ];
  const result = checkAvailability(items, facts());

  assert.deepEqual(result.available, items);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(result.choices, ["load-all", "cancel"]);
  assert.deepEqual(chooseItems(result, "load-all"), {
    status: "continue",
    items,
  });
});

test("no available items offers only cancel", () => {
  const items = [skill()];
  const result = checkAvailability(
    items,
    facts({ repoAccess: () => "no-access" }),
  );

  assert.deepEqual(result.available, []);
  assert.deepEqual(result.choices, ["cancel"]);
  assert.deepEqual(chooseItems(result, "cancel"), {
    status: "cancelled",
    items: [],
  });
});

test("unknown, invalid, and throwing repo access are unavailable without throwing", () => {
  for (const repoAccess of [
    () => "unknown",
    () => "unexpected",
    () => {
      throw new Error("offline");
    },
  ]) {
    const item = skill();
    const result = checkAvailability([item], facts({ repoAccess }));
    assert.deepEqual(result.available, []);
    assert.equal(result.unavailable[0].reason, "repo-not-checked");
    assert.equal(result.unavailable[0].item, item);
  }
});

test("no-access gives a cautious explanation without guessing the cause", () => {
  const result = checkAvailability(
    [skill()],
    facts({ repoAccess: () => "no-access" }),
  );
  assert.equal(result.unavailable[0].reason, "repo-no-access");
  assert.match(result.unavailable[0].message, /private, deleted or renamed/);
});

test("addressless servers distinguish confirmed absence from unknown presence", () => {
  const item = toolServer();
  assert.deepEqual(checkAvailability([item], facts()).available, [item]);

  const absent = checkAvailability(
    [item],
    facts({ serverPresent: () => false }),
  );
  assert.deepEqual(absent.available, []);
  assert.equal(absent.unavailable[0].reason, "server-without-address");
  assert.match(absent.unavailable[0].message, /not present/);
  assert.deepEqual(absent.choices, ["cancel"]);

  for (const serverPresent of [
    () => "true",
    () => undefined,
    () => {
      throw new Error("offline");
    },
  ]) {
    const result = checkAvailability([item], facts({ serverPresent }));
    assert.deepEqual(result.available, []);
    assert.equal(result.unavailable[0].reason, "server-presence-not-checked");
    assert.match(
      result.unavailable[0].message,
      /presence.*could not be checked/i,
    );
    assert.deepEqual(result.choices, ["cancel"]);
    assert.equal(result.unavailable[0].item, item);
  }

  const mixed = checkAvailability(
    [skill(), item],
    facts({
      serverPresent: () => {
        throw new Error("offline");
      },
    }),
  );
  assert.deepEqual(mixed.choices, ["load-rest", "cancel"]);
  assert.deepEqual(chooseItems(mixed, "load-rest").items, [mixed.available[0]]);
});

test("an absent addressed server remains available for the separate add step", () => {
  for (const address of [
    { package: "npm:tools@1.2.3" },
    { url: "https://example.test/mcp" },
  ]) {
    const item = toolServer("remote", address);
    const result = checkAvailability(
      [item],
      facts({ serverPresent: () => false }),
    );
    assert.deepEqual(result.available, [item]);
    assert.deepEqual(result.unavailable, []);
  }
});

test("load-all is refused when missing items require a choice", () => {
  const items = [skill(), toolServer()];
  const result = checkAvailability(
    items,
    facts({ repoAccess: () => "no-access" }),
  );

  assert.deepEqual(chooseItems(result, "load-all"), {
    status: "needs-choice",
    items: [],
  });
  assert.deepEqual(chooseItems(result, "load-rest"), {
    status: "continue",
    items: [items[1]],
  });
  assert.deepEqual(chooseItems(result, undefined), {
    status: "needs-choice",
    items: [],
  });
});

test("frozen input is unchanged and a continue result grants no approval", () => {
  const item = Object.freeze({
    ...toolServer("missing"),
    tools: Object.freeze([
      Object.freeze({ name: "first", fingerprint: "sha256:first" }),
      Object.freeze({ name: "second", fingerprint: "sha256:second" }),
    ]),
  });
  const items = Object.freeze([item]);
  const before = JSON.stringify(items);
  const result = checkAvailability(
    items,
    facts({ serverPresent: () => false }),
  );

  assert.equal(JSON.stringify(items), before);
  assert.equal(result.unavailable[0].item, item);
  assert.deepEqual(chooseItems(result, "cancel"), {
    status: "cancelled",
    items: [],
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import { reviewTools } from "../packages/core/src/tool-update.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

const original = {
  name: "lookup",
  description: "Find a record",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
};

async function setup({
  setting = "one-time",
  current = original,
  evidence,
} = {}) {
  const fingerprint = await toolFingerprint(original);
  const currentFingerprint = await toolFingerprint(current);
  const approval = evidence ?? {
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting,
    operations: ["load"],
    itemId: "server/lookup",
    approvedVersion: fingerprint,
  };
  const calls = [];
  const reviews = await reviewTools({
    server: "server",
    expected: [
      {
        name: "lookup",
        fingerprint,
        previous: original,
        isNewItem: false,
        evidence: approval,
      },
    ],
    current: current === undefined ? [] : [current],
    scope: "belt",
    scopeId: "belt:alpha",
    setting,
    scan: async (tool) => {
      calls.push(tool);
      return "passed";
    },
  });
  return { fingerprint, currentFingerprint, reviews, calls };
}

test("holds a changed one-time version, then loads its explicitly approved version", async () => {
  const changed = { ...original, description: "Find a record by ID" };
  const first = await setup({ current: changed });
  assert.equal(first.reviews[0].outcome, "held");
  assert.match(first.reviews[0].reason, /differs/);
  const approved = {
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time",
    operations: ["load"],
    itemId: "server/lookup",
    approvedVersion: first.currentFingerprint,
  };
  const second = await setup({ current: changed, evidence: approved });
  assert.equal(second.reviews[0].outcome, "load");
});

test("updates under plus-updates and never-ask load with a warning", async () => {
  const changed = { ...original, description: "Find a record by ID" };
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const result = await setup({ setting, current: changed });
    assert.equal(result.reviews[0].outcome, "load-with-warning", setting);
  }
});

test("names a missing tool and continues loading the rest", async () => {
  const second = { name: "write", description: "Write a record" };
  const fingerprint = await toolFingerprint(original);
  const secondFingerprint = await toolFingerprint(second);
  const evidence = (name, version) => ({
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    operations: ["load"],
    itemId: `server/${name}`,
    approvedVersion: version,
  });
  const reviews = await reviewTools({
    server: "server",
    expected: [
      { name: "missing", fingerprint, isNewItem: false },
      {
        name: "write",
        fingerprint: secondFingerprint,
        previous: second,
        isNewItem: false,
        evidence: evidence("write", secondFingerprint),
      },
    ],
    current: [second],
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    scan: async () => "passed",
  });
  assert.deepEqual(
    reviews.map(({ outcome }) => outcome),
    ["missing", "load"],
  );
  assert.match(reviews[0].reason, /missing/);
});

test("a failed scan is held under every setting", async () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const fingerprint = await toolFingerprint(original);
    const reviews = await reviewTools({
      server: "server",
      expected: [
        { name: "lookup", fingerprint, previous: original, isNewItem: false },
      ],
      current: [original],
      scope: "belt",
      scopeId: "belt:alpha",
      setting,
      scan: async () => {
        throw new Error("scanner detail must not escape");
      },
    });
    assert.equal(reviews[0].outcome, "held", setting);
    assert.doesNotMatch(reviews[0].reason, /scanner detail/);
  }
});

test("disabled scans require exact explicit approval for every setting", async () => {
  const fingerprint = await toolFingerprint(original);
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const reviews = await reviewTools({
      server: "server",
      expected: [
        { name: "lookup", fingerprint, previous: original, isNewItem: false },
      ],
      current: [original],
      scope: "belt",
      scopeId: "belt:alpha",
      setting,
      scan: async () => "disabled",
    });
    assert.equal(reviews[0].outcome, "held", setting);
  }
});

test("ignores unnamed tools and holds duplicate names", async () => {
  const fingerprint = await toolFingerprint(original);
  let scans = 0;
  const reviews = await reviewTools({
    server: "server",
    expected: [
      { name: "lookup", fingerprint, previous: original, isNewItem: false },
    ],
    current: [
      original,
      { name: "lookup", description: "duplicate" },
      { name: "other" },
    ],
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    scan: async () => {
      scans += 1;
      return "passed";
    },
  });
  assert.equal(reviews[0].outcome, "held");
  assert.equal(scans, 2);
});

test("key order does not count as a field change", async () => {
  const previous = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { a: { type: "string" }, b: { type: "number" } },
    },
  };
  const current = {
    name: "lookup",
    inputSchema: {
      properties: { b: { type: "number" }, a: { type: "string" } },
      type: "object",
    },
  };
  const fingerprint = await toolFingerprint(previous);
  const reviews = await reviewTools({
    server: "server",
    expected: [
      {
        name: "lookup",
        fingerprint,
        previous,
        isNewItem: false,
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:alpha",
          setting: "never-ask",
          operations: ["load"],
          itemId: "server/lookup",
          approvedVersion: fingerprint,
        },
      },
    ],
    current: [current],
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    scan: async () => "passed",
  });
  assert.equal(reviews[0].outcome, "load");
  assert.deepEqual(reviews[0].changes, []);
});

test("holds invalid definitions without quoting them and reports unavailable old definitions", async () => {
  const fingerprint = await toolFingerprint(original);
  const invalid = {
    name: "lookup",
    description: "secret definition",
    inputSchema: { bad: undefined },
  };
  const reviews = await reviewTools({
    server: "server",
    expected: [{ name: "lookup", fingerprint, isNewItem: false }],
    current: [invalid],
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    scan: async () => "passed",
  });
  assert.equal(reviews[0].outcome, "held");
  assert.equal(reviews[0].currentFingerprint, null);
  assert.match(reviews[0].reason, /old definition is unavailable/);
  assert.doesNotMatch(reviews[0].reason, /secret definition/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  contextUsage,
  createUsageAccumulator,
} from "../packages/core/src/estimated-usage.ts";

test("prefix snapshots match batch contextUsage and hand-calculated estimates", () => {
  const events = [
    // Split Unicode surrogate pair for U+1F600 (1 code point across two events)
    { kind: "skill", name: "alpha", event: "loaded", text: "abc\ud83d" },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "\ude00",
    },
    // Duplicate low surrogate is ignored
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "\ude00",
    },
    // Distinct file parts count identical synthetic text separately
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "part-a",
      text: "1234",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "part-b",
      text: "1234",
    },
    // Duplicate text within the same part is ignored
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "part-a",
      text: "1234",
    },
    // Measured resident snapshot captures current tokens (4 + 4 + 4 = 12 cp -> 3 tokens)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      resident: true,
    },
    // Replacement shrinks context (5 cp -> 2 tokens) while residentTokens stays 3
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      textMode: "current",
      text: "short",
    },
    // Delayed code-mode tool definition
    {
      kind: "tool",
      serverId: "srv-1",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "srv-1",
      name: "lookup",
      event: "definition-shown",
      text: "def12345",
      resident: true,
    },
    // Clear resident flag on tool
    {
      kind: "tool",
      serverId: "srv-1",
      name: "lookup",
      event: "called",
      resident: false,
    },
    // Unload skill leaves observed context tokens in place
    { kind: "skill", name: "alpha", event: "unloaded" },
    // Replacing tool text with empty string clears inContext and definitionInContext
    {
      kind: "tool",
      serverId: "srv-1",
      name: "lookup",
      event: "definition-shown",
      textMode: "current",
      text: "",
    },
  ];

  // Hand-calculated expectations per prefix length (1-indexed)
  const expectedAlphaTokens = [1, 1, 1, 2, 3, 3, 3, 2, 2, 2, 2, 2, 2];
  const expectedLookup = {
    9: {
      tokens: 0,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: false,
    },
    10: {
      tokens: 2,
      loaded: true,
      resident: true,
      residentTokens: 2,
      inContext: true,
      definitionInContext: true,
    },
    11: {
      tokens: 2,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
    13: {
      tokens: 0,
      loaded: true,
      resident: false,
      inContext: false,
      definitionInContext: false,
    },
  };

  const acc = createUsageAccumulator();
  assert.deepEqual(acc.snapshot(), { basis: "estimated", items: [] });

  for (let i = 0; i < events.length; i += 1) {
    acc.observe(events[i]);
    const step = i + 1;
    const incremental = acc.snapshot();
    const batch = contextUsage({ events: events.slice(0, step) });

    assert.equal(incremental.basis, "estimated");
    assert.deepEqual(incremental, batch, `mismatch at prefix length ${step}`);

    const alpha = incremental.items.find((item) => item.name === "alpha");
    assert.equal(
      alpha.tokens,
      expectedAlphaTokens[i],
      `alpha tokens mismatch at step ${step}`,
    );

    if (step === 7) {
      assert.equal(alpha.resident, true);
      assert.equal(alpha.residentTokens, 3);
    }
    if (step === 8) {
      assert.equal(alpha.resident, true);
      assert.equal(alpha.residentTokens, 3);
      assert.equal(alpha.inContext, true);
    }
    if (step === 12) {
      assert.equal(alpha.loaded, false);
      assert.equal(alpha.inContext, true);
      assert.equal(alpha.tokens, 2);
    }

    if (expectedLookup[step] !== undefined) {
      const lookup = incremental.items.find((item) => item.name === "lookup");
      assert.deepEqual(lookup, {
        kind: "tool",
        serverId: "srv-1",
        name: "lookup",
        ...expectedLookup[step],
      });
    }
  }
});

test("snapshots are detached from accumulator mutations and later events", () => {
  const acc = createUsageAccumulator();
  acc.observe({
    kind: "skill",
    name: "writer",
    event: "loaded",
    text: "abcd",
  });

  const first = acc.snapshot();
  first.items[0].tokens = 999;
  first.items.push({
    kind: "skill",
    name: "fake",
    tokens: 1,
    loaded: true,
    resident: false,
  });

  const second = acc.snapshot();
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].tokens, 1);

  acc.observe({
    kind: "skill",
    name: "writer",
    event: "instructions-read",
    text: "efgh",
  });
  assert.equal(second.items[0].tokens, 1);
  assert.equal(acc.snapshot().items[0].tokens, 2);

  acc.clear();
  assert.equal(second.items.length, 1);
  assert.deepEqual(acc.snapshot(), { basis: "estimated", items: [] });
});

test("clear resets session state including split surrogate pairs", () => {
  const acc = createUsageAccumulator();
  acc.observe({
    kind: "skill",
    name: "s",
    event: "loaded",
    text: "123\ud83d",
  });
  assert.equal(acc.snapshot().items[0].tokens, 1);

  acc.clear();
  assert.deepEqual(acc.snapshot(), { basis: "estimated", items: [] });

  // After clear, a lone low surrogate must not merge with the prior session's high surrogate
  acc.observe({
    kind: "skill",
    name: "s",
    event: "loaded",
    text: "\ude00",
  });
  const afterClear = acc.snapshot();
  assert.equal(afterClear.items.length, 1);
  assert.equal(afterClear.items[0].tokens, 1);
  assert.equal(afterClear.items[0].residentTokens, undefined);
});

test("two simultaneous sessions remain independent", () => {
  const sessionA = createUsageAccumulator();
  const sessionB = createUsageAccumulator();

  sessionA.observe({
    kind: "tool",
    serverId: "srv",
    name: "search",
    event: "loaded",
    text: "12345678",
    resident: true,
  });
  sessionB.observe({
    kind: "tool",
    serverId: "srv",
    name: "search",
    event: "loaded",
    codeMode: true,
  });

  sessionA.observe({
    kind: "skill",
    name: "notes",
    event: "loaded",
    text: "abcd",
  });
  sessionB.observe({
    kind: "tool",
    serverId: "srv",
    name: "search",
    event: "definition-shown",
    text: "1234",
  });

  assert.deepEqual(sessionA.snapshot(), {
    basis: "estimated",
    items: [
      {
        kind: "tool",
        serverId: "srv",
        name: "search",
        tokens: 2,
        loaded: true,
        resident: true,
        residentTokens: 2,
        inContext: true,
        definitionInContext: true,
      },
      {
        kind: "skill",
        name: "notes",
        tokens: 1,
        loaded: true,
        resident: false,
        inContext: true,
      },
    ],
  });

  assert.deepEqual(sessionB.snapshot(), {
    basis: "estimated",
    items: [
      {
        kind: "tool",
        serverId: "srv",
        name: "search",
        tokens: 1,
        loaded: true,
        resident: false,
        inContext: true,
        definitionInContext: true,
      },
    ],
  });

  sessionA.clear();
  assert.deepEqual(sessionA.snapshot(), { basis: "estimated", items: [] });
  assert.equal(sessionB.snapshot().items.length, 1);
  assert.equal(sessionB.snapshot().items[0].tokens, 1);
});

test("reported usage takes precedence with detached copy and keeps estimate label when omitted", () => {
  const acc = createUsageAccumulator();
  acc.observe({
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: "12345678",
  });

  const reported = [
    { kind: "skill", name: "guide", tokens: 7, loaded: true, resident: true },
  ];
  const reportedSnap = acc.snapshot(reported);
  assert.equal(reportedSnap.basis, "reported");
  assert.deepEqual(reportedSnap.items, reported);

  reported[0].tokens = 42;
  assert.equal(reportedSnap.items[0].tokens, 7);

  assert.deepEqual(acc.snapshot([]), { basis: "reported", items: [] });

  const estimatedSnap = acc.snapshot();
  assert.equal(estimatedSnap.basis, "estimated");
  assert.equal(estimatedSnap.items[0].tokens, 2);

  // Batch wrapper still validates events even when reported usage is supplied
  assert.throws(
    () =>
      contextUsage({
        reported: [],
        events: [{ kind: "invalid", name: "x", event: "loaded" }],
      }),
    { name: "TypeError", message: "Unknown usage event kind or event name" },
  );
});

test("invalid events throw without mutating accumulator state", () => {
  const acc = createUsageAccumulator();
  acc.observe({
    kind: "skill",
    name: "valid",
    event: "loaded",
    text: "abcd",
  });
  const before = acc.snapshot();

  const invalidEvents = [
    { kind: "other", name: "x", event: "loaded" },
    { kind: "skill", name: "x", event: "unknown" },
    { kind: "tool", serverId: "", name: "x", event: "called" },
    { kind: "skill", name: "x", event: "loaded", textMode: "replace" },
    { kind: "skill", name: "x", event: "loaded", part: "" },
  ];

  for (const event of invalidEvents) {
    assert.throws(() => acc.observe(event), {
      name: "TypeError",
      message: "Unknown usage event kind or event name",
    });
  }

  assert.deepEqual(acc.snapshot(), before);
});

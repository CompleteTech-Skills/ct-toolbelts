import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { replayUsageEstimate } from "../packages/core/src/usage-estimate-replay-cost.ts";

function identityOf(item) {
  return item.kind === "tool"
    ? { kind: "tool", serverId: item.serverId, name: item.name }
    : { kind: "skill", name: item.name };
}

function identityKey(identity) {
  return identity.kind === "tool"
    ? JSON.stringify([identity.kind, identity.serverId, identity.name])
    : JSON.stringify([identity.kind, identity.name]);
}

function independentSnapshot(events, afterEvent, reported) {
  const estimated = contextUsage({ events: events.slice(0, afterEvent) });
  const estimatedById = new Map(
    estimated.items.map((item) => [identityKey(identityOf(item)), item]),
  );
  const estimatedOnly = [];
  const reportedOnly = [];
  const tokenMismatches = [];
  const residentTokenMismatches = [];
  const residentTokenEvidenceGaps = [];
  const presenceMismatches = [];
  let status = "unknown";
  let reportedItems = null;
  let presenceStatus = "unknown";
  let residentTokenStatus = "unknown";

  if (reported !== undefined && reported !== null) {
    const reportedById = new Map(
      reported.map((item) => [identityKey(identityOf(item)), item]),
    );
    for (const [key, estimate] of estimatedById) {
      const observed = reportedById.get(key);
      if (observed === undefined) {
        estimatedOnly.push(identityOf(estimate));
        residentTokenEvidenceGaps.push({
          identity: identityOf(estimate),
          estimatedReported: estimate.residentTokens !== undefined,
          reportedReported: false,
        });
      } else {
        if (estimate.tokens !== observed.tokens) {
          tokenMismatches.push({
            identity: identityOf(estimate),
            estimatedTokens: estimate.tokens,
            reportedTokens: observed.tokens,
          });
        }
        if (
          estimate.residentTokens === undefined ||
          observed.residentTokens === undefined
        ) {
          residentTokenEvidenceGaps.push({
            identity: identityOf(estimate),
            estimatedReported: estimate.residentTokens !== undefined,
            reportedReported: observed.residentTokens !== undefined,
          });
        } else if (estimate.residentTokens !== observed.residentTokens) {
          residentTokenMismatches.push({
            identity: identityOf(estimate),
            estimatedTokens: estimate.residentTokens,
            reportedTokens: observed.residentTokens,
          });
        }
        const fields = ["loaded", "resident"];
        if (observed.inContext !== undefined) fields.push("inContext");
        if (observed.definitionInContext !== undefined) {
          fields.push("definitionInContext");
        }
        for (const field of fields) {
          if (
            typeof observed[field] === "boolean" &&
            typeof estimate[field] === "boolean" &&
            observed[field] !== estimate[field]
          ) {
            presenceMismatches.push({
              identity: identityOf(estimate),
              field,
              estimated: estimate[field],
              reported: observed[field],
            });
          }
        }
      }
    }
    for (const [key, observed] of reportedById) {
      if (!estimatedById.has(key)) {
        reportedOnly.push(identityOf(observed));
        residentTokenEvidenceGaps.push({
          identity: identityOf(observed),
          estimatedReported: false,
          reportedReported: observed.residentTokens !== undefined,
        });
      }
    }
    reportedItems = reported.length;
    presenceStatus = presenceMismatches.length === 0 ? "match" : "diverged";
    residentTokenStatus =
      residentTokenMismatches.length > 0
        ? "diverged"
        : residentTokenEvidenceGaps.length > 0
          ? "unknown"
          : "match";
    status =
      estimatedOnly.length === 0 &&
      reportedOnly.length === 0 &&
      tokenMismatches.length === 0
        ? "match"
        : "diverged";
  }

  return {
    afterEvent,
    status,
    estimatedItems: estimated.items.length,
    reportedItems,
    estimatedOnly,
    reportedOnly,
    tokenMismatches,
    residentTokenStatus,
    residentTokenMismatches,
    residentTokenEvidenceGaps,
    presenceStatus,
    presenceMismatches,
  };
}

test("matches independent prefix evaluation across growth, shrinkage, repeated parts, Unicode, resident snapshots, code mode, and unloads", () => {
  const highSurrogate = "\uD83D";
  const lowSurrogate = "\uDE00";

  const events = [
    // Skill load with Unicode code points and resident snapshot
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "😀abc",
      resident: true,
    },
    // Additive part read
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-one-text",
      textMode: "additional",
      part: "refs/a.md",
    },
    // Repeated part (should deduplicate)
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-one-text",
      textMode: "additional",
      part: "refs/a.md",
    },
    // Same text under a different part (should accumulate)
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-one-text",
      textMode: "additional",
      part: "refs/b.md",
    },
    // Split surrogate pair across chunks
    {
      kind: "skill",
      name: "emoji-split",
      event: "loaded",
      text: `ab${highSurrogate}`,
    },
    {
      kind: "skill",
      name: "emoji-split",
      event: "instructions-read",
      text: `${lowSurrogate}cd`,
    },
    // Code-mode tool loaded without definition
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    // Tool definition shown later
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "schema-1234",
      resident: true,
    },
    // Same tool name on a different server (non-code-mode)
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      text: "other-def",
    },
    // Unload skill while text stays in context
    { kind: "skill", name: "guide", event: "unloaded" },
    // Replace skill with shorter current text retaining one fragment
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-one-text",
      textMode: "current",
      resident: false,
    },
    // Current growth from previous current-only text
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "part-one-text-extended",
      textMode: "current",
    },
    // Clear tool definition via empty current replacement
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    // Unload second tool
    { kind: "tool", serverId: "server-b", name: "lookup", event: "unloaded" },
  ];

  // Deliberately unsorted with ties and synthetic reported readings
  const measurements = [
    { afterEvent: 14, reported: [] },
    {
      afterEvent: 1,
      reported: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1,
          loaded: true,
          resident: true,
          residentTokens: 1,
          inContext: true,
        },
      ],
    },
    { afterEvent: 6 },
    { afterEvent: 3, reported: null },
    {
      afterEvent: 8,
      reported: [
        {
          kind: "skill",
          name: "guide",
          tokens: 8,
          loaded: true,
          resident: true,
          residentTokens: 1,
          inContext: true,
        },
        {
          kind: "skill",
          name: "emoji-split",
          tokens: 2,
          loaded: true,
          resident: false,
          inContext: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "lookup",
          tokens: 3,
          loaded: true,
          resident: true,
          residentTokens: 3,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
    {
      afterEvent: 11,
      reported: [
        {
          kind: "skill",
          name: "guide",
          tokens: 4,
          loaded: false,
          resident: false,
          inContext: true,
        },
      ],
    },
    { afterEvent: 13, reported: [] },
  ];

  // Add measurements for every event checkpoint to compare all prefixes
  for (let i = 1; i <= events.length; i += 1) {
    measurements.push({
      afterEvent: i,
      reported: contextUsage({ events: events.slice(0, i) }).items,
    });
  }

  const expectedOrdered = [...measurements].sort(
    (a, b) => a.afterEvent - b.afterEvent,
  );
  const expectedSnapshots = expectedOrdered.map((m) =>
    independentSnapshot(events, m.afterEvent, m.reported),
  );
  const expectedFirstDivergence =
    expectedSnapshots.find((s) => s.status === "diverged") ?? null;

  const actual = replayUsageEstimate({ events, measurements });
  assert.deepEqual(actual.snapshots, expectedSnapshots);
  assert.deepEqual(actual.firstDivergence, expectedFirstDivergence);
});

test("preserves stable ordering and independent results for tied measurements", () => {
  const events = [
    { kind: "skill", name: "alpha", event: "loaded", text: "abcd" },
    { kind: "skill", name: "beta", event: "loaded", text: "efgh" },
  ];

  const result = replayUsageEstimate({
    events,
    measurements: [
      { afterEvent: 1, reported: undefined },
      { afterEvent: 1, reported: [] },
      {
        afterEvent: 1,
        reported: [
          {
            kind: "skill",
            name: "alpha",
            tokens: 1,
            loaded: true,
            resident: false,
            inContext: true,
          },
        ],
      },
      { afterEvent: 1, reported: null },
      {
        afterEvent: 1,
        reported: [
          {
            kind: "skill",
            name: "alpha",
            tokens: 99,
            loaded: false,
            resident: true,
            inContext: false,
          },
        ],
      },
    ],
  });

  assert.equal(result.snapshots.length, 5);
  assert.deepEqual(
    result.snapshots.map((s) => s.status),
    ["unknown", "diverged", "match", "unknown", "diverged"],
  );
  assert.deepEqual(
    result.snapshots.map((s) => s.reportedItems),
    [null, 0, 1, null, 1],
  );
  assert.equal(result.firstDivergence, result.snapshots[1]);

  // Mutating one tied snapshot must not affect the others
  result.snapshots[1].estimatedOnly.push({ kind: "skill", name: "mutated" });
  result.snapshots[4].tokenMismatches.length = 0;
  assert.deepEqual(result.snapshots[2].estimatedOnly, []);
  assert.equal(result.snapshots[2].status, "match");
  assert.equal(result.snapshots[4].status, "diverged");
});

test("visits each event at most once up to the last requested measurement on a long synthetic history", () => {
  const totalEvents = 2000;
  const lastRequested = 1500;
  const visitCounts = new Array(totalEvents).fill(0);

  const rawEvents = Array.from({ length: totalEvents }, (_, index) => {
    const slot = index % 5;
    if (slot === 0) {
      return {
        kind: "skill",
        name: `skill-${index % 4}`,
        event: "instructions-read",
        text: `chunk-${index}`,
        textMode: "additional",
        part: `part-${index % 3}`,
      };
    }
    return {
      kind: "tool",
      serverId: `srv-${index % 2}`,
      name: `tool-${index % 3}`,
      event: slot === 1 ? "loaded" : "definition-shown",
      text: `def-${index}`,
    };
  });

  const trackedEvents = new Proxy(rawEvents, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        const index = Number(prop);
        if (index >= 0 && index < target.length) {
          visitCounts[index] += 1;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const measurements = [];
  for (let checkpoint = lastRequested; checkpoint >= 50; checkpoint -= 50) {
    measurements.push({ afterEvent: checkpoint, reported: null });
    measurements.push({ afterEvent: checkpoint });
  }

  const result = replayUsageEstimate({
    events: trackedEvents,
    measurements,
  });

  assert.equal(result.snapshots.length, 60);
  for (let i = 0; i < lastRequested; i += 1) {
    assert.equal(
      visitCounts[i],
      1,
      `expected event index ${i} to be visited exactly once`,
    );
  }
  for (let i = lastRequested; i < totalEvents; i += 1) {
    assert.equal(
      visitCounts[i],
      0,
      `expected event index ${i} past last measurement not to be visited`,
    );
  }
});

test("returns empty replay without visiting events when measurements is empty", () => {
  let visited = 0;
  const trackedEvents = new Proxy(
    [{ kind: "skill", name: "guide", event: "loaded", text: "abcd" }],
    {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) visited += 1;
        return Reflect.get(target, prop, receiver);
      },
    },
  );

  const result = replayUsageEstimate({
    events: trackedEvents,
    measurements: [],
  });

  assert.deepEqual(result, { snapshots: [], firstDivergence: null });
  assert.equal(visited, 0);
});

test("does not inspect invalid events beyond the last requested measurement", () => {
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "abcd" },
    { kind: "invalid", name: "bad", event: "loaded" },
  ];

  const result = replayUsageEstimate({
    events,
    measurements: [{ afterEvent: 1, reported: [] }],
  });

  assert.equal(result.snapshots.length, 1);
  assert.equal(result.snapshots[0].status, "diverged");

  assert.throws(
    () =>
      replayUsageEstimate({
        events,
        measurements: [{ afterEvent: 2, reported: [] }],
      }),
    TypeError,
  );
});

test("keeps absent readings distinct from measured empty lists", () => {
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "abcd" },
  ];

  const result = replayUsageEstimate({
    events,
    measurements: [
      { afterEvent: 1 },
      { afterEvent: 1, reported: null },
      { afterEvent: 1, reported: [] },
    ],
  });

  assert.equal(result.snapshots[0].status, "unknown");
  assert.equal(result.snapshots[0].reportedItems, null);
  assert.equal(result.snapshots[0].residentTokenStatus, "unknown");
  assert.equal(result.snapshots[0].presenceStatus, "unknown");

  assert.equal(result.snapshots[1].status, "unknown");
  assert.equal(result.snapshots[1].reportedItems, null);
  assert.equal(result.snapshots[1].residentTokenStatus, "unknown");
  assert.equal(result.snapshots[1].presenceStatus, "unknown");

  assert.equal(result.snapshots[2].status, "diverged");
  assert.equal(result.snapshots[2].reportedItems, 0);
  assert.equal(result.snapshots[2].presenceStatus, "match");
  assert.deepEqual(result.snapshots[2].estimatedOnly, [
    { kind: "skill", name: "guide" },
  ]);
  assert.deepEqual(result.snapshots[2].reportedOnly, []);
  assert.equal(result.firstDivergence.afterEvent, 1);
});

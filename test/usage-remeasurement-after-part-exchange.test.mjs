import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";

// Every token count and text fragment below is synthetic fixture data for
// arithmetic verification only; no tokenizer accuracy claims are made.
const reportItem = (kind, name, tokens, serverId) => ({
  kind,
  ...(serverId === undefined ? {} : { serverId }),
  name,
  tokens,
  loaded: true,
  resident: false,
});

function countCodePoints(text) {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function independentEstimate(text) {
  return Math.ceil(countCodePoints(text) / 4);
}

function identityKey(item) {
  return item.kind === "tool"
    ? JSON.stringify(["tool", item.serverId, item.name])
    : JSON.stringify(["skill", item.name]);
}

function mapByIdentity(items) {
  const map = new Map();
  for (const item of items) {
    map.set(identityKey(item), item);
  }
  return map;
}

test("reconciles exchanged skill instruction bodies with flat total, repeated parts, same-name tools, and reordered report", () => {
  const alphaHeader = "alpha-hdr"; // 9 code points -> ceil(9/4) = 3
  const alphaBody = "ALPHA-BODY-1"; // 12 code points -> alpha full 21 -> ceil(21/4) = 6
  const betaHeader = "beta-hdr!"; // 9 code points -> ceil(9/4) = 3
  const betaBody = "BETA-BODY-12"; // 12 code points -> beta full 21 -> ceil(21/4) = 6
  const serverAText = "lookup-a-schema!"; // 16 code points -> ceil(16/4) = 4
  const serverBText = "lookup-b-schema-extended"; // 24 code points -> ceil(24/4) = 6

  // Confirm the two skills are identically sized at both header-only and full-body states.
  assert.equal(countCodePoints(alphaHeader), countCodePoints(betaHeader));
  assert.equal(countCodePoints(alphaBody), countCodePoints(betaBody));
  assert.equal(
    independentEstimate(alphaHeader + alphaBody) -
      independentEstimate(alphaHeader),
    independentEstimate(betaHeader + betaBody) -
      independentEstimate(betaHeader),
  );

  // Before the exchange: alpha holds its full body; beta holds only its header.
  const beforeEvents = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      part: "header",
      text: alphaHeader,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "body",
      text: alphaBody,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "body",
      text: alphaBody,
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "header",
      text: betaHeader,
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "header",
      text: betaHeader,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      part: "schema",
      text: serverAText,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "schema",
      text: serverAText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      part: "schema",
      text: serverBText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      part: "schema",
      text: serverBText,
    },
  ];

  // After the exchange: replace alpha's current text with its header only,
  // and expand beta with its full body by the same rounded amount (3 tokens).
  const afterEvents = [
    ...beforeEvents,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      textMode: "current",
      text: alphaHeader,
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "body",
      text: betaBody,
    },
    // Repeat beta's newly added part to ensure repeated parts do not double-count.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "body",
      text: betaBody,
    },
  ];

  const expectedBefore = new Map([
    [
      identityKey({ kind: "skill", name: "alpha" }),
      independentEstimate(alphaHeader + alphaBody),
    ],
    [
      identityKey({ kind: "skill", name: "beta" }),
      independentEstimate(betaHeader),
    ],
    [
      identityKey({ kind: "tool", serverId: "server-a", name: "lookup" }),
      independentEstimate(serverAText),
    ],
    [
      identityKey({ kind: "tool", serverId: "server-b", name: "lookup" }),
      independentEstimate(serverBText),
    ],
  ]);

  const expectedAfter = new Map([
    [
      identityKey({ kind: "skill", name: "alpha" }),
      independentEstimate(alphaHeader),
    ],
    [
      identityKey({ kind: "skill", name: "beta" }),
      independentEstimate(betaHeader + betaBody),
    ],
    [
      identityKey({ kind: "tool", serverId: "server-a", name: "lookup" }),
      independentEstimate(serverAText),
    ],
    [
      identityKey({ kind: "tool", serverId: "server-b", name: "lookup" }),
      independentEstimate(serverBText),
    ],
  ]);

  // Verify contextUsage agrees with independent character-count estimates before and after.
  const beforeUsage = contextUsage({ events: beforeEvents });
  assert.equal(beforeUsage.basis, "estimated");
  assert.equal(beforeUsage.items.length, expectedBefore.size);
  for (const item of beforeUsage.items) {
    assert.equal(item.tokens, expectedBefore.get(identityKey(item)));
  }

  const afterUsage = contextUsage({ events: afterEvents });
  assert.equal(afterUsage.basis, "estimated");
  assert.equal(afterUsage.items.length, expectedAfter.size);
  for (const item of afterUsage.items) {
    assert.equal(item.tokens, expectedAfter.get(identityKey(item)));
  }

  // The combined estimate across both skills is unchanged (9 before, 9 after).
  assert.equal(
    expectedBefore.get(identityKey({ kind: "skill", name: "alpha" })) +
      expectedBefore.get(identityKey({ kind: "skill", name: "beta" })),
    expectedAfter.get(identityKey({ kind: "skill", name: "alpha" })) +
      expectedAfter.get(identityKey({ kind: "skill", name: "beta" })),
  );

  // Synthetic reports: previous reflects pre-exchange totals; current is reordered
  // and reflects post-exchange skill readings plus opposite tool shifts.
  const previous = [
    reportItem("skill", "alpha", 6),
    reportItem("skill", "beta", 3),
    reportItem("tool", "lookup", 4, "server-a"),
    reportItem("tool", "lookup", 6, "server-b"),
  ];
  const currentReordered = [
    reportItem("tool", "lookup", 4, "server-b"),
    reportItem("skill", "beta", 6),
    reportItem("tool", "lookup", 6, "server-a"),
    reportItem("skill", "alpha", 3),
  ];

  const reconciled = reconcileUsageRemeasurement({
    events: afterEvents,
    previous,
    current: currentReordered,
  });

  assert.equal(reconciled.status, "available");
  assert.equal(reconciled.totalSizeChange, 0);
  assert.deepEqual(reconciled.newlyReported, []);
  assert.deepEqual(reconciled.noLongerReported, []);
  assert.equal(reconciled.sizeChanges.length, 4);

  const afterUsageById = mapByIdentity(afterUsage.items);
  const previousById = mapByIdentity(previous);
  const currentById = mapByIdentity(currentReordered);
  const changesById = new Map(
    reconciled.sizeChanges.map((entry) => [identityKey(entry.identity), entry]),
  );

  for (const [key, independentTokens] of expectedAfter) {
    const entry = changesById.get(key);
    assert.ok(entry, `Missing reconciliation entry for ${key}`);
    assert.equal(entry.estimatedTokens, afterUsageById.get(key).tokens);
    assert.equal(entry.estimatedTokens, independentTokens);
    assert.equal(entry.previousTokens, previousById.get(key).tokens);
    assert.equal(entry.currentTokens, currentById.get(key).tokens);
    assert.equal(
      entry.changeTokens,
      entry.currentTokens - entry.previousTokens,
    );
    assert.equal(
      entry.previousDifferenceTokens,
      entry.previousTokens - independentTokens,
    );
    assert.equal(
      entry.currentDifferenceTokens,
      entry.currentTokens - independentTokens,
    );
  }

  // Opposite signed differences and changes must remain visible despite totalSizeChange === 0.
  assert.deepEqual(
    changesById.get(identityKey({ kind: "skill", name: "alpha" })),
    {
      identity: { kind: "skill", name: "alpha" },
      previousTokens: 6,
      currentTokens: 3,
      changeTokens: -3,
      estimatedTokens: 3,
      previousDifferenceTokens: 3,
      currentDifferenceTokens: 0,
    },
  );
  assert.deepEqual(
    changesById.get(identityKey({ kind: "skill", name: "beta" })),
    {
      identity: { kind: "skill", name: "beta" },
      previousTokens: 3,
      currentTokens: 6,
      changeTokens: 3,
      estimatedTokens: 6,
      previousDifferenceTokens: -3,
      currentDifferenceTokens: 0,
    },
  );
  assert.deepEqual(
    changesById.get(
      identityKey({ kind: "tool", serverId: "server-a", name: "lookup" }),
    ),
    {
      identity: { kind: "tool", serverId: "server-a", name: "lookup" },
      previousTokens: 4,
      currentTokens: 6,
      changeTokens: 2,
      estimatedTokens: 4,
      previousDifferenceTokens: 0,
      currentDifferenceTokens: 2,
    },
  );
  assert.deepEqual(
    changesById.get(
      identityKey({ kind: "tool", serverId: "server-b", name: "lookup" }),
    ),
    {
      identity: { kind: "tool", serverId: "server-b", name: "lookup" },
      previousTokens: 6,
      currentTokens: 4,
      changeTokens: -2,
      estimatedTokens: 6,
      previousDifferenceTokens: 0,
      currentDifferenceTokens: -2,
    },
  );
});

test("replaying a part removed by textMode current restores its estimate instead of skipping it", () => {
  const header = "alpha-hdr"; // 9 code points -> 3
  const body = "ALPHA-BODY-1"; // 12 code points -> 21 total -> 6

  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      part: "header",
      text: header,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "body",
      text: body,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      textMode: "current",
      text: header,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "body",
      text: body,
    },
  ];

  const usage = contextUsage({ events });
  const expected = independentEstimate(header + body);
  assert.equal(usage.items[0].tokens, expected);

  const reconciled = reconcileUsageRemeasurement({
    events,
    previous: [reportItem("skill", "alpha", 3)],
    current: [reportItem("skill", "alpha", 6)],
  });

  assert.equal(reconciled.status, "available");
  assert.deepEqual(reconciled.sizeChanges[0], {
    identity: { kind: "skill", name: "alpha" },
    previousTokens: 3,
    currentTokens: 6,
    changeTokens: 3,
    estimatedTokens: expected,
    previousDifferenceTokens: -3,
    currentDifferenceTokens: 0,
  });
});

test("keeps a missing report unknown and distinguishes absent readings from zero", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      part: "header",
      text: "alpha-hdr",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      part: "schema",
      text: "lookup-a-schema!",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      part: "schema",
      text: "lookup-b-schema-extended",
    },
  ];

  const missingPrevious = reconcileUsageRemeasurement({
    events,
    previous: null,
    current: [reportItem("skill", "alpha", 3)],
  });
  assert.deepEqual(missingPrevious, {
    status: "unknown",
    totalSizeChange: null,
    sizeChanges: [],
    newlyReported: [],
    noLongerReported: [],
  });

  const missingCurrent = reconcileUsageRemeasurement({
    events,
    previous: [reportItem("skill", "alpha", 3)],
    current: undefined,
  });
  assert.deepEqual(missingCurrent, {
    status: "unknown",
    totalSizeChange: null,
    sizeChanges: [],
    newlyReported: [],
    noLongerReported: [],
  });

  // A later report that omits one same-name tool server and adds another must
  // list them as absent/new rather than turning missing readings into zeros.
  const partialUpdate = reconcileUsageRemeasurement({
    events,
    previous: [
      reportItem("skill", "alpha", 3),
      reportItem("tool", "lookup", 4, "server-a"),
      reportItem("tool", "lookup", 6, "server-b"),
    ],
    current: [
      reportItem("tool", "lookup", 4, "server-c"),
      reportItem("tool", "lookup", 5, "server-a"),
      reportItem("skill", "alpha", 2),
    ],
  });

  assert.equal(partialUpdate.status, "available");
  assert.equal(partialUpdate.totalSizeChange, 0);
  assert.deepEqual(partialUpdate.noLongerReported, [
    { kind: "tool", serverId: "server-b", name: "lookup" },
  ]);
  assert.deepEqual(partialUpdate.newlyReported, [
    { kind: "tool", serverId: "server-c", name: "lookup" },
  ]);
  assert.deepEqual(
    partialUpdate.sizeChanges.map((entry) => [
      entry.identity.kind,
      entry.identity.serverId ?? null,
      entry.identity.name,
      entry.changeTokens,
      entry.previousDifferenceTokens,
      entry.currentDifferenceTokens,
    ]),
    [
      ["skill", null, "alpha", -1, 0, -1],
      ["tool", "server-a", "lookup", 1, 0, 1],
    ],
  );
});

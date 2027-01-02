import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

// Each character is a single Unicode code point, mixing ASCII, combining marks,
// and supplementary characters so UTF-16 length diverges from code-point count.
const MIXED_POOL = [
  "e",
  "\u0301",
  "\u{10437}",
  "\u{1F9ED}",
  "a",
  "\u0308",
  "\u{1F600}",
  "z",
  "\u0300",
  "\u{1D11E}",
  "m",
  "\u{1F680}",
];

const UNIQUE_APPEND_POOL = [
  "\u{1F30D}",
  "\u{1F30E}",
  "\u{1F30F}",
  "\u{1F311}",
  "\u{1F315}",
  "\u{1F319}",
  "\u{1F31F}",
  "\u{1F320}",
  "\u{1F331}",
  "\u{1F332}",
  "\u{1F333}",
  "\u{1F334}",
  "\u0302",
  "\u0303",
  "\u0304",
  "\u0307",
  "\u030A",
  "\u030C",
  "\u0327",
  "\u{10400}",
  "\u{10401}",
  "\u{10402}",
  "\u{10403}",
  "\u{10404}",
];

function makeMixedText(codePoints, offset = 0) {
  let out = "";
  for (let i = 0; i < codePoints; i += 1) {
    out += MIXED_POOL[(offset + i) % MIXED_POOL.length];
  }
  assert.equal(countCodePoints(out), codePoints);
  return out;
}

let appendCounter = 0;

function makeNewAppendText(codePoints) {
  if (codePoints === 0) return "";
  let out = "";
  for (let i = 0; i < codePoints; i += 1) {
    const ch =
      UNIQUE_APPEND_POOL[(appendCounter + i) % UNIQUE_APPEND_POOL.length];
    out += ch;
  }
  appendCounter += codePoints;
  assert.equal(countCodePoints(out), codePoints);
  return out;
}

function findUsageTool(usage, serverId, name) {
  const item = usage.items.find(
    (entry) =>
      entry.kind === "tool" &&
      entry.serverId === serverId &&
      entry.name === name,
  );
  assert.ok(item, `missing tool ${serverId}/${name} in contextUsage`);
  return item;
}

function lastCheckpointForTool(accounting, serverId, name) {
  for (let i = accounting.checkpoints.length - 1; i >= 0; i -= 1) {
    const cp = accounting.checkpoints[i];
    if (cp.kind === "tool" && cp.serverId === serverId && cp.name === name) {
      return cp;
    }
  }
  assert.fail(`missing checkpoint for tool ${serverId}/${name}`);
}

function verifyPredictedDistanceAt({
  events,
  checkpointIndex,
  targetServerId,
  peerServerId,
  toolName,
  targetText,
  peerText,
  targetResidentText,
  peerResidentText,
  expectTargetDefinition,
  expectPeerDefinition,
}) {
  const prefix = events.slice(0, checkpointIndex + 1);
  const originalSnapshot = structuredClone(prefix);

  const accounting = accountUsageText(prefix);
  assert.equal(accounting.basis, "estimated");
  const cp = accounting.checkpoints[checkpointIndex];
  assert.equal(cp.kind, "tool");
  assert.equal(cp.serverId, targetServerId);
  assert.equal(cp.name, toolName);

  const baseCodePoints = countCodePoints(targetText);
  const baseTokens = estimateItemSize(targetText);
  const distance = cp.estimatedCharactersUntilNextToken;

  assert.equal(cp.estimatedCodePoints, baseCodePoints);
  assert.equal(cp.estimatedTokens, baseTokens);
  assert.ok(
    Number.isInteger(distance) && distance >= 1 && distance <= 4,
    `expected distance in [1, 4], got ${distance}`,
  );

  // Independently verify contextUsage and estimateItemSize on the prefix.
  const baseUsage = contextUsage({ events: prefix });
  assert.equal(baseUsage.basis, "estimated");
  const baseTarget = findUsageTool(baseUsage, targetServerId, toolName);
  const basePeer = findUsageTool(baseUsage, peerServerId, toolName);
  assert.equal(baseTarget.tokens, baseTokens);
  assert.equal(baseTarget.tokens, cp.estimatedTokens);
  assert.equal(baseTarget.definitionInContext, expectTargetDefinition);
  assert.equal(basePeer.tokens, estimateItemSize(peerText));
  assert.equal(basePeer.definitionInContext, expectPeerDefinition);

  const expectedTargetResidentTokens =
    targetResidentText === undefined
      ? undefined
      : estimateItemSize(targetResidentText);
  const expectedTargetResidentCodePoints =
    targetResidentText === undefined
      ? undefined
      : countCodePoints(targetResidentText);
  const expectedPeerResidentTokens =
    peerResidentText === undefined
      ? undefined
      : estimateItemSize(peerResidentText);
  const expectedPeerResidentCodePoints =
    peerResidentText === undefined
      ? undefined
      : countCodePoints(peerResidentText);

  assert.equal(
    cp.residentEstimatedCodePoints,
    expectedTargetResidentCodePoints,
  );
  assert.equal(cp.residentEstimatedTokens, expectedTargetResidentTokens);
  assert.equal(baseTarget.residentTokens, expectedTargetResidentTokens);
  assert.equal(basePeer.residentTokens, expectedPeerResidentTokens);

  const basePeerSnapshot = structuredClone(basePeer);
  const basePeerAccounting = lastCheckpointForTool(
    accounting,
    peerServerId,
    toolName,
  );
  assert.equal(
    basePeerAccounting.estimatedCodePoints,
    countCodePoints(peerText),
  );
  assert.equal(basePeerAccounting.estimatedTokens, estimateItemSize(peerText));
  assert.equal(
    basePeerAccounting.residentEstimatedCodePoints,
    expectedPeerResidentCodePoints,
  );
  assert.equal(
    basePeerAccounting.residentEstimatedTokens,
    expectedPeerResidentTokens,
  );

  // Branch 1: append exactly `distance` new Unicode code points.
  const exactText = makeNewAppendText(distance);
  assert.ok(!targetText.includes(exactText));
  const exactBranch = [
    ...prefix,
    {
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text: exactText,
      textMode: "additional",
      part: `probe-exact-${checkpointIndex}`,
    },
  ];
  const exactAccounting = accountUsageText(exactBranch);
  const exactCp = exactAccounting.checkpoints.at(-1);
  assert.equal(exactAccounting.basis, "estimated");
  assert.equal(exactCp.estimatedCodePoints, baseCodePoints + distance);
  assert.equal(exactCp.estimatedTokens, baseTokens + 1);
  assert.equal(
    exactCp.residentEstimatedCodePoints,
    expectedTargetResidentCodePoints,
  );
  assert.equal(exactCp.residentEstimatedTokens, expectedTargetResidentTokens);

  const exactUsage = contextUsage({ events: exactBranch });
  assert.equal(exactUsage.basis, "estimated");
  const exactTarget = findUsageTool(exactUsage, targetServerId, toolName);
  const exactPeer = findUsageTool(exactUsage, peerServerId, toolName);
  assert.equal(exactTarget.tokens, baseTokens + 1);
  assert.equal(exactTarget.tokens, estimateItemSize(targetText + exactText));
  assert.equal(exactTarget.residentTokens, expectedTargetResidentTokens);
  assert.deepEqual(exactPeer, basePeerSnapshot);

  const exactPeerCp = lastCheckpointForTool(
    exactAccounting,
    peerServerId,
    toolName,
  );
  assert.equal(exactPeerCp.estimatedCodePoints, countCodePoints(peerText));
  assert.equal(exactPeerCp.estimatedTokens, estimateItemSize(peerText));
  assert.equal(
    exactPeerCp.residentEstimatedCodePoints,
    expectedPeerResidentCodePoints,
  );
  assert.equal(exactPeerCp.residentEstimatedTokens, expectedPeerResidentTokens);

  // Branch 2: append exactly `distance - 1` new Unicode code points.
  const oneFewerText = makeNewAppendText(distance - 1);
  if (oneFewerText.length > 0) {
    assert.ok(!targetText.includes(oneFewerText));
  }
  const oneFewerBranch = [
    ...prefix,
    {
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text: oneFewerText,
      textMode: "additional",
      part: `probe-fewer-${checkpointIndex}`,
    },
  ];
  const oneFewerAccounting = accountUsageText(oneFewerBranch);
  const oneFewerCp = oneFewerAccounting.checkpoints.at(-1);
  assert.equal(oneFewerAccounting.basis, "estimated");
  assert.equal(oneFewerCp.estimatedCodePoints, baseCodePoints + (distance - 1));
  assert.equal(oneFewerCp.estimatedTokens, baseTokens);
  assert.equal(
    oneFewerCp.residentEstimatedCodePoints,
    expectedTargetResidentCodePoints,
  );
  assert.equal(
    oneFewerCp.residentEstimatedTokens,
    expectedTargetResidentTokens,
  );

  const oneFewerUsage = contextUsage({ events: oneFewerBranch });
  assert.equal(oneFewerUsage.basis, "estimated");
  const oneFewerTarget = findUsageTool(oneFewerUsage, targetServerId, toolName);
  const oneFewerPeer = findUsageTool(oneFewerUsage, peerServerId, toolName);
  assert.equal(oneFewerTarget.tokens, baseTokens);
  assert.equal(
    oneFewerTarget.tokens,
    estimateItemSize(targetText + oneFewerText),
  );
  assert.equal(oneFewerTarget.residentTokens, expectedTargetResidentTokens);
  assert.deepEqual(oneFewerPeer, basePeerSnapshot);

  const oneFewerPeerCp = lastCheckpointForTool(
    oneFewerAccounting,
    peerServerId,
    toolName,
  );
  assert.equal(oneFewerPeerCp.estimatedCodePoints, countCodePoints(peerText));
  assert.equal(oneFewerPeerCp.estimatedTokens, estimateItemSize(peerText));
  assert.equal(
    oneFewerPeerCp.residentEstimatedCodePoints,
    expectedPeerResidentCodePoints,
  );
  assert.equal(
    oneFewerPeerCp.residentEstimatedTokens,
    expectedPeerResidentTokens,
  );

  // Confirm the input history was never mutated.
  assert.deepEqual(prefix, originalSnapshot);
}

test("current replacements across all four remainders verify exact and one-fewer distances", () => {
  const toolName = "search";
  const peerServerId = "beta";
  const targetServerId = "alpha";

  const peerInitial = "p\u0301\u{10437}\u{1F9ED}x"; // 5 code points -> 2 tokens
  const alphaSnapshot = "s\u0301\u{1F600}a\u{10437}b"; // 6 code points -> 2 tokens
  assert.equal(countCodePoints(peerInitial), 5);
  assert.ok(peerInitial.length > countCodePoints(peerInitial));
  assert.equal(countCodePoints(alphaSnapshot), 6);
  assert.ok(alphaSnapshot.length > countCodePoints(alphaSnapshot));

  // Replacements hit remainders 0, 1, 2, 3, plus an empty replacement (remainder 0).
  const replacements = [
    { text: "", expectedRemainder: 0 },
    { text: makeMixedText(4, 1), expectedRemainder: 0 },
    { text: makeMixedText(5, 2), expectedRemainder: 1 },
    { text: makeMixedText(6, 3), expectedRemainder: 2 },
    { text: makeMixedText(7, 4), expectedRemainder: 3 },
    { text: makeMixedText(8, 5), expectedRemainder: 0 },
    { text: makeMixedText(9, 6), expectedRemainder: 1 },
    { text: makeMixedText(10, 7), expectedRemainder: 2 },
    { text: makeMixedText(11, 8), expectedRemainder: 3 },
  ];

  const events = [
    {
      kind: "tool",
      serverId: peerServerId,
      name: toolName,
      event: "loaded",
      text: peerInitial,
      resident: true,
    },
    {
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "loaded",
      text: alphaSnapshot,
      resident: true,
    },
  ];

  const seenRemainders = new Set();
  for (const { text, expectedRemainder } of replacements) {
    assert.equal(countCodePoints(text) % 4, expectedRemainder);
    if (text.length > 0) {
      assert.ok(text.length > countCodePoints(text));
    }
    seenRemainders.add(expectedRemainder);

    events.push({
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text,
      textMode: "current",
    });

    verifyPredictedDistanceAt({
      events,
      checkpointIndex: events.length - 1,
      targetServerId,
      peerServerId,
      toolName,
      targetText: text,
      peerText: peerInitial,
      targetResidentText: alphaSnapshot,
      peerResidentText: peerInitial,
      expectTargetDefinition: text.length > 0,
      expectPeerDefinition: true,
    });
  }

  assert.deepEqual([...seenRemainders].sort(), [0, 1, 2, 3]);
});

test("ignored repeats across all four remainders preserve predicted distances, peer, and snapshot", () => {
  const toolName = "search";
  const targetServerId = "alpha";
  const peerServerId = "beta";

  const peerText = "b\u{1F9ED}e\u0301\u{10437}"; // 5 code points
  assert.equal(countCodePoints(peerText), 5);

  const seedFragments = [
    { text: "k\u0301\u{10437}q", part: "schema-a" }, // 4 code points (rem 0)
    { text: "\u{1F600}", part: "schema-b" }, // +1 -> 5 (rem 1)
    { text: "r", part: "schema-c" }, // +1 -> 6 (rem 2)
    { text: "\u0308", part: "schema-d" }, // +1 -> 7 (rem 3)
  ];

  const events = [
    {
      kind: "tool",
      serverId: peerServerId,
      name: toolName,
      event: "loaded",
      text: peerText,
      resident: true,
    },
  ];

  let accumulated = "";
  let residentSnapshot;
  const seenRemainders = new Set();

  for (const [index, { text, part }] of seedFragments.entries()) {
    accumulated += text;
    const isResidentEvent = index === 0;
    if (isResidentEvent) residentSnapshot = accumulated;

    events.push({
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text,
      textMode: "additional",
      part,
      ...(isResidentEvent ? { resident: true } : {}),
    });

    // Repeat the same named part (ignored).
    events.push({
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text,
      textMode: "additional",
      part,
    });
    const partRepeatIndex = events.length - 1;

    // Repeat the same fragment without a part name (also ignored because represented).
    events.push({
      kind: "tool",
      serverId: targetServerId,
      name: toolName,
      event: "definition-shown",
      text,
    });
    const defaultRepeatIndex = events.length - 1;

    seenRemainders.add(countCodePoints(accumulated) % 4);

    for (const checkpointIndex of [partRepeatIndex, defaultRepeatIndex]) {
      verifyPredictedDistanceAt({
        events,
        checkpointIndex,
        targetServerId,
        peerServerId,
        toolName,
        targetText: accumulated,
        peerText,
        targetResidentText: residentSnapshot,
        peerResidentText: peerText,
        expectTargetDefinition: true,
        expectPeerDefinition: true,
      });
    }
  }

  assert.deepEqual([...seenRemainders].sort(), [0, 1, 2, 3]);

  // Confirm trace marks the repeated deliveries as "repeated" with zero token delta.
  const traced = contextUsage({ events, trace: true });
  const repeatedEntries = traced.eventTrace.filter(
    (entry) => entry.contentEffect === "repeated",
  );
  assert.equal(repeatedEntries.length, seedFragments.length * 2);
  for (const entry of repeatedEntries) {
    assert.equal(entry.tokenDelta, 0);
  }
});

test("first definition delivery on two same-named code-mode tools verifies all four remainders", () => {
  const toolName = "lookup";
  const cases = [
    { alphaDef: makeMixedText(4, 0), betaDef: makeMixedText(8, 2) }, // rem 0
    { alphaDef: makeMixedText(5, 1), betaDef: makeMixedText(9, 3) }, // rem 1
    { alphaDef: makeMixedText(6, 2), betaDef: makeMixedText(10, 4) }, // rem 2
    { alphaDef: makeMixedText(7, 3), betaDef: makeMixedText(11, 5) }, // rem 3
  ];

  const seenRemainders = new Set();

  for (const { alphaDef, betaDef } of cases) {
    seenRemainders.add(countCodePoints(alphaDef) % 4);
    assert.ok(alphaDef.length > countCodePoints(alphaDef));
    assert.ok(betaDef.length > countCodePoints(betaDef));

    const events = [
      {
        kind: "tool",
        serverId: "alpha",
        name: toolName,
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "beta",
        name: toolName,
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "alpha",
        name: toolName,
        event: "called",
      },
      {
        kind: "tool",
        serverId: "beta",
        name: toolName,
        event: "called",
      },
      // First definition delivery for alpha while beta still has no definition.
      {
        kind: "tool",
        serverId: "alpha",
        name: toolName,
        event: "definition-shown",
        text: alphaDef,
        resident: true,
      },
      // First definition delivery for beta while alpha stays untouched.
      {
        kind: "tool",
        serverId: "beta",
        name: toolName,
        event: "definition-shown",
        text: betaDef,
      },
    ];

    // Before either definition is delivered, distance is 1 from 0 code points.
    verifyPredictedDistanceAt({
      events,
      checkpointIndex: 2,
      targetServerId: "alpha",
      peerServerId: "beta",
      toolName,
      targetText: "",
      peerText: "",
      targetResidentText: undefined,
      peerResidentText: undefined,
      expectTargetDefinition: false,
      expectPeerDefinition: false,
    });

    // After alpha's first definition delivery.
    verifyPredictedDistanceAt({
      events,
      checkpointIndex: 4,
      targetServerId: "alpha",
      peerServerId: "beta",
      toolName,
      targetText: alphaDef,
      peerText: "",
      targetResidentText: alphaDef,
      peerResidentText: undefined,
      expectTargetDefinition: true,
      expectPeerDefinition: false,
    });

    // After beta's first definition delivery, alpha and its snapshot stay intact.
    verifyPredictedDistanceAt({
      events,
      checkpointIndex: 5,
      targetServerId: "beta",
      peerServerId: "alpha",
      toolName,
      targetText: betaDef,
      peerText: alphaDef,
      targetResidentText: undefined,
      peerResidentText: alphaDef,
      expectTargetDefinition: true,
      expectPeerDefinition: true,
    });
  }

  assert.deepEqual([...seenRemainders].sort(), [0, 1, 2, 3]);
});

test("combined combining-mark and supplementary sequences remain consistent across split surrogates", () => {
  const toolName = "search";
  const peerText = "q\u0301\u{1F9ED}"; // 3 code points -> 1 token
  const prefixText = "e\u0301\u{10437}a"; // 4 code points -> 1 token
  const highSurrogate = "\ud83d";
  const lowSurrogate = "\ude42"; // joins with highSurrogate into U+1F642
  const combined = prefixText + highSurrogate + lowSurrogate;
  assert.equal(countCodePoints(combined), 5);
  assert.equal(combined.length, 7);

  const events = [
    {
      kind: "tool",
      serverId: "beta",
      name: toolName,
      event: "loaded",
      text: peerText,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: toolName,
      event: "loaded",
      text: prefixText,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: toolName,
      event: "definition-shown",
      text: highSurrogate,
      textMode: "additional",
      part: "split-1",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: toolName,
      event: "definition-shown",
      text: lowSurrogate,
      textMode: "additional",
      part: "split-2",
    },
  ];

  // After both halves join into one supplementary code point, total is 5 code points
  // (remainder 1), so distance to the next token must be 4, not 3.
  verifyPredictedDistanceAt({
    events,
    checkpointIndex: 3,
    targetServerId: "alpha",
    peerServerId: "beta",
    toolName,
    targetText: combined,
    peerText,
    targetResidentText: prefixText,
    peerResidentText: peerText,
    expectTargetDefinition: true,
    expectPeerDefinition: true,
  });

  // Verify explicitly that the synthetic distance uses code points rather than UTF-16 units.
  const acct = accountUsageText(events);
  const last = acct.checkpoints[3];
  assert.equal(last.estimatedCodePoints, 5);
  assert.equal(last.estimatedTokens, 2);
  assert.equal(last.estimatedCharactersUntilNextToken, 4);
  assert.equal(combined.length, 7);
  assert.notEqual(
    last.estimatedCharactersUntilNextToken,
    4 * Math.ceil(combined.length / 4) - combined.length + 1,
  );
  assert.equal(estimateItemSize(combined), 2);
});

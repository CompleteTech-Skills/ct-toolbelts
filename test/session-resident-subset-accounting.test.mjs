import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const makeSkill = (name, tokens) => ({
  kind: "skill",
  name,
  shown: "s".repeat(tokens * 4),
});

const makeTool = (server, name, tokens) => ({
  kind: "tool",
  server,
  name,
  shown: "t".repeat(tokens * 4),
});

function expectedDisplayAndLevel(itemCount, tokensUsed, contextCapacity) {
  const num =
    BigInt(itemCount) * BigInt(contextCapacity) + 500n * BigInt(tokensUsed);
  const den = 2n * BigInt(contextCapacity);
  const tenths = (20n * num + den) / (2n * den);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { display, level };
}

function assertMatchesIdentity(
  score,
  { itemCount, tokensUsed, contextCapacity },
  label,
) {
  const expected = expectedDisplayAndLevel(
    itemCount,
    tokensUsed,
    contextCapacity,
  );
  assert.equal(score.itemCount, itemCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    score.contextCapacity,
    contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(score.display, expected.display, `${label}: display`);
  assert.equal(score.level, expected.level, `${label}: level`);
}

function buildOverlappingSessionFixture() {
  const sharedSkill = makeSkill("shared-alpha", 250);
  const sharedToolA = makeTool("server-a", "search", 300);
  const serverBTool = makeTool("server-b", "search", 450);
  const ownerOnlySkill = makeSkill("owner-beta", 200);
  const grownSkill = makeSkill("grown-guide", 400);
  const removedTool = makeTool("archive", "lookup", 350);

  const unchanged = [
    { item: sharedSkill, key: itemKey(sharedSkill), tokens: 250 },
    { item: sharedToolA, key: itemKey(sharedToolA), tokens: 300 },
    { item: serverBTool, key: itemKey(serverBTool), tokens: 450 },
    { item: ownerOnlySkill, key: itemKey(ownerOnlySkill), tokens: 200 },
  ];

  const grownKey = itemKey(grownSkill);
  const removedKey = itemKey(removedTool);

  const state = {
    loads: {
      loadA: [sharedSkill, sharedToolA, ownerOnlySkill, grownSkill],
      loadB: [sharedSkill, sharedToolA, serverBTool],
    },
    inContext: {
      [unchanged[0].key]: {
        kind: "skill",
        name: sharedSkill.name,
        tokens: unchanged[0].tokens,
      },
      [unchanged[1].key]: {
        kind: "tool",
        name: `${sharedToolA.server}/${sharedToolA.name}`,
        tokens: unchanged[1].tokens,
      },
      [unchanged[2].key]: {
        kind: "tool",
        name: `${serverBTool.server}/${serverBTool.name}`,
        tokens: unchanged[2].tokens,
      },
      [unchanged[3].key]: {
        kind: "skill",
        name: ownerOnlySkill.name,
        tokens: unchanged[3].tokens,
      },
      // Retained skill grew from 400 tokens at measurement to 900 tokens now.
      [grownKey]: {
        kind: "skill",
        name: grownSkill.name,
        tokens: 900,
      },
    },
  };

  const context = {
    freeContext: 10_000,
    residentTokens: {
      [unchanged[0].key]: 250,
      [unchanged[1].key]: 300,
      [unchanged[2].key]: 450,
      [unchanged[3].key]: 200,
      [grownKey]: 400,
      [removedKey]: 350,
    },
    capacityOnlyResidents: [{ key: removedKey, kind: "tool" }],
  };

  return { state, context, unchanged, grownKey, removedKey };
}

function dropLoadAOwner(fixture) {
  const { loadA: _dropped, ...remainingLoads } = fixture.state.loads;
  return {
    ...fixture.state,
    loads: remainingLoads,
    inContext: structuredClone(fixture.state.inContext),
  };
}

function identifyUnchangedRows(input, unchanged) {
  // Match each unchanged resident row in the converted LoadScoreInput
  // uniquely by (kind, tokens, residentTokens, inContext, definitionInContext).
  const usedIndices = new Set();
  const rowIndexByKey = new Map();
  for (const entry of unchanged) {
    const idx = input.items.findIndex(
      (row, i) =>
        !usedIndices.has(i) &&
        row.kind === entry.item.kind &&
        row.tokens === entry.tokens &&
        row.resident === true &&
        row.residentTokens === entry.tokens &&
        row.inContext === true &&
        (entry.item.kind === "tool" ? row.definitionInContext === true : true),
    );
    assert.notEqual(idx, -1, `expected explicit row for ${entry.key}`);
    usedIndices.add(idx);
    rowIndexByKey.set(entry.key, idx);
  }
  return rowIndexByKey;
}

function verifyAllSubsets(state, context, unchanged, label) {
  const snapshotState = structuredClone(state);
  const snapshotContext = structuredClone(context);

  const fullInput = toSessionScoreInput(state, context);
  const fullScore = scoreSession(state, context);

  // Inputs must not be mutated.
  assert.deepEqual(state, snapshotState, `${label}: state unmutated`);
  assert.deepEqual(context, snapshotContext, `${label}: context unmutated`);

  // Independent totals:
  // 4 unchanged counted residents: 250 + 300 + 450 + 200 = 1200
  // 1 grown retained skill: 900 current, 400 measured
  // 1 capacity-only removed tool: 0 current, 350 measured
  // freeContext: 10000
  const identity = {
    itemCount: 5,
    tokensUsed: 250 + 300 + 450 + 200 + 900,
    contextCapacity: 10_000 + (250 + 300 + 450 + 200 + 400 + 350),
  };

  assert.equal(fullInput.items.length, 6, `${label}: explicit item rows`);
  assertMatchesIdentity(fullScore, identity, `${label} full`);

  // Confirm changed and capacity-only rows are distinct from unchanged ones.
  const grownRows = fullInput.items.filter(
    (item) =>
      item.kind === "skill" &&
      item.tokens === 900 &&
      item.resident === true &&
      item.residentTokens === 400,
  );
  assert.equal(grownRows.length, 1, `${label}: grown skill row`);

  const capacityOnlyRows = fullInput.items.filter(
    (item) =>
      item.kind === "tool" &&
      item.loaded === false &&
      item.inContext === false &&
      item.resident === true &&
      item.residentTokens === 350,
  );
  assert.equal(capacityOnlyRows.length, 1, `${label}: capacity-only row`);

  const rowIndexByKey = identifyUnchangedRows(fullInput, unchanged);
  const subsetCount = 1 << unchanged.length;

  for (let mask = 0; mask < subsetCount; mask += 1) {
    const omittedIndices = new Set();
    let omittedTokens = 0;
    let omittedCount = 0;
    const omittedKeys = [];

    for (let bit = 0; bit < unchanged.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) {
        const entry = unchanged[bit];
        omittedIndices.add(rowIndexByKey.get(entry.key));
        omittedTokens += entry.tokens;
        omittedCount += 1;
        omittedKeys.push(entry.key);
      }
    }

    const explicitItems = fullInput.items.filter(
      (_, idx) => !omittedIndices.has(idx),
    );
    const subsetScore = calculateLoadScore({
      ...fullInput,
      items: explicitItems,
      ...(omittedCount > 0
        ? { residentCount: omittedCount, residentTokens: omittedTokens }
        : {}),
    });

    const subsetLabel = `${label} mask=${mask.toString(2).padStart(4, "0")} omit=[${omittedKeys.join(",")}]`;
    assertMatchesIdentity(subsetScore, identity, subsetLabel);
    assert.deepEqual(subsetScore, fullScore, subsetLabel);
  }
}

test("replacing any subset of unchanged counted residents preserves score before and after dropping one owner", async (t) => {
  await t.test("all 16 subsets match before dropping loadA", () => {
    const fixture = buildOverlappingSessionFixture();
    verifyAllSubsets(
      fixture.state,
      fixture.context,
      fixture.unchanged,
      "before-drop",
    );
  });

  await t.test(
    "all 16 subsets match after loadA drops its claim and retains in-context items",
    () => {
      const fixture = buildOverlappingSessionFixture();
      const afterDrop = dropLoadAOwner(fixture);

      // Shared items stay loaded under loadB; owner-only and grown skills remain inContext.
      const afterInput = toSessionScoreInput(afterDrop, fixture.context);
      const unloadedButRetained = afterInput.items.filter(
        (item) => item.loaded === false && item.inContext === true,
      );
      assert.equal(unloadedButRetained.length, 2);

      verifyAllSubsets(
        afterDrop,
        fixture.context,
        fixture.unchanged,
        "after-drop",
      );
    },
  );
});

test("hidden tool definition contributes capacity only until it becomes visible", () => {
  const visibleTool = makeTool("server-a", "read", 300);
  const hiddenTool = makeTool("server-b", "read", 500);
  const visibleKey = itemKey(visibleTool);
  const hiddenKey = itemKey(hiddenTool);

  const state = {
    loads: {
      main: [visibleTool, hiddenTool],
    },
    inContext: {
      [visibleKey]: { kind: "tool", name: "server-a/read", tokens: 300 },
      [hiddenKey]: { kind: "tool", name: "server-b/read", tokens: 500 },
    },
  };

  const hiddenContext = {
    freeContext: 12_000,
    residentTokens: { [visibleKey]: 300, [hiddenKey]: 500 },
    definitionAbsentKeys: [hiddenKey],
  };
  const visibleContext = {
    freeContext: 12_000,
    residentTokens: { [visibleKey]: 300, [hiddenKey]: 500 },
  };

  const hiddenInput = toSessionScoreInput(state, hiddenContext);
  const hiddenRows = hiddenInput.items.filter(
    (item) => item.kind === "tool" && item.tokens === 500,
  );
  assert.equal(hiddenRows.length, 1);
  assert.equal(hiddenRows[0].definitionInContext, false);
  assert.equal(hiddenRows[0].resident, true);
  assert.equal(hiddenRows[0].residentTokens, 500);

  const hiddenScore = scoreSession(state, hiddenContext);
  const hiddenIdentity = {
    itemCount: 1,
    tokensUsed: 300,
    contextCapacity: 12_000 + 300 + 500,
  };
  assertMatchesIdentity(hiddenScore, hiddenIdentity, "hidden-definition");

  // Replacing the unchanged visible tool with residentCount/residentTokens
  // keeps the hidden tool explicit and preserves the exact same score.
  const hiddenSubsetScore = calculateLoadScore({
    freeContext: 12_000,
    items: hiddenRows,
    residentCount: 1,
    residentTokens: 300,
  });
  assert.deepEqual(hiddenSubsetScore, hiddenScore);

  const visibleInput = toSessionScoreInput(state, visibleContext);
  const revealedRow = visibleInput.items.find(
    (item) => item.kind === "tool" && item.tokens === 500,
  );
  assert.equal(revealedRow.definitionInContext, true);

  const visibleScore = scoreSession(state, visibleContext);
  const visibleIdentity = {
    itemCount: 2,
    tokensUsed: 300 + 500,
    contextCapacity: 12_000 + 300 + 500,
  };
  assertMatchesIdentity(visibleScore, visibleIdentity, "revealed-definition");

  // Both tools are now unchanged counted residents and may be summarized.
  const revealedSummaryScore = calculateLoadScore({
    freeContext: 12_000,
    items: [],
    residentCount: 2,
    residentTokens: 800,
  });
  assert.deepEqual(revealedSummaryScore, visibleScore);
});

test("20 tools of 300 tokens with 26,000 free and 6,000 resident score 56.9", () => {
  const tools = Array.from({ length: 20 }, (_, i) =>
    makeTool(`srv-${i % 2}`, `tool_${i}`, 300),
  );
  const state = {
    loads: { all: tools },
    inContext: Object.fromEntries(
      tools.map((t) => [
        itemKey(t),
        { kind: "tool", name: `${t.server}/${t.name}`, tokens: 300 },
      ]),
    ),
  };
  const residentByKey = Object.fromEntries(tools.map((t) => [itemKey(t), 300]));

  const identity = {
    itemCount: 20,
    tokensUsed: 6000,
    contextCapacity: 32_000,
  };
  const afterLoad = scoreSession(state, {
    freeContext: 26_000,
    residentTokens: residentByKey,
  });
  assertMatchesIdentity(afterLoad, identity, "20-tools-explicit");
  assert.equal(afterLoad.display, "56.9");
  assert.equal(afterLoad.level, "slow-down");

  const beforeLoad = scoreSession(state, { totalContext: 32_000 });
  assert.deepEqual(beforeLoad, afterLoad);

  const halfSummarized = calculateLoadScore({
    freeContext: 26_000,
    items: toSessionScoreInput(state, {
      freeContext: 26_000,
      residentTokens: residentByKey,
    }).items.slice(0, 10),
    residentCount: 10,
    residentTokens: 3000,
  });
  assert.deepEqual(halfSummarized, afterLoad);

  const allSummarized = calculateLoadScore({
    freeContext: 26_000,
    items: [],
    residentCount: 20,
    residentTokens: 6000,
  });
  assert.deepEqual(allSummarized, afterLoad);
});

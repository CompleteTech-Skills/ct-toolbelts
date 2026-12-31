import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

test("context measurements own reused inventories and resident snapshots", () => {
  const startReport = { totalWindow: null, freeSpace: null };
  const start = startContext({ report: startReport, userSetting: 8_000 });
  startReport.totalWindow = 1;
  assert.deepEqual(start.available, {
    tokens: 8_000,
    basis: "user-setting",
    estimate: true,
  });

  const guide = { id: "guide", kind: "skill", tokens: 1_800 };
  const retained = { id: "retained", kind: "skill", tokens: 600 };
  const lookup = { id: "lookup", kind: "tool", tokens: 900 };
  const hidden = {
    id: "hidden",
    kind: "tool",
    tokens: 700,
    definitionInContext: false,
  };
  const inventory = [guide, retained, lookup, hidden];
  const oldGuide = { id: "guide", kind: "skill", tokens: 1_500 };
  const oldRetained = { id: "retained", kind: "skill", tokens: 600 };
  const oldLookup = { id: "lookup", kind: "tool", tokens: 800 };
  const oldHidden = {
    id: "hidden",
    kind: "tool",
    tokens: 500,
    definitionInContext: false,
  };
  const otherResident = { id: "other", kind: "skill", tokens: 400 };
  const residentSnapshot = [
    oldGuide,
    oldRetained,
    oldLookup,
    oldHidden,
    otherResident,
  ];
  const firstReport = { totalWindow: null, freeSpace: 4_000 };
  const first = changeContext(
    start,
    { type: "load", items: inventory },
    { phase: "mid-session", report: firstReport, userSetting: 8_000 },
    residentSnapshot,
  );
  const firstProjection = toLoadScoreInput(first);
  const firstScore = calculateLoadScore(firstProjection);
  assert.deepEqual(first.available, {
    tokens: 7_300,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(first.measurement, {
    freeSpace: 4_000,
    residentItems: [
      { id: "guide", kind: "skill", tokens: 1_500 },
      { id: "retained", kind: "skill", tokens: 600 },
      { id: "lookup", kind: "tool", tokens: 800 },
      { id: "other", kind: "skill", tokens: 400 },
    ],
  });
  assert.equal(firstScore.tokensUsed, 3_300);
  assert.equal(firstScore.contextCapacity, 7_300);

  guide.tokens = 90_000;
  retained.tokens = 90_000;
  lookup.tokens = 90_000;
  hidden.tokens = 90_000;
  oldGuide.tokens = 90_000;
  oldRetained.tokens = 90_000;
  oldLookup.tokens = 90_000;
  oldHidden.tokens = 90_000;
  otherResident.tokens = 90_000;
  inventory.reverse();
  inventory.push({ id: "late", kind: "tool", tokens: 90_000 });
  residentSnapshot.splice(0, residentSnapshot.length);
  firstReport.freeSpace = 1;

  assert.deepEqual(toLoadScoreInput(first), firstProjection);
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(first)), firstScore);
  assert.equal(first.available.tokens, 7_300);

  const secondGuide = { id: "guide", kind: "skill", tokens: 2_200 };
  const secondRetained = { id: "retained", kind: "skill", tokens: 600 };
  const secondLookup = { id: "lookup", kind: "tool", tokens: 1_000 };
  const secondHidden = {
    id: "hidden",
    kind: "tool",
    tokens: 700,
    definitionInContext: false,
  };
  const secondInventory = [
    secondGuide,
    secondRetained,
    secondLookup,
    secondHidden,
  ];
  const secondResidents = [
    secondGuide,
    secondRetained,
    secondLookup,
    secondHidden,
  ];
  const second = changeContext(
    first,
    { type: "expand", items: [secondGuide] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 3_000 },
      userSetting: 8_000,
    },
    secondResidents,
  );
  const secondScore = calculateLoadScore(toLoadScoreInput(second));
  assert.deepEqual(second.available, {
    tokens: 6_800,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(secondScore.tokensUsed, 3_700);
  assert.equal(secondScore.contextCapacity, 6_800);
  assert.notDeepEqual(secondScore, firstScore);

  secondGuide.tokens = 1;
  secondRetained.tokens = 1;
  secondLookup.tokens = 1;
  secondHidden.tokens = 1;
  secondInventory.length = 0;
  secondResidents.reverse();
  assert.equal(calculateLoadScore(toLoadScoreInput(second)).tokensUsed, 3_700);
  assert.deepEqual(toLoadScoreInput(first), firstProjection);

  const fallback = changeContext(
    second,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 5_000,
    },
  );
  assert.equal(fallback.measurement, undefined);
  assert.deepEqual(fallback.available, {
    tokens: 5_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(
    calculateLoadScore(toLoadScoreInput(fallback)).contextCapacity,
    5_000,
  );
});

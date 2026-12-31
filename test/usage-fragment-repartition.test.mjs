import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function estimateCodePoints(text) {
  return Math.ceil(countCodePoints(text) / 4);
}

function findSkill(usage, name) {
  const item = usage.items.find(
    (entry) => entry.kind === "skill" && entry.name === name,
  );
  assert.ok(item, `expected skill ${name} in usage result`);
  return item;
}

test("single current replacement matches equivalent current text plus distinct named parts across checkpoints", () => {
  const initialAlphaHeader = "a1"; // 2 code points
  const initialAlphaIntro = "i😀"; // 2 code points, 3 UTF-16 units
  const initialAlphaExtra = "x🚀"; // 2 code points, 3 UTF-16 units
  const initialAlphaMeasured = initialAlphaHeader + initialAlphaIntro;
  const initialAlphaBeforeReplace = initialAlphaMeasured + initialAlphaExtra;

  // Overlapping part names belong to a second skill in both histories.
  const betaIntro = "b1😀"; // 3 code points, 4 UTF-16 units
  const betaNotes = "n2"; // 2 code points
  const betaMeasured = betaIntro + betaNotes;

  // Repartitioned replacement text: sum of rounded parts (1+1+1=3) differs from
  // rounding once over the combined code points (ceil(7/4)=2), and naive UTF-16
  // length (10 units -> ceil(10/4)=3) would also disagree.
  const replacedBase = "h1😀"; // 3 code points, 4 UTF-16 units
  const replacedPartOne = "p🚀"; // 2 code points, 3 UTF-16 units
  const replacedPartTwo = "z𐐷"; // 2 code points, 3 UTF-16 units
  const replacedFull = replacedBase + replacedPartOne + replacedPartTwo;

  assert.equal(estimateCodePoints(replacedFull), 2);
  assert.notEqual(
    estimateCodePoints(replacedBase) +
      estimateCodePoints(replacedPartOne) +
      estimateCodePoints(replacedPartTwo),
    estimateCodePoints(replacedFull),
  );
  assert.notEqual(
    Math.ceil(replacedFull.length / 4),
    estimateCodePoints(replacedFull),
  );

  const sharedPrefix = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: initialAlphaHeader,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "intro.md",
      text: initialAlphaIntro,
      textMode: "additional",
      resident: true,
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "intro.md",
      text: betaIntro,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "notes.md",
      text: betaNotes,
      textMode: "additional",
      resident: true,
    },
    // Grow alpha after the measurement snapshot so residentTokens and tokens diverge.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "extra.md",
      text: initialAlphaExtra,
      textMode: "additional",
    },
  ];

  // Checkpoint 1: measurement before replacement.
  const before = contextUsage({ events: sharedPrefix });
  assert.equal(before.basis, "estimated");
  assert.deepEqual(withoutDistances(findSkill(before, "alpha")), {
    kind: "skill",
    name: "alpha",
    tokens: estimateCodePoints(initialAlphaBeforeReplace),
    loaded: true,
    resident: true,
    residentTokens: estimateCodePoints(initialAlphaMeasured),
    inContext: true,
  });
  assert.deepEqual(withoutDistances(findSkill(before, "beta")), {
    kind: "skill",
    name: "beta",
    tokens: estimateCodePoints(betaMeasured),
    loaded: true,
    resident: true,
    residentTokens: estimateCodePoints(betaMeasured),
    inContext: true,
  });

  // History A: single current replacement carrying the full text.
  const singleCurrent = [
    ...sharedPrefix,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: replacedFull,
      textMode: "current",
      resident: true,
    },
  ];

  // History B: equivalent current text followed by distinct named additions.
  const repartitioned = [
    ...sharedPrefix,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: replacedBase,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "intro.md",
      text: replacedPartOne,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "notes.md",
      text: replacedPartTwo,
      textMode: "additional",
      resident: true,
    },
  ];

  // Checkpoint 2: matching resident and current sizes after replacement.
  const afterSingle = contextUsage({ events: singleCurrent });
  const afterRepartitioned = contextUsage({ events: repartitioned });
  assert.equal(afterSingle.basis, "estimated");
  assert.equal(afterRepartitioned.basis, "estimated");
  assert.deepEqual(afterRepartitioned, afterSingle);
  assert.deepEqual(withoutDistances(findSkill(afterRepartitioned, "alpha")), {
    kind: "skill",
    name: "alpha",
    tokens: estimateCodePoints(replacedFull),
    loaded: true,
    resident: true,
    residentTokens: estimateCodePoints(replacedFull),
    inContext: true,
  });
  assert.deepEqual(withoutDistances(findSkill(afterRepartitioned, "beta")), {
    kind: "skill",
    name: "beta",
    tokens: estimateCodePoints(betaMeasured),
    loaded: true,
    resident: true,
    residentTokens: estimateCodePoints(betaMeasured),
    inContext: true,
  });

  // Repeated reads of the new parts and overlapping beta part reads.
  const singleRepeated = [
    ...singleCurrent,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: replacedFull,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "intro.md",
      text: betaIntro,
      textMode: "additional",
    },
  ];

  const repartitionedRepeated = [
    ...repartitioned,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "intro.md",
      text: replacedPartOne,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "notes.md",
      text: replacedPartTwo,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "intro.md",
      text: betaIntro,
      textMode: "additional",
    },
  ];

  // Checkpoint 3: repeated reads do not change current or resident estimates.
  const afterSingleRepeat = contextUsage({ events: singleRepeated });
  const afterRepartitionedRepeat = contextUsage({
    events: repartitionedRepeated,
  });
  assert.deepEqual(afterRepartitionedRepeat, afterSingleRepeat);
  assert.equal(
    findSkill(afterRepartitionedRepeat, "alpha").tokens,
    estimateCodePoints(replacedFull),
  );
  assert.equal(
    findSkill(afterRepartitionedRepeat, "alpha").residentTokens,
    estimateCodePoints(replacedFull),
  );
  assert.equal(
    findSkill(afterRepartitionedRepeat, "beta").tokens,
    estimateCodePoints(betaMeasured),
  );
  assert.equal(
    findSkill(afterRepartitionedRepeat, "beta").residentTokens,
    estimateCodePoints(betaMeasured),
  );

  // Checkpoint 4: unload alpha while beta remains loaded with overlapping part names.
  const unloadAlpha = { kind: "skill", name: "alpha", event: "unloaded" };
  const singleUnloaded = contextUsage({
    events: [...singleRepeated, unloadAlpha],
  });
  const repartitionedUnloaded = contextUsage({
    events: [...repartitionedRepeated, unloadAlpha],
  });
  assert.deepEqual(repartitionedUnloaded, singleUnloaded);
  assert.deepEqual(
    withoutDistances(findSkill(repartitionedUnloaded, "alpha")),
    {
      kind: "skill",
      name: "alpha",
      tokens: estimateCodePoints(replacedFull),
      loaded: false,
      resident: true,
      residentTokens: estimateCodePoints(replacedFull),
      inContext: true,
    },
  );
  assert.deepEqual(withoutDistances(findSkill(repartitionedUnloaded, "beta")), {
    kind: "skill",
    name: "beta",
    tokens: estimateCodePoints(betaMeasured),
    loaded: true,
    resident: true,
    residentTokens: estimateCodePoints(betaMeasured),
    inContext: true,
  });
});

test("repartitioning across a split supplementary character matches single current replacement", () => {
  const initialAlpha = "q1";
  const initialBeta = "r2😀";
  const full = "ab😀cd"; // 5 code points, 7 UTF-16 units -> ceil(5/4)=2
  const firstHalf = "ab\ud83d";
  const secondHalf = "\ude00cd";

  const sharedPrefix = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      part: "tail.md",
      text: initialAlpha,
      textMode: "additional",
      resident: true,
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "tail.md",
      text: initialBeta,
      textMode: "additional",
      resident: true,
    },
  ];

  const singleHistory = [
    ...sharedPrefix,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: full,
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
  ];

  const splitHistory = [
    ...sharedPrefix,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: firstHalf,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "tail.md",
      text: secondHalf,
      textMode: "additional",
      resident: true,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "tail.md",
      text: secondHalf,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
  ];

  const singleResult = contextUsage({ events: singleHistory });
  const splitResult = contextUsage({ events: splitHistory });
  assert.deepEqual(splitResult, singleResult);
  assert.equal(
    findSkill(splitResult, "alpha").tokens,
    estimateCodePoints(full),
  );
  assert.equal(
    findSkill(splitResult, "alpha").residentTokens,
    estimateCodePoints(full),
  );
  assert.equal(findSkill(splitResult, "alpha").loaded, false);
  assert.equal(findSkill(splitResult, "alpha").inContext, true);
  assert.equal(
    findSkill(splitResult, "beta").tokens,
    estimateCodePoints(initialBeta),
  );
  assert.equal(
    findSkill(splitResult, "beta").residentTokens,
    estimateCodePoints(initialBeta),
  );
});

test("reported retention stays separate from estimated repartition history", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "init😀",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "body.md",
      text: "more🚀",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "body.md",
      text: "stay",
      textMode: "additional",
      resident: true,
    },
  ];

  const reported = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 9,
      loaded: false,
      resident: false,
      inContext: false,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 4,
      loaded: true,
      resident: true,
      residentTokens: 3,
      inContext: true,
    },
  ];

  const estimatedResult = contextUsage({ events });
  const reportedResult = contextUsage({ reported, events });

  assert.equal(estimatedResult.basis, "estimated");
  assert.deepEqual(withoutDistances(findSkill(estimatedResult, "alpha")), {
    kind: "skill",
    name: "alpha",
    tokens: estimateCodePoints("init😀more🚀"),
    loaded: false,
    resident: true,
    residentTokens: estimateCodePoints("init😀"),
    inContext: true,
  });

  assert.equal(reportedResult.basis, "reported");
  assert.deepEqual(withoutDistances(reportedResult.items), reported);

  // Returned reported items are independent copies of the caller's input.
  reportedResult.items[0].tokens = 999;
  assert.equal(reported[0].tokens, 9);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const TOTAL_CONTEXT = 32_000;

const UNCHANGED_RESIDENT_SKILLS = [
  {
    kind: "skill",
    name: "skill-a",
    tokens: 450,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 450,
  },
  {
    kind: "skill",
    name: "skill-b",
    tokens: 725,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 725,
  },
  {
    kind: "skill",
    name: "skill-c",
    tokens: 1_100,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 1_100,
  },
  {
    kind: "skill",
    name: "skill-d",
    tokens: 1_325,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 1_325,
  },
];

const RETAINED_UNLOADED_TOOL = {
  kind: "tool",
  name: "retained-tool",
  tokens: 900,
  loaded: false,
  inContext: true,
  resident: true,
  residentTokens: 600,
};

const NEWLY_VISIBLE_TOOL = {
  kind: "tool",
  name: "new-tool",
  tokens: 500,
  loaded: true,
  definitionInContext: true,
  inContext: true,
};

const UNCHANGED_RESIDENT_TOKENS = UNCHANGED_RESIDENT_SKILLS.reduce(
  (sum, item) => sum + item.residentTokens,
  0,
);
const MEASURED_RESIDENT_OCCUPANCY =
  UNCHANGED_RESIDENT_TOKENS + RETAINED_UNLOADED_TOOL.residentTokens;
const EXPECTED_TOKENS_USED =
  UNCHANGED_RESIDENT_SKILLS.reduce((sum, item) => sum + item.tokens, 0) +
  RETAINED_UNLOADED_TOOL.tokens +
  NEWLY_VISIBLE_TOOL.tokens;
const EXPECTED_ITEM_COUNT = UNCHANGED_RESIDENT_SKILLS.length + 2;

function assertSameExactRatio(actual, expected, label) {
  assert.notEqual(actual, null, `${label}: exact raw score should exist`);
  assert.notEqual(expected, null, `${label}: expected exact raw score`);
  assert.equal(
    actual.numerator * expected.denominator,
    expected.numerator * actual.denominator,
    `${label}: exact raw score ratio`,
  );
}

function expectedScoreFor(capacity) {
  const percentUsed = (EXPECTED_TOKENS_USED / capacity) * 100;
  const rawScore = (EXPECTED_ITEM_COUNT + 5 * percentUsed) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const display =
    tenths % 10 === 0
      ? String(tenths / 10)
      : `${Math.floor(tenths / 10)}.${tenths % 10}`;
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    itemCount: EXPECTED_ITEM_COUNT,
    tokensUsed: EXPECTED_TOKENS_USED,
    contextCapacity: capacity,
    percentUsed,
    rawScore,
    display,
    level,
  };
}

function buildPartitions(freeContext) {
  const changingItems = [RETAINED_UNLOADED_TOOL, NEWLY_VISIBLE_TOOL];
  const representations = [
    {
      label: "all explicit (summary omitted)",
      input: {
        items: [...UNCHANGED_RESIDENT_SKILLS, ...changingItems],
        totalContext: TOTAL_CONTEXT,
        freeContext,
      },
    },
  ];

  const subsetCount = 1 << UNCHANGED_RESIDENT_SKILLS.length;
  for (let mask = 0; mask < subsetCount; mask += 1) {
    const listed = [];
    const compressedNames = [];
    let residentCount = 0;
    let residentTokens = 0;

    for (let index = 0; index < UNCHANGED_RESIDENT_SKILLS.length; index += 1) {
      const skill = UNCHANGED_RESIDENT_SKILLS[index];
      if ((mask & (1 << index)) !== 0) {
        compressedNames.push(skill.name);
        residentCount += 1;
        residentTokens += skill.residentTokens;
      } else {
        listed.push(skill);
      }
    }

    representations.push({
      label:
        compressedNames.length === 0
          ? "all explicit (zero summary)"
          : `compressed [${compressedNames.join(", ")}]`,
      input: {
        items: [...listed, ...changingItems],
        totalContext: TOTAL_CONTEXT,
        freeContext,
        residentCount,
        residentTokens,
      },
    });
  }

  return representations;
}

function checkResidentPartitions(freeContext, label) {
  const expectedCapacity = freeContext + MEASURED_RESIDENT_OCCUPANCY;
  const expected = expectedScoreFor(expectedCapacity);
  const representations = buildPartitions(freeContext);
  const baseline = calculateLoadScore(representations[0].input);
  const baselineExact = exactLoadScoreRaw(representations[0].input);

  assert.equal(
    baseline.contextCapacity,
    expectedCapacity,
    `${label}: capacity`,
  );
  assert.notEqual(
    baseline.contextCapacity,
    TOTAL_CONTEXT,
    `${label}: freeContext takes precedence over totalContext`,
  );
  assert.equal(baseline.tokensUsed, EXPECTED_TOKENS_USED, `${label}: used`);
  assert.equal(baseline.itemCount, EXPECTED_ITEM_COUNT, `${label}: count`);
  assert.equal(baseline.display, expected.display, `${label}: display`);
  assert.equal(baseline.level, expected.level, `${label}: level`);
  assert.ok(
    Math.abs(baseline.percentUsed - expected.percentUsed) < 1e-12,
    `${label}: percentUsed`,
  );
  assert.ok(
    Math.abs(baseline.rawScore - expected.rawScore) < 1e-12,
    `${label}: rawScore`,
  );

  for (const rep of representations) {
    assert.equal(
      calculateResidentTokenTotal(rep.input),
      MEASURED_RESIDENT_OCCUPANCY,
      `${label} / ${rep.label}: resident token total`,
    );
    const actual = calculateLoadScore(rep.input);
    assert.deepEqual(actual, baseline, `${label} / ${rep.label}: score`);
    assertSameExactRatio(
      exactLoadScoreRaw(rep.input),
      baselineExact,
      `${label} / ${rep.label}`,
    );
  }

  return { baseline, baselineExact };
}

test("zero free space scores from measured resident occupancy across every valid compression", () => {
  const zeroFree = checkResidentPartitions(0, "freeContext=0");
  assert.equal(
    zeroFree.baseline.contextCapacity,
    MEASURED_RESIDENT_OCCUPANCY,
    "capacity comes from measured resident occupancy alone when free space is zero",
  );
  assert.equal(zeroFree.baseline.display, "300.6");
  assert.equal(zeroFree.baseline.level, "strong-warning");
});

test("one token free adds exactly one token of capacity across every valid compression", () => {
  const zeroFree = checkResidentPartitions(0, "freeContext=0 baseline");
  const oneFree = checkResidentPartitions(1, "freeContext=1");

  assert.equal(
    oneFree.baseline.contextCapacity,
    zeroFree.baseline.contextCapacity + 1,
    "one free token increases capacity by exactly one",
  );
  assert.equal(oneFree.baseline.tokensUsed, zeroFree.baseline.tokensUsed);
  assert.equal(oneFree.baseline.itemCount, zeroFree.baseline.itemCount);
  assert.ok(
    oneFree.baseline.rawScore < zeroFree.baseline.rawScore,
    "one free token yields a strictly lower raw score",
  );
  assert.ok(
    oneFree.baselineExact.numerator * zeroFree.baselineExact.denominator <
      zeroFree.baselineExact.numerator * oneFree.baselineExact.denominator,
    "one free token yields a strictly lower exact score ratio",
  );
});

test("removing all resident occupancy with zero free space yields unknown capacity instead of a finite score", () => {
  const clearedRetainedTool = {
    ...RETAINED_UNLOADED_TOOL,
    tokens: 0,
    loaded: false,
    inContext: false,
    resident: false,
    residentTokens: 0,
  };
  const representations = [
    {
      label: "summary omitted",
      input: {
        items: [clearedRetainedTool, NEWLY_VISIBLE_TOOL],
        totalContext: TOTAL_CONTEXT,
        freeContext: 0,
      },
    },
    {
      label: "zero summary explicit",
      input: {
        items: [clearedRetainedTool, NEWLY_VISIBLE_TOOL],
        totalContext: TOTAL_CONTEXT,
        freeContext: 0,
        residentCount: 0,
        residentTokens: 0,
      },
    },
  ];

  for (const rep of representations) {
    assert.equal(
      calculateResidentTokenTotal(rep.input),
      0,
      `${rep.label}: measured resident tokens are zero`,
    );
    const actual = calculateLoadScore(rep.input);
    assert.deepEqual(
      actual,
      {
        itemCount: 1,
        tokensUsed: NEWLY_VISIBLE_TOOL.tokens,
        contextCapacity: 0,
        percentUsed: null,
        rawScore: null,
        display: "unknown",
        level: null,
      },
      `${rep.label}: absent capacity yields unknown score`,
    );
    assert.equal(
      exactLoadScoreRaw(rep.input),
      null,
      `${rep.label}: exact raw score is null`,
    );
  }
});

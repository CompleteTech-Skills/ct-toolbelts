import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const TOTAL_CONTEXT = 10_000;
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const UNKNOWN_CAPACITY_MESSAGE =
  "The context size is not known, so there is no score.";

const HIGH_LOAD_ITEMS = [
  { kind: "tool", tokens: 1_500, loaded: true },
  { kind: "skill", tokens: 1_500, loaded: true },
];

const HIGH_LOAD_RESIDENT_ITEMS = HIGH_LOAD_ITEMS.map((item) => ({
  ...item,
  resident: true,
}));

const GOOD_LOAD_ITEMS = [{ kind: "tool", tokens: 500, loaded: true }];
const WARNING_LOAD_ITEMS = [{ kind: "tool", tokens: 1_200, loaded: true }];
const SLOW_DOWN_LOAD_ITEMS = [{ kind: "tool", tokens: 2_200, loaded: true }];

function evaluatePreview({ input, options, personPresent }) {
  const score = calculateLoadScore(input);
  const warning = describeScore(score, { ...options, personPresent });
  const text = scoreWarningText(warning);
  return { score, warning, text };
}

function assertWarningMatches(actual, expected) {
  assert.equal(actual.warning.score, expected.score);
  assert.equal(actual.warning.level, expected.level);
  assert.equal(actual.warning.label, expected.label);
  assert.equal(actual.warning.symbol, expected.symbol);
  assert.equal(actual.warning.message, expected.message);
  assert.equal(actual.warning.note, expected.note);
  assert.equal(actual.warning.confirm, expected.confirm);

  assert.equal(
    actual.text,
    [expected.score, expected.label, expected.message, expected.note]
      .filter((part) => part !== null)
      .join(" "),
  );
  assert.ok(actual.text.includes(expected.score));
  assert.ok(actual.text.includes(expected.label));
  if (expected.message !== null) {
    assert.ok(actual.text.includes(expected.message));
  }
  if (expected.note !== null) {
    assert.ok(actual.text.includes(expected.note));
  }
  assert.equal(mayLoad(actual.warning, false), expected.confirm === "none");
}

function assertUnknownDropsPreviousAndDiffersFromZero(
  unknown,
  previousStrong,
  knownZero,
) {
  assert.equal(unknown.score.contextCapacity, null);
  assert.equal(unknown.score.percentUsed, null);
  assert.equal(unknown.score.rawScore, null);
  assert.equal(unknown.score.display, "unknown");
  assert.equal(unknown.score.level, null);

  assert.equal(unknown.warning.score, "unknown");
  assert.equal(unknown.warning.level, null);
  assert.equal(unknown.warning.label, "Unknown");
  assert.equal(unknown.warning.symbol, "?");
  assert.equal(unknown.warning.message, null);
  assert.equal(unknown.warning.confirm, "none");
  assert.ok(unknown.warning.note?.includes(UNKNOWN_CAPACITY_MESSAGE));

  // Previous high score, warning text, and confirmation request are dropped.
  assert.ok(!unknown.text.includes(previousStrong.warning.score));
  assert.ok(!unknown.text.includes(previousStrong.warning.label));
  assert.ok(!unknown.text.includes(SLOW_DOWN_MESSAGE));
  assert.ok(!unknown.text.includes(WARNING_MESSAGE));
  assert.notEqual(unknown.warning.confirm, previousStrong.warning.confirm);
  assert.notEqual(unknown.warning.symbol, previousStrong.warning.symbol);

  // Unknown capacity stays distinct from a known zero-item score.
  assert.notEqual(unknown.warning.score, knownZero.warning.score);
  assert.notEqual(unknown.warning.level, knownZero.warning.level);
  assert.notEqual(unknown.warning.label, knownZero.warning.label);
  assert.notEqual(unknown.warning.symbol, knownZero.warning.symbol);
  assert.notEqual(unknown.warning.note, knownZero.warning.note);
  assert.notEqual(unknown.text, knownZero.text);
  assert.ok(!unknown.text.includes(knownZero.warning.label));
}

function buildSequence(personPresent) {
  const knownOptions = {
    estimate: false,
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
  };
  const unknownOptions = {
    estimate: true,
    usageBasis: "reported",
    contextBasis: "unknown",
    usageEstimate: false,
    contextEstimate: true,
  };
  const measuredOptions = {
    estimate: false,
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
  };

  return {
    initialStrong: evaluatePreview({
      input: { items: HIGH_LOAD_ITEMS, totalContext: TOTAL_CONTEXT },
      options: knownOptions,
      personPresent,
    }),
    lostCapacity: evaluatePreview({
      input: { items: HIGH_LOAD_ITEMS },
      options: unknownOptions,
      personPresent,
    }),
    knownZero: evaluatePreview({
      input: { items: [], totalContext: TOTAL_CONTEXT },
      options: knownOptions,
      personPresent,
    }),
    goodLoad: evaluatePreview({
      input: { items: GOOD_LOAD_ITEMS, totalContext: TOTAL_CONTEXT },
      options: knownOptions,
      personPresent,
    }),
    warningLoad: evaluatePreview({
      input: { items: WARNING_LOAD_ITEMS, totalContext: TOTAL_CONTEXT },
      options: knownOptions,
      personPresent,
    }),
    slowDownLoad: evaluatePreview({
      input: { items: SLOW_DOWN_LOAD_ITEMS, totalContext: TOTAL_CONTEXT },
      options: knownOptions,
      personPresent,
    }),
    restoredStrong: evaluatePreview({
      input: {
        items: HIGH_LOAD_RESIDENT_ITEMS,
        freeContext: 7_000,
      },
      options: measuredOptions,
      personPresent,
    }),
  };
}

test("warning presentation clears on capacity loss and restores on fresh measurement with user present", async (t) => {
  const personPresent = true;
  const seq = buildSequence(personPresent);

  await t.test("initial strong warning requires click", () => {
    assert.equal(seq.initialStrong.score.contextCapacity, TOTAL_CONTEXT);
    assert.equal(seq.initialStrong.score.itemCount, 2);
    assert.equal(seq.initialStrong.score.tokensUsed, 3_000);
    assertWarningMatches(seq.initialStrong, {
      score: "76",
      level: "strong-warning",
      label: "Strong warning",
      symbol: "!!",
      message: SLOW_DOWN_MESSAGE,
      note: null,
      confirm: "click",
    });
  });

  await t.test(
    "unknown capacity drops previous score, warning text, and confirm request",
    () => {
      assertUnknownDropsPreviousAndDiffersFromZero(
        seq.lostCapacity,
        seq.initialStrong,
        seq.knownZero,
      );
      assertWarningMatches(seq.lostCapacity, {
        score: "unknown",
        level: null,
        label: "Unknown",
        symbol: "?",
        message: null,
        note: `${UNKNOWN_CAPACITY_MESSAGE} Estimate: context capacity is unknown.`,
        confirm: "none",
      });
    },
  );

  await t.test(
    "known zero-item state renders zero Good distinct from unknown",
    () => {
      assert.equal(seq.knownZero.score.contextCapacity, TOTAL_CONTEXT);
      assert.equal(seq.knownZero.score.itemCount, 0);
      assert.equal(seq.knownZero.score.tokensUsed, 0);
      assert.equal(seq.knownZero.score.rawScore, 0);
      assertWarningMatches(seq.knownZero, {
        score: "0",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
        confirm: "none",
      });
      assert.ok(!seq.knownZero.text.includes(UNKNOWN_CAPACITY_MESSAGE));
    },
  );

  await t.test(
    "new loads in each lower band render their own label, symbol, and message",
    () => {
      assertWarningMatches(seq.goodLoad, {
        score: "13",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
        confirm: "none",
      });
      assert.ok(!seq.goodLoad.text.includes(SLOW_DOWN_MESSAGE));
      assert.ok(!seq.goodLoad.text.includes(WARNING_MESSAGE));
      assert.ok(!seq.goodLoad.text.includes(UNKNOWN_CAPACITY_MESSAGE));

      assertWarningMatches(seq.warningLoad, {
        score: "30.5",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        note: null,
        confirm: "none",
      });
      assert.ok(!seq.warningLoad.text.includes(SLOW_DOWN_MESSAGE));
      assert.ok(!seq.warningLoad.text.includes(UNKNOWN_CAPACITY_MESSAGE));

      assertWarningMatches(seq.slowDownLoad, {
        score: "55.5",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message: SLOW_DOWN_MESSAGE,
        note: null,
        confirm: "none",
      });
      assert.ok(!seq.slowDownLoad.text.includes(WARNING_MESSAGE));
      assert.ok(!seq.slowDownLoad.text.includes(UNKNOWN_CAPACITY_MESSAGE));
    },
  );

  await t.test(
    "fresh measured free capacity restores the strong warning and confirmation requirement",
    () => {
      assert.equal(seq.restoredStrong.score.contextCapacity, TOTAL_CONTEXT);
      assert.equal(seq.restoredStrong.score.itemCount, 2);
      assert.equal(seq.restoredStrong.score.tokensUsed, 3_000);
      assertWarningMatches(seq.restoredStrong, {
        score: "76",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        note: null,
        confirm: "click",
      });
      assert.equal(seq.restoredStrong.text, seq.initialStrong.text);
    },
  );
});

test("same capacity-loss sequence keeps confirmation waiting when user is absent", async (t) => {
  const personPresent = false;
  const seq = buildSequence(personPresent);

  await t.test(
    "initial strong warning waits without granting permission",
    () => {
      assertWarningMatches(seq.initialStrong, {
        score: "76",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        note: null,
        confirm: "waiting",
      });
    },
  );

  await t.test(
    "unknown capacity clears waiting confirmation and differs from known zero",
    () => {
      assertUnknownDropsPreviousAndDiffersFromZero(
        seq.lostCapacity,
        seq.initialStrong,
        seq.knownZero,
      );
      assertWarningMatches(seq.knownZero, {
        score: "0",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
        confirm: "none",
      });
    },
  );

  await t.test("lower bands stay free of strong-warning waiting state", () => {
    assertWarningMatches(seq.goodLoad, {
      score: "13",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
      confirm: "none",
    });
    assertWarningMatches(seq.warningLoad, {
      score: "30.5",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: WARNING_MESSAGE,
      note: null,
      confirm: "none",
    });
    assertWarningMatches(seq.slowDownLoad, {
      score: "55.5",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
      message: SLOW_DOWN_MESSAGE,
      note: null,
      confirm: "none",
    });
  });

  await t.test(
    "fresh measured capacity restores strong warning in waiting state",
    () => {
      assertWarningMatches(seq.restoredStrong, {
        score: "76",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        note: null,
        confirm: "waiting",
      });
      assert.equal(seq.restoredStrong.text, seq.initialStrong.text);
    },
  );
});

test("zero reported capacity also clears a previous strong warning and stays distinct from known zero", () => {
  const personPresent = true;
  const previousStrong = evaluatePreview({
    input: { items: HIGH_LOAD_ITEMS, totalContext: TOTAL_CONTEXT },
    options: { estimate: false },
    personPresent,
  });
  const zeroCapacity = evaluatePreview({
    input: { items: HIGH_LOAD_ITEMS, totalContext: 0 },
    options: { estimate: true, contextBasis: "unknown" },
    personPresent,
  });
  const knownZero = evaluatePreview({
    input: { items: [], totalContext: TOTAL_CONTEXT },
    options: { estimate: false },
    personPresent,
  });

  assert.equal(zeroCapacity.score.contextCapacity, 0);
  assert.equal(zeroCapacity.score.percentUsed, null);
  assert.equal(zeroCapacity.score.rawScore, null);
  assert.equal(zeroCapacity.score.display, "unknown");
  assert.equal(zeroCapacity.score.level, null);

  assert.equal(zeroCapacity.warning.score, "unknown");
  assert.equal(zeroCapacity.warning.level, null);
  assert.equal(zeroCapacity.warning.label, "Unknown");
  assert.equal(zeroCapacity.warning.symbol, "?");
  assert.equal(zeroCapacity.warning.message, null);
  assert.equal(zeroCapacity.warning.confirm, "none");
  assert.ok(zeroCapacity.warning.note?.includes(UNKNOWN_CAPACITY_MESSAGE));
  assert.ok(!zeroCapacity.text.includes(previousStrong.warning.score));
  assert.ok(!zeroCapacity.text.includes(SLOW_DOWN_MESSAGE));
  assert.notEqual(zeroCapacity.text, knownZero.text);
  assert.notEqual(zeroCapacity.warning.symbol, knownZero.warning.symbol);
  assert.notEqual(zeroCapacity.warning.label, knownZero.warning.label);
});

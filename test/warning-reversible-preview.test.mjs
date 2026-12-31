import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { announceScoreChange } from "../packages/picker/src/accessibility.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const FREE_CONTEXT = 96_000;
const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";

// One immutable resident baseline shared across all independent preview sets.
// With freeContext = 96,000 and resident tokens = 4,000, contextCapacity = 100,000.
// With default multiplier = 5 and 1 resident item:
//   baseline rawScore = (1 + 500 * 4,000 / 100,000) / 2 = 10.5
// Adding 1 candidate item of T tokens gives:
//   rawScore = (2 + 500 * (4,000 + T) / 100,000) / 2 = 11 + T / 400
const RESIDENT_BASELINE = Object.freeze([
  Object.freeze({ kind: "tool", tokens: 4_000, loaded: true, resident: true }),
]);

function previewCandidateSet(
  candidates,
  { personPresent = true, estimate = false } = {},
) {
  const input = {
    freeContext: FREE_CONTEXT,
    items: [...RESIDENT_BASELINE, ...candidates],
  };
  const score = calculateLoadScore(input);
  const warning = describeScore(score, { estimate, personPresent });
  const text = scoreWarningText(warning);
  return { score, warning, text };
}

test("reversible previews cross warning boundaries and clear stale warnings and confirmations", () => {
  const steps = [
    {
      name: "baseline (good)",
      candidates: [],
      expected: {
        rawScore: 10.5,
        display: "10.5",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        confirm: "none",
        text: "10.5 Good",
        announcement: "Load score 10.5 Good",
      },
    },
    {
      name: "candidate just below warning threshold (good)",
      candidates: [{ kind: "skill", tokens: 5_576, loaded: true }],
      expected: {
        rawScore: 24.94,
        display: "24.9",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        confirm: "none",
        text: "24.9 Good",
        announcement: "Load score 24.9 Good",
      },
    },
    {
      name: "candidate crossing half-up to 25 (warning)",
      candidates: [{ kind: "skill", tokens: 5_580, loaded: true }],
      expected: {
        rawScore: 24.95,
        display: "25",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        confirm: "none",
        text: `25 Warning ${WARNING_MESSAGE}`,
        announcement: `Load score 25 Warning ${WARNING_MESSAGE}`,
      },
    },
    {
      name: "candidate just below slow-down threshold (warning)",
      candidates: [{ kind: "skill", tokens: 15_576, loaded: true }],
      expected: {
        rawScore: 49.94,
        display: "49.9",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        confirm: "none",
        text: `49.9 Warning ${WARNING_MESSAGE}`,
        announcement: `Load score 49.9 Warning ${WARNING_MESSAGE}`,
      },
    },
    {
      name: "candidate crossing half-up to 50 (slow-down)",
      candidates: [{ kind: "skill", tokens: 15_580, loaded: true }],
      expected: {
        rawScore: 49.95,
        display: "50",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message: SLOW_DOWN_MESSAGE,
        confirm: "none",
        text: `50 Slow down ${SLOW_DOWN_MESSAGE}`,
        announcement: `Load score 50 Slow down ${SLOW_DOWN_MESSAGE}`,
      },
    },
    {
      name: "candidate just below strong-warning threshold (slow-down)",
      candidates: [{ kind: "skill", tokens: 25_576, loaded: true }],
      expected: {
        rawScore: 74.94,
        display: "74.9",
        level: "slow-down",
        label: "Slow down",
        symbol: ">",
        message: SLOW_DOWN_MESSAGE,
        confirm: "none",
        text: `74.9 Slow down ${SLOW_DOWN_MESSAGE}`,
        announcement: `Load score 74.9 Slow down ${SLOW_DOWN_MESSAGE}`,
      },
    },
    {
      name: "candidate crossing exact half-up to 75 (strong-warning)",
      candidates: [{ kind: "skill", tokens: 25_580, loaded: true }],
      expected: {
        rawScore: 74.95,
        display: "75",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        confirm: "click",
        text: `75 Strong warning ${SLOW_DOWN_MESSAGE}`,
        announcement: `Load score 75 Strong warning ${SLOW_DOWN_MESSAGE}`,
      },
    },
    {
      name: "unchanged repeat at 75 suppresses duplicate announcement",
      candidates: [{ kind: "skill", tokens: 25_580, loaded: true }],
      expected: {
        rawScore: 74.95,
        display: "75",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        confirm: "click",
        text: `75 Strong warning ${SLOW_DOWN_MESSAGE}`,
        announcement: null,
      },
    },
    {
      name: "return below 50 clears strong warning and required confirmation",
      candidates: [{ kind: "skill", tokens: 15_576, loaded: true }],
      expected: {
        rawScore: 49.94,
        display: "49.9",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: WARNING_MESSAGE,
        confirm: "none",
        text: `49.9 Warning ${WARNING_MESSAGE}`,
        announcement: `Load score 49.9 Warning ${WARNING_MESSAGE}`,
      },
    },
    {
      name: "another distinct strong warning requires confirmation again",
      candidates: [{ kind: "skill", tokens: 27_600, loaded: true }],
      expected: {
        rawScore: 80,
        display: "80",
        level: "strong-warning",
        label: "Strong warning",
        symbol: "!!",
        message: SLOW_DOWN_MESSAGE,
        confirm: "click",
        text: `80 Strong warning ${SLOW_DOWN_MESSAGE}`,
        announcement: `Load score 80 Strong warning ${SLOW_DOWN_MESSAGE}`,
      },
    },
    {
      name: "return to original resident baseline leaves no stale warning or confirmation",
      candidates: [],
      expected: {
        rawScore: 10.5,
        display: "10.5",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        confirm: "none",
        text: "10.5 Good",
        announcement: "Load score 10.5 Good",
      },
    },
  ];

  let previousWarning = null;
  const seenSymbols = new Map();

  for (const step of steps) {
    const preview = previewCandidateSet(step.candidates, {
      personPresent: true,
      estimate: false,
    });
    const announcement = announceScoreChange(previousWarning, preview.warning);

    assert.equal(preview.score.contextCapacity, 100_000, step.name);
    assert.equal(preview.score.rawScore, step.expected.rawScore, step.name);
    assert.equal(preview.score.display, step.expected.display, step.name);
    assert.equal(preview.score.level, step.expected.level, step.name);

    assert.equal(preview.warning.score, step.expected.display, step.name);
    assert.equal(preview.warning.level, step.expected.level, step.name);
    assert.equal(preview.warning.label, step.expected.label, step.name);
    assert.equal(preview.warning.symbol, step.expected.symbol, step.name);
    assert.equal(preview.warning.message, step.expected.message, step.name);
    assert.equal(preview.warning.note, null, step.name);
    assert.equal(preview.warning.confirm, step.expected.confirm, step.name);

    assert.equal(preview.text, step.expected.text, step.name);
    assert.equal(announcement, step.expected.announcement, step.name);

    if (
      step.expected.level === "slow-down" ||
      step.expected.level === "strong-warning"
    ) {
      assert.equal(preview.warning.message, SLOW_DOWN_MESSAGE, step.name);
      assert.ok(preview.text.includes(SLOW_DOWN_MESSAGE), step.name);
    }

    if (seenSymbols.has(step.expected.level)) {
      assert.equal(
        seenSymbols.get(step.expected.level),
        preview.warning.symbol,
        step.name,
      );
    } else {
      seenSymbols.set(step.expected.level, preview.warning.symbol);
    }

    previousWarning = preview.warning;
  }

  // Distinct non-colour text symbols exist for all four levels.
  assert.equal(new Set(seenSymbols.values()).size, 4);
});

test("reversing from strong warning while absent clears waiting confirmation without repeating identical text", () => {
  const halfUpStrongPresent = previewCandidateSet(
    [{ kind: "skill", tokens: 25_580, loaded: true }],
    { personPresent: true },
  );
  const halfUpStrongAbsent = previewCandidateSet(
    [{ kind: "skill", tokens: 25_580, loaded: true }],
    { personPresent: false },
  );
  const returnedBelow50Absent = previewCandidateSet(
    [{ kind: "skill", tokens: 15_576, loaded: true }],
    { personPresent: false },
  );
  const originalAbsent = previewCandidateSet([], { personPresent: false });

  assert.equal(halfUpStrongPresent.score.display, "75");
  assert.equal(halfUpStrongPresent.warning.confirm, "click");
  assert.equal(halfUpStrongAbsent.score.display, "75");
  assert.equal(halfUpStrongAbsent.warning.confirm, "waiting");
  assert.equal(
    scoreWarningText(halfUpStrongPresent.warning),
    scoreWarningText(halfUpStrongAbsent.warning),
  );
  assert.equal(
    announceScoreChange(
      halfUpStrongPresent.warning,
      halfUpStrongAbsent.warning,
    ),
    null,
  );

  assert.equal(returnedBelow50Absent.score.display, "49.9");
  assert.equal(returnedBelow50Absent.warning.level, "warning");
  assert.equal(returnedBelow50Absent.warning.confirm, "none");
  assert.equal(returnedBelow50Absent.text, `49.9 Warning ${WARNING_MESSAGE}`);
  assert.equal(
    announceScoreChange(
      halfUpStrongAbsent.warning,
      returnedBelow50Absent.warning,
    ),
    `Load score 49.9 Warning ${WARNING_MESSAGE}`,
  );

  assert.equal(originalAbsent.score.display, "10.5");
  assert.equal(originalAbsent.warning.level, "good");
  assert.equal(originalAbsent.warning.confirm, "none");
  assert.equal(originalAbsent.warning.message, null);
  assert.equal(originalAbsent.text, "10.5 Good");
  assert.equal(
    announceScoreChange(returnedBelow50Absent.warning, originalAbsent.warning),
    "Load score 10.5 Good",
  );
});

test("strong-warning preview with multiple candidate items stays isolated from baseline", () => {
  const baselineBefore = previewCandidateSet([]);
  const multiStrong = previewCandidateSet([
    { kind: "skill", tokens: 15_000, loaded: true },
    { kind: "tool", tokens: 12_400, loaded: true },
  ]);
  const repeatMultiStrong = previewCandidateSet([
    { kind: "skill", tokens: 15_000, loaded: true },
    { kind: "tool", tokens: 12_400, loaded: true },
  ]);
  const baselineAfter = previewCandidateSet([]);

  // itemCount = 3, tokensUsed = 4,000 + 15,000 + 12,400 = 31,400
  // rawScore = (3 + 500 * 31,400 / 100,000) / 2 = (3 + 157) / 2 = 80
  assert.equal(multiStrong.score.itemCount, 3);
  assert.equal(multiStrong.score.rawScore, 80);
  assert.equal(multiStrong.score.display, "80");
  assert.equal(multiStrong.score.level, "strong-warning");
  assert.equal(multiStrong.warning.label, "Strong warning");
  assert.equal(multiStrong.warning.symbol, "!!");
  assert.equal(multiStrong.warning.message, SLOW_DOWN_MESSAGE);
  assert.equal(multiStrong.warning.confirm, "click");
  assert.equal(
    announceScoreChange(baselineBefore.warning, multiStrong.warning),
    `Load score 80 Strong warning ${SLOW_DOWN_MESSAGE}`,
  );
  assert.equal(
    announceScoreChange(multiStrong.warning, repeatMultiStrong.warning),
    null,
  );

  // Returning to baseline matches the original preview completely.
  assert.deepEqual(baselineAfter.warning, baselineBefore.warning);
  assert.equal(baselineAfter.text, baselineBefore.text);
  assert.equal(
    announceScoreChange(repeatMultiStrong.warning, baselineAfter.warning),
    "Load score 10.5 Good",
  );
  assert.equal(RESIDENT_BASELINE.length, 1);
  assert.equal(RESIDENT_BASELINE[0].tokens, 4_000);
});

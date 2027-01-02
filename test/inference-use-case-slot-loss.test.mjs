import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_INFERRED_USE_CASES,
  MAX_USE_CASE_LENGTH,
  USE_CASE_SLOT_LOSS_FIXTURES,
  evaluateUseCaseSlotLoss,
} from "../packages/core/src/inference-use-case-slot-loss.ts";

test("default synthetic fixtures report paired slot loss, exact limits, duplicates, missed extractions, and controls", () => {
  const report = evaluateUseCaseSlotLoss();

  assert.equal(report.totals.fixtures, USE_CASE_SLOT_LOSS_FIXTURES.length);
  assert.deepEqual(report.totals, {
    fixtures: 7,
    expected: 31,
    uniqueExpected: 28,
    retained: 21,
    missedExtraction: 2,
    exceedsLength: 1,
    beyondCount: 4,
    duplicates: 3,
  });

  // Total expected equals retained + all loss causes + duplicates.
  assert.equal(
    report.totals.expected,
    report.totals.retained +
      report.totals.missedExtraction +
      report.totals.exceedsLength +
      report.totals.beyondCount +
      report.totals.duplicates,
  );
  // Unique expected excludes duplicate occurrences so no lost answer is charged twice.
  assert.equal(
    report.totals.uniqueExpected,
    report.totals.retained +
      report.totals.missedExtraction +
      report.totals.exceedsLength +
      report.totals.beyondCount,
  );

  assert.deepEqual(report.statedControls, {
    fixtures: 1,
    preserved: 1,
    changed: 0,
  });
  assert.deepEqual(report.emptyControls, {
    fixtures: 1,
    correctlyEmpty: 1,
    falseValues: 0,
  });
});

test("paired descriptions compare moving a relevant clause from first to last", () => {
  const report = evaluateUseCaseSlotLoss();
  assert.deepEqual(report.pairs, [
    {
      pair: "moved-clause-overflow",
      movedPhrase: "checking rollback steps",
      firstFixtureId: "pair-overflow-first",
      lastFixtureId: "pair-overflow-last",
      firstOriginalPosition: 0,
      firstRetainedPosition: 0,
      firstCause: "retained",
      lastOriginalPosition: 5,
      lastRetainedPosition: null,
      lastCause: "beyond-count",
      lostWhenMovedLast: true,
    },
  ]);

  const first = report.fixtures.find((f) => f.id === "pair-overflow-first");
  const last = report.fixtures.find((f) => f.id === "pair-overflow-last");
  assert.ok(first && last);
  assert.equal(first.wholeInferred.length, MAX_INFERRED_USE_CASES);
  assert.equal(last.wholeInferred.length, MAX_INFERRED_USE_CASES);
  assert.equal(first.entries[5].cause, "beyond-count");
  assert.equal(first.entries[5].isolatedExtracted, true);
  assert.equal(first.entries[5].retainedPosition, null);
});

test("exact length and count limits separate exceeds-length from beyond-count", () => {
  const report = evaluateUseCaseSlotLoss();
  const fixture = report.fixtures.find(
    (f) => f.id === "exact-length-and-count",
  );
  assert.ok(fixture);

  // Position 0: exactly 120 UTF-16 code units -> retained at slot 0.
  assert.equal(fixture.entries[0].length, MAX_USE_CASE_LENGTH);
  assert.equal(fixture.entries[0].cause, "retained");
  assert.equal(fixture.entries[0].retainedPosition, 0);

  // Position 1: exactly 121 UTF-16 code units -> exceeds-length, does not consume a slot.
  assert.equal(fixture.entries[1].length, MAX_USE_CASE_LENGTH + 1);
  assert.equal(fixture.entries[1].isolatedExtracted, false);
  assert.equal(fixture.entries[1].cause, "exceeds-length");
  assert.equal(fixture.entries[1].retainedPosition, null);

  // Positions 2..5 fill slots 1..4; position 6 is beyond-count.
  assert.equal(fixture.entries[5].cause, "retained");
  assert.equal(fixture.entries[5].retainedPosition, 4);
  assert.equal(fixture.entries[6].cause, "beyond-count");
  assert.equal(fixture.entries[6].isolatedExtracted, true);
  assert.equal(fixture.entries[6].retainedPosition, null);
});

test("duplicates near and past the cutoff are not charged twice", () => {
  const report = evaluateUseCaseSlotLoss();
  const fixture = report.fixtures.find(
    (f) => f.id === "duplicates-near-cutoff",
  );
  assert.ok(fixture);

  // Position 4 repeats position 3 and does not steal slot 4 from position 5.
  assert.equal(fixture.entries[3].cause, "retained");
  assert.equal(fixture.entries[3].retainedPosition, 3);
  assert.equal(fixture.entries[4].cause, "duplicate");
  assert.equal(fixture.entries[4].retainedPosition, 3);
  assert.equal(fixture.entries[5].cause, "retained");
  assert.equal(fixture.entries[5].retainedPosition, 4);

  // Positions 6 and 7 repeat the same lost phrase beyond the count limit.
  assert.equal(fixture.entries[6].cause, "beyond-count");
  assert.equal(fixture.entries[7].cause, "duplicate");
  assert.equal(fixture.entries[7].retainedPosition, null);
  assert.equal(fixture.counts.beyondCount, 1);
  assert.equal(fixture.counts.duplicates, 2);
});

test("missed extractions and stated or empty controls work on custom fixtures", () => {
  const report = evaluateUseCaseSlotLoss([
    {
      id: "custom-missed",
      clauses: [
        {
          text: "No trigger word for this task.",
          expected: "handling custom workflow",
        },
        {
          text: "Use when handling custom workflow.",
          expected: "handling custom workflow",
        },
      ],
    },
    {
      id: "custom-empty-with-blank-text",
      clauses: [{ text: "   " }],
    },
    {
      id: "custom-stated",
      stated: ["explicit owner label"],
      clauses: [
        {
          text: "Use when ignored candidate runs.",
          expected: "ignored candidate runs",
        },
      ],
    },
  ]);

  const missed = report.fixtures.find((f) => f.id === "custom-missed");
  assert.ok(missed);
  // Because the second clause emits the phrase, the unique expected answer is retained once
  // even though the first clause fails extraction in isolation.
  assert.equal(missed.entries[0].cause, "retained");
  assert.equal(missed.entries[0].isolatedExtracted, false);
  assert.equal(missed.entries[0].retainedPosition, 0);
  assert.equal(missed.entries[1].cause, "duplicate");
  assert.equal(missed.entries[1].isolatedExtracted, true);

  // Repeated missed extractions are charged once.
  const repeatedMissed = evaluateUseCaseSlotLoss([
    {
      id: "repeated-missed",
      clauses: [
        {
          text: "No trigger word here.",
          expected: "reviewing stale tickets",
        },
        {
          text: "No trigger word here either.",
          expected: "reviewing stale tickets",
        },
      ],
    },
  ]);
  const repeatedFixture = repeatedMissed.fixtures[0];
  assert.equal(repeatedFixture.entries[0].cause, "missed-extraction");
  assert.equal(repeatedFixture.entries[0].isolatedExtracted, false);
  assert.equal(repeatedFixture.entries[0].retainedPosition, null);
  assert.equal(repeatedFixture.entries[1].cause, "duplicate");
  assert.equal(repeatedFixture.counts.missedExtraction, 1);
  assert.equal(repeatedFixture.counts.duplicates, 1);

  assert.deepEqual(report.emptyControls, {
    fixtures: 1,
    correctlyEmpty: 1,
    falseValues: 0,
  });
  assert.deepEqual(report.statedControls, {
    fixtures: 1,
    preserved: 1,
    changed: 0,
  });
});

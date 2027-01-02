import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureFormatConversionPairs } from "../packages/core/src/inference-format-conversion-pairs.ts";
import { measurePassiveTaskDirection } from "../packages/core/src/inference-passive-task-direction.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const makeEntry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "tool", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const norm = (value) => value.trim().replace(/\s+/gu, " ").toLowerCase();
const sameTask = (left, right) =>
  norm(left.verb) === norm(right.verb) &&
  norm(left.object) === norm(right.object);
const taskKey = (value) =>
  JSON.stringify([norm(value.verb), norm(value.object)]);
const sameTaskSet = (left, right) => {
  const leftKeys = [...new Set(left.map(taskKey))].sort();
  const rightKeys = [...new Set(right.map(taskKey))].sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index])
  );
};
const sameTaskListExact = (left, right) =>
  left.length === right.length &&
  left.every(
    (item, index) =>
      item.verb === right[index]?.verb && item.object === right[index]?.object,
  );

function classifyRaw(entry, expected, reversed) {
  const inferred = inferFields(structuredClone(entry));
  const tasks = inferred.tasks?.value ?? [];
  const origin = inferred.tasks?.origin;
  const hasExpected = tasks.some((item) => sameTask(item, expected));
  const hasReversed = tasks.some((item) => sameTask(item, reversed));
  const otherTasks = tasks.filter(
    (item) => !sameTask(item, expected) && !sameTask(item, reversed),
  );
  const isStated = entry.tasks?.origin === "stated";
  const statedPreserved =
    !isStated ||
    (origin === "stated" && sameTaskListExact(tasks, entry.tasks.value));

  let passiveOutcome;
  if (isStated) passiveOutcome = "stated";
  else if (tasks.length === 0) passiveOutcome = "missing";
  else if (hasExpected && !hasReversed && otherTasks.length === 0)
    passiveOutcome = "correct";
  else if (hasReversed && !hasExpected && otherTasks.length === 0)
    passiveOutcome = "reversed";
  else passiveOutcome = "other";

  let conversionOutcome;
  if (isStated) conversionOutcome = "stated";
  else if (hasExpected && hasReversed) conversionOutcome = "both-directions";
  else if (hasExpected) conversionOutcome = "expected";
  else if (hasReversed) conversionOutcome = "reversed";
  else conversionOutcome = "neither";

  return {
    tasks,
    origin,
    hasExpected,
    hasReversed,
    bothDirections: hasExpected && hasReversed,
    otherTasks,
    statedPreserved,
    passiveOutcome,
    conversionOutcome,
  };
}

function assertPassiveSideMatchesRaw(side, raw) {
  assert.equal(side.outcome, raw.passiveOutcome);
  assert.deepEqual(side.tasks, raw.tasks);
  assert.equal(side.hasExpected, raw.hasExpected);
  assert.equal(side.hasReversed, raw.hasReversed);
  assert.equal(side.bothDirections, raw.bothDirections);
  assert.deepEqual(side.otherTasks, raw.otherTasks);
  assert.equal(side.statedPreserved, raw.statedPreserved);
}

function assertConversionListingMatchesRaw(listing, raw) {
  assert.equal(listing.outcome, raw.conversionOutcome);
  assert.deepEqual(listing.tasks, raw.tasks);
  assert.equal(listing.hasExpected, raw.hasExpected);
  assert.equal(listing.hasReversed, raw.hasReversed);
  assert.equal(listing.statedPreserved, raw.statedPreserved);
}

function assertPassiveReportDenominators(report, expectedTotal) {
  assert.equal(report.validationBasis, "supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.counts.pairs, expectedTotal);
  assert.equal(report.pairs.length, expectedTotal);
  assert.equal(
    report.counts.pairs,
    report.counts.eligiblePairs +
      report.counts.missingPartner +
      report.counts.statedExcluded,
  );
  assert.equal(
    report.counts.eligiblePairs,
    report.counts.preserved + report.counts.failingPairs,
  );
  assert.equal(
    report.counts.failingPairs,
    report.counts.passiveReversed +
      report.counts.passiveMissing +
      report.counts.passiveOther +
      report.counts.otherFailures,
  );
  assert.ok(report.counts.wrongAgreements <= report.counts.failingPairs);

  const sumSide = (side) =>
    side.correct +
    side.reversed +
    side.missing +
    side.other +
    side.stated +
    side.missingPartner;
  assert.equal(sumSide(report.active), expectedTotal);
  assert.equal(sumSide(report.passive), expectedTotal);

  assert.equal(report.failingPairIds.length, report.counts.failingPairs);
  assert.equal(
    report.wrongAgreementPairIds.length,
    report.counts.wrongAgreements,
  );
  assert.equal(
    report.missingPartnerPairIds.length,
    report.counts.missingPartner,
  );
  assert.equal(report.statedPairIds.length, report.counts.statedExcluded);

  assert.deepEqual(
    report.wrongAgreementPairIds,
    report.pairs.filter((pair) => pair.wrongAgreement).map((pair) => pair.id),
  );
  assert.deepEqual(
    report.statedPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "excluded-stated")
      .map((pair) => pair.id),
  );
  assert.deepEqual(
    report.missingPartnerPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "missing-partner")
      .map((pair) => pair.id),
  );
}

function assertConversionReportDenominators(report, expectedTotal) {
  assert.equal(report.validationBasis, "supplied-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.counts.pairs, expectedTotal);
  assert.equal(report.pairs.length, expectedTotal);
  assert.equal(
    report.counts.pairs,
    report.counts.eligiblePairs +
      report.counts.unlabelled +
      report.counts.statedExcluded,
  );
  assert.equal(
    report.counts.eligiblePairs,
    report.counts.bothDirections +
      report.counts.neitherDirection +
      report.counts.sameOneWayTask +
      report.counts.differentOneWayTasks +
      report.counts.mixed,
  );

  assert.equal(
    report.bothDirectionsPairIds.length,
    report.counts.bothDirections,
  );
  assert.equal(
    report.neitherDirectionPairIds.length,
    report.counts.neitherDirection,
  );
  assert.equal(
    report.sameOneWayTaskPairIds.length,
    report.counts.sameOneWayTask,
  );
  assert.equal(report.statedPairIds.length, report.counts.statedExcluded);

  assert.deepEqual(
    report.bothDirectionsPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "both-directions")
      .map((pair) => pair.id),
  );
  assert.deepEqual(
    report.neitherDirectionPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "neither-direction")
      .map((pair) => pair.id),
  );
  assert.deepEqual(
    report.sameOneWayTaskPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "same-one-way-task")
      .map((pair) => pair.id),
  );
  assert.deepEqual(
    report.statedPairIds,
    report.pairs
      .filter((pair) => pair.outcome === "excluded-stated")
      .map((pair) => pair.id),
  );
}

const examples = [
  {
    name: "pdf-text",
    toolName: "doc-converter",
    expected: task("convert", "PDF to text"),
    reversed: task("convert", "text to PDF"),
    activeForward: "Convert PDF to text.",
    passiveForward: "PDF is converted to text.",
    activeReverse: "Convert text to PDF.",
    passiveReverse: "Text is converted to PDF.",
    bothDirections: "Convert PDF to text. Convert text to PDF.",
  },
  {
    name: "csv-json",
    toolName: "data-converter",
    expected: task("convert", "CSV to JSON"),
    reversed: task("convert", "JSON to CSV"),
    activeForward: "Convert CSV to JSON.",
    passiveForward: "CSV is converted to JSON.",
    activeReverse: "Convert JSON to CSV.",
    passiveReverse: "JSON is converted to CSV.",
    bothDirections: "Convert CSV to JSON. Convert JSON to CSV.",
  },
];

function buildFourDescriptionEntries(example) {
  return {
    activeForward: makeEntry(
      `${example.name}-voice-forward`,
      example.toolName,
      example.activeForward,
    ),
    passiveForward: makeEntry(
      `${example.name}-voice-forward`,
      example.toolName,
      example.passiveForward,
    ),
    activeReverse: makeEntry(
      `${example.name}-voice-reverse`,
      example.toolName,
      example.activeReverse,
    ),
    passiveReverse: makeEntry(
      `${example.name}-voice-reverse`,
      example.toolName,
      example.passiveReverse,
    ),
  };
}

test("cross-checks passive task and format conversion reports across all four voice-by-direction descriptions", () => {
  const passivePairs = [];
  const conversionPairs = [];
  const rawById = new Map();
  const snapshots = [];

  for (const example of examples) {
    const entries = buildFourDescriptionEntries(example);
    snapshots.push({ entries, snapshot: structuredClone(entries) });

    // Voice pairs with explicit expected/reversed swapped for the reverse direction.
    const voiceForwardId = `${example.name}-voice-forward`;
    passivePairs.push({
      id: voiceForwardId,
      expected: example.expected,
      reversed: example.reversed,
      active: entries.activeForward,
      passive: entries.passiveForward,
    });
    conversionPairs.push({
      id: voiceForwardId,
      expected: example.expected,
      reversed: example.reversed,
      first: entries.activeForward,
      second: entries.passiveForward,
    });
    rawById.set(voiceForwardId, {
      first: classifyRaw(
        entries.activeForward,
        example.expected,
        example.reversed,
      ),
      second: classifyRaw(
        entries.passiveForward,
        example.expected,
        example.reversed,
      ),
    });

    const voiceReverseId = `${example.name}-voice-reverse`;
    passivePairs.push({
      id: voiceReverseId,
      expected: example.reversed,
      reversed: example.expected,
      active: entries.activeReverse,
      passive: entries.passiveReverse,
    });
    conversionPairs.push({
      id: voiceReverseId,
      expected: example.reversed,
      reversed: example.expected,
      first: entries.activeReverse,
      second: entries.passiveReverse,
    });
    rawById.set(voiceReverseId, {
      first: classifyRaw(
        entries.activeReverse,
        example.reversed,
        example.expected,
      ),
      second: classifyRaw(
        entries.passiveReverse,
        example.reversed,
        example.expected,
      ),
    });

    // Direction-reversal pairs within each voice, reusing the exact same four descriptions.
    const activeDirectionId = `${example.name}-direction-active`;
    const activeForwardCopy = makeEntry(
      activeDirectionId,
      example.toolName,
      example.activeForward,
    );
    const activeReverseCopy = makeEntry(
      activeDirectionId,
      example.toolName,
      example.activeReverse,
    );
    passivePairs.push({
      id: activeDirectionId,
      expected: example.expected,
      reversed: example.reversed,
      active: activeForwardCopy,
      passive: activeReverseCopy,
    });
    conversionPairs.push({
      id: activeDirectionId,
      expected: example.expected,
      reversed: example.reversed,
      first: activeForwardCopy,
      second: activeReverseCopy,
    });
    rawById.set(activeDirectionId, {
      first: classifyRaw(activeForwardCopy, example.expected, example.reversed),
      second: classifyRaw(
        activeReverseCopy,
        example.expected,
        example.reversed,
      ),
    });

    const passiveDirectionId = `${example.name}-direction-passive`;
    const passiveForwardCopy = makeEntry(
      passiveDirectionId,
      example.toolName,
      example.passiveForward,
    );
    const passiveReverseCopy = makeEntry(
      passiveDirectionId,
      example.toolName,
      example.passiveReverse,
    );
    passivePairs.push({
      id: passiveDirectionId,
      expected: example.expected,
      reversed: example.reversed,
      active: passiveForwardCopy,
      passive: passiveReverseCopy,
    });
    conversionPairs.push({
      id: passiveDirectionId,
      expected: example.expected,
      reversed: example.reversed,
      first: passiveForwardCopy,
      second: passiveReverseCopy,
    });
    rawById.set(passiveDirectionId, {
      first: classifyRaw(
        passiveForwardCopy,
        example.expected,
        example.reversed,
      ),
      second: classifyRaw(
        passiveReverseCopy,
        example.expected,
        example.reversed,
      ),
    });
  }

  const passiveReport = measurePassiveTaskDirection(passivePairs);
  const conversionReport = measureFormatConversionPairs(conversionPairs);

  assertPassiveReportDenominators(passiveReport, passivePairs.length);
  assertConversionReportDenominators(conversionReport, conversionPairs.length);
  assert.equal(
    passiveReport.counts.eligiblePairs,
    conversionReport.counts.eligiblePairs,
  );
  assert.equal(passiveReport.counts.statedExcluded, 0);
  assert.equal(conversionReport.counts.statedExcluded, 0);

  for (const [id, raw] of rawById.entries()) {
    const passiveResult = passiveReport.pairs.find((pair) => pair.id === id);
    const conversionResult = conversionReport.pairs.find(
      (pair) => pair.id === id,
    );
    assert.ok(passiveResult);
    assert.ok(conversionResult);

    assertPassiveSideMatchesRaw(passiveResult.active, raw.first);
    assertPassiveSideMatchesRaw(passiveResult.passive, raw.second);
    assertConversionListingMatchesRaw(conversionResult.first, raw.first);
    assertConversionListingMatchesRaw(conversionResult.second, raw.second);

    const agree = sameTaskSet(raw.first.tasks, raw.second.tasks);
    const bothCorrect =
      raw.first.passiveOutcome === "correct" &&
      raw.second.passiveOutcome === "correct";
    assert.equal(passiveResult.agree, agree);
    assert.equal(passiveResult.bothCorrect, bothCorrect);
    assert.equal(passiveResult.wrongAgreement, agree && !bothCorrect);
    assert.equal(passiveResult.directionPreserved, bothCorrect);

    // Confirm abstention and wrong agreement never count as preserved or correct match.
    const eitherAbstained =
      raw.first.tasks.length === 0 || raw.second.tasks.length === 0;
    if (eitherAbstained) {
      assert.equal(passiveResult.bothCorrect, false);
      assert.equal(passiveResult.directionPreserved, false);
    }
    if (passiveResult.wrongAgreement) {
      assert.equal(passiveResult.bothCorrect, false);
      assert.equal(passiveResult.directionPreserved, false);
    }

    // Cross-check directional flags agree between the two reports.
    assert.equal(
      passiveResult.active.hasExpected,
      conversionResult.first.hasExpected,
    );
    assert.equal(
      passiveResult.active.hasReversed,
      conversionResult.first.hasReversed,
    );
    assert.equal(
      passiveResult.passive.hasExpected,
      conversionResult.second.hasExpected,
    );
    assert.equal(
      passiveResult.passive.hasReversed,
      conversionResult.second.hasReversed,
    );

    // Same one-way task in format conversion report matches agree && !bothDirections.
    if (conversionResult.outcome === "same-one-way-task") {
      assert.equal(passiveResult.active.bothDirections, false);
      assert.equal(passiveResult.passive.bothDirections, false);
      assert.equal(
        conversionResult.first.outcome,
        conversionResult.second.outcome,
      );
      if (conversionResult.first.outcome === "reversed") {
        assert.equal(passiveResult.wrongAgreement, true);
        assert.equal(passiveResult.bothCorrect, false);
      }
    }
  }

  for (const { entries, snapshot } of snapshots) {
    assert.deepEqual(entries, snapshot);
  }
});

test("separates wrong agreement from correct match and from abstention in both reports", () => {
  const example = examples[0];

  const wrongAgreeId = "wrong-agreement-reversed";
  const correctMatchId = "correct-match-expected";
  const abstentionId = "abstention-both-empty";

  const passivePairs = [
    {
      id: wrongAgreeId,
      expected: example.expected,
      reversed: example.reversed,
      active: makeEntry(wrongAgreeId, example.toolName, example.activeReverse),
      passive: makeEntry(wrongAgreeId, example.toolName, example.activeReverse),
    },
    {
      id: correctMatchId,
      expected: example.expected,
      reversed: example.reversed,
      active: makeEntry(
        correctMatchId,
        example.toolName,
        example.activeForward,
      ),
      passive: makeEntry(
        correctMatchId,
        example.toolName,
        example.activeForward,
      ),
    },
    {
      id: abstentionId,
      expected: example.expected,
      reversed: example.reversed,
      active: makeEntry(
        abstentionId,
        example.toolName,
        "Handles document formats.",
      ),
      passive: makeEntry(
        abstentionId,
        example.toolName,
        "Document formats are handled.",
      ),
    },
  ];
  const conversionPairs = passivePairs.map((pair) => ({
    id: pair.id,
    expected: pair.expected,
    reversed: pair.reversed,
    first: pair.active,
    second: pair.passive,
  }));

  const passiveReport = measurePassiveTaskDirection(passivePairs);
  const conversionReport = measureFormatConversionPairs(conversionPairs);

  assertPassiveReportDenominators(passiveReport, 3);
  assertConversionReportDenominators(conversionReport, 3);

  const wrongAgreePassive = passiveReport.pairs.find(
    (p) => p.id === wrongAgreeId,
  );
  const wrongAgreeConv = conversionReport.pairs.find(
    (p) => p.id === wrongAgreeId,
  );
  assert.equal(wrongAgreePassive.agree, true);
  assert.equal(wrongAgreePassive.bothCorrect, false);
  assert.equal(wrongAgreePassive.wrongAgreement, true);
  assert.equal(wrongAgreePassive.directionPreserved, false);
  assert.equal(wrongAgreeConv.outcome, "same-one-way-task");
  assert.equal(wrongAgreeConv.first.outcome, "reversed");
  assert.equal(wrongAgreeConv.second.outcome, "reversed");

  const correctPassive = passiveReport.pairs.find(
    (p) => p.id === correctMatchId,
  );
  const correctConv = conversionReport.pairs.find(
    (p) => p.id === correctMatchId,
  );
  assert.equal(correctPassive.agree, true);
  assert.equal(correctPassive.bothCorrect, true);
  assert.equal(correctPassive.wrongAgreement, false);
  assert.equal(correctPassive.directionPreserved, true);
  assert.equal(correctConv.outcome, "same-one-way-task");
  assert.equal(correctConv.first.outcome, "expected");
  assert.equal(correctConv.second.outcome, "expected");

  const abstainPassive = passiveReport.pairs.find((p) => p.id === abstentionId);
  const abstainConv = conversionReport.pairs.find((p) => p.id === abstentionId);
  const rawAbstainFirst = classifyRaw(
    passivePairs[2].active,
    example.expected,
    example.reversed,
  );
  const rawAbstainSecond = classifyRaw(
    passivePairs[2].passive,
    example.expected,
    example.reversed,
  );
  assertPassiveSideMatchesRaw(abstainPassive.active, rawAbstainFirst);
  assertPassiveSideMatchesRaw(abstainPassive.passive, rawAbstainSecond);
  assertConversionListingMatchesRaw(abstainConv.first, rawAbstainFirst);
  assertConversionListingMatchesRaw(abstainConv.second, rawAbstainSecond);
  assert.equal(abstainPassive.bothCorrect, false);
  assert.equal(abstainPassive.directionPreserved, false);
  if (
    rawAbstainFirst.tasks.length === 0 &&
    rawAbstainSecond.tasks.length === 0
  ) {
    assert.equal(abstainPassive.agree, true);
    assert.equal(abstainPassive.wrongAgreement, true);
    assert.equal(abstainConv.outcome, "neither-direction");
  }
});

test("repeats cross-check with one source-stated task and a listing containing both directions", () => {
  const example = examples[0];

  const statedId = "one-source-stated-task";
  const statedEntry = makeEntry(
    statedId,
    example.toolName,
    example.passiveForward,
    stated([example.expected]),
  );
  const unstatedEntry = makeEntry(
    statedId,
    example.toolName,
    example.activeReverse,
  );
  const statedSnapshot = structuredClone(statedEntry);

  const bothDirectionsId = "listing-with-both-directions";
  const singleDirEntry = makeEntry(
    bothDirectionsId,
    example.toolName,
    example.activeForward,
  );
  const bothDirEntry = makeEntry(
    bothDirectionsId,
    example.toolName,
    example.bothDirections,
  );

  const passiveReport = measurePassiveTaskDirection([
    {
      id: statedId,
      expected: example.expected,
      reversed: example.reversed,
      active: statedEntry,
      passive: unstatedEntry,
    },
    {
      id: bothDirectionsId,
      expected: example.expected,
      reversed: example.reversed,
      active: singleDirEntry,
      passive: bothDirEntry,
    },
  ]);

  const conversionReport = measureFormatConversionPairs([
    {
      id: statedId,
      expected: example.expected,
      reversed: example.reversed,
      first: statedEntry,
      second: unstatedEntry,
    },
    {
      id: bothDirectionsId,
      expected: example.expected,
      reversed: example.reversed,
      first: singleDirEntry,
      second: bothDirEntry,
    },
  ]);

  assertPassiveReportDenominators(passiveReport, 2);
  assertConversionReportDenominators(conversionReport, 2);

  assert.equal(passiveReport.counts.eligiblePairs, 1);
  assert.equal(passiveReport.counts.statedExcluded, 1);
  assert.equal(passiveReport.counts.statedPreserved, 1);
  assert.equal(conversionReport.counts.eligiblePairs, 1);
  assert.equal(conversionReport.counts.statedExcluded, 1);
  assert.equal(conversionReport.counts.statedPreserved, 1);

  const rawStated = classifyRaw(
    statedEntry,
    example.expected,
    example.reversed,
  );
  const rawUnstated = classifyRaw(
    unstatedEntry,
    example.expected,
    example.reversed,
  );
  const statedPassive = passiveReport.pairs.find((p) => p.id === statedId);
  const statedConv = conversionReport.pairs.find((p) => p.id === statedId);
  assert.equal(statedPassive.outcome, "excluded-stated");
  assert.equal(statedPassive.statedPreserved, true);
  assert.equal(statedConv.outcome, "excluded-stated");
  assert.equal(statedConv.statedPreserved, true);
  assertPassiveSideMatchesRaw(statedPassive.active, rawStated);
  assertPassiveSideMatchesRaw(statedPassive.passive, rawUnstated);
  assertConversionListingMatchesRaw(statedConv.first, rawStated);
  assertConversionListingMatchesRaw(statedConv.second, rawUnstated);
  assert.equal(rawStated.origin, "stated");
  assert.deepEqual(rawStated.tasks, [example.expected]);
  assert.deepEqual(statedEntry, statedSnapshot);

  const rawSingle = classifyRaw(
    singleDirEntry,
    example.expected,
    example.reversed,
  );
  const rawBoth = classifyRaw(bothDirEntry, example.expected, example.reversed);
  const bothPassive = passiveReport.pairs.find(
    (p) => p.id === bothDirectionsId,
  );
  const bothConv = conversionReport.pairs.find(
    (p) => p.id === bothDirectionsId,
  );
  assertPassiveSideMatchesRaw(bothPassive.active, rawSingle);
  assertPassiveSideMatchesRaw(bothPassive.passive, rawBoth);
  assertConversionListingMatchesRaw(bothConv.first, rawSingle);
  assertConversionListingMatchesRaw(bothConv.second, rawBoth);
  assert.equal(rawBoth.hasExpected, true);
  assert.equal(rawBoth.hasReversed, true);
  assert.equal(rawBoth.bothDirections, true);
  assert.equal(bothPassive.passive.bothDirections, true);
  assert.equal(bothPassive.outcome, "passive-other");
  assert.equal(bothPassive.bothCorrect, false);
  assert.equal(bothPassive.directionPreserved, false);
  assert.equal(bothConv.second.outcome, "both-directions");
  assert.equal(bothConv.outcome, "both-directions");
});

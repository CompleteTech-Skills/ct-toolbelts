import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { auditPrerequisiteActionPairs } from "../packages/core/src/inference-prerequisite-action-audit.ts";

const entry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});
const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

test("measures prerequisite-only false positives separately from missed primary tasks and abstentions", () => {
  const pairs = [
    {
      id: "prereq-before-main",
      pattern: "prerequisite-before-main",
      capability: entry("cap-1", "file-converter", "Convert a file."),
      prerequisite: entry(
        "pre-1",
        "report-helper",
        "Convert a file. Run this helper to check invoices.",
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("check", "invoices"),
    },
    {
      id: "prereq-after-main",
      pattern: "prerequisite-after-main",
      capability: entry("cap-2", "file-converter", "Convert a file."),
      prerequisite: entry(
        "pre-2",
        "report-helper",
        "Summarize the report. Convert a file.",
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
    {
      id: "same-verb-different-object",
      pattern: "same-verb-different-object",
      capability: entry("cap-3", "file-converter", "Convert a file."),
      prerequisite: entry(
        "pre-3",
        "config-helper",
        "Convert the config. Summarize the report.",
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
    {
      id: "same-verb-both-objects",
      pattern: "same-verb-different-object",
      capability: entry("cap-4", "config-converter", "Convert the config."),
      prerequisite: entry(
        "pre-4",
        "dual-helper",
        "Convert a file. Convert the config.",
      ),
      prerequisiteTask: task("convert", "the config"),
      primaryTask: task("convert", "a file"),
    },
    {
      id: "abstained-prerequisite",
      pattern: "prerequisite-before-main",
      capability: entry("cap-5", "file-converter", "Convert a file."),
      prerequisite: entry(
        "pre-5",
        "report-helper",
        "First convert a file, then summarize the report.",
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
    {
      id: "primary-only-clean",
      pattern: "prerequisite-before-main",
      capability: entry("cap-6", "file-converter", "Convert a file."),
      prerequisite: entry("pre-6", "report-helper", "Summarize the report."),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
    {
      id: "other-missed-primary",
      pattern: "other-task-only",
      capability: entry("cap-7", "file-converter", "Convert a file."),
      prerequisite: entry("pre-7", "report-helper", "Audit the logs."),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
    {
      id: "stated-tasks-survive",
      pattern: "source-stated",
      capability: entry(
        "cap-8",
        "file-converter",
        "Helper text.",
        stated([task("convert", "a file")]),
      ),
      prerequisite: entry(
        "pre-8",
        "report-helper",
        "Convert a file.",
        stated([task("summarize", "the report")]),
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
  ];

  const report = auditPrerequisiteActionPairs(pairs);

  assert.equal(report.validationBasis, "supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);

  assert.deepEqual(report.counts, {
    totalPairs: 8,
    eligiblePairs: 7,
    statedExcluded: 1,
    statedPreserved: 1,
    prerequisiteOnlyFalsePositives: 1,
    bothPrerequisiteAndPrimary: 2,
    primaryOnly: 2,
    otherMissedPrimary: 1,
    abstained: 1,
    prerequisiteFalsePositives: 3,
    missedPrimaryTasks: 2,
    inappropriateFilterHits: 3,
    inappropriateFilterHitsIncludingStated: 3,
    capabilityTruePositives: 7,
    capabilityAbstentions: 0,
  });

  assert.deepEqual(report.denominators, {
    totalPairs: 8,
    eligiblePairs: 7,
    nonAbstainedPrerequisitePairs: 6,
  });

  // Partition invariant over eligible pairs
  assert.equal(
    report.counts.prerequisiteOnlyFalsePositives +
      report.counts.bothPrerequisiteAndPrimary +
      report.counts.primaryOnly +
      report.counts.otherMissedPrimary +
      report.counts.abstained,
    report.denominators.eligiblePairs,
  );
  assert.equal(
    report.denominators.eligiblePairs + report.counts.statedExcluded,
    report.denominators.totalPairs,
  );

  assert.deepEqual(report.prerequisiteOnlyFalsePositiveIds, [
    "prereq-before-main",
  ]);
  assert.deepEqual(report.missedPrimaryTaskIds, [
    "prereq-before-main",
    "other-missed-primary",
  ]);
  assert.deepEqual(report.abstainedIds, ["abstained-prerequisite"]);
  assert.deepEqual(report.inappropriateFilterHitIds, [
    "prereq-before-main",
    "prereq-after-main",
    "same-verb-both-objects",
  ]);
  assert.deepEqual(report.statedPairIds, ["stated-tasks-survive"]);

  // Verify the existing searchIndex matcher agrees on every prerequisite entry.
  for (const pair of pairs) {
    const inferred = inferFields(structuredClone(pair.prerequisite));
    const filterTask = `${pair.prerequisiteTask.verb} ${pair.prerequisiteTask.object}`;
    const matched = searchIndex([inferred], {
      filters: { task: filterTask },
      limit: 1,
    }).hits.some((hit) => hit.id === inferred.id);
    const detail = report.pairs.find(({ id }) => id === pair.id);
    assert.ok(detail);
    assert.equal(detail.prerequisite.matchedInappropriateFilter, matched);
  }

  // Verify stated task survived verbatim.
  const statedDetail = report.pairs.find(
    ({ id }) => id === "stated-tasks-survive",
  );
  assert.equal(statedDetail.excludedAsStated, true);
  assert.equal(statedDetail.statedPreserved, true);
  assert.deepEqual(statedDetail.prerequisite.tasks, [
    task("summarize", "the report"),
  ]);
});

test("handles stated prerequisite that matches inappropriate filter without polluting eligible counts", () => {
  const report = auditPrerequisiteActionPairs([
    {
      id: "stated-with-prereq",
      capability: entry("cap-s", "converter", "Convert a file."),
      prerequisite: entry(
        "pre-s",
        "helper",
        "Summarize the report.",
        stated([task("convert", "a file")]),
      ),
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
  ]);

  assert.equal(report.counts.eligiblePairs, 0);
  assert.equal(report.counts.statedExcluded, 1);
  assert.equal(report.counts.statedPreserved, 1);
  assert.equal(report.counts.inappropriateFilterHits, 0);
  assert.equal(report.counts.inappropriateFilterHitsIncludingStated, 1);
  assert.deepEqual(report.inappropriateFilterHitIds, []);
  assert.equal(report.pairs[0].prerequisite.matchedInappropriateFilter, true);
});

test("returns empty report for zero pairs", () => {
  const report = auditPrerequisiteActionPairs([]);
  assert.equal(report.validationBasis, "supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.denominators.totalPairs, 0);
  assert.equal(report.denominators.eligiblePairs, 0);
  assert.equal(report.denominators.nonAbstainedPrerequisitePairs, 0);
  assert.deepEqual(report.pairs, []);
});

test("does not mutate caller entries", () => {
  const cap = entry("cap-m", "converter", "Convert a file.");
  const pre = entry("pre-m", "helper", "Convert a file. Summarize the report.");
  const capSnapshot = structuredClone(cap);
  const preSnapshot = structuredClone(pre);

  auditPrerequisiteActionPairs([
    {
      id: "immutability",
      capability: cap,
      prerequisite: pre,
      prerequisiteTask: task("convert", "a file"),
      primaryTask: task("summarize", "the report"),
    },
  ]);

  assert.deepEqual(cap, capSnapshot);
  assert.deepEqual(pre, preSnapshot);
});

test("rejects invalid pairs", () => {
  const validPair = {
    id: "valid",
    capability: entry("cap-v", "converter", "Convert a file."),
    prerequisite: entry("pre-v", "helper", "Summarize the report."),
    prerequisiteTask: task("convert", "a file"),
    primaryTask: task("summarize", "the report"),
  };

  assert.throws(
    () => auditPrerequisiteActionPairs([{ ...validPair, id: "  " }]),
    TypeError,
  );
  assert.throws(
    () => auditPrerequisiteActionPairs([validPair, validPair]),
    TypeError,
  );
  assert.throws(
    () =>
      auditPrerequisiteActionPairs([
        { ...validPair, prerequisiteTask: task("summarize", "the report") },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      auditPrerequisiteActionPairs([
        { ...validPair, primaryTask: task("", "the report") },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      auditPrerequisiteActionPairs([
        { ...validPair, capability: entry("", "converter", "Convert a file.") },
      ]),
    TypeError,
  );
});

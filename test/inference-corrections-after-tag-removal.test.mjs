import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";
import { reviewRetiredCapabilities } from "../packages/core/src/inference-retired-capability-review.ts";

// Synthetic fixtures only; assertions record observed behavior and disagreements
// against hand-labelled expectations without claiming real-world accuracy.

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

const makeEntry = (id, name, overrides = {}) =>
  checkIndexEntry({
    id,
    name,
    kind: stated("skill"),
    sources: stated(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  });

const runFresh = (entry) => {
  const fresh = structuredClone(entry);
  const snapshot = structuredClone(fresh);
  const result = inferFields(fresh);
  assert.deepEqual(fresh, snapshot, "inferFields must not mutate input");
  return result;
};

test("removing outdated tags corrects worked-out category while keeping task and use case provenance separate", () => {
  const description =
    "Analyzes quarterly financial data and budget reports. Use this skill when reviewing forecast trends.";
  const expectedCategory = "business-and-finance";
  const expectedTasks = [
    task("analyze", "quarterly financial data and budget reports"),
  ];
  const expectedUseCases = ["reviewing forecast trends"];

  const before = makeEntry("skill:tag-shift", "Report helper", {
    description,
    sourceTags: ["security", "audit", "vulnerability"],
  });
  const after = makeEntry("skill:tag-shift", "Report helper", {
    description,
    sourceTags: [],
  });

  const beforeInferred = runFresh(before);
  const afterInferred = runFresh(after);

  // Outdated tags outweigh description words before removal (recorded disagreement).
  assert.deepEqual(beforeInferred.category, {
    value: "security",
    origin: "worked-out",
  });
  assert.notEqual(beforeInferred.category?.value, expectedCategory);

  // Removing outdated tags lets the description determine the expected category.
  assert.deepEqual(afterInferred.category, {
    value: expectedCategory,
    origin: "worked-out",
  });

  // Tasks and use cases remain worked-out and unchanged across tag removal.
  for (const inferred of [beforeInferred, afterInferred]) {
    assert.deepEqual(inferred.tasks, {
      value: expectedTasks,
      origin: "worked-out",
    });
    assert.deepEqual(inferred.useCases, {
      value: expectedUseCases,
      origin: "worked-out",
    });
  }

  const accuracy = measureInference([
    {
      entry: before,
      category: expectedCategory,
      tasks: expectedTasks,
      useCases: expectedUseCases,
    },
    {
      entry: after,
      category: expectedCategory,
      tasks: expectedTasks,
      useCases: expectedUseCases,
    },
  ]);

  assert.deepEqual(accuracy, {
    category: { correct: 1, wrong: 1, leftEmpty: 0, unlabelled: 0 },
    tasks: { correct: 2, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    useCases: { correct: 2, wrong: 0, leftEmpty: 0, unlabelled: 0 },
  });
});

test("retired capability sentence stays inferred as a task after outdated tags are removed", () => {
  const description =
    "Convert PDF documents to markdown files. Scan dependencies for vulnerabilities (retired feature).";
  const activeTask = task("convert", "PDF documents to markdown files");
  const retiredTask = task("scan", "dependencies for vulnerabilities");

  const before = makeEntry("skill:retired-before", "Format helper", {
    description,
    sourceTags: ["security", "vulnerability", "malware"],
  });
  const after = makeEntry("skill:retired-after", "Format helper", {
    description,
    sourceTags: [],
  });

  const beforeInferred = runFresh(before);
  const afterInferred = runFresh(after);

  // Category shifts from the outdated tag category to the current description category.
  assert.deepEqual(beforeInferred.category, {
    value: "security",
    origin: "worked-out",
  });
  assert.deepEqual(afterInferred.category, {
    value: "documents-and-files",
    origin: "worked-out",
  });

  // Both revisions still infer the retired capability sentence alongside the active task.
  for (const inferred of [beforeInferred, afterInferred]) {
    assert.deepEqual(inferred.tasks, {
      value: [activeTask, retiredTask],
      origin: "worked-out",
    });
    assert.equal(inferred.useCases, undefined);
  }

  // Compare with the existing retired capability review output.
  const review = reviewRetiredCapabilities([
    {
      entry: before,
      activeTasks: [activeTask],
      retiredTasks: [retiredTask],
    },
    {
      entry: after,
      activeTasks: [activeTask],
      retiredTasks: [retiredTask],
    },
  ]);

  assert.equal(review.validationBasis, "supplied-pairs-only");
  assert.deepEqual(review.counts, {
    listings: 2,
    activeMatches: 2,
    retiredInferred: 2,
    otherGuesses: 0,
    abstentions: 0,
    statedTasks: 0,
  });
  assert.deepEqual(
    review.retiredInferred.map((item) => [item.entryId, item.task]),
    [
      ["skill:retired-before", retiredTask],
      ["skill:retired-after", retiredTask],
    ],
  );
});

test("source-stated task survives tag removal while label-loss replay records disagreement", () => {
  const statedTask = task("organize", "editorial calendar notes");
  const description =
    "Drafts blog articles and announcement copy. Use this skill when publishing updates.";

  const before = makeEntry("skill:stated-survives", "Notes assistant", {
    description,
    sourceTags: ["security", "audit", "credential"],
    tasks: stated([statedTask]),
  });
  const after = makeEntry("skill:stated-survives", "Notes assistant", {
    description,
    sourceTags: [],
    tasks: stated([statedTask]),
  });

  const beforeInferred = runFresh(before);
  const afterInferred = runFresh(after);

  // Category updates as worked-out after outdated tags are removed.
  assert.deepEqual(beforeInferred.category, {
    value: "security",
    origin: "worked-out",
  });
  assert.deepEqual(afterInferred.category, {
    value: "writing-and-content",
    origin: "worked-out",
  });

  // Stated task provenance and value survive on both revisions.
  for (const inferred of [beforeInferred, afterInferred]) {
    assert.deepEqual(inferred.tasks, {
      value: [statedTask],
      origin: "stated",
    });
    assert.deepEqual(inferred.useCases, {
      value: ["publishing updates"],
      origin: "worked-out",
    });
  }

  // Compare with label-loss replay: withholding the stated task yields a disagreement
  // both with and without retained category hint tags.
  const replay = replayTaskLabelLoss([
    {
      id: "with-outdated-tags",
      entry: before,
      reference: [statedTask],
    },
    {
      id: "after-tag-removal",
      entry: after,
      reference: [statedTask],
    },
  ]);

  assert.equal(replay.evidence, "synthetic fixtures; not empirical listings");
  assert.deepEqual(replay.withCategoryHints, {
    entries: 1,
    exactRecoveries: 0,
    partialRecoveries: 0,
    disagreements: 1,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 1,
    recoveredTasks: 0,
    missedTasks: 1,
    extraTasks: 1,
  });
  assert.deepEqual(replay.withoutCategoryHints, {
    entries: 1,
    exactRecoveries: 0,
    partialRecoveries: 0,
    disagreements: 1,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 1,
    recoveredTasks: 0,
    missedTasks: 1,
    extraTasks: 1,
  });
});

test("uncertain listing falls back to other category and abstains from tasks and use cases", () => {
  const description = "Handles routine work across teams.";
  const before = makeEntry("skill:uncertain", "Helper tool", {
    description,
    sourceTags: ["misc"],
  });
  const after = makeEntry("skill:uncertain", "Helper tool", {
    description,
    sourceTags: [],
  });

  for (const revision of [before, after]) {
    const inferred = runFresh(revision);
    assert.deepEqual(inferred.category, {
      value: "other",
      origin: "worked-out",
    });
    assert.equal(inferred.tasks, undefined);
    assert.equal(inferred.useCases, undefined);
  }
});

test("reordered tags control produces identical inferred values and provenance", () => {
  const description =
    "Analyzes quarterly financial data and budget reports. Use this skill when reviewing forecast trends.";

  const first = makeEntry("skill:tag-order", "Report helper", {
    description,
    sourceTags: ["security", "documents", "audit"],
  });
  const reordered = makeEntry("skill:tag-order", "Report helper", {
    description,
    sourceTags: ["audit", "security", "documents"],
  });

  const firstInferred = runFresh(first);
  const reorderedInferred = runFresh(reordered);

  assert.deepEqual(reorderedInferred.category, firstInferred.category);
  assert.deepEqual(reorderedInferred.tasks, firstInferred.tasks);
  assert.deepEqual(reorderedInferred.useCases, firstInferred.useCases);
  assert.equal(firstInferred.category?.origin, "worked-out");
  assert.equal(firstInferred.tasks?.origin, "worked-out");
  assert.equal(firstInferred.useCases?.origin, "worked-out");
});

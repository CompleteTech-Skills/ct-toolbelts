import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { reviewRetiredCapabilities } from "../packages/core/src/inference-retired-capability-review.ts";
import { measureInferenceVersionRegressions } from "../packages/core/src/inference-version-regressions.ts";

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

function makeEntry(id, description, extra = {}) {
  return {
    id,
    name: "Legacy helper",
    description,
    kind: stated("skill"),
    sources: stated(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function assertTasksFieldInvariants(report, label) {
  const { compared, correctLost, newCorrect, before, after, transitions } =
    report.tasks;
  const { excluded } = report.tasks;
  assert.equal(
    report.pairedEntries,
    compared +
      excluded.missingReference +
      excluded.changedReference +
      excluded.becameStated +
      excluded.noLongerStated +
      excluded.stayedStated,
    `${label}: pairedEntries accounting`,
  );
  assert.equal(
    correctLost,
    transitions.correctToWrong + transitions.correctToAbstained,
    `${label}: correctLost`,
  );
  assert.equal(
    newCorrect,
    transitions.wrongToCorrect + transitions.abstainedToCorrect,
    `${label}: newCorrect`,
  );
  assert.equal(
    before.correct + before.wrong + before.abstained,
    compared,
    `${label}: before totals`,
  );
  assert.equal(
    after.correct + after.wrong + after.abstained,
    compared,
    `${label}: after totals`,
  );
}

const scenarios = [
  {
    name: "different-verb replacement",
    id: "synthetic:retirement-different-verb",
    original: task("convert", "CSV files"),
    replacement: task("summarize", "JSON reports"),
    rev1Description: "Convert CSV files.",
    rev2Description:
      "This tool no longer converts CSV files. Summarize JSON reports.",
    rev2MistakeDescription: "Convert CSV files. Summarize JSON reports.",
    rev2AbstainDescription: "This tool no longer converts CSV files.",
    rev3Description:
      "This tool no longer converts CSV files. Summarize JSON reports.",
  },
  {
    name: "same-verb different-object replacement",
    id: "synthetic:retirement-same-verb",
    original: task("convert", "CSV files"),
    replacement: task("convert", "JSON files"),
    rev1Description: "Convert CSV files.",
    rev2Description:
      "This tool no longer converts CSV files. Convert JSON files.",
    rev2MistakeDescription: "Convert CSV files. Convert JSON files.",
    rev2AbstainDescription: "This tool no longer converts CSV files.",
    rev3Description:
      "This tool no longer converts CSV files. Convert JSON files.",
  },
];

for (const scenario of scenarios) {
  test(`reconciles retired capability review and version regressions for ${scenario.name}`, () => {
    const rev1 = {
      entry: makeEntry(scenario.id, scenario.rev1Description, {
        version: "1.0.0",
      }),
      activeTasks: [scenario.original],
      retiredTasks: [],
    };
    const rev2 = {
      entry: makeEntry(scenario.id, scenario.rev2Description, {
        version: "2.0.0",
      }),
      activeTasks: [scenario.replacement],
      retiredTasks: [scenario.original],
    };
    const rev3 = {
      entry: makeEntry(scenario.id, scenario.rev3Description, {
        version: "3.0.0",
        tasks: stated([scenario.original]),
      }),
      activeTasks: [scenario.original],
      retiredTasks: [scenario.replacement],
    };

    const snapshots = [rev1, rev2, rev3].map((item) => structuredClone(item));

    // Direct predictions match what both reports evaluate.
    assert.deepEqual(inferFields(structuredClone(rev1.entry)).tasks, {
      value: [scenario.original],
      origin: "worked-out",
    });
    assert.deepEqual(inferFields(structuredClone(rev2.entry)).tasks, {
      value: [scenario.replacement],
      origin: "worked-out",
    });
    assert.deepEqual(
      inferFields(structuredClone(rev3.entry)).tasks,
      stated([scenario.original]),
    );

    // Retired capability review per revision using manually specified active/retired labels.
    const review1 = reviewRetiredCapabilities([rev1]);
    assert.deepEqual(review1.counts, {
      listings: 1,
      activeMatches: 1,
      retiredInferred: 0,
      otherGuesses: 0,
      abstentions: 0,
      statedTasks: 0,
    });
    assert.deepEqual(review1.activeMatches[0].task, scenario.original);

    const review2 = reviewRetiredCapabilities([rev2]);
    assert.deepEqual(review2.counts, {
      listings: 1,
      activeMatches: 1,
      retiredInferred: 0,
      otherGuesses: 0,
      abstentions: 0,
      statedTasks: 0,
    });
    assert.deepEqual(review2.activeMatches[0].task, scenario.replacement);

    const review3 = reviewRetiredCapabilities([rev3]);
    assert.deepEqual(review3.counts, {
      listings: 1,
      activeMatches: 0,
      retiredInferred: 0,
      otherGuesses: 0,
      abstentions: 0,
      statedTasks: 1,
    });
    assert.deepEqual(review3.statedTasks, [
      { entryId: scenario.id, task: scenario.original },
    ]);

    // Version regression report with per-revision active labels excludes changed references.
    const changed12 = measureInferenceVersionRegressions(
      [{ entry: rev1.entry, tasks: rev1.activeTasks }],
      [{ entry: rev2.entry, tasks: rev2.activeTasks }],
    );
    assert.equal(changed12.tasks.compared, 0);
    assert.equal(changed12.tasks.excluded.changedReference, 1);
    assertTasksFieldInvariants(
      changed12,
      `${scenario.name}: rev1->rev2 changed`,
    );

    const changed23 = measureInferenceVersionRegressions(
      [{ entry: rev2.entry, tasks: rev2.activeTasks }],
      [{ entry: rev3.entry, tasks: rev3.activeTasks }],
    );
    assert.equal(changed23.tasks.compared, 0);
    assert.equal(changed23.tasks.excluded.changedReference, 1);
    assertTasksFieldInvariants(
      changed23,
      `${scenario.name}: rev2->rev3 changed`,
    );

    // Holding reference constant at rev2's active replacement reconciles rev1->rev2 predictions.
    const constantReplacement = measureInferenceVersionRegressions(
      [{ entry: rev1.entry, tasks: [scenario.replacement] }],
      [{ entry: rev2.entry, tasks: [scenario.replacement] }],
    );
    assert.equal(constantReplacement.tasks.compared, 1);
    assert.equal(constantReplacement.tasks.before.wrong, 1);
    assert.equal(constantReplacement.tasks.before.abstained, 0);
    assert.equal(
      constantReplacement.tasks.after.correct,
      review2.counts.activeMatches,
    );
    assert.equal(
      constantReplacement.tasks.after.wrong,
      review2.counts.retiredInferred,
    );
    assert.equal(
      constantReplacement.tasks.after.abstained,
      review2.counts.abstentions,
    );
    assert.equal(constantReplacement.tasks.transitions.wrongToCorrect, 1);
    assert.equal(constantReplacement.tasks.newCorrect, 1);
    assert.equal(constantReplacement.tasks.correctLost, 0);
    assertTasksFieldInvariants(
      constantReplacement,
      `${scenario.name}: rev1->rev2 constant replacement`,
    );

    // Restoring original task as stated metadata never earns inference credit.
    const reinstated13 = measureInferenceVersionRegressions(
      [{ entry: rev1.entry, tasks: rev1.activeTasks }],
      [{ entry: rev3.entry, tasks: rev3.activeTasks }],
    );
    assert.equal(reinstated13.tasks.compared, 0);
    assert.equal(reinstated13.tasks.newCorrect, 0);
    assert.equal(reinstated13.tasks.correctLost, 0);
    assert.equal(reinstated13.tasks.excluded.becameStated, 1);
    assert.equal(review3.counts.activeMatches, 0);
    assert.equal(review3.counts.statedTasks, 1);
    assertTasksFieldInvariants(
      reinstated13,
      `${scenario.name}: rev1->rev3 reinstated`,
    );

    // Inputs remain unmodified across all calls.
    assert.deepEqual([rev1, rev2, rev3], snapshots);
  });

  test(`keeps retired-task mistake visible and distinct from abstention for ${scenario.name}`, () => {
    const rev1 = {
      entry: makeEntry(scenario.id, scenario.rev1Description, {
        version: "1.0.0",
      }),
      activeTasks: [scenario.original],
      retiredTasks: [],
    };
    const rev2Mistake = {
      entry: makeEntry(scenario.id, scenario.rev2MistakeDescription, {
        version: "2.0.0-mistake",
      }),
      activeTasks: [scenario.replacement],
      retiredTasks: [scenario.original],
    };
    const rev2Abstain = {
      entry: makeEntry(scenario.id, scenario.rev2AbstainDescription, {
        version: "2.0.0-abstain",
      }),
      activeTasks: [scenario.replacement],
      retiredTasks: [scenario.original],
    };

    // When description states both tasks without retirement wording, inferFields emits both.
    const mistakeInferred = inferFields(structuredClone(rev2Mistake.entry));
    assert.deepEqual(mistakeInferred.tasks, {
      value: [scenario.original, scenario.replacement],
      origin: "worked-out",
    });

    const mistakeReview = reviewRetiredCapabilities([rev2Mistake]);
    assert.deepEqual(mistakeReview.counts, {
      listings: 1,
      activeMatches: 1,
      retiredInferred: 1,
      otherGuesses: 0,
      abstentions: 0,
      statedTasks: 0,
    });
    assert.deepEqual(mistakeReview.activeMatches[0].task, scenario.replacement);
    assert.deepEqual(mistakeReview.retiredInferred[0].task, scenario.original);

    const mistakeRegression = measureInferenceVersionRegressions(
      [{ entry: rev1.entry, tasks: [scenario.replacement] }],
      [{ entry: rev2Mistake.entry, tasks: [scenario.replacement] }],
    );
    assert.equal(mistakeRegression.tasks.compared, 1);
    assert.equal(mistakeRegression.tasks.after.correct, 0);
    assert.equal(mistakeRegression.tasks.after.wrong, 1);
    assert.equal(mistakeRegression.tasks.after.abstained, 0);
    assert.equal(mistakeRegression.tasks.transitions.wrongToWrong, 1);
    assertTasksFieldInvariants(mistakeRegression, `${scenario.name}: mistake`);

    // When no replacement task is supplied, both reports record abstention, not a wrong guess.
    assert.equal(
      inferFields(structuredClone(rev2Abstain.entry)).tasks,
      undefined,
    );

    const abstainReview = reviewRetiredCapabilities([rev2Abstain]);
    assert.deepEqual(abstainReview.counts, {
      listings: 1,
      activeMatches: 0,
      retiredInferred: 0,
      otherGuesses: 0,
      abstentions: 1,
      statedTasks: 0,
    });
    assert.deepEqual(abstainReview.abstentions[0].task, scenario.replacement);

    const abstainRegression = measureInferenceVersionRegressions(
      [{ entry: rev1.entry, tasks: [scenario.replacement] }],
      [{ entry: rev2Abstain.entry, tasks: [scenario.replacement] }],
    );
    assert.equal(abstainRegression.tasks.compared, 1);
    assert.equal(abstainRegression.tasks.after.correct, 0);
    assert.equal(abstainRegression.tasks.after.wrong, 0);
    assert.equal(abstainRegression.tasks.after.abstained, 1);
    assert.equal(abstainRegression.tasks.transitions.wrongToAbstained, 1);
    assertTasksFieldInvariants(
      abstainRegression,
      `${scenario.name}: abstention`,
    );

    // Reconcile mistake vs abstention explicitly: same active label, distinct outcomes.
    const mistakeToAbstain = measureInferenceVersionRegressions(
      [{ entry: rev2Mistake.entry, tasks: [scenario.replacement] }],
      [{ entry: rev2Abstain.entry, tasks: [scenario.replacement] }],
    );
    assert.equal(mistakeToAbstain.tasks.transitions.wrongToAbstained, 1);
    assert.equal(
      mistakeToAbstain.tasks.before.wrong,
      mistakeReview.counts.retiredInferred,
    );
    assert.equal(
      mistakeToAbstain.tasks.after.abstained,
      abstainReview.counts.abstentions,
    );
    assertTasksFieldInvariants(
      mistakeToAbstain,
      `${scenario.name}: mistake->abstain`,
    );
  });
}

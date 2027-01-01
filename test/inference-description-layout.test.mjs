import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  DESCRIPTION_LAYOUTS,
  compareInferenceLayouts,
} from "../packages/core/src/inference-layout-comparison.ts";

const base = (id, name, extra = {}) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-layout-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...extra,
});

// Specify wrap points once and keep the same sentences in every layout.
function layouts(...wrappedSentences) {
  const sentences = wrappedSentences.map((text) => text.replaceAll("\n", " "));
  return {
    plain: sentences.join(" "),
    wrapped: wrappedSentences.join(" "),
    bullet: sentences.map((text) => "- " + text).join("\n"),
  };
}

// Explicitly synthetic examples only; not real accuracy evidence.
const syntheticExamples = [
  {
    id: "syn-layout-task-and-use-case",
    baseEntry: base("syn-layout-task-and-use-case", "metrics helper"),
    descriptions: layouts(
      "Analyze usage\nmetrics.",
      "Use when reviewing\nweekly reports.",
    ),
    expected: {
      tasks: [{ verb: "analyze", object: "usage metrics" }],
      useCases: ["reviewing weekly reports"],
    },
  },
  {
    id: "syn-layout-explicit-empty-recovery",
    baseEntry: base("syn-layout-explicit-empty-recovery", "status helper"),
    descriptions: layouts(
      "Summarize status\nupdates.",
      "Use when checking\nlogs.",
    ),
    expected: {
      tasks: [],
      useCases: [],
    },
  },
  {
    id: "syn-layout-missing-labels",
    baseEntry: base("syn-layout-missing-labels", "health helper"),
    descriptions: layouts(
      "Check server\nhealth.",
      "Use when debugging\noutages.",
    ),
  },
  {
    id: "syn-layout-stated-overrides",
    baseEntry: base("syn-layout-stated-overrides", "ops helper", {
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "monitor", object: "cluster nodes" }],
        origin: "stated",
      },
    }),
    descriptions: layouts(
      "Analyze usage\nmetrics.",
      "Use when auditing\nservers.",
    ),
    expected: {
      tasks: [{ verb: "monitor", object: "cluster nodes" }],
      useCases: ["auditing servers"],
    },
  },
];

test("compares plain, wrapped, and bullet layouts against hand-worked totals", () => {
  const report = compareInferenceLayouts(syntheticExamples, inferFields);

  assert.equal(
    report.validationBasis,
    "explicitly-synthetic-supplied-examples-only",
  );
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.pendingIssue, 183);
  assert.equal(report.exampleCount, 4);

  // Tasks: 2 non-empty, 1 explicit-empty, 1 missing-label
  assert.deepEqual(report.fields.tasks.expectationCounts, {
    "missing-label": 1,
    "explicit-empty": 1,
    "non-empty": 2,
  });
  assert.deepEqual(report.fields.tasks.plainOutcomes, {
    unlabelled: 1,
    correct: 2,
    "correct-empty": 0,
    missing: 0,
    wrong: 0,
    "false-positive": 1,
  });
  // Wrapped collapses newlines in splitTaskSentences so tasks never change
  assert.deepEqual(report.fields.tasks.byLayout.wrapped, {
    comparisons: 4,
    changedFromPlain: 0,
    expectationCounts: {
      "missing-label": 1,
      "explicit-empty": 1,
      "non-empty": 2,
    },
    outcomeCounts: {
      unlabelled: 1,
      correct: 2,
      "correct-empty": 0,
      missing: 0,
      wrong: 0,
      "false-positive": 1,
    },
    lost: 0,
    introducedIncorrectly: 0,
    recovered: 0,
    unlabelledChanged: 0,
  });
  // Bullet drops leading-dash tasks:
  // - task-and-use-case: correct -> missing (lost)
  // - explicit-empty-recovery: false-positive -> correct-empty (recovered)
  // - missing-labels: unlabelled changed (unlabelledChanged)
  // - stated-overrides: preserved by stated override (unchanged)
  assert.deepEqual(report.fields.tasks.byLayout.bullet, {
    comparisons: 4,
    changedFromPlain: 3,
    expectationCounts: {
      "missing-label": 1,
      "explicit-empty": 1,
      "non-empty": 2,
    },
    outcomeCounts: {
      unlabelled: 1,
      correct: 1,
      "correct-empty": 1,
      missing: 1,
      wrong: 0,
      "false-positive": 0,
    },
    lost: 1,
    introducedIncorrectly: 0,
    recovered: 1,
    unlabelledChanged: 1,
  });
  assert.equal(report.fields.tasks.anyLayoutChangedCount, 3);
  assert.equal(report.fields.tasks.changeRate, 0.75);

  // Use cases: 2 non-empty, 1 explicit-empty, 1 missing-label
  assert.deepEqual(report.fields.useCases.expectationCounts, {
    "missing-label": 1,
    "explicit-empty": 1,
    "non-empty": 2,
  });
  assert.deepEqual(report.fields.useCases.plainOutcomes, {
    unlabelled: 1,
    correct: 2,
    "correct-empty": 0,
    missing: 0,
    wrong: 0,
    "false-positive": 1,
  });
  // Wrapped truncates "Use when ..." at newline:
  // - task-and-use-case: correct -> wrong (lost + introduced-incorrectly)
  // - explicit-empty-recovery: false-positive -> false-positive, different value (introduced-incorrectly)
  // - missing-labels: unlabelled changed (unlabelledChanged)
  // - stated-overrides: correct -> wrong (lost + introduced-incorrectly)
  assert.deepEqual(report.fields.useCases.byLayout.wrapped, {
    comparisons: 4,
    changedFromPlain: 4,
    expectationCounts: {
      "missing-label": 1,
      "explicit-empty": 1,
      "non-empty": 2,
    },
    outcomeCounts: {
      unlabelled: 1,
      correct: 0,
      "correct-empty": 0,
      missing: 0,
      wrong: 2,
      "false-positive": 1,
    },
    lost: 2,
    introducedIncorrectly: 3,
    recovered: 0,
    unlabelledChanged: 1,
  });
  // Bullets preserve every use case, including the false positive for "checking logs".
  assert.deepEqual(report.fields.useCases.byLayout.bullet, {
    comparisons: 4,
    changedFromPlain: 0,
    expectationCounts: {
      "missing-label": 1,
      "explicit-empty": 1,
      "non-empty": 2,
    },
    outcomeCounts: {
      unlabelled: 1,
      correct: 2,
      "correct-empty": 0,
      missing: 0,
      wrong: 0,
      "false-positive": 1,
    },
    lost: 0,
    introducedIncorrectly: 0,
    recovered: 0,
    unlabelledChanged: 0,
  });
  assert.equal(report.fields.useCases.anyLayoutChangedCount, 4);
  assert.equal(report.fields.useCases.changeRate, 1);

  assert.deepEqual(report.statedOverrides, {
    category: { stated: 1, preserved: 1, changed: 0 },
    tasks: { stated: 1, preserved: 1, changed: 0 },
    useCases: { stated: 0, preserved: 0, changed: 0 },
  });

  // Every discrepancy carries id and field, never raw descriptions.
  assert.ok(report.discrepancies.length > 0);
  for (const d of report.discrepancies) {
    assert.equal(typeof d.id, "string");
    assert.ok(d.field === "tasks" || d.field === "useCases");
    assert.ok(d.layout === "wrapped" || d.layout === "bullet");
    assert.equal("description" in d, false);
    assert.equal("descriptions" in d, false);
  }
});

test("omits all raw descriptions from the serialized report", () => {
  const report = compareInferenceLayouts(syntheticExamples, inferFields);
  const serialized = JSON.stringify(report);
  for (const example of syntheticExamples) {
    for (const layout of DESCRIPTION_LAYOUTS) {
      assert.equal(
        serialized.includes(example.descriptions[layout]),
        false,
        `report leaked raw ${layout} description for ${example.id}`,
      );
    }
  }
  assert.equal(serialized.includes("Analyze usage metrics"), false);
  assert.equal(serialized.includes("checking logs"), false);
  assert.equal(serialized.includes("debugging outages"), false);
});

test("separates missing labels from explicit empty expectations", () => {
  const examples = [
    {
      id: "syn-split-expectations",
      baseEntry: base("syn-split-expectations", "report helper"),
      descriptions: layouts(
        "Draft release\nnotes.",
        "Use when shipping\nupdates.",
      ),
      expected: {
        tasks: undefined,
        useCases: [],
      },
    },
  ];
  const report = compareInferenceLayouts(examples, inferFields);
  assert.deepEqual(report.fields.tasks.expectationCounts, {
    "missing-label": 1,
    "explicit-empty": 0,
    "non-empty": 0,
  });
  assert.deepEqual(report.fields.useCases.expectationCounts, {
    "missing-label": 0,
    "explicit-empty": 1,
    "non-empty": 0,
  });
  assert.equal(report.fields.tasks.byLayout.bullet.unlabelledChanged, 1);
  assert.equal(report.fields.tasks.byLayout.bullet.lost, 0);
  assert.equal(report.fields.tasks.byLayout.bullet.recovered, 0);
  assert.equal(
    report.fields.useCases.byLayout.wrapped.introducedIncorrectly,
    1,
  );
  assert.equal(report.fields.useCases.byLayout.wrapped.unlabelledChanged, 0);
});

test("supports custom inference stub for offline decoupling from pending #183", () => {
  const examples = [
    {
      id: "syn-stub-recovery",
      baseEntry: base("syn-stub-recovery", "stub helper"),
      descriptions: layouts("Audit\nconfigs."),
      expected: {
        tasks: [{ verb: "audit", object: "configs" }],
        useCases: [],
      },
    },
  ];
  const stubInfer = (entry) => {
    const out = structuredClone(entry);
    if (entry.description?.startsWith("- ")) {
      out.tasks = {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      };
      out.useCases = {
        value: ["unexpected use case"],
        origin: "worked-out",
      };
    }
    return out;
  };

  const report = compareInferenceLayouts(examples, stubInfer);
  assert.equal(report.fields.tasks.byLayout.bullet.recovered, 1);
  assert.equal(report.fields.useCases.byLayout.bullet.introducedIncorrectly, 1);
  assert.deepEqual(
    report.discrepancies.map((d) => ({
      id: d.id,
      field: d.field,
      layout: d.layout,
      kind: d.kind,
    })),
    [
      {
        id: "syn-stub-recovery",
        field: "tasks",
        layout: "bullet",
        kind: "recovered",
      },
      {
        id: "syn-stub-recovery",
        field: "useCases",
        layout: "bullet",
        kind: "introduced-incorrectly",
      },
    ],
  );
});

test("ignores whitespace and bullet markers only during validation", () => {
  const baseEntry = base("syn-spacing", "spacing helper");
  const descriptions = layouts(
    "Check release-notes.",
    "Use when\nshipping updates.",
  );
  descriptions.bullet = descriptions.bullet
    .replaceAll("- ", "  *\t")
    .replaceAll("\n", "\r\n");
  const seen = [];
  compareInferenceLayouts(
    [{ id: baseEntry.id, baseEntry, descriptions }],
    (entry) => {
      seen.push(entry.description);
      return entry;
    },
  );
  assert.deepEqual(seen, [
    descriptions.plain,
    descriptions.wrapped,
    descriptions.bullet,
  ]);
});

test("rejects content edits before comparing layouts", () => {
  const example = syntheticExamples.find(
    (item) => item.id === "syn-layout-explicit-empty-recovery",
  );
  for (const [layout, text] of [
    ["bullet", "- Summarize status updates.\n- Summarize quarterly trends."],
    ["wrapped", "Summarize status\nupdates. Use when checking alerts."],
    ["bullet", "- Summarize status updates.\n- Use when checking-logs."],
  ]) {
    const descriptions = { ...example.descriptions, [layout]: text };
    assert.throws(
      () =>
        compareInferenceLayouts([{ ...example, descriptions }], () => {
          assert.fail("inference ran on different content");
        }),
      { name: "TypeError", message: new RegExp("descriptions\\." + layout) },
    );
  }
});

test("handles empty input list and rejects malformed pairs without mutation", () => {
  const emptyReport = compareInferenceLayouts([]);
  assert.equal(emptyReport.exampleCount, 0);
  assert.equal(emptyReport.fields.tasks.changeRate, 0);
  assert.equal(emptyReport.fields.useCases.changeRate, 0);
  assert.deepEqual(emptyReport.discrepancies, []);

  const entry = base("syn-valid", "valid helper");
  const snapshot = structuredClone(entry);
  compareInferenceLayouts([
    {
      id: "syn-valid",
      baseEntry: entry,
      descriptions: layouts("Check\nfiles."),
    },
  ]);
  assert.deepEqual(entry, snapshot);

  assert.throws(
    () =>
      compareInferenceLayouts([
        {
          id: "   ",
          baseEntry: base("   ", "bad"),
          descriptions: layouts("Check\nfiles."),
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareInferenceLayouts([
        {
          id: "dup",
          baseEntry: base("dup", "a"),
          descriptions: layouts("Check\nfiles."),
        },
        {
          id: "dup",
          baseEntry: base("dup", "b"),
          descriptions: layouts("Check\nfiles."),
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareInferenceLayouts([
        {
          id: "mismatch",
          baseEntry: base("other", "a"),
          descriptions: layouts("Check\nfiles."),
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareInferenceLayouts([
        {
          id: "blank-layout",
          baseEntry: base("blank-layout", "a"),
          descriptions: { ...layouts("Check\nfiles."), wrapped: "  " },
        },
      ]),
    TypeError,
  );
});

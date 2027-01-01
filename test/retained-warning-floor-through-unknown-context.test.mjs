import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { compareWarningWithRetainedFloor } from "../packages/picker/src/warning-retained-floor.ts";
import { summarizeWarningUnknownIntervals } from "../packages/picker/src/warning-unknown-intervals.ts";

const presentOptions = {
  estimate: false,
  personPresent: true,
};

const absentOptions = {
  estimate: false,
  personPresent: false,
};

const unknownOptions = {
  estimate: true,
  contextBasis: "unknown",
  personPresent: true,
};

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function historyEntry(comparison, options) {
  return {
    score: comparison.currentScore,
    options,
  };
}

test("tracks removable items shrinking through unknown context to rounded 75, clearance, and trailing unknown", () => {
  // Retained item: 2,978 tokens in 10,000 capacity => 29.78%.
  // rawScore = (1 + 5 * 29.78) / 2 = 149.9 / 2 = 74.95 => rounds half-up to 75 (Strong warning).
  const retainedSkill = {
    kind: "skill",
    tokens: 2_978,
    loaded: false,
    resident: true,
    inContext: true,
  };

  const step0Input = {
    freeContext: 5_022,
    items: [
      { kind: "tool", tokens: 1_000, loaded: true, resident: true },
      { kind: "tool", tokens: 1_000, loaded: true, resident: true },
      retainedSkill,
    ],
  };
  const step1Input = {
    items: [{ kind: "tool", tokens: 1_000, loaded: true }, retainedSkill],
  };
  const step2Input = {
    items: [retainedSkill],
  };
  const step3Input = {
    freeContext: 7_022,
    items: [retainedSkill],
  };
  const step4Input = {
    freeContext: 10_000,
    items: [],
  };
  const step5Input = {
    items: [],
  };

  const inputSnapshots = structuredClone([
    step0Input,
    step1Input,
    step2Input,
    step3Input,
    step4Input,
    step5Input,
  ]);

  const comparisons = [
    compareWarningWithRetainedFloor({
      input: step0Input,
      options: presentOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
    compareWarningWithRetainedFloor({
      input: step1Input,
      options: unknownOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
    compareWarningWithRetainedFloor({
      input: step2Input,
      options: unknownOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
    compareWarningWithRetainedFloor({
      input: step3Input,
      options: presentOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
    compareWarningWithRetainedFloor({
      input: step4Input,
      options: presentOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
    compareWarningWithRetainedFloor({
      input: step5Input,
      options: unknownOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    }),
  ];

  // Caller inputs are never mutated.
  assert.deepEqual(
    [step0Input, step1Input, step2Input, step3Input, step4Input, step5Input],
    inputSnapshots,
  );

  // Removable items shrink across the unknown interval while retained text stays at 2,978 tokens.
  assert.deepEqual(
    comparisons.map((item) => item.removableItemCount),
    [2, 1, 0, 0, 0, 0],
  );
  assert.deepEqual(
    comparisons.map((item) => item.retainedTokens),
    [2_978, 2_978, 2_978, 2_978, 0, 0],
  );

  // Step 0: optimistic removal cannot promise a lower level while retained text alone crosses 75.
  assert.equal(comparisons[0].status, "retained-warning");
  assert.equal(comparisons[0].currentScore.contextCapacity, 10_000);
  assert.equal(comparisons[0].projectedScore.contextCapacity, 10_000);
  assert.equal(comparisons[0].currentScore.display, "126");
  assert.equal(comparisons[0].projectedScore.rawScore, 74.95);
  assert.equal(comparisons[0].projectedScore.display, "75");
  assert.equal(comparisons[0].currentWarning.level, "strong-warning");
  assert.equal(comparisons[0].projectedWarning.level, "strong-warning");
  assert.equal(comparisons[0].confirm, "click");
  assert.equal(mayLoad(comparisons[0].currentWarning, false), false);
  assert.match(
    comparisons[0].explanation,
    /Even if all 2 active items were removed, already retained text would still leave Strong warning \(75\)/,
  );
  assert.match(
    comparisons[0].assumption,
    /does not guarantee that unloading will produce this result/i,
  );

  // Steps 1 and 2: unknown context never promises clearance or Good.
  for (const unknown of [comparisons[1], comparisons[2]]) {
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.currentScore.level, null);
    assert.equal(unknown.projectedScore.level, null);
    assert.equal(unknown.currentWarning.score, "unknown");
    assert.equal(unknown.projectedWarning.score, "unknown");
    assert.equal(unknown.confirm, "none");
  }

  // Step 3: measurement restored with retained text still present at rounded 75.
  assert.equal(comparisons[3].status, "retained-warning");
  assert.equal(comparisons[3].currentScore.contextCapacity, 10_000);
  assert.equal(comparisons[3].currentScore.rawScore, 74.95);
  assert.equal(comparisons[3].currentScore.display, "75");
  assert.equal(comparisons[3].projectedScore.display, "75");
  assert.equal(comparisons[3].currentWarning.level, "strong-warning");
  assert.equal(comparisons[3].confirm, "click");
  assert.equal(mayLoad(comparisons[3].currentWarning, false), false);
  assert.match(
    comparisons[3].explanation,
    /No active items remain to remove\. The Strong warning \(75\) comes solely from already retained text\./,
  );

  // Step 4: measurement restored after retained text clears.
  assert.equal(comparisons[4].status, "good");
  assert.equal(comparisons[4].currentScore.display, "0");
  assert.equal(comparisons[4].currentWarning.level, "good");
  assert.equal(comparisons[4].confirm, "none");

  // Step 5: trailing unknown ending without a reading.
  assert.equal(comparisons[5].status, "unknown");
  assert.equal(comparisons[5].currentWarning.level, null);

  // Build warning history strictly from compareWarningWithRetainedFloor outputs.
  const history = [
    historyEntry(comparisons[0], presentOptions),
    historyEntry(comparisons[1], unknownOptions),
    historyEntry(comparisons[2], unknownOptions),
    historyEntry(comparisons[3], presentOptions),
    historyEntry(comparisons[4], presentOptions),
    historyEntry(comparisons[5], unknownOptions),
  ];
  const historySnapshot = structuredClone(history);

  const summary = summarizeWarningUnknownIntervals(history);

  assert.deepEqual(history, historySnapshot);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.intervals), true);
  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 3);
  assert.equal(summary.knownCount, 3);
  assert.equal(summary.intervals.length, 2);

  const [middleGap, trailingGap] = summary.intervals;

  assert.equal(middleGap.kind, "middle");
  assert.equal(middleGap.startIndex, 1);
  assert.equal(middleGap.endIndex, 2);
  assert.equal(middleGap.unknownCount, 2);
  assert.equal(middleGap.beforeIndex, 0);
  assert.equal(middleGap.afterIndex, 3);
  assert.equal(
    middleGap.beforeText,
    scoreWarningText(comparisons[0].currentWarning),
  );
  assert.equal(
    middleGap.afterText,
    scoreWarningText(comparisons[3].currentWarning),
  );
  assert.equal(middleGap.levelChangedAcrossGap, false);
  assert.ok(
    middleGap.summaryText.includes(
      `Last known score before gap: ${middleGap.beforeText}`,
    ),
  );
  assert.match(middleGap.summaryText, /2 previews could not be scored\./);
  assert.ok(
    middleGap.summaryText.includes(
      `First known score after gap: ${middleGap.afterText}`,
    ),
  );
  assert.match(
    middleGap.summaryText,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(
    middleGap.summaryText,
    /It is not known when any level change happened during the gap\./,
  );
  assert.match(
    middleGap.summaryText,
    /At the first known score after this gap: A person must confirm before loading\./,
  );

  assert.equal(trailingGap.kind, "trailing");
  assert.equal(trailingGap.startIndex, 5);
  assert.equal(trailingGap.endIndex, 5);
  assert.equal(trailingGap.unknownCount, 1);
  assert.equal(trailingGap.beforeIndex, 4);
  assert.equal(trailingGap.afterIndex, null);
  assert.equal(
    trailingGap.beforeText,
    scoreWarningText(comparisons[4].currentWarning),
  );
  assert.equal(trailingGap.afterText, null);
  assert.match(
    trailingGap.summaryText,
    /Last known score before gap: 0 Good\./,
  );
  assert.match(trailingGap.summaryText, /1 preview could not be scored\./);
  assert.match(trailingGap.summaryText, /No known score after gap yet\./);
  assert.match(
    trailingGap.summaryText,
    /Context size was unavailable; status remains unknown\./,
  );

  assert.equal(summary.latest?.level, null);
  assert.equal(summary.latest?.label, "Unknown");
  assert.equal(summary.announcement, summary.visibleText);
  assert.match(summary.visibleText, /A person must confirm before loading\./);
  assert.match(summary.visibleText, /No known score after gap yet\./);

  // Presentation only: no interactive forms or buttons rendered.
  for (const comparison of comparisons) {
    assert.deepEqual(collectElements(comparison.view.body, "form"), []);
    assert.deepEqual(collectElements(comparison.view.body, "button"), []);
    assert.equal(
      renderUpdate(comparison.view).title,
      "Retained load comparison",
    );
  }
  assert.match(renderNodes(comparisons[3].view.body), /Strong warning: 75/);
  assert.match(
    renderNodes(comparisons[3].view.body),
    /confirmation click is still required/i,
  );
});

test("keeps human confirmation waiting across unknown context when no person is present at rounded 75", () => {
  const retainedSkill = {
    kind: "skill",
    tokens: 2_978,
    loaded: false,
    resident: true,
    inContext: true,
  };
  const absentUnknownOptions = {
    estimate: true,
    contextBasis: "unknown",
    personPresent: false,
  };

  const before = compareWarningWithRetainedFloor({
    input: {
      freeContext: 6_022,
      items: [
        { kind: "tool", tokens: 1_000, loaded: true, resident: true },
        retainedSkill,
      ],
    },
    options: absentOptions,
  });
  const duringGap = compareWarningWithRetainedFloor({
    input: {
      items: [retainedSkill],
    },
    options: absentUnknownOptions,
  });
  const after = compareWarningWithRetainedFloor({
    input: {
      freeContext: 7_022,
      items: [retainedSkill],
    },
    options: absentOptions,
  });

  assert.equal(before.status, "retained-warning");
  assert.equal(before.projectedScore.rawScore, 74.95);
  assert.equal(before.projectedScore.display, "75");
  assert.equal(before.confirm, "waiting");
  assert.equal(mayLoad(before.currentWarning, false), false);
  assert.equal(mayLoad(before.currentWarning, true), false);

  assert.equal(duringGap.status, "unknown");
  assert.equal(duringGap.currentWarning.level, null);

  assert.equal(after.status, "retained-warning");
  assert.equal(after.currentScore.rawScore, 74.95);
  assert.equal(after.currentScore.display, "75");
  assert.equal(after.confirm, "waiting");
  assert.equal(mayLoad(after.currentWarning, false), false);
  assert.equal(mayLoad(after.currentWarning, true), false);

  const summary = summarizeWarningUnknownIntervals([
    historyEntry(before, absentOptions),
    historyEntry(duringGap, absentUnknownOptions),
    historyEntry(after, absentOptions),
  ]);

  assert.equal(summary.intervals.length, 1);
  const [interval] = summary.intervals;
  assert.equal(interval.beforeIndex, 0);
  assert.equal(interval.afterIndex, 2);
  assert.equal(interval.beforeText, scoreWarningText(before.currentWarning));
  assert.equal(interval.afterText, scoreWarningText(after.currentWarning));
  assert.match(
    summary.visibleText,
    /Waiting for a person to confirm before loading\./,
  );
  assert.match(
    renderNodes(after.view.body),
    /waiting for a person to confirm/i,
  );
  assert.deepEqual(collectElements(after.view.body, "form"), []);
  assert.deepEqual(collectElements(after.view.body, "button"), []);
});

test("optimistic removal that drops from strong warning to slow down keeps warning status and confirmation", () => {
  // Active: 1,500 tokens, retained: 2,000 tokens, freeContext: 6,500 => capacity 10,000.
  // Current: (2 + 5 * 35) / 2 = 88.5 (Strong warning).
  // Projected: (1 + 5 * 20) / 2 = 50.5 (Slow down) — still crosses the slow-down threshold.
  const comparison = compareWarningWithRetainedFloor({
    input: {
      freeContext: 6_500,
      items: [
        { kind: "tool", tokens: 1_500, loaded: true, resident: true },
        {
          kind: "skill",
          tokens: 2_000,
          loaded: false,
          resident: true,
          inContext: true,
        },
      ],
    },
    options: presentOptions,
  });

  assert.equal(comparison.status, "retained-warning");
  assert.equal(comparison.currentScore.display, "88.5");
  assert.equal(comparison.projectedScore.display, "50.5");
  assert.equal(comparison.currentWarning.level, "strong-warning");
  assert.equal(comparison.projectedWarning.level, "slow-down");
  assert.equal(comparison.confirm, "click");
  assert.equal(mayLoad(comparison.currentWarning, false), false);
  assert.match(
    comparison.explanation,
    /drop from Strong warning \(88\.5\) to Slow down \(50\.5\) because of already retained text\./,
  );
  assert.doesNotMatch(comparison.status, /good|clears/i);
});

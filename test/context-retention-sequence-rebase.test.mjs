import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { scoreUncertainLoadSequence } from "../packages/core/src/score-uncertain-load-sequence.ts";

const item = (id, kind, tokens, extra = {}) => ({ id, kind, tokens, ...extra });
const measured = (freeSpace, userSetting = 18_000) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});
const add = (state, items, freeSpace, residentSnapshot) =>
  changeContext(
    state,
    { type: "load", items },
    measured(freeSpace),
    residentSnapshot,
  );

const signature = ({
  display,
  level,
  contextCapacity,
  tokensUsed,
  itemCount,
}) => ({ display, level, contextCapacity, tokensUsed, itemCount });

test("fresh measurements rebase uncertain unload sequences from the pre-unload snapshot", () => {
  const started = startContext({
    report: { totalWindow: 24_000, freeSpace: null },
    userSetting: 18_000,
  });
  const start = changeContext(
    started,
    {
      type: "load",
      items: [
        item("guide", "skill", 1_200),
        item("uncertain", "tool", 900),
        item("hidden-definition", "tool", 700, {
          definitionInContext: false,
        }),
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 24_000, freeSpace: null },
      userSetting: 18_000,
    },
  );

  // The first measurement reports a resident size that differs from current text.
  const firstMeasurement = add(start, [], 12_000, [
    item("guide", "skill", 500),
    item("uncertain", "tool", 300),
  ]);
  const firstInput = toLoadScoreInput(firstMeasurement);
  assert.deepEqual(
    firstInput.items.map(({ residentTokens }) => residentTokens),
    [500, 300, undefined],
  );
  assert.equal(calculateLoadScore(firstInput).contextCapacity, 12_800);

  // Preserve the pre-unload item snapshot at the fork. Its tool may have stayed
  // resident or left, so the sequence helper receives that explicit uncertainty.
  const preUnloadSnapshot = structuredClone(firstMeasurement);
  const preUnloadInput = toLoadScoreInput(preUnloadSnapshot);
  const uncertainIndex = preUnloadInput.items.findIndex(
    ({ loaded, residentTokens }) => loaded && residentTokens === 300,
  );
  assert.notEqual(uncertainIndex, -1);
  const additions = [
    [item("next-tool", "tool", 1_100)],
    [item("next-skill", "skill", 600)],
  ];
  const uncertainInitial = {
    ...preUnloadInput,
    items: preUnloadInput.items.map((entry, index) =>
      index === uncertainIndex
        ? { ...entry, loaded: false, inContext: false }
        : entry,
    ),
    uncertainItemIndexes: [uncertainIndex],
  };
  assert.deepEqual(uncertainInitial.items[uncertainIndex], {
    kind: "tool",
    tokens: 900,
    loaded: false,
    resident: true,
    residentTokens: 300,
    inContext: false,
  });
  const sequence = scoreUncertainLoadSequence({
    initial: uncertainInitial,
    groups: additions,
  });

  const definitelyStayed = changeContext(
    preUnloadSnapshot,
    { type: "unload", ids: ["uncertain"] },
    measured(12_000),
    [item("guide", "skill", 500), item("uncertain", "tool", 300)],
  );
  const definitelyLeft = changeContext(
    preUnloadSnapshot,
    {
      type: "unload",
      ids: ["uncertain"],
      removedIds: ["uncertain"],
    },
    measured(12_300),
    [item("guide", "skill", 500)],
  );

  const stayedSequence = calculateLoadScoreSequence({
    initial: toLoadScoreInput(definitelyStayed),
    groups: additions,
  });
  const leftSequence = calculateLoadScoreSequence({
    initial: toLoadScoreInput(definitelyLeft),
    groups: additions,
  });
  assert.deepEqual(
    sequence.initial.allRetained,
    stayedSequence.initial,
    "all-retained endpoint agrees with separately measured staying history",
  );
  assert.deepEqual(
    sequence.initial.noneRetained,
    leftSequence.initial,
    "none-retained endpoint agrees with separately measured leaving history",
  );
  for (let index = 0; index < additions.length; index += 1) {
    assert.deepEqual(
      sequence.steps[index].comparison.allRetained,
      stayedSequence.steps[index].score,
    );
    assert.deepEqual(
      sequence.steps[index].comparison.noneRetained,
      leftSequence.steps[index].score,
    );
  }

  // A later fresh report replaces the old resident baseline once. It also
  // changes free space while the conversation record remains unchanged.
  const conversation = structuredClone(definitelyLeft.items);
  const freshResidents = [
    item("guide", "skill", 650),
    item("hidden-definition", "tool", 250),
  ];
  const fresh = add(definitelyLeft, [], 9_000, freshResidents);
  assert.deepEqual(definitelyLeft.items, conversation);
  assert.equal(fresh.measurement.freeSpace, 9_000);
  assert.deepEqual(fresh.measurement.residentItems, freshResidents);
  const freshInput = toLoadScoreInput(fresh);
  assert.equal(freshInput.freeContext, 9_000);
  assert.equal(
    freshInput.items.find(({ tokens }) => tokens === 1_200)?.residentTokens,
    650,
  );
  assert.equal(
    freshInput.items.some(({ residentTokens }) => residentTokens === 500),
    false,
  );
  assert.equal(
    freshInput.items.some(({ residentTokens }) => residentTokens === 300),
    false,
  );
  assert.equal(calculateLoadScore(freshInput).contextCapacity, 9_900);

  const estimated = changeContext(
    started,
    { type: "load", items: [item("estimate-item", "skill", 300)] },
    measured(null),
  );
  assert.equal(estimated.available.basis, "user-setting");
  assert.equal(estimated.available.estimate, true);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(estimated)).contextCapacity,
    18_000,
  );

  const unknown = changeContext(
    startContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    }),
    { type: "load", items: [item("unknown-item", "skill", 300)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  assert.equal(unknown.available.basis, "unknown");
  assert.equal(
    calculateLoadScore(toLoadScoreInput(unknown)).contextCapacity,
    null,
  );
  assert.equal(
    calculateLoadScore(toLoadScoreInput(unknown)).display,
    "unknown",
  );
});

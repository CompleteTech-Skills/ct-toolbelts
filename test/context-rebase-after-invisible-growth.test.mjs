import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const startWindow = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  { totalWindow = null, userSetting = null } = {},
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const userEstimate = (userSetting) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const hiddenTool = (id, tokens) => ({
  id,
  kind: "tool",
  tokens,
  definitionInContext: false,
});
const visibleTool = (id, tokens) => ({
  id,
  kind: "tool",
  tokens,
  definitionInContext: true,
});

function inspect(state) {
  const input = toLoadScoreInput(state);
  const residentTotal = calculateResidentTokenTotal(input);
  const score = calculateLoadScore(input);
  return { input, residentTotal, score };
}

function assertScoreMatches(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

test("remeasurement after interleaved invisible growth matches control history on first visible definition", () => {
  const TOTAL_WINDOW = 100_000;
  const FREE_SPACE = 40_000;
  const GUIDE_INITIAL = 400;
  const GUIDE_EXPANDED = 1_200;
  const NOTES_TOKENS = 500;
  const VISIBLE_RESIDENTS = GUIDE_EXPANDED + NOTES_TOKENS; // 1_700
  const EXPECTED_CAPACITY = FREE_SPACE + VISIBLE_RESIDENTS; // 41_700
  const CODER_VISIBLE = 1_650;

  const initial = startContext(startWindow(TOTAL_WINDOW));

  // Main history loads a hidden code-mode tool early alongside the skill and retained item.
  let main = changeContext(
    initial,
    {
      type: "load",
      items: [
        skill("guide", GUIDE_INITIAL),
        skill("notes", NOTES_TOKENS),
        hiddenTool("coder", 300),
      ],
    },
    atStart(TOTAL_WINDOW),
  );
  // Control history omits the code-mode tool until its definition becomes visible.
  let control = changeContext(
    initial,
    {
      type: "load",
      items: [skill("guide", GUIDE_INITIAL), skill("notes", NOTES_TOKENS)],
    },
    atStart(TOTAL_WINDOW),
  );

  // Invisible growth #1 before skill expansion.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 650)] },
    atStart(TOTAL_WINDOW),
  );
  assert.deepEqual(inspect(main).score, inspect(control).score);
  assert.equal(inspect(main).score.itemCount, 2);
  assert.equal(inspect(main).score.tokensUsed, GUIDE_INITIAL + NOTES_TOKENS);

  // Interleaved skill expansion.
  main = changeContext(
    main,
    { type: "expand", items: [skill("guide", GUIDE_EXPANDED)] },
    atStart(TOTAL_WINDOW),
  );
  control = changeContext(
    control,
    { type: "expand", items: [skill("guide", GUIDE_EXPANDED)] },
    atStart(TOTAL_WINDOW),
  );

  // Interleaved free-space report combined with invisible growth #2.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 1_100)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  control = changeContext(
    control,
    { type: "load", items: [] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );

  const mainAtReport = inspect(main);
  const controlAtReport = inspect(control);
  assert.deepEqual(main.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(control.available, main.available);
  assert.deepEqual(main.measurement.residentItems, [
    skill("guide", GUIDE_EXPANDED),
    skill("notes", NOTES_TOKENS),
  ]);
  assert.equal(mainAtReport.input.freeContext, FREE_SPACE);
  assert.equal(mainAtReport.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(controlAtReport.residentTotal, VISIBLE_RESIDENTS);
  assertScoreMatches(mainAtReport.score, controlAtReport.score);
  assert.equal(mainAtReport.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(mainAtReport.score.itemCount, 2);

  // Interleaved retained unload (no removedIds so text stays resident).
  main = changeContext(
    main,
    { type: "unload", ids: ["notes"] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  control = changeContext(
    control,
    { type: "unload", ids: ["notes"] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  assert.equal(
    main.items.some((item) => item.id === "notes"),
    true,
  );
  assert.deepEqual(main.measurement.residentItems, [
    skill("guide", GUIDE_EXPANDED),
    skill("notes", NOTES_TOKENS),
  ]);
  assert.equal(inspect(main).residentTotal, VISIBLE_RESIDENTS);
  assert.equal(inspect(main).score.contextCapacity, EXPECTED_CAPACITY);

  // Invisible growth #3 with an explicit snapshot that includes the hidden tool.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", CODER_VISIBLE)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
    [
      skill("guide", GUIDE_EXPANDED),
      skill("notes", NOTES_TOKENS),
      hiddenTool("coder", CODER_VISIBLE),
    ],
  );
  assert.deepEqual(main.measurement.residentItems, [
    skill("guide", GUIDE_EXPANDED),
    skill("notes", NOTES_TOKENS),
  ]);
  assert.equal(main.available.tokens, EXPECTED_CAPACITY);
  assert.equal(inspect(main).residentTotal, VISIBLE_RESIDENTS);
  assert.equal(inspect(main).score.itemCount, 2);

  // First visible definition: main expands the hidden tool; control introduces it now.
  const mainReveal = changeContext(
    main,
    { type: "expand", items: [visibleTool("coder", CODER_VISIBLE)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  const controlReveal = changeContext(
    control,
    { type: "load", items: [visibleTool("coder", CODER_VISIBLE)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );

  const mainRevealView = inspect(mainReveal);
  const controlRevealView = inspect(controlReveal);
  assert.deepEqual(mainReveal.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(controlReveal.available, mainReveal.available);
  assert.deepEqual(
    mainReveal.measurement.residentItems,
    controlReveal.measurement.residentItems,
  );
  assert.deepEqual(mainRevealView.input, controlRevealView.input);
  assert.equal(mainRevealView.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(controlRevealView.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(mainRevealView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(
    mainRevealView.score.tokensUsed,
    VISIBLE_RESIDENTS + CODER_VISIBLE,
  );
  assert.equal(mainRevealView.score.itemCount, 3);
  assertScoreMatches(mainRevealView.score, controlRevealView.score);

  // Post-reveal remeasurement: free space drops by the newly visible tool definition.
  const postRevealFree = FREE_SPACE - CODER_VISIBLE;
  const mainPost = changeContext(
    mainReveal,
    { type: "load", items: [] },
    midSession(postRevealFree, { totalWindow: TOTAL_WINDOW }),
  );
  const controlPost = changeContext(
    controlReveal,
    { type: "load", items: [] },
    midSession(postRevealFree, { totalWindow: TOTAL_WINDOW }),
  );

  const mainPostView = inspect(mainPost);
  const controlPostView = inspect(controlPost);
  assert.deepEqual(mainPost.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(controlPost.available, mainPost.available);
  assert.deepEqual(
    mainPost.measurement.residentItems,
    controlPost.measurement.residentItems,
  );
  assert.deepEqual(mainPostView.input, controlPostView.input);
  assert.equal(mainPostView.residentTotal, VISIBLE_RESIDENTS + CODER_VISIBLE);
  assert.equal(mainPostView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(mainPostView.score.itemCount, 3);
  assert.equal(mainPostView.score.display, controlPostView.score.display);
  assertScoreMatches(mainPostView.score, controlPostView.score);
});

test("first visible definition smaller than peak hidden stored size matches control history", () => {
  const TOTAL_WINDOW = 80_000;
  const FREE_SPACE = 40_000;
  const GUIDE_TOKENS = 1_200;
  const NOTES_TOKENS = 500;
  const VISIBLE_RESIDENTS = GUIDE_TOKENS + NOTES_TOKENS;
  const EXPECTED_CAPACITY = FREE_SPACE + VISIBLE_RESIDENTS; // 41_700
  const REVEALED_TOKENS = 950;

  const initial = startContext(startWindow(TOTAL_WINDOW));
  let main = changeContext(
    initial,
    {
      type: "load",
      items: [
        skill("guide", GUIDE_TOKENS),
        skill("notes", NOTES_TOKENS),
        hiddenTool("coder", 300),
      ],
    },
    atStart(TOTAL_WINDOW),
  );
  let control = changeContext(
    initial,
    {
      type: "load",
      items: [skill("guide", GUIDE_TOKENS), skill("notes", NOTES_TOKENS)],
    },
    atStart(TOTAL_WINDOW),
  );

  // Hidden stored size grows past the size that will eventually become visible.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 800)] },
    atStart(TOTAL_WINDOW),
  );
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 1_400)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  control = changeContext(
    control,
    { type: "load", items: [] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );

  // Reveal with a smaller visible definition than the peak hidden stored size.
  const mainReveal = changeContext(
    main,
    { type: "expand", items: [visibleTool("coder", REVEALED_TOKENS)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );
  const controlReveal = changeContext(
    control,
    { type: "load", items: [visibleTool("coder", REVEALED_TOKENS)] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
  );

  const mainView = inspect(mainReveal);
  const controlView = inspect(controlReveal);
  assert.deepEqual(mainView.input, controlView.input);
  assert.equal(mainView.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(mainView.score.tokensUsed, VISIBLE_RESIDENTS + REVEALED_TOKENS);
  assert.equal(mainView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(mainView.score.itemCount, 3);
  assertScoreMatches(mainView.score, controlView.score);

  // Post-reveal remeasurement preserves capacity and matches control.
  const postFree = FREE_SPACE - REVEALED_TOKENS;
  const mainPost = changeContext(
    mainReveal,
    { type: "load", items: [] },
    midSession(postFree, { totalWindow: TOTAL_WINDOW }),
  );
  const controlPost = changeContext(
    controlReveal,
    { type: "load", items: [] },
    midSession(postFree, { totalWindow: TOTAL_WINDOW }),
  );
  const mainPostView = inspect(mainPost);
  const controlPostView = inspect(controlPost);
  assert.deepEqual(mainPostView.input, controlPostView.input);
  assert.equal(mainPostView.residentTotal, VISIBLE_RESIDENTS + REVEALED_TOKENS);
  assert.equal(mainPostView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(mainPostView.score.display, controlPostView.score.display);
  assertScoreMatches(mainPostView.score, controlPostView.score);
});

test("repeats interleaved sequence from user estimate to synthetic fixture report and checks basis labels", () => {
  const USER_WINDOW = 32_000;
  const FIXTURE_FREE = 28_000;
  const GUIDE_INITIAL = 400;
  const GUIDE_EXPANDED = 1_200;
  const NOTES_TOKENS = 500;
  const VISIBLE_RESIDENTS = GUIDE_EXPANDED + NOTES_TOKENS; // 1_700
  const FIXTURE_CAPACITY = FIXTURE_FREE + VISIBLE_RESIDENTS; // 29_700
  const CODER_VISIBLE = 1_650;

  const initial = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: USER_WINDOW,
  });
  assert.deepEqual(initial.available, {
    tokens: USER_WINDOW,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(inspect(initial).input.totalContext, USER_WINDOW);
  assert.equal(inspect(initial).input.freeContext, undefined);
  assert.equal(inspect(initial).residentTotal, 0);

  let main = changeContext(
    initial,
    {
      type: "load",
      items: [
        skill("guide", GUIDE_INITIAL),
        skill("notes", NOTES_TOKENS),
        hiddenTool("coder", 300),
      ],
    },
    userEstimate(USER_WINDOW),
  );
  let control = changeContext(
    initial,
    {
      type: "load",
      items: [skill("guide", GUIDE_INITIAL), skill("notes", NOTES_TOKENS)],
    },
    userEstimate(USER_WINDOW),
  );
  assert.deepEqual(main.available, {
    tokens: USER_WINDOW,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(main.measurement, undefined);

  // Invisible growth #1 and skill expansion under the user estimate.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 650)] },
    userEstimate(USER_WINDOW),
  );
  main = changeContext(
    main,
    { type: "expand", items: [skill("guide", GUIDE_EXPANDED)] },
    userEstimate(USER_WINDOW),
  );
  control = changeContext(
    control,
    { type: "expand", items: [skill("guide", GUIDE_EXPANDED)] },
    userEstimate(USER_WINDOW),
  );
  assert.deepEqual(main.available, {
    tokens: USER_WINDOW,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(control.available, main.available);
  assertScoreMatches(inspect(main).score, inspect(control).score);

  // Retained unload and invisible growth #2 while still on the user estimate.
  main = changeContext(
    main,
    { type: "unload", ids: ["notes"] },
    userEstimate(USER_WINDOW),
  );
  control = changeContext(
    control,
    { type: "unload", ids: ["notes"] },
    userEstimate(USER_WINDOW),
  );
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", 1_100)] },
    userEstimate(USER_WINDOW),
  );
  assert.deepEqual(main.available, {
    tokens: USER_WINDOW,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(inspect(main).residentTotal, 0);
  assert.equal(inspect(main).score.itemCount, 2);
  assert.equal(inspect(main).score.contextCapacity, USER_WINDOW);

  // Synthetic fixture free-space report arrives, replacing the user-setting estimate.
  main = changeContext(
    main,
    { type: "expand", items: [hiddenTool("coder", CODER_VISIBLE)] },
    midSession(FIXTURE_FREE, { userSetting: USER_WINDOW }),
  );
  control = changeContext(
    control,
    { type: "load", items: [] },
    midSession(FIXTURE_FREE, { userSetting: USER_WINDOW }),
  );
  assert.deepEqual(main.available, {
    tokens: FIXTURE_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(control.available, main.available);
  assert.equal(inspect(main).input.freeContext, FIXTURE_FREE);
  assert.equal(inspect(main).input.totalContext, undefined);
  assert.equal(inspect(main).residentTotal, VISIBLE_RESIDENTS);
  assertScoreMatches(inspect(main).score, inspect(control).score);

  // First visible definition matches the control history and keeps the free-space basis.
  const mainReveal = changeContext(
    main,
    { type: "expand", items: [visibleTool("coder", CODER_VISIBLE)] },
    midSession(FIXTURE_FREE, { userSetting: USER_WINDOW }),
  );
  const controlReveal = changeContext(
    control,
    { type: "load", items: [visibleTool("coder", CODER_VISIBLE)] },
    midSession(FIXTURE_FREE, { userSetting: USER_WINDOW }),
  );
  const mainRevealView = inspect(mainReveal);
  const controlRevealView = inspect(controlReveal);
  assert.deepEqual(mainReveal.available, {
    tokens: FIXTURE_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(controlReveal.available, mainReveal.available);
  assert.deepEqual(mainRevealView.input, controlRevealView.input);
  assert.equal(mainRevealView.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(mainRevealView.score.contextCapacity, FIXTURE_CAPACITY);
  assert.equal(mainRevealView.score.itemCount, 3);
  assertScoreMatches(mainRevealView.score, controlRevealView.score);

  // Post-reveal remeasurement keeps basis "free-space" and updates resident subtotals.
  const postFree = FIXTURE_FREE - CODER_VISIBLE;
  const mainPost = changeContext(
    mainReveal,
    { type: "load", items: [] },
    midSession(postFree, { userSetting: USER_WINDOW }),
  );
  const controlPost = changeContext(
    controlReveal,
    { type: "load", items: [] },
    midSession(postFree, { userSetting: USER_WINDOW }),
  );
  const mainPostView = inspect(mainPost);
  const controlPostView = inspect(controlPost);
  assert.deepEqual(mainPost.available, {
    tokens: FIXTURE_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(controlPost.available, mainPost.available);
  assert.deepEqual(mainPostView.input, controlPostView.input);
  assert.equal(mainPostView.residentTotal, VISIBLE_RESIDENTS + CODER_VISIBLE);
  assert.equal(mainPostView.score.contextCapacity, FIXTURE_CAPACITY);
  assert.equal(mainPostView.score.display, controlPostView.score.display);
  assertScoreMatches(mainPostView.score, controlPostView.score);
});

test("only visible resident text at measurement may augment reported free space", () => {
  const TOTAL_WINDOW = 100_000;
  const FREE_SPACE = 40_000;
  const GUIDE_TOKENS = 1_200;
  const NOTES_TOKENS = 500;
  const HIDDEN_TOKENS = 1_650;
  const UNLOADED_HIDDEN_TOKENS = 2_400;
  const VISIBLE_RESIDENTS = GUIDE_TOKENS + NOTES_TOKENS;
  const EXPECTED_CAPACITY = FREE_SPACE + VISIBLE_RESIDENTS; // 41_700

  const initial = startContext(startWindow(TOTAL_WINDOW));
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        skill("guide", GUIDE_TOKENS),
        skill("notes", NOTES_TOKENS),
        hiddenTool("coder", HIDDEN_TOKENS),
      ],
    },
    atStart(TOTAL_WINDOW),
  );
  const withRetained = changeContext(
    loaded,
    { type: "unload", ids: ["notes"] },
    atStart(TOTAL_WINDOW),
  );

  // Snapshot contains visible residents plus a loaded hidden tool and an unlisted hidden tool.
  const measured = changeContext(
    withRetained,
    { type: "load", items: [] },
    midSession(FREE_SPACE, { totalWindow: TOTAL_WINDOW }),
    [
      skill("guide", GUIDE_TOKENS),
      skill("notes", NOTES_TOKENS),
      hiddenTool("coder", HIDDEN_TOKENS),
      hiddenTool("unlisted-hidden", UNLOADED_HIDDEN_TOKENS),
    ],
  );
  const measuredView = inspect(measured);
  assert.deepEqual(measured.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(measured.measurement.residentItems, [
    skill("guide", GUIDE_TOKENS),
    skill("notes", NOTES_TOKENS),
  ]);
  assert.equal(measuredView.residentTotal, VISIBLE_RESIDENTS);
  assert.equal(measuredView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(measuredView.score.tokensUsed, VISIBLE_RESIDENTS);
  assert.equal(measuredView.score.itemCount, 2);

  // Once the code-mode tool definition becomes visible in a subsequent snapshot, it counts.
  const revealed = changeContext(
    measured,
    { type: "expand", items: [visibleTool("coder", HIDDEN_TOKENS)] },
    midSession(FREE_SPACE - HIDDEN_TOKENS, { totalWindow: TOTAL_WINDOW }),
    [
      skill("guide", GUIDE_TOKENS),
      skill("notes", NOTES_TOKENS),
      visibleTool("coder", HIDDEN_TOKENS),
    ],
  );
  const revealedView = inspect(revealed);
  assert.deepEqual(revealed.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(revealed.measurement.residentItems, [
    skill("guide", GUIDE_TOKENS),
    skill("notes", NOTES_TOKENS),
    { id: "coder", kind: "tool", tokens: HIDDEN_TOKENS },
  ]);
  assert.equal(revealedView.residentTotal, VISIBLE_RESIDENTS + HIDDEN_TOKENS);
  assert.equal(revealedView.score.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(
    revealedView.score.tokensUsed,
    VISIBLE_RESIDENTS + HIDDEN_TOKENS,
  );
  assert.equal(revealedView.score.itemCount, 3);
});

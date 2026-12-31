import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOOL_NAME = "lookup";
const SERVER_A = "server-alpha";
const SERVER_B = "server-beta";
const SKILL_NAME = "guide";

const VISIBLE_TOOL_TOKENS = 1_200;
const HIDDEN_TOOL_TOKENS = 450;
const SKILL_INITIAL_TOKENS = 300;
const SKILL_EXPANDED_TOKENS = 950;
const CHAT_TOKENS = 4_000;

const INITIAL_WINDOW = 20_000;
const SWAP_FREE_SPACE = 10_000;
const EQUIVALENT_CAPACITY =
  SWAP_FREE_SPACE + VISIBLE_TOOL_TOKENS + SKILL_INITIAL_TOKENS; // 11_500
const POST_SWAP_FREE_SPACE =
  SWAP_FREE_SPACE + VISIBLE_TOOL_TOKENS - HIDDEN_TOOL_TOKENS; // 10_750
const POST_EXPAND_FREE_SPACE =
  POST_SWAP_FREE_SPACE - (SKILL_EXPANDED_TOKENS - SKILL_INITIAL_TOKENS); // 10_100

const ID_TOOL_A = usageItemId({
  kind: "tool",
  serverId: SERVER_A,
  name: TOOL_NAME,
});
const ID_TOOL_B = usageItemId({
  kind: "tool",
  serverId: SERVER_B,
  name: TOOL_NAME,
});
const ID_SKILL = usageItemId({ kind: "skill", name: SKILL_NAME });

const totalWindow = (tokens) => ({
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const startMeasure = (tokens) => ({
  phase: "start",
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const midSession = (freeSpace, window = INITIAL_WINDOW) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace },
  userSetting: null,
});

const userSettingWindow = (tokens) => ({
  report: { totalWindow: null, freeSpace: null },
  userSetting: tokens,
});

const userSettingMeasure = (tokens) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting: tokens,
});

function measureSpaces(state) {
  const score = calculateLoadScore(state.scoreInput);
  const measuredResidentSpace = state.context.measurement
    ? calculateResidentTokenTotal(state.scoreInput)
    : 0;
  return {
    measuredResidentSpace,
    currentOccupiedSpace: score.tokensUsed,
    availableCapacity: state.context.available.tokens,
    score,
  };
}

function assertSpaces(state, expected) {
  const actual = measureSpaces(state);
  assert.equal(actual.measuredResidentSpace, expected.measuredResidentSpace);
  assert.equal(actual.currentOccupiedSpace, expected.currentOccupiedSpace);
  assert.equal(actual.availableCapacity, expected.availableCapacity);
  assert.equal(actual.score.contextCapacity, expected.availableCapacity);
  if (expected.itemCount !== undefined) {
    assert.equal(actual.score.itemCount, expected.itemCount);
  }
  return actual.score;
}

function assertScoreEqual(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

function assertBasis(state, expected) {
  const report = getScoreInput(state);
  for (const target of [state, report]) {
    assert.equal(target.usageBasis, expected.usageBasis);
    assert.equal(target.contextBasis, expected.contextBasis);
    assert.equal(target.usageEstimate, expected.usageEstimate);
    assert.equal(target.contextEstimate, expected.contextEstimate);
    assert.equal(target.estimate, expected.estimate);
  }
  assert.equal(state.context.available.basis, expected.contextBasis);
  assert.equal(state.context.available.estimate, expected.contextEstimate);
}

function reportedInitial(
  visibleTokens = VISIBLE_TOOL_TOKENS,
  skillTokens = SKILL_INITIAL_TOKENS,
) {
  return {
    basis: "reported",
    items: [
      {
        kind: "tool",
        serverId: SERVER_A,
        name: TOOL_NAME,
        tokens: visibleTokens,
        loaded: true,
        resident: false,
        definitionInContext: true,
      },
      {
        kind: "tool",
        serverId: SERVER_B,
        name: TOOL_NAME,
        tokens: 0,
        loaded: true,
        resident: false,
        definitionInContext: false,
      },
      {
        kind: "skill",
        name: SKILL_NAME,
        tokens: skillTokens,
        loaded: true,
        resident: false,
      },
    ],
  };
}

function reportedSwapped(
  hiddenTokens = HIDDEN_TOOL_TOKENS,
  skillTokens = SKILL_INITIAL_TOKENS,
) {
  return {
    basis: "reported",
    items: [
      {
        kind: "tool",
        serverId: SERVER_A,
        name: TOOL_NAME,
        tokens: 0,
        loaded: false,
        inContext: false,
        resident: false,
        definitionInContext: false,
      },
      {
        kind: "tool",
        serverId: SERVER_B,
        name: TOOL_NAME,
        tokens: hiddenTokens,
        loaded: true,
        inContext: true,
        resident: false,
        definitionInContext: true,
      },
      {
        kind: "skill",
        name: SKILL_NAME,
        tokens: skillTokens,
        loaded: true,
        resident: false,
      },
    ],
  };
}

function eventInitial() {
  return {
    events: [
      {
        kind: "tool",
        serverId: SERVER_A,
        name: TOOL_NAME,
        event: "loaded",
        text: "a".repeat(VISIBLE_TOOL_TOKENS * 4),
      },
      {
        kind: "tool",
        serverId: SERVER_B,
        name: TOOL_NAME,
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "skill",
        name: SKILL_NAME,
        event: "loaded",
        text: "s".repeat(SKILL_INITIAL_TOKENS * 4),
      },
    ],
  };
}

function eventSwapped() {
  return {
    events: [
      ...eventInitial().events,
      {
        kind: "tool",
        serverId: SERVER_A,
        name: TOOL_NAME,
        event: "unloaded",
        text: "",
        textMode: "current",
      },
      {
        kind: "tool",
        serverId: SERVER_B,
        name: TOOL_NAME,
        event: "definition-shown",
        text: "b".repeat(HIDDEN_TOOL_TOKENS * 4),
      },
    ],
  };
}

function eventExpanded() {
  return {
    events: [
      ...eventSwapped().events,
      {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        text: "e".repeat((SKILL_EXPANDED_TOKENS - SKILL_INITIAL_TOKENS) * 4),
      },
    ],
  };
}

test("same-named tools on distinct servers keep separate identities", () => {
  assert.notEqual(ID_TOOL_A, ID_TOOL_B);
  assert.notEqual(ID_TOOL_A, ID_SKILL);
  assert.notEqual(ID_TOOL_B, ID_SKILL);
});

test("traces resident, occupied, and available space across swap and skill expansion (reported)", () => {
  const start = startUsageContext(totalWindow(INITIAL_WINDOW));
  assertSpaces(start, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: 0,
    availableCapacity: INITIAL_WINDOW,
    itemCount: 0,
  });
  assertBasis(start, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // Step 1: server-alpha tool is visible (1,200), server-beta tool is hidden (0), skill is loaded (300).
  const loaded = applyUsageContext(
    start,
    reportedInitial(),
    startMeasure(INITIAL_WINDOW),
  );
  assertSpaces(loaded, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: VISIBLE_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: INITIAL_WINDOW,
    itemCount: 2,
  });
  assert.equal(loaded.context.items.length, 2);
  assert.equal(loaded.items.length, 3);
  assert.equal(
    loaded.items.find((item) => item.id === ID_TOOL_B)?.definitionInContext,
    false,
  );
  assert.equal(
    loaded.items.find((item) => item.id === ID_TOOL_B)?.inContext,
    false,
  );
  assertBasis(loaded, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // Step 2: server-alpha leaves context while hidden server-beta becomes visible (450).
  // The free-space reading reflects pre-observation residents: tool A (1,200) + skill (300) = 1,500.
  const swapped = applyUsageContext(
    loaded,
    reportedSwapped(),
    midSession(SWAP_FREE_SPACE),
  );
  const swapScore = assertSpaces(swapped, {
    measuredResidentSpace: VISIBLE_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assert.deepEqual(
    swapped.context.measurement?.residentItems.map((item) => ({
      id: item.id,
      tokens: item.tokens,
    })),
    [
      { id: ID_TOOL_A, tokens: VISIBLE_TOOL_TOKENS },
      { id: ID_SKILL, tokens: SKILL_INITIAL_TOKENS },
    ],
  );
  assert.deepEqual(
    swapped.context.items.map((item) => ({ id: item.id, tokens: item.tokens })),
    [
      { id: ID_SKILL, tokens: SKILL_INITIAL_TOKENS },
      { id: ID_TOOL_B, tokens: HIDDEN_TOOL_TOKENS },
    ],
  );
  assertBasis(swapped, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // Chat growth alone with no item delta does not change state or score.
  const afterChatOnly = applyUsageContext(
    swapped,
    reportedSwapped(),
    midSession(SWAP_FREE_SPACE - CHAT_TOKENS),
  );
  assert.equal(afterChatOnly, swapped);
  assertScoreEqual(calculateLoadScore(afterChatOnly.scoreInput), swapScore);

  // Expanding without a fresh measurement is rejected without mutating state.
  const swappedSnapshot = structuredClone(swapped);
  assert.throws(
    () =>
      applyUsageContext(
        swapped,
        reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
      ),
    /fresh measurement/,
  );
  assert.deepEqual(swapped, swappedSnapshot);

  // Step 3: skill expands from 300 to 950 before the post-expansion measurement.
  // Free space reflects the completed swap: 10,000 + 1,200 - 450 = 10,750.
  // Pre-observation residents are now tool B (450) + skill (300) = 750.
  const expanded = applyUsageContext(
    swapped,
    reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
    midSession(POST_SWAP_FREE_SPACE),
  );
  const expandedScore = assertSpaces(expanded, {
    measuredResidentSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assert.deepEqual(
    expanded.context.measurement?.residentItems.map((item) => ({
      id: item.id,
      tokens: item.tokens,
    })),
    [
      { id: ID_SKILL, tokens: SKILL_INITIAL_TOKENS },
      { id: ID_TOOL_B, tokens: HIDDEN_TOOL_TOKENS },
    ],
  );
  assertBasis(expanded, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // A later chat-only observation after expansion also leaves the score unchanged.
  const afterExpandChat = applyUsageContext(
    expanded,
    reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
    midSession(POST_EXPAND_FREE_SPACE - CHAT_TOKENS),
  );
  assert.equal(afterExpandChat, expanded);
  assertScoreEqual(
    calculateLoadScore(afterExpandChat.scoreInput),
    expandedScore,
  );

  // Compare with an equivalent fresh total window of 11,500 at both checkpoints.
  const freshStart = startUsageContext(totalWindow(EQUIVALENT_CAPACITY));
  const freshLoaded = applyUsageContext(
    freshStart,
    reportedInitial(),
    startMeasure(EQUIVALENT_CAPACITY),
  );
  const freshSwapped = applyUsageContext(
    freshLoaded,
    reportedSwapped(),
    startMeasure(EQUIVALENT_CAPACITY),
  );
  const freshSwapScore = assertSpaces(freshSwapped, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertScoreEqual(swapScore, freshSwapScore);
  assertBasis(freshSwapped, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  const freshExpanded = applyUsageContext(
    freshSwapped,
    reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
    startMeasure(EQUIVALENT_CAPACITY),
  );
  const freshExpandedScore = assertSpaces(freshExpanded, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertScoreEqual(expandedScore, freshExpandedScore);
  assertBasis(freshExpanded, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // A subsequent context change using post-expansion free space rebases resident
  // space to tool B (450) + expanded skill (950) = 1,400 while preserving capacity 11,500.
  const nextTool = {
    kind: "tool",
    serverId: "server-gamma",
    name: "status",
    tokens: 100,
    loaded: true,
    resident: false,
    definitionInContext: true,
  };
  const postExpandChange = applyUsageContext(
    expanded,
    {
      basis: "reported",
      items: [
        ...reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS).items,
        nextTool,
      ],
    },
    midSession(POST_EXPAND_FREE_SPACE),
  );
  assertSpaces(postExpandChange, {
    measuredResidentSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS + 100,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 3,
  });
});

test("traces the same swap and expansion using event-based estimates", () => {
  const start = startUsageContext(totalWindow(INITIAL_WINDOW));
  const loaded = applyUsageContext(
    start,
    eventInitial(),
    startMeasure(INITIAL_WINDOW),
  );
  assertSpaces(loaded, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: VISIBLE_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: INITIAL_WINDOW,
    itemCount: 2,
  });
  assertBasis(loaded, {
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });

  const swapped = applyUsageContext(
    loaded,
    eventSwapped(),
    midSession(SWAP_FREE_SPACE),
  );
  const swapScore = assertSpaces(swapped, {
    measuredResidentSpace: VISIBLE_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertBasis(swapped, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });

  // Chat alone does not change the score for event-based observations either.
  const chatOnly = applyUsageContext(
    swapped,
    eventSwapped(),
    midSession(SWAP_FREE_SPACE - CHAT_TOKENS),
  );
  assert.equal(chatOnly, swapped);
  assertScoreEqual(calculateLoadScore(chatOnly.scoreInput), swapScore);

  const expanded = applyUsageContext(
    swapped,
    eventExpanded(),
    midSession(POST_SWAP_FREE_SPACE),
  );
  assertSpaces(expanded, {
    measuredResidentSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertBasis(expanded, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
});

test("repeats swap and expansion with user-supplied estimate and checks reported basis", () => {
  const freshStart = startUsageContext(totalWindow(EQUIVALENT_CAPACITY));
  const freshLoaded = applyUsageContext(
    freshStart,
    reportedInitial(),
    startMeasure(EQUIVALENT_CAPACITY),
  );
  const freshSwapped = applyUsageContext(
    freshLoaded,
    reportedSwapped(),
    startMeasure(EQUIVALENT_CAPACITY),
  );
  const freshExpanded = applyUsageContext(
    freshSwapped,
    reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
    startMeasure(EQUIVALENT_CAPACITY),
  );

  // Reported usage with user-supplied context estimate.
  const userStart = startUsageContext(userSettingWindow(EQUIVALENT_CAPACITY));
  assertSpaces(userStart, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: 0,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 0,
  });
  assertBasis(userStart, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    estimate: true,
  });

  const userLoaded = applyUsageContext(
    userStart,
    reportedInitial(),
    userSettingMeasure(EQUIVALENT_CAPACITY),
  );
  const userSwapped = applyUsageContext(
    userLoaded,
    reportedSwapped(),
    userSettingMeasure(EQUIVALENT_CAPACITY),
  );
  const userSwapScore = assertSpaces(userSwapped, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_INITIAL_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertScoreEqual(userSwapScore, calculateLoadScore(freshSwapped.scoreInput));
  assertBasis(userSwapped, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    estimate: true,
  });

  // Chat alone with user-supplied estimate produces no score change.
  const userChatOnly = applyUsageContext(
    userSwapped,
    reportedSwapped(),
    userSettingMeasure(EQUIVALENT_CAPACITY),
  );
  assert.equal(userChatOnly, userSwapped);

  const userExpanded = applyUsageContext(
    userSwapped,
    reportedSwapped(HIDDEN_TOOL_TOKENS, SKILL_EXPANDED_TOKENS),
    userSettingMeasure(EQUIVALENT_CAPACITY),
  );
  const userExpandedScore = assertSpaces(userExpanded, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    availableCapacity: EQUIVALENT_CAPACITY,
    itemCount: 2,
  });
  assertScoreEqual(
    userExpandedScore,
    calculateLoadScore(freshExpanded.scoreInput),
  );
  assertBasis(userExpanded, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    estimate: true,
  });

  // Event-based usage with user-supplied context estimate marks both as estimated.
  const estStart = startUsageContext(userSettingWindow(EQUIVALENT_CAPACITY));
  const estLoaded = applyUsageContext(estStart, eventInitial());
  const estSwapped = applyUsageContext(estLoaded, eventSwapped());
  const estExpanded = applyUsageContext(estSwapped, eventExpanded());
  assertScoreEqual(
    calculateLoadScore(estExpanded.scoreInput),
    userExpandedScore,
  );
  assertBasis(estExpanded, {
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
    estimate: true,
  });

  // Switching an existing mid-session state to a user-supplied estimate updates basis.
  const switched = updateUsageContextSetting(userExpanded, 16_000);
  assertSpaces(switched, {
    measuredResidentSpace: 0,
    currentOccupiedSpace: HIDDEN_TOOL_TOKENS + SKILL_EXPANDED_TOKENS,
    availableCapacity: 16_000,
    itemCount: 2,
  });
  assertBasis(switched, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    estimate: true,
  });
});

test("handles the swap when the newly revealed hidden tool is larger than the leaving tool", () => {
  const leavingTokens = 450;
  const revealedTokens = 1_200;
  const freeAtSwap = 10_000;
  const expectedCapacity = freeAtSwap + leavingTokens + SKILL_INITIAL_TOKENS; // 10_750
  const freeAfterSwap = freeAtSwap + leavingTokens - revealedTokens; // 9_250

  const start = startUsageContext(totalWindow(INITIAL_WINDOW));
  const loaded = applyUsageContext(
    start,
    reportedInitial(leavingTokens, SKILL_INITIAL_TOKENS),
    startMeasure(INITIAL_WINDOW),
  );
  const swapped = applyUsageContext(
    loaded,
    reportedSwapped(revealedTokens, SKILL_INITIAL_TOKENS),
    midSession(freeAtSwap),
  );
  assertSpaces(swapped, {
    measuredResidentSpace: leavingTokens + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: revealedTokens + SKILL_INITIAL_TOKENS,
    availableCapacity: expectedCapacity,
    itemCount: 2,
  });

  const expanded = applyUsageContext(
    swapped,
    reportedSwapped(revealedTokens, SKILL_EXPANDED_TOKENS),
    midSession(freeAfterSwap),
  );
  assertSpaces(expanded, {
    measuredResidentSpace: revealedTokens + SKILL_INITIAL_TOKENS,
    currentOccupiedSpace: revealedTokens + SKILL_EXPANDED_TOKENS,
    availableCapacity: expectedCapacity,
    itemCount: 2,
  });
  assertBasis(expanded, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
});

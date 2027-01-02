import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const WINDOW = 12_000;
const USER_WINDOW = 20_000;
const INITIAL_FREE = 9_500;
const FINAL_FREE = 8_700;
const INITIAL_RESIDENTS = 1_500; // guide 600 + visible tool 900
const FINAL_RESIDENTS = 2_300; // guide 900 + visible tool 900 + lookup 500
const CAPACITY = 11_000;

const startReading = {
  report: { totalWindow: WINDOW, freeSpace: null },
  userSetting: USER_WINDOW,
};
const midReading = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: WINDOW, freeSpace },
  userSetting: USER_WINDOW,
});
const skill = (tokens, { resident = false, loaded = true } = {}) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded,
  resident,
  inContext: true,
  ...(resident ? { residentTokens: tokens } : {}),
});
const visibleTool = (tokens, { resident = false, loaded = true } = {}) => ({
  kind: "tool",
  serverId: "docs",
  name: "search",
  tokens,
  loaded,
  resident,
  inContext: true,
  definitionInContext: true,
  ...(resident ? { residentTokens: tokens } : {}),
});
const lookupTool = (tokens, { resident = false, inContext = true } = {}) => ({
  kind: "tool",
  serverId: "docs",
  name: "lookup",
  tokens,
  loaded: true,
  resident,
  inContext,
  definitionInContext: inContext,
  ...(resident ? { residentTokens: tokens } : {}),
});
const initialUsage = {
  basis: "reported",
  items: [skill(600), visibleTool(900), lookupTool(500, { inContext: false })],
};
function score(state) {
  return calculateLoadScore(getScoreInput(state).input);
}

function assertScore(state, { count, tokens, capacity }) {
  const actual = score(state);
  assert.equal(actual.itemCount, count);
  assert.equal(actual.tokensUsed, tokens);
  assert.equal(actual.contextCapacity, capacity);
  assert.equal(actual.percentUsed, (tokens / capacity) * 100);
}

function measuredBeforeRevealHistory() {
  let state = startUsageContext(startReading);
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        skill(600, { resident: true }),
        visibleTool(900, { resident: true }),
        lookupTool(500, { inContext: false }),
      ],
    },
    midReading(INITIAL_FREE),
  );
  assertScore(state, {
    count: 2,
    tokens: INITIAL_RESIDENTS,
    capacity: CAPACITY,
  });
  assert.equal(getScoreInput(state).estimate, false);
  return state;
}

function measuredAfterRevealHistory() {
  // The second history's reading includes the definition and replaced skill.
  // Its independent resident tally adds back all 2,300 resident tokens.
  let state = startUsageContext(startReading);
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        skill(900, { resident: true }),
        visibleTool(900, { resident: true }),
        lookupTool(500, { resident: true }),
      ],
    },
    midReading(FINAL_FREE),
  );
  assertScore(state, { count: 3, tokens: FINAL_RESIDENTS, capacity: CAPACITY });
  assert.equal(getScoreInput(state).estimate, false);
  return state;
}

test("context and score agree when measurement brackets a hidden definition lookup", async (t) => {
  await t.test("independently tabulated occupancy is consistent", () => {
    assert.equal(INITIAL_FREE + INITIAL_RESIDENTS, CAPACITY);
    assert.equal(FINAL_FREE + FINAL_RESIDENTS, CAPACITY);
  });

  await t.test(
    "measurements before and after lookup reconcile to the same capacity",
    () => {
      const before = measuredBeforeRevealHistory();
      const after = measuredAfterRevealHistory();
      assertScore(before, {
        count: 2,
        tokens: INITIAL_RESIDENTS,
        capacity: CAPACITY,
      });
      assertScore(after, {
        count: 3,
        tokens: FINAL_RESIDENTS,
        capacity: CAPACITY,
      });
      assert.equal(before.context.measurement.freeSpace, INITIAL_FREE);
      assert.equal(after.context.measurement.freeSpace, FINAL_FREE);
      assert.equal(score(after).contextCapacity, score(before).contextCapacity);
    },
  );

  await t.test(
    "retained unload text remains in resident capacity and score",
    () => {
      const before = measuredAfterRevealHistory();
      const unloaded = applyUsageContext(
        before,
        {
          basis: "reported",
          items: [
            skill(900, { resident: true, loaded: false }),
            visibleTool(900, { resident: true }),
            lookupTool(500, { resident: true }),
          ],
        },
        midReading(FINAL_FREE),
      );
      assertScore(unloaded, {
        count: 3,
        tokens: FINAL_RESIDENTS,
        capacity: CAPACITY,
      });
      assert.equal(
        unloaded.items.find((item) => item.name === "guide").inContext,
        true,
      );
    },
  );

  await t.test("a user window is labelled estimated", () => {
    const withoutReport = applyUsageContext(
      startUsageContext(startReading),
      initialUsage,
      {
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: null },
        userSetting: USER_WINDOW,
      },
    );
    const result = getScoreInput(withoutReport);
    assert.equal(result.contextBasis, "user-setting");
    assert.equal(result.contextEstimate, true);
    assert.equal(result.estimate, true);
    assert.equal(withoutReport.context.available.tokens, USER_WINDOW);
  });
});

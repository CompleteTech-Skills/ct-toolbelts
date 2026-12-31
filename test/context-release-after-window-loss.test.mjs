import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const TOTAL_WINDOW = 20_000;
const USER_SETTING = 12_000;

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });

const report = (totalWindow, freeSpace) => ({ totalWindow, freeSpace });
const midMeasure = (totalWindow, freeSpace, userSetting) => ({
  phase: "mid-session",
  report: report(totalWindow, freeSpace),
  userSetting,
});

/**
 * Independent ledger tracking resident items, capacity, estimate flags, and
 * expected load-score values separately from ContextState / toLoadScoreInput.
 */
function createLedger() {
  return {
    items: new Map(),
    available: { tokens: null, basis: "unknown", estimate: true },
    freeSpace: null,
    residentCredit: 0,
  };
}

function ledgerStart(ledger, totalWindow, userSetting) {
  ledger.items.clear();
  ledger.freeSpace = null;
  ledger.residentCredit = 0;
  if (totalWindow !== null) {
    ledger.available = {
      tokens: totalWindow,
      basis: "total-window",
      estimate: false,
    };
  } else if (userSetting !== null) {
    ledger.available = {
      tokens: userSetting,
      basis: "user-setting",
      estimate: true,
    };
  } else {
    ledger.available = { tokens: null, basis: "unknown", estimate: true };
  }
}

function ledgerRecordMeasurement(ledger, { totalWindow, freeSpace }, setting) {
  const preChangeResident = [...ledger.items.values()].reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  if (freeSpace !== null) {
    ledger.freeSpace = freeSpace;
    ledger.residentCredit = preChangeResident;
    ledger.available = {
      tokens: freeSpace + preChangeResident,
      basis: "free-space",
      estimate: false,
    };
  } else if (totalWindow !== null) {
    ledger.freeSpace = null;
    ledger.residentCredit = 0;
    ledger.available = {
      tokens: totalWindow,
      basis: "total-window",
      estimate: true,
    };
  } else if (setting !== null) {
    ledger.freeSpace = null;
    ledger.residentCredit = 0;
    ledger.available = {
      tokens: setting,
      basis: "user-setting",
      estimate: true,
    };
  } else {
    ledger.freeSpace = null;
    ledger.residentCredit = 0;
    ledger.available = { tokens: null, basis: "unknown", estimate: true };
  }
}

function ledgerLoad(ledger, items, rep, setting) {
  ledgerRecordMeasurement(ledger, rep, setting);
  for (const item of items) {
    const prev = ledger.items.get(item.id);
    if (!prev || item.tokens > prev.tokens) {
      ledger.items.set(item.id, { ...item });
    }
  }
}

function ledgerExpand(ledger, items, rep, setting) {
  ledgerRecordMeasurement(ledger, rep, setting);
  for (const item of items) {
    const prev = ledger.items.get(item.id);
    assert.ok(prev, `ledger missing item ${item.id}`);
    if (item.tokens > prev.tokens) {
      ledger.items.set(item.id, { ...item });
    }
  }
}

function ledgerUnload(ledger, removedIds, rep, setting) {
  ledgerRecordMeasurement(ledger, rep, setting);
  for (const id of removedIds) {
    ledger.items.delete(id);
  }
}

function ledgerExpectedScore(ledger, multiplier = 5) {
  const itemCount = ledger.items.size;
  const tokensUsed = [...ledger.items.values()].reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  const contextCapacity =
    ledger.freeSpace !== null
      ? ledger.freeSpace + ledger.residentCredit
      : ledger.available.tokens;
  if (contextCapacity === null || contextCapacity === 0) {
    return { itemCount, tokensUsed, contextCapacity, rawScore: null };
  }
  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + multiplier * percentUsed) / 2;
  return { itemCount, tokensUsed, contextCapacity, rawScore };
}

function assertMatchesLedger(state, ledger, label) {
  assert.deepEqual(state.available, ledger.available, `${label}: available`);
  assert.equal(
    state.available.estimate,
    ledger.available.estimate,
    `${label}: estimate flag`,
  );

  const input = toLoadScoreInput(state);
  if (ledger.freeSpace !== null) {
    assert.equal(input.freeContext, ledger.freeSpace, `${label}: freeContext`);
    assert.equal("totalContext" in input, false, `${label}: no totalContext`);
  } else if (ledger.available.tokens !== null) {
    assert.equal(
      "freeContext" in input,
      false,
      `${label}: no stale freeContext`,
    );
    assert.equal(
      input.totalContext,
      ledger.available.tokens,
      `${label}: totalContext`,
    );
  } else {
    assert.equal(
      "freeContext" in input,
      false,
      `${label}: no freeContext when unknown`,
    );
    assert.equal(
      "totalContext" in input,
      false,
      `${label}: no totalContext when unknown`,
    );
  }

  const score = calculateLoadScore(input);
  const expected = ledgerExpectedScore(ledger);
  assert.equal(score.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    score.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(score.rawScore, expected.rawScore, `${label}: rawScore`);
  return { input, score };
}

function assertChatDoesNotChangeScore(state, previousInput, previousScore) {
  const snapshot = structuredClone(state);
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  assert.deepEqual(input, previousInput);
  assert.deepEqual(score, previousScore);
  assert.deepEqual(state, snapshot);
}

for (const [label, userSetting] of [
  ["with user setting", USER_SETTING],
  ["without user setting", null],
]) {
  test(`context release after window loss and recovery (${label})`, () => {
    const ledger = createLedger();

    // 1. Start with a reported total window.
    const startReport = report(TOTAL_WINDOW, null);
    let state = startContext({ report: startReport, userSetting });
    ledgerStart(ledger, TOTAL_WINDOW, userSetting);
    assertMatchesLedger(state, ledger, "start");

    // 2. Load a skill (600) and tool (400) at mid-session.
    const loadReport = report(TOTAL_WINDOW, 9_000);
    state = changeContext(
      state,
      { type: "load", items: [skill("guide", 600), tool("search", 400)] },
      midMeasure(loadReport.totalWindow, loadReport.freeSpace, userSetting),
    );
    ledgerLoad(
      ledger,
      [skill("guide", 600), tool("search", 400)],
      loadReport,
      userSetting,
    );
    assertMatchesLedger(state, ledger, "initial load");

    // 3. Re-measure so both skill and tool are measured residents (600 + 400 = 1_000 credit).
    const baselineReport = report(TOTAL_WINDOW, 8_000);
    state = changeContext(
      state,
      { type: "load", items: [] },
      midMeasure(
        baselineReport.totalWindow,
        baselineReport.freeSpace,
        userSetting,
      ),
    );
    ledgerLoad(ledger, [], baselineReport, userSetting);
    assert.deepEqual(state.measurement, {
      freeSpace: 8_000,
      residentItems: [
        { id: "guide", kind: "skill", tokens: 600 },
        { id: "search", kind: "tool", tokens: 400 },
      ],
    });
    const baseline = assertMatchesLedger(state, ledger, "measured baseline");

    // Unrelated chat before window loss does not produce a new score.
    assertChatDoesNotChangeScore(state, baseline.input, baseline.score);

    // 4. Agent stops reporting capacity during multi-step unload:
    //    retain skill "guide" (600) and remove tool "search" (400).
    const lostReport = report(null, null);
    state = changeContext(
      state,
      { type: "unload", ids: ["guide", "search"], removedIds: ["search"] },
      midMeasure(lostReport.totalWindow, lostReport.freeSpace, userSetting),
    );
    ledgerUnload(ledger, ["search"], lostReport, userSetting);
    assert.equal(state.measurement, undefined);
    assert.deepEqual(state.items, [skill("guide", 600)]);
    const unloaded = assertMatchesLedger(
      state,
      ledger,
      "unload with lost window",
    );
    assert.equal(unloaded.score.itemCount, 1);
    assert.equal(unloaded.score.tokensUsed, 600);
    assert.equal(state.available.estimate, true);
    if (userSetting !== null) {
      assert.equal(state.available.basis, "user-setting");
      assert.equal(unloaded.score.contextCapacity, USER_SETTING);
    } else {
      assert.equal(state.available.basis, "unknown");
      assert.equal(unloaded.score.contextCapacity, null);
      assert.equal(unloaded.score.display, "unknown");
      assert.equal(unloaded.score.level, null);
    }

    // Unrelated chat while window reporting is lost does not produce a new score.
    assertChatDoesNotChangeScore(state, unloaded.input, unloaded.score);

    // 5. Expand retained skill from 600 to 1_100 while capacity is still unreported.
    state = changeContext(
      state,
      { type: "expand", items: [skill("guide", 1_100)] },
      midMeasure(lostReport.totalWindow, lostReport.freeSpace, userSetting),
    );
    ledgerExpand(ledger, [skill("guide", 1_100)], lostReport, userSetting);
    assert.equal(state.measurement, undefined);
    assert.deepEqual(state.items, [skill("guide", 1_100)]);
    const expanded = assertMatchesLedger(
      state,
      ledger,
      "expand retained skill during window loss",
    );
    assert.equal(expanded.score.itemCount, 1);
    assert.equal(expanded.score.tokensUsed, 1_100);
    assert.equal(state.available.estimate, true);

    // Unrelated chat after expansion does not produce a new score.
    assertChatDoesNotChangeScore(state, expanded.input, expanded.score);

    // 6. Restore reporting with a valid free-space observation (6_900).
    //    Resident credit must include expanded "guide" (1_100) exactly once:
    //    capacity = 6_900 + 1_100 = 8_000 (not 6_900, 7_500, 8_400, or 9_100).
    const recoveredReport = report(TOTAL_WINDOW, 6_900);
    state = changeContext(
      state,
      { type: "load", items: [] },
      midMeasure(
        recoveredReport.totalWindow,
        recoveredReport.freeSpace,
        userSetting,
      ),
    );
    ledgerLoad(ledger, [], recoveredReport, userSetting);
    assert.deepEqual(state.measurement, {
      freeSpace: 6_900,
      residentItems: [{ id: "guide", kind: "skill", tokens: 1_100 }],
    });
    const recovered = assertMatchesLedger(state, ledger, "recovered reporting");
    assert.equal(state.available.basis, "free-space");
    assert.equal(state.available.estimate, false);
    assert.equal(state.available.tokens, 8_000);
    assert.equal(recovered.score.contextCapacity, 8_000);
    assert.deepEqual(recovered.input.items, [
      {
        kind: "skill",
        tokens: 1_100,
        loaded: true,
        resident: true,
        residentTokens: 1_100,
      },
    ]);
    assert.equal(recovered.score.display, "34.9");
    assert.equal(recovered.score.level, "warning");

    // Unrelated chat after recovery does not produce a new score.
    assertChatDoesNotChangeScore(state, recovered.input, recovered.score);

    // 7. A subsequent load verifies no stale credit from the removed tool or old size.
    const nextReport = report(TOTAL_WINDOW, 6_600);
    state = changeContext(
      state,
      { type: "load", items: [tool("lint", 300)] },
      midMeasure(nextReport.totalWindow, nextReport.freeSpace, userSetting),
    );
    ledgerLoad(ledger, [tool("lint", 300)], nextReport, userSetting);
    const afterLoad = assertMatchesLedger(state, ledger, "load after recovery");
    assert.equal(state.available.tokens, 7_700);
    assert.equal(afterLoad.score.itemCount, 2);
    assert.equal(afterLoad.score.tokensUsed, 1_400);
    assert.equal(afterLoad.score.contextCapacity, 7_700);
    assert.deepEqual(afterLoad.input.items, [
      {
        kind: "skill",
        tokens: 1_100,
        loaded: true,
        resident: true,
        residentTokens: 1_100,
      },
      {
        kind: "tool",
        tokens: 300,
        loaded: true,
      },
    ]);
  });
}

test("partial window recovery stays estimated and avoids double counting on full recovery", () => {
  const ledger = createLedger();
  let state = startContext({
    report: report(TOTAL_WINDOW, null),
    userSetting: USER_SETTING,
  });
  ledgerStart(ledger, TOTAL_WINDOW, USER_SETTING);

  state = changeContext(
    state,
    { type: "load", items: [skill("guide", 600), tool("search", 400)] },
    midMeasure(TOTAL_WINDOW, 9_000, USER_SETTING),
  );
  ledgerLoad(
    ledger,
    [skill("guide", 600), tool("search", 400)],
    report(TOTAL_WINDOW, 9_000),
    USER_SETTING,
  );

  // Mid-session unload while only totalWindow is reported (freeSpace null).
  state = changeContext(
    state,
    { type: "unload", ids: ["guide", "search"], removedIds: ["search"] },
    midMeasure(TOTAL_WINDOW, null, USER_SETTING),
  );
  ledgerUnload(ledger, ["search"], report(TOTAL_WINDOW, null), USER_SETTING);
  assertMatchesLedger(state, ledger, "partial recovery unload");
  assert.deepEqual(state.available, {
    tokens: TOTAL_WINDOW,
    basis: "total-window",
    estimate: true,
  });
  assert.equal(state.measurement, undefined);

  // Expand retained skill before freeSpace returns.
  state = changeContext(
    state,
    { type: "expand", items: [skill("guide", 1_100)] },
    midMeasure(TOTAL_WINDOW, null, USER_SETTING),
  );
  ledgerExpand(
    ledger,
    [skill("guide", 1_100)],
    report(TOTAL_WINDOW, null),
    USER_SETTING,
  );
  const partial = assertMatchesLedger(state, ledger, "partial recovery expand");
  assert.equal(partial.score.contextCapacity, TOTAL_WINDOW);
  assert.equal(state.available.estimate, true);

  // Restore freeSpace and load a new tool in the same step:
  // only the pre-change retained skill (1_100) receives resident credit once.
  const recoveryReport = report(TOTAL_WINDOW, 6_900);
  state = changeContext(
    state,
    { type: "load", items: [tool("lint", 300)] },
    midMeasure(
      recoveryReport.totalWindow,
      recoveryReport.freeSpace,
      USER_SETTING,
    ),
  );
  ledgerLoad(ledger, [tool("lint", 300)], recoveryReport, USER_SETTING);
  const full = assertMatchesLedger(state, ledger, "full recovery with load");
  assert.equal(state.available.basis, "free-space");
  assert.equal(state.available.estimate, false);
  assert.equal(state.available.tokens, 8_000);
  assert.equal(full.score.itemCount, 2);
  assert.equal(full.score.tokensUsed, 1_400);
  assert.equal(full.score.contextCapacity, 8_000);
});

test("rejected transitions during window loss leave prior state unchanged", () => {
  const initial = startContext({
    report: report(TOTAL_WINDOW, null),
    userSetting: USER_SETTING,
  });
  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 600), tool("search", 400)] },
    midMeasure(TOTAL_WINDOW, 9_000, USER_SETTING),
  );
  const lost = changeContext(
    loaded,
    { type: "unload", ids: ["guide", "search"], removedIds: ["search"] },
    midMeasure(null, null, USER_SETTING),
  );
  const snapshot = structuredClone(lost);

  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "unload", ids: ["search"], removedIds: ["search"] },
        midMeasure(null, null, USER_SETTING),
      ),
    /unknown/,
  );
  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "expand", items: [skill("missing", 500)] },
        midMeasure(null, null, USER_SETTING),
      ),
    /unknown/,
  );
  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "expand", items: [skill("guide", -1)] },
        midMeasure(TOTAL_WINDOW, 6_900, USER_SETTING),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "load", items: [] },
        midMeasure(TOTAL_WINDOW, -100, USER_SETTING),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "load", items: [] },
        midMeasure(null, null, Number.NaN),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        lost,
        { type: "unload", ids: ["guide"], removedIds: ["other"] },
        midMeasure(TOTAL_WINDOW, 6_900, USER_SETTING),
      ),
    /removed/,
  );

  assert.deepEqual(lost, snapshot);
});

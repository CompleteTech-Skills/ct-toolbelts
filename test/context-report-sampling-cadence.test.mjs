import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const TOTAL_WINDOW = 100_000;
const INITIAL_BACKGROUND = 40_000;
const UPDATED_BACKGROUND = 55_000;
const USER_SETTING = 80_000;

const tool = (id, tokens, extra = {}) => ({
  id,
  kind: "tool",
  tokens,
  ...extra,
});
const skill = (id, tokens) => ({ id, kind: "skill", tokens });

const isResident = (item) =>
  item.kind !== "tool" || item.definitionInContext !== false;

function residentTotal(items) {
  return items.filter(isResident).reduce((sum, item) => sum + item.tokens, 0);
}

/**
 * Small independent ledger mirroring the load history so test measurements
 * are generated without reading back from ContextState.
 */
function applyLedgerChange(ledger, change) {
  const next = ledger.map((item) => ({ ...item }));
  if (change.type === "unload") {
    const removed = new Set(change.removedIds ?? []);
    return next.filter((item) => !removed.has(item.id));
  }
  for (const incoming of change.items) {
    const index = next.findIndex((item) => item.id === incoming.id);
    if (index < 0) {
      next.push({ ...incoming });
    } else {
      const previous = next[index];
      if (
        incoming.tokens > previous.tokens ||
        (!isResident(previous) && isResident(incoming))
      ) {
        next[index] = {
          ...incoming,
          tokens: isResident(previous)
            ? Math.max(previous.tokens, incoming.tokens)
            : incoming.tokens,
          ...(isResident(previous) && !isResident(incoming)
            ? { definitionInContext: true }
            : {}),
        };
      }
    }
  }
  return next;
}

function freeSpaceFromLedger(residentItems, totalWindow, background) {
  const freeSpace = totalWindow - background - residentTotal(residentItems);
  assert.ok(freeSpace >= 0, "synthetic free space must be non-negative");
  return freeSpace;
}

const HISTORY = [
  {
    name: "load-initial",
    change: {
      type: "load",
      items: [skill("guide", 1_200), tool("search", 900)],
    },
  },
  {
    name: "load-hidden-and-notes",
    change: {
      type: "load",
      items: [
        tool("code_exec", 2_400, { definitionInContext: false }),
        tool("notes", 600),
      ],
    },
  },
  {
    name: "expand-guide",
    change: { type: "expand", items: [skill("guide", 2_800)] },
  },
  {
    name: "load-temp",
    change: { type: "load", items: [tool("temp", 1_500)] },
  },
  {
    name: "expand-hidden-tool",
    change: { type: "expand", items: [tool("code_exec", 1_800)] },
  },
  {
    name: "partial-unload-retain-search",
    change: {
      type: "unload",
      ids: ["temp", "search"],
      removedIds: ["temp"],
    },
  },
  {
    name: "load-lint",
    change: { type: "load", items: [tool("lint", 1_000)] },
  },
];

function scoreOf(state) {
  return calculateLoadScore(toLoadScoreInput(state));
}

test("dense and sparse free-space schedules agree at comparable checkpoints across hidden, expanded, removed, and retained items", () => {
  const startMeasurement = {
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  };
  let dense = startContext(startMeasurement);
  let sparse = startContext(startMeasurement);
  let ledger = [];

  const sparseReportSteps = new Set([0, 3, 5, 6]);
  const checkpoints = [];

  for (let i = 0; i < HISTORY.length; i += 1) {
    const step = HISTORY[i];
    const freeSpace = freeSpaceFromLedger(
      ledger,
      TOTAL_WINDOW,
      INITIAL_BACKGROUND,
    );

    dense = changeContext(dense, step.change, {
      phase: "mid-session",
      report: { totalWindow: TOTAL_WINDOW, freeSpace },
      userSetting: null,
    });

    const sparseSeesReport = sparseReportSteps.has(i);
    sparse = changeContext(sparse, step.change, {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: sparseSeesReport ? freeSpace : null,
      },
      userSetting: null,
    });

    ledger = applyLedgerChange(ledger, step.change);

    const denseScore = scoreOf(dense);
    const sparseScore = scoreOf(sparse);

    if (sparseSeesReport) {
      assert.deepEqual(dense.available, {
        tokens: TOTAL_WINDOW - INITIAL_BACKGROUND,
        basis: "free-space",
        estimate: false,
      });
      assert.deepEqual(sparse.available, dense.available);
      assert.equal(sparseScore.display, denseScore.display, step.name);
      assert.equal(sparseScore.level, denseScore.level, step.name);
      assert.equal(
        sparseScore.contextCapacity,
        TOTAL_WINDOW - INITIAL_BACKGROUND,
        step.name,
      );
      assert.equal(
        sparseScore.contextCapacity,
        denseScore.contextCapacity,
        step.name,
      );
      assert.equal(sparseScore.tokensUsed, denseScore.tokensUsed, step.name);
      assert.equal(sparseScore.itemCount, denseScore.itemCount, step.name);
      checkpoints.push(step.name);
    } else {
      assert.deepEqual(sparse.available, {
        tokens: TOTAL_WINDOW,
        basis: "total-window",
        estimate: true,
      });
      assert.equal(dense.available.estimate, false);
    }
  }

  assert.deepEqual(checkpoints, [
    "load-initial",
    "load-temp",
    "partial-unload-retain-search",
    "load-lint",
  ]);
  assert.deepEqual(dense.items, ledger);
  assert.deepEqual(sparse.items, ledger);
  assert.deepEqual(
    ledger.map(({ id, tokens }) => [id, tokens]),
    [
      ["guide", 2_800],
      ["search", 900],
      ["code_exec", 1_800],
      ["notes", 600],
      ["lint", 1_000],
    ],
  );
});

test("comparable checkpoints keep equal displayed scores even when individual measured residents differ", () => {
  const startMeasurement = {
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  };
  let dense = startContext(startMeasurement);
  let sparse = startContext(startMeasurement);
  let ledger = [];
  const snapshots = [];

  for (let i = 0; i < HISTORY.length - 1; i += 1) {
    const step = HISTORY[i];
    snapshots.push(ledger.map((item) => ({ ...item })));
    const freeSpace = freeSpaceFromLedger(
      ledger,
      TOTAL_WINDOW,
      INITIAL_BACKGROUND,
    );
    dense = changeContext(dense, step.change, {
      phase: "mid-session",
      report: { totalWindow: TOTAL_WINDOW, freeSpace },
      userSetting: null,
    });
    sparse = changeContext(sparse, step.change, {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: i === 0 ? freeSpace : null,
      },
      userSetting: null,
    });
    ledger = applyLedgerChange(ledger, step.change);
  }

  const finalStep = HISTORY[HISTORY.length - 1];
  const denseSnapshot = ledger.map((item) => ({ ...item }));
  // Earlier snapshot includes removed "temp" and pre-expansion "guide", while
  // omitting later-expanded "code_exec" (which was hidden at step 2).
  const sparseSnapshot = snapshots[4];

  const denseAtCheckpoint = changeContext(
    dense,
    finalStep.change,
    {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: freeSpaceFromLedger(
          denseSnapshot,
          TOTAL_WINDOW,
          INITIAL_BACKGROUND,
        ),
      },
      userSetting: null,
    },
    denseSnapshot,
  );
  const sparseAtCheckpoint = changeContext(
    sparse,
    finalStep.change,
    {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: freeSpaceFromLedger(
          sparseSnapshot,
          TOTAL_WINDOW,
          INITIAL_BACKGROUND,
        ),
      },
      userSetting: null,
    },
    sparseSnapshot,
  );

  assert.notDeepEqual(
    denseAtCheckpoint.measurement?.residentItems,
    sparseAtCheckpoint.measurement?.residentItems,
  );
  assert.notEqual(
    denseAtCheckpoint.measurement?.freeSpace,
    sparseAtCheckpoint.measurement?.freeSpace,
  );

  const denseScore = scoreOf(denseAtCheckpoint);
  const sparseScore = scoreOf(sparseAtCheckpoint);
  assert.equal(
    denseAtCheckpoint.available.tokens,
    TOTAL_WINDOW - INITIAL_BACKGROUND,
  );
  assert.equal(
    sparseAtCheckpoint.available.tokens,
    TOTAL_WINDOW - INITIAL_BACKGROUND,
  );
  assert.equal(sparseScore.display, denseScore.display);
  assert.equal(sparseScore.level, denseScore.level);
  assert.equal(sparseScore.contextCapacity, denseScore.contextCapacity);
  assert.equal(sparseScore.tokensUsed, denseScore.tokensUsed);
  assert.equal(sparseScore.itemCount, denseScore.itemCount);
});

test("background change control diverges while unobserved and agrees once both schedules observe it", () => {
  const startMeasurement = {
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  };
  let dense = startContext(startMeasurement);
  let sparse = startContext(startMeasurement);
  let ledger = [];

  for (let i = 0; i < 5; i += 1) {
    const step = HISTORY[i];
    const freeSpace = freeSpaceFromLedger(
      ledger,
      TOTAL_WINDOW,
      INITIAL_BACKGROUND,
    );
    dense = changeContext(dense, step.change, {
      phase: "mid-session",
      report: { totalWindow: TOTAL_WINDOW, freeSpace },
      userSetting: null,
    });
    sparse = changeContext(sparse, step.change, {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: i === 0 || i === 4 ? freeSpace : null,
      },
      userSetting: null,
    });
    ledger = applyLedgerChange(ledger, step.change);
  }

  // Step 5: background usage increases from INITIAL_BACKGROUND to UPDATED_BACKGROUND.
  // Dense observes the new background; sparse receives a stale pre-change background report.
  const backgroundStep = HISTORY[5];
  const newFreeSpace = freeSpaceFromLedger(
    ledger,
    TOTAL_WINDOW,
    UPDATED_BACKGROUND,
  );
  const staleFreeSpace = freeSpaceFromLedger(
    ledger,
    TOTAL_WINDOW,
    INITIAL_BACKGROUND,
  );
  dense = changeContext(dense, backgroundStep.change, {
    phase: "mid-session",
    report: { totalWindow: TOTAL_WINDOW, freeSpace: newFreeSpace },
    userSetting: null,
  });
  sparse = changeContext(sparse, backgroundStep.change, {
    phase: "mid-session",
    report: { totalWindow: TOTAL_WINDOW, freeSpace: staleFreeSpace },
    userSetting: null,
  });
  ledger = applyLedgerChange(ledger, backgroundStep.change);

  const divergedDense = scoreOf(dense);
  const divergedSparse = scoreOf(sparse);
  assert.equal(dense.available.tokens, TOTAL_WINDOW - UPDATED_BACKGROUND);
  assert.equal(sparse.available.tokens, TOTAL_WINDOW - INITIAL_BACKGROUND);
  assert.notEqual(divergedSparse.display, divergedDense.display);

  // Step 6: both schedules observe UPDATED_BACKGROUND.
  const settleStep = HISTORY[6];
  const settledFreeSpace = freeSpaceFromLedger(
    ledger,
    TOTAL_WINDOW,
    UPDATED_BACKGROUND,
  );
  dense = changeContext(dense, settleStep.change, {
    phase: "mid-session",
    report: { totalWindow: TOTAL_WINDOW, freeSpace: settledFreeSpace },
    userSetting: null,
  });
  sparse = changeContext(sparse, settleStep.change, {
    phase: "mid-session",
    report: { totalWindow: TOTAL_WINDOW, freeSpace: settledFreeSpace },
    userSetting: null,
  });
  ledger = applyLedgerChange(ledger, settleStep.change);

  const settledDense = scoreOf(dense);
  const settledSparse = scoreOf(sparse);
  assert.deepEqual(dense.available, {
    tokens: TOTAL_WINDOW - UPDATED_BACKGROUND,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(sparse.available, dense.available);
  assert.equal(settledSparse.display, settledDense.display);
  assert.equal(settledSparse.level, settledDense.level);
  assert.equal(settledSparse.contextCapacity, settledDense.contextCapacity);
  assert.equal(settledSparse.tokensUsed, settledDense.tokensUsed);
  assert.equal(settledSparse.itemCount, settledDense.itemCount);
});

test("fallback path labels total-window, user-setting, and unknown results as estimates", () => {
  const initial = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: USER_SETTING,
  });
  assert.deepEqual(initial.available, {
    tokens: USER_SETTING,
    basis: "user-setting",
    estimate: true,
  });

  const userSettingFallback = changeContext(
    initial,
    { type: "load", items: [tool("a", 1_000)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: USER_SETTING,
    },
  );
  assert.deepEqual(userSettingFallback.available, {
    tokens: USER_SETTING,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(
    toLoadScoreInput(userSettingFallback).totalContext,
    USER_SETTING,
  );
  assert.equal("freeContext" in toLoadScoreInput(userSettingFallback), false);

  const windowFallback = changeContext(
    userSettingFallback,
    { type: "load", items: [skill("b", 1_500)] },
    {
      phase: "mid-session",
      report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
      userSetting: USER_SETTING,
    },
  );
  assert.deepEqual(windowFallback.available, {
    tokens: TOTAL_WINDOW,
    basis: "total-window",
    estimate: true,
  });
  assert.equal(toLoadScoreInput(windowFallback).totalContext, TOTAL_WINDOW);

  const unknownFallback = changeContext(
    windowFallback,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  assert.deepEqual(unknownFallback.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  const unknownInput = toLoadScoreInput(unknownFallback);
  assert.equal("totalContext" in unknownInput, false);
  assert.equal("freeContext" in unknownInput, false);
  assert.equal(calculateLoadScore(unknownInput).display, "unknown");

  const recovered = changeContext(
    unknownFallback,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace: freeSpaceFromLedger(
          unknownFallback.items,
          TOTAL_WINDOW,
          INITIAL_BACKGROUND,
        ),
      },
      userSetting: USER_SETTING,
    },
  );
  assert.deepEqual(recovered.available, {
    tokens: TOTAL_WINDOW - INITIAL_BACKGROUND,
    basis: "free-space",
    estimate: false,
  });
});

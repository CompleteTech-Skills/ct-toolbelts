import assert from "node:assert/strict";
import test from "node:test";
import { buildContextMeasurementContributions } from "../packages/core/src/context-measurement-contributions.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const userSetting = 20_000;
const resident = {
  name: "lookup",
  loaded: true,
  inContext: true,
  resident: true,
};
const tool = (serverId, tokens) => ({
  ...resident,
  kind: "tool",
  serverId,
  tokens,
});
const alpha = tool("alpha", 100);
const beta = tool("beta", 500);
const gamma = tool("gamma", 300);
const skill = { ...resident, kind: "skill", tokens: 150 };
const initial = [alpha, beta, gamma, skill];

const expanded = { ...alpha, tokens: 700 };
const removed = { ...beta, loaded: false, inContext: false, tokens: 0 };
const retained = { ...skill, loaded: false };
const delta = { ...tool("delta", 200), resident: false };
const changed = [expanded, removed, gamma, retained, delta];

// Delta overtakes alpha as the inventory moves, but the reading still
// includes only the 200 tokens of delta present before this observation.
const reordered = [
  tool("delta", 900),
  retained,
  { ...removed, resident: false },
  expanded,
  gamma,
];

const firstReading = {
  '["tool","alpha","lookup"]': 100,
  '["tool","beta","lookup"]': 500,
  '["tool","gamma","lookup"]': 300,
  '["skill","lookup"]': 150,
};
const freshReading = {
  '["tool","alpha","lookup"]': 700,
  '["tool","gamma","lookup"]': 300,
  '["tool","delta","lookup"]': 200,
  '["skill","lookup"]': 150,
};

function observe(state, items, freeSpace) {
  return applyUsageContext(
    state,
    { basis: "reported", items },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace },
      userSetting,
    },
  );
}

function checkIdentities(
  state,
  checkpoint,
  history,
  table,
  inventory,
  measured,
) {
  const lastMeasured = { ...firstReading, ...measured };
  const previous = new Map(history.items.map((row) => [row.id, row]));
  const contributions = new Map(table.rows.map((row) => [row.id, row]));
  const estimate = table.status === "no-measurement";

  assert.equal(history.items.length, Object.keys(lastMeasured).length);
  assert.equal(checkpoint.items.length, inventory.length);
  assert.deepEqual(
    state.items.map((item) => item.id),
    inventory.map(usageItemId),
  );

  for (const [index, item] of inventory.entries()) {
    const id = usageItemId(item);
    const measuredTokens = measured[id] ?? null;
    const currentTokens = item.inContext ? item.tokens : null;
    const released = measuredTokens !== null && !item.inContext;
    assert.equal(state.items[index].loaded, item.loaded, id);
    assert.deepEqual(checkpoint.items[index], {
      id,
      kind: item.kind,
      status: estimate
        ? "capacity-unmeasured"
        : measuredTokens === null
          ? "arrived-after-measurement"
          : "measured-resident",
      measuredTokens,
      currentTokens: item.tokens,
      currentInContext: item.inContext,
      released,
    });

    // A released item keeps its last measurement even after its share drops to zero.
    if (id in lastMeasured) {
      assert.deepEqual(previous.get(id), {
        id,
        kind: item.kind,
        presence: item.inContext
          ? "present-in-context"
          : "present-out-of-context",
        measuredTokens: lastMeasured[id],
        capacityTokens: measuredTokens ?? 0,
      });
    }

    if (estimate || (!item.inContext && !released)) {
      assert.equal(contributions.has(id), false, id);
      continue;
    }
    assert.deepEqual(contributions.get(id), {
      id,
      kind: item.kind,
      measuredTokens,
      currentTokens,
      category: released
        ? "measurement-only"
        : measuredTokens === null
          ? "later-arrival"
          : "continuing",
      deltaTokens:
        released || measuredTokens === null
          ? null
          : currentTokens - measuredTokens,
    });
  }
}

function checkScore(report, score, inventory, measured, capacity) {
  // The scorer drops IDs. Distinct sizes let us verify each current/earlier
  // pair even if swapping the earlier sizes would leave the sum unchanged.
  const current = inventory.filter((item) => item.inContext);
  const expectedPairs = current.map((item) => [
    item.kind,
    item.tokens,
    measured[usageItemId(item)] ?? null,
  ]);
  const pairs = report.input.items
    .filter((item) => item.inContext !== false)
    .map((item) => [item.kind, item.tokens, item.residentTokens ?? null]);
  assert.deepEqual(new Set(pairs), new Set(expectedPairs));

  const direct = calculateLoadScore({
    totalContext: capacity,
    items: current.map(({ kind, tokens }) => ({ kind, tokens, loaded: true })),
  });
  const used = current.reduce((sum, item) => sum + item.tokens, 0);
  assert.equal(score.itemCount, current.length);
  assert.equal(score.tokensUsed, used);
  assert.equal(score.contextCapacity, capacity);
  assert.equal(
    score.rawScore,
    (current.length + 5 * ((used / capacity) * 100)) / 2,
  );
  assert.deepEqual(calculateLoadScore(report.input), direct);
  assert.deepEqual(score, direct);
  assert.equal(
    describeScore(score, { ...report, personPresent: true }).note,
    report.estimate ? "Estimate: context size uses your setting." : null,
  );
}

function checkSnapshot(
  state,
  checkpoint,
  history,
  inventory,
  freeSpace,
  measured,
) {
  const report = getScoreInput(state);
  const estimate = freeSpace === null;
  const basis = estimate ? "user-setting" : "free-space";
  const residentTotal = Object.values(measured).reduce(
    (sum, size) => sum + size,
    0,
  );
  const capacity = estimate ? userSetting : freeSpace + residentTotal;

  assert.deepEqual(state.context.available, {
    basis,
    tokens: capacity,
    estimate,
  });
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.usageEstimate, false);
  assert.equal(report.contextBasis, basis);
  assert.equal(report.contextEstimate, estimate);
  assert.equal(report.estimate, estimate);
  assert.equal(report.input.freeContext, freeSpace ?? undefined);
  assert.equal(report.input.totalContext, estimate ? userSetting : undefined);
  assert.equal(calculateResidentTokenTotal(report.input), residentTotal);
  assert.equal(checkpoint.capacityBasis, basis);
  assert.equal(checkpoint.capacityTokens, capacity);
  assert.equal(checkpoint.estimate, estimate);

  assert.equal(history.residentTokens, residentTotal);
  assert.equal(
    history.items.reduce((sum, row) => sum + row.capacityTokens, 0),
    residentTotal,
  );

  const table = buildContextMeasurementContributions(state.context);
  assert.equal(table.scoreCapacityTokens, capacity);
  if (estimate) {
    assert.equal(state.context.measurement, undefined);
    assert.equal(table.status, "no-measurement");
    assert.deepEqual(table.rows, []);
  } else {
    const { residentItems } = state.context.measurement;
    assert.equal(state.context.measurement.freeSpace, freeSpace);
    assert.deepEqual(
      Object.fromEntries(residentItems.map(({ id, tokens }) => [id, tokens])),
      measured,
    );
    assert.equal(table.reconciled, true);
    assert.equal(table.measuredResidentTokens, residentTotal);
    assert.equal(table.measuredCapacityTokens, capacity);
  }
  checkIdentities(state, checkpoint, history, table, inventory, measured);
  checkScore(report, checkpoint.score, inventory, measured, capacity);
}

function runHistory(freeSpace, measured) {
  const start = startUsageContext({
    report: { totalWindow: 32_000, freeSpace: null },
    userSetting,
  });
  assert.deepEqual(start.context.available, {
    basis: "total-window",
    tokens: 32_000,
    estimate: false,
  });
  const seeded = observe(start, initial, 8_950);
  const swapped = observe(seeded, changed, 8_950);
  const chat = observe(swapped, changed, 6_650);
  assert.deepEqual(getScoreInput(chat), getScoreInput(swapped));
  const fresh = observe(chat, reordered, freeSpace);
  const states = [seeded, swapped, chat, fresh];
  const { checkpoints, history } = diagnoseUsageCheckpoints(states);
  assert.deepEqual(checkpoints[2].score, checkpoints[1].score);
  const check = (index, inventory, free, sizes) =>
    checkSnapshot(
      states[index],
      checkpoints[index],
      history[index],
      inventory,
      free,
      sizes,
    );
  check(0, initial, 8_950, firstReading);
  check(1, changed, 8_950, firstReading);
  check(2, changed, 8_950, firstReading);
  check(3, reordered, freeSpace, measured);
}

test("reordered same-name tools keep each server's measured size through rank changes and chat", () => {
  runHistory(6_650, freshReading);
});

test("missing context at reorder preserves measured history but scores only against the labelled setting", () => {
  runHistory(null, {});
});

import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const skillId = usageItemId({ kind: "skill", name: "lookup" });
const firstToolId = usageItemId({
  kind: "tool",
  serverId: "first-server",
  name: "lookup",
});
const secondToolId = usageItemId({
  kind: "tool",
  serverId: "second-server",
  name: "lookup",
});

const observed = (id, tokens, residentTokens = tokens) => {
  const identities = new Map([
    [skillId, { kind: "skill", name: "lookup" }],
    [firstToolId, { kind: "tool", serverId: "first-server", name: "lookup" }],
    [secondToolId, { kind: "tool", serverId: "second-server", name: "lookup" }],
  ]);
  return {
    ...identities.get(id),
    tokens,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens,
  };
};

const midSession = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: 1_000, freeSpace },
  userSetting: null,
});

function assertEstimateExplanation(state, expectedNote) {
  const report = getScoreInput(state);
  const warning = describeScore(calculateLoadScore(report.input), {
    estimate: report.estimate,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    personPresent: true,
  });
  assert.equal(warning.note, expectedNote);
  assert.equal(report.estimate, report.usageEstimate || report.contextEstimate);
}

function runHistory(order) {
  let state = startUsageContext({
    report: { totalWindow: 1_000, freeSpace: null },
    userSetting: null,
  });

  state = applyUsageContext(
    state,
    {
      basis: "estimated",
      items: order.map((id) =>
        observed(id, id === skillId ? 10 : id === firstToolId ? 20 : 30),
      ),
    },
    midSession(940),
  );
  assert.deepEqual(
    state.context.items.map((item) => item.id).sort(),
    [skillId, firstToolId, secondToolId].sort(),
  );
  assert.equal(state.context.available.basis, "free-space");
  assert.equal(state.context.available.tokens, 1_000);
  assert.equal(state.scoreInput.items.length, 3);
  assert.equal(calculateLoadScore(state.scoreInput).itemCount, 3);
  assert.equal(calculateLoadScore(state.scoreInput).tokensUsed, 60);
  assertEstimateExplanation(state, "Estimate: item sizes are estimated.");

  const changed = new Map([
    [skillId, { ...observed(skillId, 25, 10) }],
    [
      firstToolId,
      { ...observed(firstToolId, 20), loaded: false, inContext: false },
    ],
    [secondToolId, { ...observed(secondToolId, 30), loaded: false }],
  ]);
  state = applyUsageContext(
    state,
    {
      basis: "estimated",
      items: order.map((id) => changed.get(id)),
    },
    midSession(900),
  );

  assert.equal(state.context.available.tokens, 960);
  assert.deepEqual(
    state.context.items.map((item) => item.id).sort(),
    [skillId, secondToolId].sort(),
  );
  assert.equal(
    state.context.items.find((item) => item.id === skillId).tokens,
    25,
  );
  assert.equal(state.scoreInput.items.length, 3);
  assert.equal(calculateLoadScore(state.scoreInput).itemCount, 2);
  assert.equal(calculateLoadScore(state.scoreInput).tokensUsed, 55);
  assertEstimateExplanation(state, "Estimate: item sizes are estimated.");

  // A later measured report replaces estimates and counts each surviving identity once.
  const reported = new Map([
    [skillId, { ...observed(skillId, 26, 10), resident: true }],
    [
      firstToolId,
      { ...observed(firstToolId, 20), loaded: false, inContext: false },
    ],
    [secondToolId, { ...observed(secondToolId, 30), loaded: false }],
  ]);
  state = applyUsageContext(
    state,
    { basis: "reported", items: order.map((id) => reported.get(id)) },
    midSession(870),
  );
  assert.equal(state.context.available.tokens, 925);
  assert.equal(state.usageBasis, "reported");
  assert.equal(state.contextBasis, "free-space");
  assert.equal(state.estimate, false);
  assert.equal(state.scoreInput.items.length, 2);
  assert.equal(calculateLoadScore(state.scoreInput).itemCount, 2);
  assert.equal(calculateLoadScore(state.scoreInput).tokensUsed, 56);
  assertEstimateExplanation(state, null);
  return state;
}

test("same-named skill and server tools keep independent measurement history", () => {
  const forward = runHistory([skillId, firstToolId, secondToolId]);
  const reordered = runHistory([secondToolId, skillId, firstToolId]);
  assert.deepEqual(forward.context.available, reordered.context.available);
  assert.deepEqual(
    {
      ...forward.scoreInput,
      items: [...forward.scoreInput.items].sort((a, b) => a.tokens - b.tokens),
    },
    {
      ...reordered.scoreInput,
      items: [...reordered.scoreInput.items].sort(
        (a, b) => a.tokens - b.tokens,
      ),
    },
  );
  assert.deepEqual(
    forward.items.map((item) => item.id).sort(),
    reordered.items.map((item) => item.id).sort(),
  );
});

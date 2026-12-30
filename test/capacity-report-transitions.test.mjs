import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  observeAdapterUsageContext,
  startAdapterUsageContext,
} from "../packages/adapters/src/adapter-context-observations.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function syntheticAdapter(reports) {
  const pending = [...reports];
  let calls = 0;
  return {
    adapter: {
      agent: "claude-code",
      openPicker: unsupported,
      contextSize: {
        supported: true,
        async use() {
          calls += 1;
          assert.ok(pending.length > 0, "unexpected context measurement");
          return pending.shift();
        },
      },
      rounds: unsupported,
      pinning: unsupported,
      reload: unsupported,
      presence: unsupported,
    },
    getCalls: () => calls,
  };
}

function assertCalculatedScore(observation) {
  return calculateLoadScore(observation.score.input);
}

test("context reporting loss falls back to the supplied window and recovers on unload", async () => {
  const { adapter, getCalls } = syntheticAdapter([
    { totalWindow: null, freeSpace: null },
    { totalWindow: 128_000, freeSpace: 70_000 },
    { totalWindow: null, freeSpace: null },
    { totalWindow: 128_000, freeSpace: 68_000 },
  ]);
  const userSetting = 128_000;

  const started = await startAdapterUsageContext({ adapter, userSetting });
  assert.equal(started.state.context.available.basis, "user-setting");
  assert.equal(started.state.context.available.tokens, userSetting);
  assert.equal(started.estimates.capacityEstimate, true);
  assert.equal(assertCalculatedScore(started).contextCapacity, userSetting);
  assert.equal(getCalls(), 1);

  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    userSetting,
    observation: {
      events: [
        {
          kind: "skill",
          name: "field-guide",
          event: "loaded",
          text: "x".repeat(400),
        },
      ],
    },
  });
  assert.equal(loaded.state.context.available.basis, "free-space");
  assert.equal(loaded.state.context.available.tokens, 70_000);
  assert.equal(loaded.score.input.freeContext, 70_000);
  assert.equal(loaded.estimates.usageEstimate, true);
  assert.equal(loaded.estimates.capacityEstimate, false);
  assert.equal(assertCalculatedScore(loaded).contextCapacity, 70_000);
  assert.equal(getCalls(), 2);

  const chatOnly = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    userSetting,
    observation: { events: [] },
  });
  assert.equal(chatOnly.measured, false);
  assert.equal(chatOnly.report, null);
  assert.equal(chatOnly.state, loaded.state);
  assert.deepEqual(
    assertCalculatedScore(chatOnly),
    assertCalculatedScore(loaded),
  );
  assert.equal(getCalls(), 2);

  const reportingLost = await observeAdapterUsageContext({
    state: chatOnly.state,
    adapter,
    phase: "mid-session",
    userSetting,
    observation: {
      events: [
        {
          kind: "skill",
          name: "field-guide",
          event: "instructions-read",
          text: "y".repeat(1_200),
        },
      ],
    },
  });
  assert.equal(reportingLost.measured, true);
  assert.deepEqual(reportingLost.report, {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(reportingLost.state.context.available.basis, "user-setting");
  assert.equal(reportingLost.state.context.available.tokens, userSetting);
  assert.equal(reportingLost.estimates.usageEstimate, true);
  assert.equal(reportingLost.estimates.capacityEstimate, true);
  assert.equal(reportingLost.estimates.anyEstimate, true);
  assert.equal(
    assertCalculatedScore(reportingLost).contextCapacity,
    userSetting,
  );
  assert.equal(getCalls(), 3);

  const recovered = await observeAdapterUsageContext({
    state: reportingLost.state,
    adapter,
    phase: "mid-session",
    userSetting,
    observation: {
      events: [
        {
          kind: "skill",
          name: "field-guide",
          event: "unloaded",
          text: "",
        },
      ],
    },
  });
  assert.equal(recovered.measured, true);
  assert.deepEqual(recovered.report, {
    totalWindow: 128_000,
    freeSpace: 68_000,
  });
  assert.equal(recovered.state.context.available.basis, "free-space");
  assert.equal(recovered.score.input.freeContext, 68_000);
  assert.equal(recovered.score.input.items.length, 1);
  assert.equal(recovered.score.input.items[0].resident, true);
  assert.equal(recovered.score.input.items[0].tokens, 300);
  assert.equal(recovered.score.input.items[0].residentTokens, 300);
  assert.equal(recovered.estimates.usageEstimate, true);
  assert.equal(recovered.estimates.capacityEstimate, false);
  assert.equal(assertCalculatedScore(recovered).contextCapacity, 68_300);
  assert.equal(getCalls(), 4);
});

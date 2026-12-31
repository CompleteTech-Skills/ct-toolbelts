import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";

const startMeasure = (totalWindow = 100_000, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});
const midMeasure = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

test("separates measured tokens from current size after a skill expands", () => {
  const initial = startUsageContext(startMeasure());
  const measured = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 400,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
      ],
    },
    midMeasure(50_000),
  );
  const expanded = applyUsageContext(
    measured,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_600,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
      ],
    },
    midMeasure(50_000),
  );

  const [checkpoint] = diagnoseUsageCheckpoints([expanded]).checkpoints;
  assert.equal(checkpoint.capacityTokens, 50_400);
  assert.equal(checkpoint.estimate, false);
  assert.deepEqual(checkpoint.items, [
    {
      id: '["skill","guide"]',
      kind: "skill",
      status: "measured-resident",
      measuredTokens: 400,
      currentTokens: 1_600,
      currentInContext: true,
      released: false,
    },
  ]);
});

test("keeps an unloaded resident in capacity and marks post-measurement arrivals", () => {
  const state = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "retained",
          tokens: 700,
          loaded: false,
          resident: true,
          residentTokens: 700,
          inContext: false,
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "new",
          tokens: 300,
          loaded: true,
          resident: false,
          inContext: true,
        },
      ],
    },
    midMeasure(9_300),
  );

  const [checkpoint] = diagnoseUsageCheckpoints([state]).checkpoints;
  assert.equal(checkpoint.capacityTokens, 10_000);
  assert.deepEqual(
    checkpoint.items.map(
      ({ status, measuredTokens, currentTokens, released }) => ({
        status,
        measuredTokens,
        currentTokens,
        released,
      }),
    ),
    [
      {
        status: "measured-resident",
        measuredTokens: 700,
        currentTokens: 700,
        released: true,
      },
      {
        status: "arrived-after-measurement",
        measuredTokens: null,
        currentTokens: 300,
        released: false,
      },
    ],
  );
});

test("does not treat an unseen tool definition as a measured resident", () => {
  const state = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "code",
          name: "lookup",
          tokens: 500,
          loaded: true,
          resident: false,
          definitionInContext: false,
        },
      ],
    },
    midMeasure(9_000),
  );

  const [checkpoint] = diagnoseUsageCheckpoints([state]).checkpoints;
  assert.equal(checkpoint.items[0].status, "definition-not-in-context");
  assert.equal(checkpoint.items[0].measuredTokens, null);
});

test("uses refreshed free space and its resident snapshot for each checkpoint", () => {
  const one = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midMeasure(9_000),
  );
  const two = applyUsageContext(
    one,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
        {
          kind: "skill",
          name: "arrived",
          tokens: 500,
          loaded: true,
          resident: false,
          inContext: true,
        },
      ],
    },
    midMeasure(7_500),
  );

  assert.deepEqual(
    diagnoseUsageCheckpoints([one, two]).checkpoints.map(
      ({ capacityTokens }) => capacityTokens,
    ),
    [10_000, 8_500],
  );
});

test("labels a user setting estimate when no measurement exists", () => {
  const state = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  });

  const [checkpoint] = diagnoseUsageCheckpoints([state]).checkpoints;
  assert.equal(checkpoint.capacityTokens, 80_000);
  assert.equal(checkpoint.capacityBasis, "user-setting");
  assert.equal(checkpoint.estimate, true);
  assert.equal(checkpoint.score.display, "0");
  assert.deepEqual(checkpoint.items, []);
});

test("output contains item identities and numbers but no item text", () => {
  const state = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      events: [
        {
          kind: "skill",
          name: "secret-name",
          event: "loaded",
          text: "private instruction payload",
        },
      ],
    },
    midMeasure(99_990),
  );
  const output = JSON.stringify(diagnoseUsageCheckpoints([state]));
  assert.equal(output.includes("private instruction payload"), false);
});

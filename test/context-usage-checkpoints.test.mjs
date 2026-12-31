import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { toLoadScoreInput } from "../packages/core/src/available-context.ts";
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

test("history distinguishes missing, explicitly absent, and retained residents", () => {
  const measured = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "alpha",
          name: "search",
          tokens: 400,
          loaded: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "beta",
          name: "search",
          tokens: 600,
          loaded: true,
          resident: true,
        },
      ],
    },
    midMeasure(9_000),
  );
  const missing = {
    ...measured,
    items: measured.items.filter((item) => item.serverId !== "alpha"),
  };
  const explicitFalse = {
    ...measured,
    items: measured.items.map((item) =>
      item.serverId === "beta" ? { ...item, inContext: false } : item,
    ),
  };
  const report = diagnoseUsageCheckpoints([measured, missing, explicitFalse]);
  const alphaId = '["tool","alpha","search"]';
  const betaId = '["tool","beta","search"]';

  assert.deepEqual(
    report.history.map(({ checkpointIndex, items }) => ({
      checkpointIndex,
      items: items.map(({ id, presence, measuredTokens, capacityTokens }) => ({
        id,
        presence,
        measuredTokens,
        capacityTokens,
      })),
    })),
    [
      {
        checkpointIndex: 0,
        items: [
          {
            id: alphaId,
            presence: "present-in-context",
            measuredTokens: 400,
            capacityTokens: 400,
          },
          {
            id: betaId,
            presence: "present-in-context",
            measuredTokens: 600,
            capacityTokens: 600,
          },
        ],
      },
      {
        checkpointIndex: 1,
        items: [
          {
            id: alphaId,
            presence: "absent",
            measuredTokens: 400,
            capacityTokens: 400,
          },
          {
            id: betaId,
            presence: "present-in-context",
            measuredTokens: 600,
            capacityTokens: 600,
          },
        ],
      },
      {
        checkpointIndex: 2,
        items: [
          {
            id: alphaId,
            presence: "present-in-context",
            measuredTokens: 400,
            capacityTokens: 400,
          },
          {
            id: betaId,
            presence: "present-out-of-context",
            measuredTokens: 600,
            capacityTokens: 600,
          },
        ],
      },
    ],
  );
});

test("history follows remeasurement, returning sizes, and estimated capacity", () => {
  const initial = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 500,
          loaded: true,
          resident: true,
        },
      ],
    },
    midMeasure(9_000),
  );
  const absentContext = {
    ...initial.context,
    available: { tokens: 8_000, basis: "free-space", estimate: false },
    items: [],
    measurement: { freeSpace: 8_000, residentItems: [] },
  };
  const absentAndRemeasured = {
    ...initial,
    context: absentContext,
    items: [],
    scoreInput: toLoadScoreInput(absentContext),
  };
  const returned = applyUsageContext(
    absentAndRemeasured,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 900,
          loaded: true,
          resident: true,
          residentTokens: 900,
        },
      ],
    },
    midMeasure(7_000),
  );
  const estimated = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 20_000,
  });
  const report = diagnoseUsageCheckpoints([
    initial,
    absentAndRemeasured,
    returned,
    estimated,
  ]);

  assert.deepEqual(
    report.history.map(({ items }) =>
      items.map(({ presence, measuredTokens, capacityTokens }) => ({
        presence,
        measuredTokens,
        capacityTokens,
      })),
    ),
    [
      [
        {
          presence: "present-in-context",
          measuredTokens: 500,
          capacityTokens: 500,
        },
      ],
      [{ presence: "absent", measuredTokens: 500, capacityTokens: 0 }],
      [
        {
          presence: "present-in-context",
          measuredTokens: 900,
          capacityTokens: 900,
        },
      ],
      [{ presence: "absent", measuredTokens: 900, capacityTokens: 0 }],
    ],
  );
  assert.deepEqual(
    report.checkpoints.map(({ capacityTokens, score }) => [
      capacityTokens,
      score.contextCapacity,
    ]),
    [
      [9_500, 9_500],
      [8_000, 8_000],
      [7_900, 7_900],
      [20_000, 20_000],
    ],
  );
  assert.equal(report.checkpoints[3].estimate, true);
});

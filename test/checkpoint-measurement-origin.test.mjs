import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  updateUsageContextSetting,
} from "../packages/core/src/usage-context-bridge.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";
import { traceCheckpointMeasurementOrigins } from "../packages/core/src/checkpoint-measurement-origin.ts";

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

const skill = (name, tokens, extra = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: true,
  residentTokens: tokens,
  ...extra,
});

const tool = (serverId, name, tokens, extra = {}) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  resident: true,
  residentTokens: tokens,
  ...extra,
});

function assertUnchangedCheckpoints(states, report) {
  const baseline = diagnoseUsageCheckpoints(states);
  assert.deepEqual(report.checkpoints, baseline.checkpoints);
  assert.equal(report.history.length, baseline.history.length);
  for (let i = 0; i < baseline.history.length; i++) {
    assert.equal(
      report.history[i].checkpointIndex,
      baseline.history[i].checkpointIndex,
    );
    assert.equal(
      report.history[i].residentTokens,
      baseline.history[i].residentTokens,
    );
    assert.equal(
      report.history[i].items.length,
      baseline.history[i].items.length,
    );
    for (let j = 0; j < baseline.history[i].items.length; j++) {
      const actual = report.history[i].items[j];
      const expected = baseline.history[i].items[j];
      assert.equal(actual.id, expected.id);
      assert.equal(actual.kind, expected.kind);
      assert.equal(actual.presence, expected.presence);
      assert.equal(actual.measuredTokens, expected.measuredTokens);
      assert.equal(actual.capacityTokens, expected.capacityTokens);
    }
  }
}

test("rejects invalid inputs without side effects", () => {
  const s0 = startUsageContext(startMeasure());
  assert.throws(() => traceCheckpointMeasurementOrigins(null, []), TypeError);
  assert.throws(() => traceCheckpointMeasurementOrigins([s0], null), TypeError);
  assert.throws(() => traceCheckpointMeasurementOrigins([s0], []), RangeError);
  assert.throws(
    () => traceCheckpointMeasurementOrigins([s0], [true, false]),
    RangeError,
  );
  assert.throws(
    () => traceCheckpointMeasurementOrigins([s0], ["yes"]),
    TypeError,
  );
});

test("handles empty sequence", () => {
  const report = traceCheckpointMeasurementOrigins([], []);
  assert.deepEqual(report, { checkpoints: [], history: [] });
});

test("advances origin checkpoint for identical readings taken twice when flagged fresh", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("guide", 400)] },
    midMeasure(50_000),
  );
  const s1 = applyUsageContext(
    s0,
    { basis: "reported", items: [skill("guide", 400)] },
    midMeasure(50_000),
  );
  const states = [s0, s1];
  const report = traceCheckpointMeasurementOrigins(states, [true, true]);

  assertUnchangedCheckpoints(states, report);
  assert.equal(report.history[0].freshMeasurement, true);
  assert.equal(report.history[1].freshMeasurement, true);
  assert.deepEqual(report.history[0].items[0], {
    id: '["skill","guide"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 400,
    capacityTokens: 400,
    originCheckpoint: 0,
    contributesToCapacity: true,
    omittingFreshMeasurements: 0,
  });
  assert.deepEqual(report.history[1].items[0], {
    id: '["skill","guide"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 400,
    capacityTokens: 400,
    originCheckpoint: 1,
    contributesToCapacity: true,
    omittingFreshMeasurements: 0,
  });
});

test("keeps original checkpoint across repeated stale snapshots", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("guide", 400)] },
    midMeasure(50_000),
  );
  // Reuse the same snapshot / measurement while flagging fresh = false.
  const s1 = applyUsageContext(
    s0,
    {
      basis: "reported",
      items: [skill("guide", 900, { residentTokens: 400 })],
    },
    midMeasure(50_000),
  );
  const s2 = s1;
  const states = [s0, s1, s2];
  const report = traceCheckpointMeasurementOrigins(states, [
    true,
    false,
    false,
  ]);

  assertUnchangedCheckpoints(states, report);
  assert.equal(report.history[0].freshMeasurement, true);
  assert.equal(report.history[1].freshMeasurement, false);
  assert.equal(report.history[2].freshMeasurement, false);
  for (const row of report.history) {
    assert.equal(row.items[0].originCheckpoint, 0);
    assert.equal(row.items[0].contributesToCapacity, true);
    assert.equal(row.items[0].omittingFreshMeasurements, 0);
  }
});

test("keeps unknown provenance when the sequence begins with reused evidence", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("seed", 300)] },
    midMeasure(40_000),
  );
  // Fresh measurement that omits "seed" and introduces "other".
  const s1 = applyUsageContext(
    s0,
    {
      basis: "reported",
      items: [
        skill("seed", 300, { loaded: false, inContext: false }),
        skill("other", 200),
      ],
    },
    midMeasure(40_000),
  );
  // Fresh measurement where "seed" is omitted because a new item triggers a
  // new context measurement snapshot after "seed" left context.
  const s2 = applyUsageContext(
    s1,
    {
      basis: "reported",
      items: [
        skill("seed", 300, { loaded: false, inContext: false }),
        skill("other", 250),
      ],
    },
    midMeasure(40_000),
  );
  // Fresh measurement where "seed" returns to context (not yet in measurement).
  const s3 = applyUsageContext(
    s2,
    {
      basis: "reported",
      items: [skill("seed", 350), skill("other", 250)],
    },
    midMeasure(39_800),
  );

  const states = [s0, s1, s2, s3];
  const report = traceCheckpointMeasurementOrigins(states, [
    false,
    true,
    true,
    true,
  ]);

  assertUnchangedCheckpoints(states, report);

  const seedAt = (idx) =>
    report.history[idx].items.find((item) => item.id === '["skill","seed"]');

  assert.equal(seedAt(0).originCheckpoint, null);
  assert.equal(seedAt(0).contributesToCapacity, true);
  assert.equal(seedAt(0).omittingFreshMeasurements, 0);

  // s1 is a fresh measurement built from s0's context; seed was still in s0.context.items
  // during s1's transition so s1's measurement still included seed (fresh origin = 1).
  assert.equal(seedAt(1).originCheckpoint, 1);
  assert.equal(seedAt(1).contributesToCapacity, true);
  assert.equal(seedAt(1).omittingFreshMeasurements, 0);

  // s2 omits seed from measurement.
  assert.equal(seedAt(2).originCheckpoint, 1);
  assert.equal(seedAt(2).contributesToCapacity, false);
  assert.equal(seedAt(2).omittingFreshMeasurements, 1);

  // s3 brings seed back into context; seed was absent from s2.context.items so it is
  // not yet in s3's measurement snapshot.
  assert.equal(seedAt(3).originCheckpoint, 1);
  assert.equal(seedAt(3).contributesToCapacity, false);
  assert.equal(seedAt(3).omittingFreshMeasurements, 2);
});

test("keeps unknown provenance across omitting fresh measurement before any fresh reading", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("seed", 300)] },
    midMeasure(40_000),
  );
  // Build a state directly with no "seed" in measurement.residentItems to simulate
  // a fresh measurement that omits "seed" immediately after reused evidence.
  const s1 = {
    ...s0,
    context: {
      ...s0.context,
      available: { tokens: 40_000, basis: "free-space", estimate: false },
      measurement: {
        freeSpace: 40_000,
        residentItems: [],
      },
    },
    scoreInput: {
      items: [],
      freeContext: 40_000,
    },
  };
  const states = [s0, s1];
  const report = traceCheckpointMeasurementOrigins(states, [false, true]);

  assertUnchangedCheckpoints(states, report);
  assert.deepEqual(report.history[0].items[0], {
    id: '["skill","seed"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 300,
    capacityTokens: 300,
    originCheckpoint: null,
    contributesToCapacity: true,
    omittingFreshMeasurements: 0,
  });
  assert.deepEqual(report.history[1].items[0], {
    id: '["skill","seed"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 300,
    capacityTokens: 0,
    originCheckpoint: null,
    contributesToCapacity: false,
    omittingFreshMeasurements: 1,
  });
});

test("distinguishes a measured zero from absence", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("zero", 0)] },
    midMeasure(25_000),
  );
  const s1 = applyUsageContext(
    s0,
    {
      basis: "reported",
      items: [skill("zero", 0, { loaded: false, inContext: false })],
    },
    midMeasure(25_000),
  );
  const s2 = applyUsageContext(
    s1,
    {
      basis: "reported",
      items: [
        skill("zero", 0, { loaded: false, inContext: false }),
        skill("peer", 100),
      ],
    },
    midMeasure(24_900),
  );
  const states = [s0, s1, s2];
  const report = traceCheckpointMeasurementOrigins(states, [true, true, true]);

  assertUnchangedCheckpoints(states, report);
  // s0: measured zero is present in measurement and contributes to capacity.
  assert.deepEqual(report.history[0].items[0], {
    id: '["skill","zero"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 0,
    capacityTokens: 0,
    originCheckpoint: 0,
    contributesToCapacity: true,
    omittingFreshMeasurements: 0,
  });
  // s1: still in measurement snapshot (released during s1).
  assert.equal(report.history[1].items[0].contributesToCapacity, true);
  assert.equal(report.history[1].items[0].originCheckpoint, 1);
  assert.equal(report.history[1].items[0].omittingFreshMeasurements, 0);
  // s2: absent from measurement, even though measuredTokens and capacityTokens are both 0.
  assert.deepEqual(report.history[2].items[0], {
    id: '["skill","zero"]',
    kind: "skill",
    presence: "present-out-of-context",
    measuredTokens: 0,
    capacityTokens: 0,
    originCheckpoint: 1,
    contributesToCapacity: false,
    omittingFreshMeasurements: 1,
  });
});

test("handles replacement by a user estimate without counting it as an omitting fresh measurement", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("guide", 500)] },
    midMeasure(30_000),
  );
  const s1 = updateUsageContextSetting(s0, 80_000);
  const states = [s0, s1];
  const report = traceCheckpointMeasurementOrigins(states, [true, true]);

  assertUnchangedCheckpoints(states, report);
  assert.equal(report.checkpoints[1].capacityBasis, "user-setting");
  assert.equal(report.checkpoints[1].capacityTokens, 80_000);
  assert.equal(report.checkpoints[1].estimate, true);
  assert.equal(report.history[1].freshMeasurement, false);
  assert.deepEqual(report.history[1].items[0], {
    id: '["skill","guide"]',
    kind: "skill",
    presence: "present-in-context",
    measuredTokens: 500,
    capacityTokens: 0,
    originCheckpoint: 0,
    contributesToCapacity: false,
    omittingFreshMeasurements: 0,
  });
});

test("tracks a released item returning after two omitting fresh measurements", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    { basis: "reported", items: [skill("alpha", 600)] },
    midMeasure(40_000),
  );
  // Release alpha: still resident during s1's measurement snapshot.
  const s1 = applyUsageContext(
    s0,
    {
      basis: "reported",
      items: [skill("alpha", 600, { loaded: false, inContext: false })],
    },
    midMeasure(40_000),
  );
  // Fresh measurement 1 omitting alpha (peer change forces a new reading).
  const s2 = applyUsageContext(
    s1,
    {
      basis: "reported",
      items: [
        skill("alpha", 600, { loaded: false, inContext: false }),
        skill("peer", 100),
      ],
    },
    midMeasure(40_500),
  );
  // Fresh measurement 2 omitting alpha.
  const s3 = applyUsageContext(
    s2,
    {
      basis: "reported",
      items: [
        skill("alpha", 600, { loaded: false, inContext: false }),
        skill("peer", 200),
      ],
    },
    midMeasure(40_400),
  );
  // Alpha re-enters context (arrives after s3, measured on s5).
  const s4 = applyUsageContext(
    s3,
    {
      basis: "reported",
      items: [
        skill("alpha", 750, { loaded: true, inContext: true }),
        skill("peer", 200),
      ],
    },
    midMeasure(40_400),
  );
  // Fresh measurement including alpha again (peer update triggers snapshot).
  const s5 = applyUsageContext(
    s4,
    {
      basis: "reported",
      items: [
        skill("alpha", 750, { loaded: true, inContext: true }),
        skill("peer", 250),
      ],
    },
    midMeasure(39_600),
  );

  const states = [s0, s1, s2, s3, s4, s5];
  const report = traceCheckpointMeasurementOrigins(states, [
    true,
    true,
    true,
    true,
    false,
    true,
  ]);

  assertUnchangedCheckpoints(states, report);

  const alphaAt = (idx) =>
    report.history[idx].items.find((item) => item.id === '["skill","alpha"]');

  const summary = report.history.map((h) => {
    const alpha = alphaAt(h.checkpointIndex);
    return {
      idx: h.checkpointIndex,
      origin: alpha.originCheckpoint,
      contributes: alpha.contributesToCapacity,
      omitted: alpha.omittingFreshMeasurements,
      measured: alpha.measuredTokens,
      cap: alpha.capacityTokens,
    };
  });

  assert.deepEqual(summary, [
    {
      idx: 0,
      origin: 0,
      contributes: true,
      omitted: 0,
      measured: 600,
      cap: 600,
    },
    {
      idx: 1,
      origin: 1,
      contributes: true,
      omitted: 0,
      measured: 600,
      cap: 600,
    },
    {
      idx: 2,
      origin: 1,
      contributes: false,
      omitted: 1,
      measured: 600,
      cap: 0,
    },
    {
      idx: 3,
      origin: 1,
      contributes: false,
      omitted: 2,
      measured: 600,
      cap: 0,
    },
    {
      idx: 4,
      origin: 1,
      contributes: false,
      omitted: 2,
      measured: 600,
      cap: 0,
    },
    {
      idx: 5,
      origin: 5,
      contributes: true,
      omitted: 0,
      measured: 750,
      cap: 750,
    },
  ]);
});

test("excludes hidden tool definitions from capacity contribution", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        tool("docs", "search", 450, { definitionInContext: true }),
        {
          kind: "tool",
          serverId: "docs",
          name: "hidden-only",
          tokens: 300,
          loaded: true,
          resident: false,
          inContext: false,
          definitionInContext: false,
        },
      ],
    },
    midMeasure(30_000),
  );
  // Hide "search" definition as well.
  const s1 = applyUsageContext(
    s0,
    {
      basis: "reported",
      items: [
        tool("docs", "search", 450, { definitionInContext: false }),
        {
          kind: "tool",
          serverId: "docs",
          name: "hidden-only",
          tokens: 300,
          loaded: true,
          resident: false,
          inContext: false,
          definitionInContext: false,
        },
      ],
    },
    midMeasure(30_000),
  );
  // Next fresh measurement omits "search" because its definition is hidden.
  const s2 = applyUsageContext(
    s1,
    {
      basis: "reported",
      items: [
        tool("docs", "search", 450, { definitionInContext: false }),
        {
          kind: "tool",
          serverId: "docs",
          name: "hidden-only",
          tokens: 300,
          loaded: true,
          resident: false,
          inContext: false,
          definitionInContext: false,
        },
        skill("peer", 100),
      ],
    },
    midMeasure(30_350),
  );

  const states = [s0, s1, s2];
  const report = traceCheckpointMeasurementOrigins(states, [true, true, true]);

  assertUnchangedCheckpoints(states, report);

  // hidden-only never enters history because it was never measured resident.
  for (const row of report.history) {
    assert.equal(
      row.items.some((item) => item.id === '["tool","docs","hidden-only"]'),
      false,
    );
  }
  const searchAt = (idx) =>
    report.history[idx].items.find(
      (item) => item.id === '["tool","docs","search"]',
    );
  assert.equal(searchAt(0).originCheckpoint, 0);
  assert.equal(searchAt(0).contributesToCapacity, true);
  assert.equal(searchAt(0).omittingFreshMeasurements, 0);

  assert.equal(searchAt(2).originCheckpoint, 1);
  assert.equal(searchAt(2).contributesToCapacity, false);
  assert.equal(searchAt(2).omittingFreshMeasurements, 1);
  assert.equal(searchAt(2).measuredTokens, 450);
  assert.equal(searchAt(2).capacityTokens, 0);
});

test("returns no item text or tool server fields in output", () => {
  const s0 = applyUsageContext(
    startUsageContext(startMeasure()),
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "secret-server",
          name: "secret-tool-text",
          tokens: 120,
          loaded: true,
          resident: true,
          residentTokens: 120,
        },
      ],
    },
    midMeasure(10_000),
  );
  const report = traceCheckpointMeasurementOrigins([s0], [true]);
  const item = report.history[0].items[0];
  assert.deepEqual(Object.keys(item).sort(), [
    "capacityTokens",
    "contributesToCapacity",
    "id",
    "kind",
    "measuredTokens",
    "omittingFreshMeasurements",
    "originCheckpoint",
    "presence",
  ]);
  assert.equal("name" in item, false);
  assert.equal("serverId" in item, false);
});

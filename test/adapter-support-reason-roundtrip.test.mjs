import assert from "node:assert/strict";
import test from "node:test";
import {
  ADAPTER_AGENT_IDS,
  ADAPTER_CAPABILITIES,
  compareAdapterSupportSummaries,
  summarizeAdapterSupport,
} from "../packages/core/src/adapter-support-summary.ts";

function makeFailingSupport(capability) {
  if (capability === "pinning") {
    return {
      supported: true,
      use: {
        async select() {
          assert.fail("pinning.use.select must not be invoked");
        },
        async deliver() {
          assert.fail("pinning.use.deliver must not be invoked");
        },
      },
    };
  }
  if (capability === "rounds") {
    return {
      supported: true,
      use() {
        assert.fail("rounds.use must not be invoked");
      },
    };
  }
  return {
    supported: true,
    async use() {
      assert.fail(`${capability}.use must not be invoked`);
    },
  };
}

function makeFailingAdapter(agent, overrides = {}) {
  const adapter = { agent };
  for (const capability of ADAPTER_CAPABILITIES) {
    adapter[capability] = makeFailingSupport(capability);
  }
  return { ...adapter, ...overrides };
}

function assertSummaryImmutable(summary) {
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.capabilities), true);
  assert.equal(Object.isFrozen(summary.available), true);
  assert.equal(Object.isFrozen(summary.unavailable), true);
  assert.equal(Object.isFrozen(summary.reasons), true);
  for (const capability of ADAPTER_CAPABILITIES) {
    assert.equal(Object.isFrozen(summary.capabilities[capability]), true);
  }
  for (const entry of summary.reasons) {
    assert.equal(Object.isFrozen(entry), true);
  }
}

function assertComparisonImmutable(comparison, before, after) {
  assert.equal(Object.isFrozen(comparison), true);
  assert.equal(Object.isFrozen(comparison.changes), true);
  assert.equal(Object.isFrozen(comparison.unchanged), true);
  assert.equal(Object.isFrozen(comparison.entries), true);
  for (const capability of ADAPTER_CAPABILITIES) {
    const entry = comparison.entries[capability];
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.before), true);
    assert.equal(Object.isFrozen(entry.after), true);
    assert.notEqual(entry.before, before.capabilities[capability]);
    assert.notEqual(entry.after, after.capabilities[capability]);
  }
}

test("round-trips support observation across all six capability positions", () => {
  for (let index = 0; index < ADAPTER_CAPABILITIES.length; index += 1) {
    const rotateCapability = ADAPTER_CAPABILITIES[index];
    const reviseCapability =
      ADAPTER_CAPABILITIES[(index + 1) % ADAPTER_CAPABILITIES.length];
    const agent = ADAPTER_AGENT_IDS[index % ADAPTER_AGENT_IDS.length];

    const reasonV1 = `${reviseCapability}: initial unsupported reason  `;
    const reasonV2 = `${reviseCapability}: revised unsupported reason`;
    const rotateReason = `${rotateCapability}: temporarily unsupported`;

    const adapter = makeFailingAdapter(agent, {
      [reviseCapability]: { supported: false, reason: reasonV1 },
    });

    const first = summarizeAdapterSupport(adapter);
    assertSummaryImmutable(first);
    assert.equal(first.agent, agent);
    assert.equal(first.available.length, 5);
    assert.equal(first.unavailable.length, 1);
    assert.deepEqual(first.unavailable, [reviseCapability]);
    assert.deepEqual(first.reasons, [
      { capability: reviseCapability, reason: reasonV1 },
    ]);

    // Observation 2: rotate one available capability to unsupported and revise the second.
    adapter[rotateCapability] = { supported: false, reason: rotateReason };
    adapter[reviseCapability] = { supported: false, reason: reasonV2 };

    const second = summarizeAdapterSupport(adapter);
    assertSummaryImmutable(second);

    // Earlier snapshot remains unchanged after fixture replacement.
    assert.equal(first.capabilities[rotateCapability].supported, true);
    assert.equal(first.capabilities[rotateCapability].reason, null);
    assert.equal(first.capabilities[reviseCapability].supported, false);
    assert.equal(first.capabilities[reviseCapability].reason, reasonV1);
    assert.deepEqual(first.unavailable, [reviseCapability]);
    assert.deepEqual(first.reasons, [
      { capability: reviseCapability, reason: reasonV1 },
    ]);

    // Second snapshot records both unsupported capabilities with their own reasons.
    assert.equal(second.available.length, 4);
    assert.equal(second.unavailable.length, 2);
    const expectedUnavailable = ADAPTER_CAPABILITIES.filter(
      (cap) => cap === rotateCapability || cap === reviseCapability,
    );
    const expectedSecondReasons = expectedUnavailable.map((cap) => ({
      capability: cap,
      reason: cap === rotateCapability ? rotateReason : reasonV2,
    }));
    assert.deepEqual(second.unavailable, expectedUnavailable);
    assert.deepEqual(second.reasons, expectedSecondReasons);

    // Observation 3: restore the first observation on the same fake adapter.
    adapter[rotateCapability] = makeFailingSupport(rotateCapability);
    adapter[reviseCapability] = { supported: false, reason: reasonV1 };

    const third = summarizeAdapterSupport(adapter);
    assertSummaryImmutable(third);

    // Second snapshot remains unchanged after restoring the fixture.
    assert.equal(second.capabilities[rotateCapability].supported, false);
    assert.equal(second.capabilities[rotateCapability].reason, rotateReason);
    assert.equal(second.capabilities[reviseCapability].supported, false);
    assert.equal(second.capabilities[reviseCapability].reason, reasonV2);
    assert.deepEqual(second.reasons, expectedSecondReasons);

    // Third snapshot matches the first observation.
    assert.deepEqual(third, first);

    const expectedChangedOrder = ADAPTER_CAPABILITIES.filter(
      (cap) => cap === rotateCapability || cap === reviseCapability,
    );
    const expectedUnchangedOrder = ADAPTER_CAPABILITIES.filter(
      (cap) => cap !== rotateCapability && cap !== reviseCapability,
    );

    // Forward comparison 1 -> 2 and reverse comparison 3 -> 2.
    for (const [before, after] of [
      [first, second],
      [third, second],
    ]) {
      const comparison = compareAdapterSupportSummaries(before, after);
      assertComparisonImmutable(comparison, before, after);
      assert.equal(comparison.agentChanged, false);
      assert.equal(comparison.beforeAgent, agent);
      assert.equal(comparison.afterAgent, agent);
      assert.equal(comparison.hasChanges, true);
      assert.deepEqual(comparison.unchanged, expectedUnchangedOrder);
      assert.deepEqual(
        comparison.changes.map((entry) => ({
          capability: entry.capability,
          change: entry.change,
        })),
        expectedChangedOrder.map((cap) => ({
          capability: cap,
          change:
            cap === rotateCapability ? "became-unavailable" : "reason-changed",
        })),
      );
      assert.equal(comparison.entries[rotateCapability].before.supported, true);
      assert.equal(
        comparison.entries[rotateCapability].after.reason,
        rotateReason,
      );
      assert.equal(
        comparison.entries[reviseCapability].before.reason,
        reasonV1,
      );
      assert.equal(comparison.entries[reviseCapability].after.reason, reasonV2);
    }

    // Forward comparison 2 -> 3 and reverse comparison 2 -> 1.
    for (const [before, after] of [
      [second, third],
      [second, first],
    ]) {
      const comparison = compareAdapterSupportSummaries(before, after);
      assertComparisonImmutable(comparison, before, after);
      assert.equal(comparison.agentChanged, false);
      assert.equal(comparison.beforeAgent, agent);
      assert.equal(comparison.afterAgent, agent);
      assert.equal(comparison.hasChanges, true);
      assert.deepEqual(comparison.unchanged, expectedUnchangedOrder);
      assert.deepEqual(
        comparison.changes.map((entry) => ({
          capability: entry.capability,
          change: entry.change,
        })),
        expectedChangedOrder.map((cap) => ({
          capability: cap,
          change:
            cap === rotateCapability ? "became-available" : "reason-changed",
        })),
      );
      assert.equal(
        comparison.entries[rotateCapability].before.reason,
        rotateReason,
      );
      assert.equal(comparison.entries[rotateCapability].after.supported, true);
      assert.equal(
        comparison.entries[reviseCapability].before.reason,
        reasonV2,
      );
      assert.equal(comparison.entries[reviseCapability].after.reason, reasonV1);
    }

    // Endpoint comparisons 1 -> 3 and 3 -> 1 show no net change.
    for (const [before, after] of [
      [first, third],
      [third, first],
    ]) {
      const endpoint = compareAdapterSupportSummaries(before, after);
      assertComparisonImmutable(endpoint, before, after);
      assert.equal(endpoint.agentChanged, false);
      assert.equal(endpoint.beforeAgent, agent);
      assert.equal(endpoint.afterAgent, agent);
      assert.equal(endpoint.hasChanges, false);
      assert.deepEqual(endpoint.changes, []);
      assert.deepEqual(endpoint.unchanged, ADAPTER_CAPABILITIES);
    }
  }
});

test("distinguishes agent changes from capability changes across summaries", () => {
  const sameCapsClaude = summarizeAdapterSupport(
    makeFailingAdapter("claude-code", {
      contextSize: { supported: false, reason: "window hidden" },
    }),
  );
  const sameCapsCodex = summarizeAdapterSupport(
    makeFailingAdapter("codex", {
      contextSize: { supported: false, reason: "window hidden" },
    }),
  );
  const revisedCapsClaude = summarizeAdapterSupport(
    makeFailingAdapter("claude-code", {
      contextSize: { supported: false, reason: "window unavailable" },
    }),
  );
  const revisedCapsCodex = summarizeAdapterSupport(
    makeFailingAdapter("codex", {
      contextSize: { supported: false, reason: "window unavailable" },
    }),
  );

  // Agent change only: agentChanged is true, capability changes list is empty.
  const agentOnly = compareAdapterSupportSummaries(
    sameCapsClaude,
    sameCapsCodex,
  );
  assert.equal(agentOnly.agentChanged, true);
  assert.equal(agentOnly.beforeAgent, "claude-code");
  assert.equal(agentOnly.afterAgent, "codex");
  assert.equal(agentOnly.hasChanges, true);
  assert.deepEqual(agentOnly.changes, []);
  assert.deepEqual(agentOnly.unchanged, ADAPTER_CAPABILITIES);

  // Capability change only: agentChanged is false, capability change is reported.
  const capabilityOnly = compareAdapterSupportSummaries(
    sameCapsClaude,
    revisedCapsClaude,
  );
  assert.equal(capabilityOnly.agentChanged, false);
  assert.equal(capabilityOnly.beforeAgent, "claude-code");
  assert.equal(capabilityOnly.afterAgent, "claude-code");
  assert.equal(capabilityOnly.hasChanges, true);
  assert.deepEqual(
    capabilityOnly.changes.map((entry) => ({
      capability: entry.capability,
      change: entry.change,
    })),
    [{ capability: "contextSize", change: "reason-changed" }],
  );

  // Both agent and capability change: both flags and change entries are populated.
  const bothChanged = compareAdapterSupportSummaries(
    sameCapsClaude,
    revisedCapsCodex,
  );
  assert.equal(bothChanged.agentChanged, true);
  assert.equal(bothChanged.beforeAgent, "claude-code");
  assert.equal(bothChanged.afterAgent, "codex");
  assert.equal(bothChanged.hasChanges, true);
  assert.deepEqual(
    bothChanged.changes.map((entry) => ({
      capability: entry.capability,
      change: entry.change,
    })),
    [{ capability: "contextSize", change: "reason-changed" }],
  );
});

test("keeps reasons attached to the right capability when availability counts stay constant", () => {
  const adapter = makeFailingAdapter("antigravity", {
    openPicker: { supported: false, reason: "picker disabled" },
    presence: { supported: false, reason: "presence v1" },
  });

  const first = summarizeAdapterSupport(adapter);

  // Revise a reason while keeping available/unavailable counts at 4/2.
  adapter.presence = { supported: false, reason: "presence v2" };
  const second = summarizeAdapterSupport(adapter);

  assert.equal(first.available.length, 4);
  assert.equal(second.available.length, 4);
  assert.equal(first.unavailable.length, 2);
  assert.equal(second.unavailable.length, 2);
  assert.deepEqual(first.reasons, [
    { capability: "openPicker", reason: "picker disabled" },
    { capability: "presence", reason: "presence v1" },
  ]);
  assert.deepEqual(second.reasons, [
    { capability: "openPicker", reason: "picker disabled" },
    { capability: "presence", reason: "presence v2" },
  ]);

  const reasonOnly = compareAdapterSupportSummaries(first, second);
  assert.equal(reasonOnly.entries.openPicker.change, "unchanged");
  assert.equal(reasonOnly.entries.presence.change, "reason-changed");
  assert.equal(reasonOnly.entries.presence.before.reason, "presence v1");
  assert.equal(reasonOnly.entries.presence.after.reason, "presence v2");

  // Swap which capability is unsupported while keeping available/unavailable counts at 4/2.
  adapter.openPicker = makeFailingSupport("openPicker");
  adapter.reload = { supported: false, reason: "reload disabled" };
  const third = summarizeAdapterSupport(adapter);

  assert.equal(third.available.length, 4);
  assert.equal(third.unavailable.length, 2);
  assert.deepEqual(third.reasons, [
    { capability: "reload", reason: "reload disabled" },
    { capability: "presence", reason: "presence v2" },
  ]);

  // Earlier snapshots still retain their original capability-to-reason pairing.
  assert.deepEqual(first.reasons, [
    { capability: "openPicker", reason: "picker disabled" },
    { capability: "presence", reason: "presence v1" },
  ]);
  assert.deepEqual(second.reasons, [
    { capability: "openPicker", reason: "picker disabled" },
    { capability: "presence", reason: "presence v2" },
  ]);

  const swapped = compareAdapterSupportSummaries(second, third);
  assert.equal(swapped.agentChanged, false);
  assert.equal(swapped.hasChanges, true);
  assert.deepEqual(
    swapped.changes.map((entry) => ({
      capability: entry.capability,
      change: entry.change,
    })),
    [
      { capability: "openPicker", change: "became-available" },
      { capability: "reload", change: "became-unavailable" },
    ],
  );
  assert.equal(swapped.entries.openPicker.before.reason, "picker disabled");
  assert.equal(swapped.entries.openPicker.after.reason, null);
  assert.equal(swapped.entries.reload.before.reason, null);
  assert.equal(swapped.entries.reload.after.reason, "reload disabled");
  assert.equal(swapped.entries.presence.change, "unchanged");
  assert.equal(swapped.entries.presence.before.reason, "presence v2");
  assert.equal(swapped.entries.presence.after.reason, "presence v2");
});

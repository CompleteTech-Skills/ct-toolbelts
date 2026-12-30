import assert from "node:assert/strict";
import test from "node:test";
import {
  ADAPTER_AGENT_IDS,
  ADAPTER_CAPABILITIES,
  compareAdapterSupportSummaries,
  summarizeAdapterSupport,
} from "../packages/core/src/adapter-support-summary.ts";

function makeCountingAdapter(agent, overrides = {}) {
  const counts = {
    openPicker: 0,
    contextSize: 0,
    rounds: 0,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  };

  const adapter = {
    agent,
    openPicker: {
      supported: true,
      async use() {
        counts.openPicker += 1;
        return "opened";
      },
    },
    contextSize: {
      supported: true,
      async use() {
        counts.contextSize += 1;
        return { totalWindow: 1000, freeSpace: 500 };
      },
    },
    rounds: {
      supported: true,
      use() {
        counts.rounds += 1;
        return () => {};
      },
    },
    pinning: {
      supported: true,
      use: {
        async select() {
          counts.pinningSelect += 1;
          return { by: "server" };
        },
        async deliver() {
          counts.pinningDeliver += 1;
        },
      },
    },
    reload: {
      supported: true,
      async use() {
        counts.reload += 1;
        return "reloaded";
      },
    },
    presence: {
      supported: true,
      async use() {
        counts.presence += 1;
        return "present";
      },
    },
    ...overrides,
  };

  return { adapter, counts };
}

function zeroCounts() {
  return {
    openPicker: 0,
    contextSize: 0,
    rounds: 0,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  };
}

test("summarizes all four agent identifiers without invoking any capability", () => {
  assert.deepEqual(ADAPTER_AGENT_IDS, [
    "claude-code",
    "codex",
    "antigravity",
    "pi",
  ]);
  assert.deepEqual(ADAPTER_CAPABILITIES, [
    "openPicker",
    "contextSize",
    "rounds",
    "pinning",
    "reload",
    "presence",
  ]);

  for (const agent of ADAPTER_AGENT_IDS) {
    const { adapter, counts } = makeCountingAdapter(agent);
    const summary = summarizeAdapterSupport(adapter);

    assert.equal(summary.agent, agent);
    assert.deepEqual(summary.available, ADAPTER_CAPABILITIES);
    assert.deepEqual(summary.unavailable, []);
    assert.deepEqual(summary.reasons, []);
    assert.deepEqual(counts, zeroCounts());

    for (const capability of ADAPTER_CAPABILITIES) {
      assert.deepEqual(summary.capabilities[capability], {
        capability,
        supported: true,
        status: "available",
        queried: false,
        reason: null,
      });
    }
  }
});

test("distinguishes unsupported context and presence from unqueried supported operations", () => {
  const reasonContext = "Host does not expose token window  ";
  const reasonPresence = "No human-presence signal available";
  const { adapter: unsupportedAdapter, counts: unsupportedCounts } =
    makeCountingAdapter("codex", {
      contextSize: { supported: false, reason: reasonContext },
      presence: { supported: false, reason: reasonPresence },
    });
  const { adapter: supportedAdapter, counts: supportedCounts } =
    makeCountingAdapter("codex");

  const unsupportedSummary = summarizeAdapterSupport(unsupportedAdapter);
  const supportedSummary = summarizeAdapterSupport(supportedAdapter);

  assert.deepEqual(unsupportedSummary.capabilities.contextSize, {
    capability: "contextSize",
    supported: false,
    status: "unsupported",
    queried: false,
    reason: reasonContext,
  });
  assert.deepEqual(unsupportedSummary.capabilities.presence, {
    capability: "presence",
    supported: false,
    status: "unsupported",
    queried: false,
    reason: reasonPresence,
  });

  assert.deepEqual(supportedSummary.capabilities.contextSize, {
    capability: "contextSize",
    supported: true,
    status: "available",
    queried: false,
    reason: null,
  });
  assert.deepEqual(supportedSummary.capabilities.presence, {
    capability: "presence",
    supported: true,
    status: "available",
    queried: false,
    reason: null,
  });

  assert.deepEqual(unsupportedCounts, zeroCounts());
  assert.deepEqual(supportedCounts, zeroCounts());
});

test("handles mixed support and preserves repeated reasons verbatim", () => {
  const sharedReason = "not available in headless fixture";
  const reloadReason = "Reload requires a new session";
  const { adapter, counts } = makeCountingAdapter("pi", {
    openPicker: { supported: false, reason: sharedReason },
    pinning: { supported: false, reason: sharedReason },
    reload: { supported: false, reason: reloadReason },
  });

  const summary = summarizeAdapterSupport(adapter);

  assert.deepEqual(summary.available, ["contextSize", "rounds", "presence"]);
  assert.deepEqual(summary.unavailable, ["openPicker", "pinning", "reload"]);
  assert.deepEqual(summary.reasons, [
    { capability: "openPicker", reason: sharedReason },
    { capability: "pinning", reason: sharedReason },
    { capability: "reload", reason: reloadReason },
  ]);
  assert.deepEqual(counts, zeroCounts());
});

test("retains independent frozen snapshots unaffected by later adapter mutation", () => {
  const { adapter, counts } = makeCountingAdapter("antigravity", {
    reload: { supported: false, reason: "initial reason" },
  });

  const first = summarizeAdapterSupport(adapter);
  adapter.reload = { supported: true, use: async () => "reloaded" };
  adapter.presence = { supported: false, reason: "changed after snapshot" };
  const second = summarizeAdapterSupport(adapter);

  assert.equal(first.capabilities.reload.supported, false);
  assert.equal(first.capabilities.reload.reason, "initial reason");
  assert.equal(first.capabilities.presence.supported, true);

  assert.equal(second.capabilities.reload.supported, true);
  assert.equal(second.capabilities.reload.reason, null);
  assert.equal(second.capabilities.presence.supported, false);
  assert.equal(second.capabilities.presence.reason, "changed after snapshot");

  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.capabilities), true);
  assert.equal(Object.isFrozen(first.capabilities.reload), true);
  assert.equal(Object.isFrozen(first.available), true);
  assert.equal(Object.isFrozen(first.unavailable), true);
  assert.equal(Object.isFrozen(first.reasons), true);
  assert.equal(Object.isFrozen(first.reasons[0]), true);
  assert.deepEqual(counts, zeroCounts());
});

test("compares two fixture sessions after reopening", () => {
  const before = summarizeAdapterSupport(
    makeCountingAdapter("claude-code", {
      openPicker: { supported: false, reason: "headless" },
      contextSize: { supported: false, reason: "not exposed" },
      reload: { supported: false, reason: "old reason" },
    }).adapter,
  );
  const after = summarizeAdapterSupport(
    makeCountingAdapter("claude-code", {
      openPicker: { supported: true, use: async () => "link-shown" },
      contextSize: { supported: false, reason: "not exposed" },
      reload: { supported: false, reason: "new reason" },
      presence: { supported: false, reason: "detached" },
    }).adapter,
  );

  const comparison = compareAdapterSupportSummaries(before, after);

  assert.equal(comparison.agentChanged, false);
  assert.equal(comparison.beforeAgent, "claude-code");
  assert.equal(comparison.afterAgent, "claude-code");
  assert.equal(comparison.hasChanges, true);
  assert.deepEqual(comparison.unchanged, ["contextSize", "rounds", "pinning"]);
  assert.deepEqual(
    comparison.changes.map((entry) => ({
      capability: entry.capability,
      change: entry.change,
    })),
    [
      { capability: "openPicker", change: "became-available" },
      { capability: "reload", change: "reason-changed" },
      { capability: "presence", change: "became-unavailable" },
    ],
  );
  assert.equal(comparison.entries.contextSize.change, "unchanged");
  assert.equal(comparison.entries.reload.before.reason, "old reason");
  assert.equal(comparison.entries.reload.after.reason, "new reason");
  assert.equal(Object.isFrozen(comparison), true);
  assert.equal(Object.isFrozen(comparison.changes), true);
  assert.equal(Object.isFrozen(comparison.entries), true);
  assert.notEqual(comparison.entries.reload.before, before.capabilities.reload);
  assert.notEqual(comparison.entries.reload.after, after.capabilities.reload);
});

test("reports no changes when two fixture sessions declare identical support", () => {
  const first = summarizeAdapterSupport(
    makeCountingAdapter("codex", {
      presence: { supported: false, reason: "no tty" },
    }).adapter,
  );
  const second = summarizeAdapterSupport(
    makeCountingAdapter("codex", {
      presence: { supported: false, reason: "no tty" },
    }).adapter,
  );

  const comparison = compareAdapterSupportSummaries(first, second);

  assert.equal(comparison.hasChanges, false);
  assert.equal(comparison.agentChanged, false);
  assert.deepEqual(comparison.changes, []);
  assert.deepEqual(comparison.unchanged, ADAPTER_CAPABILITIES);
});

test("detects agent identifier change across sessions", () => {
  const before = summarizeAdapterSupport(makeCountingAdapter("codex").adapter);
  const after = summarizeAdapterSupport(makeCountingAdapter("pi").adapter);

  const comparison = compareAdapterSupportSummaries(before, after);

  assert.equal(comparison.agentChanged, true);
  assert.equal(comparison.hasChanges, true);
  assert.equal(comparison.beforeAgent, "codex");
  assert.equal(comparison.afterAgent, "pi");
  assert.deepEqual(comparison.changes, []);
});

test("reads each Support property once and rejects malformed declarations", () => {
  const { adapter } = makeCountingAdapter("claude-code");
  let reads = 0;
  Object.defineProperty(adapter, "contextSize", {
    enumerable: true,
    get() {
      reads += 1;
      return { supported: false, reason: "getter reason" };
    },
  });

  const summary = summarizeAdapterSupport(adapter);
  assert.equal(reads, 1);
  assert.equal(summary.capabilities.contextSize.reason, "getter reason");

  assert.throws(() => summarizeAdapterSupport(null), TypeError);
  assert.throws(
    () => summarizeAdapterSupport(makeCountingAdapter("unknown-agent").adapter),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeAdapterSupport(
        makeCountingAdapter("pi", {
          openPicker: { supported: false, reason: "   " },
        }).adapter,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeAdapterSupport(
        makeCountingAdapter("pi", {
          pinning: { supported: true, use: { select: () => {} } },
        }).adapter,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeAdapterSupport(
        makeCountingAdapter("pi", {
          reload: { supported: true, use: "not-a-function" },
        }).adapter,
      ),
    TypeError,
  );
});

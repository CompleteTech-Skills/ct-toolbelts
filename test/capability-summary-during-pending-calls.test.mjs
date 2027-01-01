import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import {
  createDeferred,
  openPickerWithOutcome,
} from "../packages/adapters/src/adapter-picker-outcomes.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";
import {
  ADAPTER_CAPABILITIES,
  compareAdapterSupportSummaries,
  summarizeAdapterSupport,
} from "../packages/core/src/adapter-support-summary.ts";

function createCountingAdapter(agent, overrides = {}) {
  const counts = {
    openPicker: 0,
    contextSize: 0,
    rounds: 0,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  };
  const listeners = new Set();
  const serverPins = [];
  const pinWrites = [];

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
        return { totalWindow: 100_000, freeSpace: 50_000 };
      },
    },
    rounds: {
      supported: true,
      use(listener) {
        counts.rounds += 1;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    pinning: {
      supported: true,
      use: {
        async select() {
          counts.pinningSelect += 1;
          return { by: "server" };
        },
        async deliver(pin, destination) {
          counts.pinningDeliver += 1;
          pinWrites.push({ by: destination.by });
          serverPins.push({ ...pin });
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

  return {
    adapter,
    counts,
    emit(sessionId) {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    listenerCount() {
      return listeners.size;
    },
    inspectServerPins: async () => serverPins.map((pin) => ({ ...pin })),
    inspectPinWrites: async () => pinWrites.map((write) => ({ ...write })),
  };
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

test("describing support during pending context and picker calls triggers no extra operation", async () => {
  const contextDeferred = createDeferred();
  const pickerDeferred = createDeferred();
  const pinningReason = "pinning disabled in this fixture";
  const reloadReason = "reload requires a new session";
  const presenceReason = "no person signal available";
  const pickerUrl = "http://127.0.0.1:4401/picker";

  const fixture = createCountingAdapter("claude-code", {
    contextSize: {
      supported: true,
      use() {
        fixture.counts.contextSize += 1;
        return contextDeferred.promise;
      },
    },
    openPicker: {
      supported: true,
      use() {
        fixture.counts.openPicker += 1;
        return pickerDeferred.promise;
      },
    },
    pinning: { supported: false, reason: pinningReason },
    reload: { supported: false, reason: reloadReason },
    presence: { supported: false, reason: presenceReason },
  });

  const before = summarizeAdapterSupport(fixture.adapter);
  assert.deepEqual(fixture.counts, zeroCounts());
  assert.deepEqual(before.available, ["openPicker", "contextSize", "rounds"]);
  assert.deepEqual(before.unavailable, ["pinning", "reload", "presence"]);
  assert.deepEqual(before.reasons, [
    { capability: "pinning", reason: pinningReason },
    { capability: "reload", reason: reloadReason },
    { capability: "presence", reason: presenceReason },
  ]);

  const received = [];
  const unsubscribe = fixture.adapter.rounds.use((event) => {
    received.push(event);
  });
  assert.equal(received.length, 0);
  assert.equal(fixture.listenerCount(), 1);

  const pendingContext = readContext(fixture.adapter);
  const pendingPicker = openPickerWithOutcome(fixture.adapter, pickerUrl);

  assert.deepEqual(fixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  });

  const whilePending = summarizeAdapterSupport(fixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(before, whilePending).hasChanges,
    false,
  );
  assert.deepEqual(fixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  });
  for (const capability of ADAPTER_CAPABILITIES) {
    assert.equal(whilePending.capabilities[capability].queried, false);
  }

  fixture.emit("session-pending");
  assert.deepEqual(received, [{ sessionId: "session-pending" }]);

  // Resolve in reverse order: picker first, then context.
  pickerDeferred.resolve("link-shown");
  assert.deepEqual(await pendingPicker, {
    status: "link-shown",
    url: pickerUrl,
  });

  const afterPicker = summarizeAdapterSupport(fixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(before, afterPicker).hasChanges,
    false,
  );
  assert.deepEqual(fixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  });

  fixture.emit("session-after-picker");
  assert.deepEqual(received, [
    { sessionId: "session-pending" },
    { sessionId: "session-after-picker" },
  ]);

  const contextReport = { totalWindow: 128_000, freeSpace: 64_000 };
  contextDeferred.resolve(contextReport);
  assert.deepEqual(await pendingContext, contextReport);

  const afterContext = summarizeAdapterSupport(fixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(before, afterContext).hasChanges,
    false,
  );
  assert.deepEqual(afterContext.reasons, [
    { capability: "pinning", reason: pinningReason },
    { capability: "reload", reason: reloadReason },
    { capability: "presence", reason: presenceReason },
  ]);

  unsubscribe();
  assert.equal(fixture.listenerCount(), 0);
  fixture.emit("session-after-unsubscribe");
  assert.deepEqual(received, [
    { sessionId: "session-pending" },
    { sessionId: "session-after-picker" },
  ]);

  const afterCleanup = summarizeAdapterSupport(fixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(before, afterCleanup).hasChanges,
    false,
  );
  assert.deepEqual(fixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  });
});

test("rejected supported calls remain distinct from declared lack of support", async () => {
  const contextDeferred = createDeferred();
  const pickerDeferred = createDeferred();
  const presenceDeferred = createDeferred();
  const pinningReason = "pinning not supported by host";
  const reloadReason = "reload not supported by host";
  const pickerUrl = "http://127.0.0.1:4402/picker";

  const failingFixture = createCountingAdapter("codex", {
    contextSize: {
      supported: true,
      use() {
        failingFixture.counts.contextSize += 1;
        return contextDeferred.promise;
      },
    },
    openPicker: {
      supported: true,
      use() {
        failingFixture.counts.openPicker += 1;
        return pickerDeferred.promise;
      },
    },
    presence: {
      supported: true,
      use() {
        failingFixture.counts.presence += 1;
        return presenceDeferred.promise;
      },
    },
    pinning: { supported: false, reason: pinningReason },
    reload: { supported: false, reason: reloadReason },
  });

  const unsupportedFixture = createCountingAdapter("codex", {
    contextSize: { supported: false, reason: "context window unavailable" },
    openPicker: { supported: false, reason: "picker unavailable" },
    presence: { supported: false, reason: "presence unavailable" },
    pinning: { supported: false, reason: pinningReason },
    reload: { supported: false, reason: reloadReason },
  });

  const failingBefore = summarizeAdapterSupport(failingFixture.adapter);
  const unsupportedBefore = summarizeAdapterSupport(unsupportedFixture.adapter);
  assert.deepEqual(failingFixture.counts, zeroCounts());
  assert.deepEqual(unsupportedFixture.counts, zeroCounts());

  const received = [];
  const unsubscribe = failingFixture.adapter.rounds.use((event) => {
    received.push(event);
  });

  const pendingContext = readContext(failingFixture.adapter);
  const pendingPicker = openPickerWithOutcome(
    failingFixture.adapter,
    pickerUrl,
  );
  const pendingPresence = personIsPresent(failingFixture.adapter);

  const failingWhilePending = summarizeAdapterSupport(failingFixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(failingBefore, failingWhilePending)
      .hasChanges,
    false,
  );

  // Reject in reverse order: presence, picker, then context.
  presenceDeferred.reject(new Error("presence check failed"));
  assert.equal(await pendingPresence, false);

  pickerDeferred.reject(new Error("picker launch failed"));
  await assert.rejects(pendingPicker, /picker launch failed/);

  contextDeferred.reject(new Error("context read failed"));
  await assert.rejects(pendingContext, /context read failed/);

  failingFixture.emit("session-after-rejections");
  assert.deepEqual(received, [{ sessionId: "session-after-rejections" }]);
  unsubscribe();

  const failingAfter = summarizeAdapterSupport(failingFixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(failingBefore, failingAfter).hasChanges,
    false,
  );
  assert.deepEqual(failingAfter.available, [
    "openPicker",
    "contextSize",
    "rounds",
    "presence",
  ]);
  assert.deepEqual(failingAfter.unavailable, ["pinning", "reload"]);
  assert.deepEqual(failingAfter.reasons, [
    { capability: "pinning", reason: pinningReason },
    { capability: "reload", reason: reloadReason },
  ]);
  assert.deepEqual(failingFixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 1,
  });

  // Contrast with declared lack of support: no calls made and explicit reasons reported.
  assert.deepEqual(await readContext(unsupportedFixture.adapter), {
    totalWindow: null,
    freeSpace: null,
  });
  assert.deepEqual(
    await openPickerWithOutcome(unsupportedFixture.adapter, pickerUrl),
    { status: "unsupported", reason: "picker unavailable" },
  );
  assert.equal(await personIsPresent(unsupportedFixture.adapter), false);

  const unsupportedAfter = summarizeAdapterSupport(unsupportedFixture.adapter);
  assert.equal(
    compareAdapterSupportSummaries(unsupportedBefore, unsupportedAfter)
      .hasChanges,
    false,
  );
  assert.deepEqual(unsupportedAfter.unavailable, [
    "openPicker",
    "contextSize",
    "pinning",
    "reload",
    "presence",
  ]);
  assert.deepEqual(unsupportedFixture.counts, zeroCounts());

  const diff = compareAdapterSupportSummaries(failingAfter, unsupportedAfter);
  assert.equal(diff.hasChanges, true);
  assert.deepEqual(
    diff.changes.map((entry) => ({
      capability: entry.capability,
      change: entry.change,
    })),
    [
      { capability: "openPicker", change: "became-unavailable" },
      { capability: "contextSize", change: "became-unavailable" },
      { capability: "presence", change: "became-unavailable" },
    ],
  );
});

test("shared adapter test kit and support summaries preserve counts and reasons across capability sets", async () => {
  const partialFixture = createCountingAdapter("antigravity", {
    openPicker: { supported: false, reason: "headless antigravity fixture" },
    pinning: { supported: false, reason: "pinning not wired" },
    reload: { supported: false, reason: "reload unsupported" },
    presence: { supported: false, reason: "presence unsupported" },
  });
  const fullFixture = createCountingAdapter("pi");

  for (const [fixture, expectedAvailable, expectedReasons] of [
    [
      partialFixture,
      ["contextSize", "rounds"],
      [
        { capability: "openPicker", reason: "headless antigravity fixture" },
        { capability: "pinning", reason: "pinning not wired" },
        { capability: "reload", reason: "reload unsupported" },
        { capability: "presence", reason: "presence unsupported" },
      ],
    ],
    [fullFixture, ADAPTER_CAPABILITIES, []],
  ]) {
    const before = summarizeAdapterSupport(fixture.adapter);
    assert.deepEqual(fixture.counts, zeroCounts());
    assert.deepEqual(before.available, expectedAvailable);
    assert.deepEqual(before.reasons, expectedReasons);

    const problems = await checkAdapter(fixture.adapter, {
      endRound: () => fixture.emit("kit-round"),
      inspectServerPins: fixture.inspectServerPins,
      inspectPinWrites: fixture.inspectPinWrites,
    });
    assert.deepEqual(problems, []);

    const countsAfterKit = { ...fixture.counts };
    const after = summarizeAdapterSupport(fixture.adapter);
    assert.deepEqual(fixture.counts, countsAfterKit);
    assert.equal(
      compareAdapterSupportSummaries(before, after).hasChanges,
      false,
    );
    assert.deepEqual(after.reasons, expectedReasons);
    assert.equal(Object.isFrozen(before), true);
    assert.equal(Object.isFrozen(after), true);
  }

  assert.deepEqual(partialFixture.counts, {
    openPicker: 0,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 0,
    pinningDeliver: 0,
    reload: 0,
    presence: 0,
  });
  assert.deepEqual(fullFixture.counts, {
    openPicker: 1,
    contextSize: 1,
    rounds: 1,
    pinningSelect: 1,
    pinningDeliver: 1,
    reload: 1,
    presence: 1,
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createTimerRecorder() {
  let calls = 0;
  let cleared = 0;
  let lastMs;
  let callback;
  const startTimer = (cb, ms) => {
    calls += 1;
    lastMs = ms;
    callback = cb;
    return () => {
      cleared += 1;
    };
  };
  return {
    startTimer,
    get calls() {
      return calls;
    },
    get cleared() {
      return cleared;
    },
    get lastMs() {
      return lastMs;
    },
    fire() {
      assert.equal(typeof callback, "function", "expected timer callback");
      callback();
    },
  };
}

function progressMatchesResult(progress, result) {
  assert.equal(progress.length, result.found.length + result.skipped.length);

  const seenSources = new Set();
  const foundBySource = new Map();
  const skippedBySource = new Map();

  for (const event of progress) {
    assert.equal(
      seenSources.has(event.source),
      false,
      `duplicate progress event for ${event.source}`,
    );
    seenSources.add(event.source);
    if (event.status === "found") {
      foundBySource.set(event.source, {
        source: event.source,
        results: event.results,
        more: event.more,
      });
    } else {
      assert.equal(event.status, "skipped");
      const entry = {
        source: event.source,
        reason: event.reason,
        message: event.message,
      };
      if (event.retryAt !== undefined) {
        entry.retryAt = event.retryAt;
      }
      skippedBySource.set(event.source, entry);
    }
  }

  assert.equal(foundBySource.size, result.found.length);
  for (const found of result.found) {
    assert.deepEqual(foundBySource.get(found.source), found);
  }

  assert.equal(skippedBySource.size, result.skipped.length);
  for (const skipped of result.skipped) {
    assert.deepEqual(skippedBySource.get(skipped.source), skipped);
  }
}

function buildRoster(failPosition) {
  const roles = ["rejected-answer", "empty-success", "pending-timeout"];
  const orderedRoles = [...roles];
  orderedRoles.splice(failPosition, 0, "copy-fail");

  const mode = { value: "fault" };
  const calls = [];
  const pendingSignals = [];
  const pendingDeferreds = [];

  const sources = orderedRoles.map((role) => ({
    source: role,
    search(input, signal) {
      const snapshot = {
        token: input.token,
        query: input.query,
        page: input.page,
      };
      calls.push({ role, ref: input, snapshot, signal, mode: mode.value });

      // Mutate this source's received copy to prove siblings are isolated.
      input.token = `mutated-by-${role}`;
      input.query = `corrupted-${role}`;
      input.page = 999;

      if (mode.value === "follow-up") {
        return Promise.resolve({
          ok: true,
          results: [{ role, token: snapshot.token }],
          more: false,
        });
      }

      if (role === "copy-fail") {
        return Promise.resolve({
          ok: true,
          results: [{ role, token: snapshot.token }],
          more: false,
        });
      }

      if (role === "rejected-answer") {
        return Promise.resolve({
          ok: false,
          kind: "offline",
          message: "synthetic private offline detail",
        });
      }

      if (role === "empty-success") {
        return Promise.resolve({
          ok: true,
          results: [],
          more: false,
        });
      }

      pendingSignals.push(signal);
      const wait = deferred();
      pendingDeferreds.push(wait);
      return wait.promise;
    },
  }));

  return {
    sources,
    orderedRoles,
    mode,
    calls,
    pendingSignals,
    pendingDeferreds,
  };
}

function createCopyTracker(original, failInvocation, prefix = "copy") {
  let invocations = 0;
  const issued = [];

  const copyInput = (input) => {
    invocations += 1;
    assert.equal(input, original);
    if (invocations === failInvocation) {
      issued.push({ invocation: invocations, failed: true });
      throw new Error(`private copy failure at invocation ${invocations}`);
    }
    const token = `${prefix}-${invocations}`;
    const copy = {
      query: input.query,
      page: input.page,
      token,
    };
    issued.push({ invocation: invocations, failed: false, token, ref: copy });
    return copy;
  };

  return {
    copyInput,
    get invocations() {
      return invocations;
    },
    issued,
  };
}

test("attributes a single copyInput failure across every roster position and recovers on follow-up", async (t) => {
  for (let failPosition = 0; failPosition < 4; failPosition += 1) {
    await t.test(`copy failure at position ${failPosition}`, async () => {
      const original = {
        query: "tool-search",
        page: 1,
        token: "original-token",
      };
      const roster = buildRoster(failPosition);
      const failInvocation = failPosition + 1;
      const copyTracker = createCopyTracker(original, failInvocation, "fault");
      const faultTimer = createTimerRecorder();
      const faultProgress = [];

      const faultPromise = searchAllSources(roster.sources, original, {
        timeLimitMs: 50,
        startTimer: faultTimer.startTimer,
        copyInput: copyTracker.copyInput,
        onSource(outcome) {
          faultProgress.push(outcome);
        },
      });

      // Allow resolved promises (rejected-answer and empty-success) to settle
      // before triggering the deterministic timeout for pending-timeout.
      await Promise.resolve();
      await Promise.resolve();
      faultTimer.fire();

      const faultResult = await faultPromise;

      assert.equal(copyTracker.invocations, 4);
      assert.equal(faultTimer.calls, 1);
      assert.equal(faultTimer.lastMs, 50);
      assert.equal(faultTimer.cleared, 1);
      assert.deepEqual(original, {
        query: "tool-search",
        page: 1,
        token: "original-token",
      });

      // Verify the failed copy never dispatched copy-fail with a neighbor's input.
      assert.equal(
        roster.calls.filter((call) => call.role === "copy-fail").length,
        0,
      );
      assert.equal(roster.calls.length, 3);

      // Verify the other three sources received distinct references and tokens.
      const seenRefs = new Set([original]);
      const seenTokens = new Set([original.token]);
      for (const call of roster.calls) {
        assert.equal(seenRefs.has(call.ref), false);
        assert.equal(seenTokens.has(call.snapshot.token), false);
        seenRefs.add(call.ref);
        seenTokens.add(call.snapshot.token);
        assert.equal(call.snapshot.query, "tool-search");
        assert.equal(call.snapshot.page, 1);
      }

      // Verify each successful copy matches the exact position it was issued for.
      const expectedDispatches = roster.orderedRoles
        .map((role, index) => ({ role, invocation: index + 1 }))
        .filter((entry) => entry.role !== "copy-fail");

      for (const entry of expectedDispatches) {
        const issued = copyTracker.issued[entry.invocation - 1];
        const call = roster.calls.find((c) => c.role === entry.role);
        assert.equal(issued.failed, false);
        assert.equal(call.ref, issued.ref);
        assert.equal(call.snapshot.token, issued.token);
      }

      // Pending source was aborted on timeout.
      assert.equal(roster.pendingSignals.length, 1);
      assert.equal(roster.pendingSignals[0].aborted, true);

      // Final outcomes separate dispatch failure, rejected answer, empty success, and timeout.
      assert.deepEqual(faultResult.found, [
        { source: "empty-success", results: [], more: false },
      ]);
      const expectedSkipped = roster.orderedRoles
        .filter((role) => role !== "empty-success")
        .map((role) => {
          if (role === "copy-fail") {
            return {
              source: "copy-fail",
              reason: "error",
              message: "Source search failed.",
            };
          }
          if (role === "rejected-answer") {
            return {
              source: "rejected-answer",
              reason: "offline",
              message: "Source is offline.",
            };
          }
          return {
            source: "pending-timeout",
            reason: "timeout",
            message: "Source search timed out.",
          };
        });
      assert.deepEqual(faultResult.skipped, expectedSkipped);
      progressMatchesResult(faultProgress, faultResult);

      // Run the exact same roster in a successful follow-up and check timer cleanup.
      roster.mode.value = "follow-up";
      const followUpCopies = createCopyTracker(original, -1, "follow-up");
      const followUpTimer = createTimerRecorder();
      const followUpProgress = [];

      const followUpResult = await searchAllSources(roster.sources, original, {
        timeLimitMs: 50,
        startTimer: followUpTimer.startTimer,
        copyInput: followUpCopies.copyInput,
        onSource(outcome) {
          followUpProgress.push(outcome);
        },
      });

      assert.equal(followUpCopies.invocations, 4);
      assert.equal(followUpTimer.calls, 1);
      assert.equal(followUpTimer.lastMs, 50);
      assert.equal(followUpTimer.cleared, 1);
      assert.deepEqual(original, {
        query: "tool-search",
        page: 1,
        token: "original-token",
      });

      const followUpCalls = roster.calls.filter((c) => c.mode === "follow-up");
      assert.equal(followUpCalls.length, 4);
      for (const call of followUpCalls) {
        assert.equal(seenRefs.has(call.ref), false);
        assert.equal(seenTokens.has(call.snapshot.token), false);
        seenRefs.add(call.ref);
        seenTokens.add(call.snapshot.token);
      }

      assert.deepEqual(followUpResult.skipped, []);
      assert.deepEqual(
        followUpResult.found,
        roster.orderedRoles.map((role, index) => ({
          source: role,
          results: [{ role, token: `follow-up-${index + 1}` }],
          more: false,
        })),
      );
      progressMatchesResult(followUpProgress, followUpResult);
    });
  }
});

test("separates undispatched copyInput failure from dispatched promise rejection", async () => {
  const original = { query: "reject-check", page: 2, token: "base" };
  const copyTracker = createCopyTracker(original, 1);
  const timer = createTimerRecorder();
  const progress = [];
  const calls = [];
  const pending = deferred();

  const sources = [
    {
      source: "copy-fail",
      search(input) {
        calls.push({ source: "copy-fail", token: input.token });
        return Promise.resolve({ ok: true, results: ["must-not-run"] });
      },
    },
    {
      source: "promise-reject",
      search(input) {
        calls.push({ source: "promise-reject", token: input.token });
        return Promise.reject(new Error("synthetic dispatch rejection"));
      },
    },
    {
      source: "empty-success",
      search(input) {
        calls.push({ source: "empty-success", token: input.token });
        return Promise.resolve({ ok: true, results: [] });
      },
    },
    {
      source: "pending-timeout",
      search(input, signal) {
        calls.push({
          source: "pending-timeout",
          token: input.token,
          aborted: () => signal.aborted,
        });
        return pending.promise;
      },
    },
  ];

  const promise = searchAllSources(sources, original, {
    timeLimitMs: 40,
    startTimer: timer.startTimer,
    copyInput: copyTracker.copyInput,
    onSource(outcome) {
      progress.push(outcome);
    },
  });

  await Promise.resolve();
  await Promise.resolve();
  timer.fire();

  const result = await promise;

  assert.equal(copyTracker.invocations, 4);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(
    calls.map((c) => c.source),
    ["promise-reject", "empty-success", "pending-timeout"],
  );
  assert.deepEqual(
    calls.map((c) => c.token),
    ["copy-2", "copy-3", "copy-4"],
  );
  assert.equal(calls[2].aborted(), true);

  assert.deepEqual(result.found, [
    { source: "empty-success", results: [], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "copy-fail",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "promise-reject",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "pending-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  progressMatchesResult(progress, result);
});

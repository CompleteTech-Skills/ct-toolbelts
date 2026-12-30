import assert from "node:assert/strict";
import test from "node:test";
import { checkPairedAdapterSessions } from "../packages/adapters/src/adapter-paired-session-kit.ts";

const unsupported = {
  supported: false,
  reason: "not provided by this adapter",
};

function makePair({
  sharedListeners = false,
  sharedContext = false,
  unsupportedRounds = false,
  unsupportedContext = false,
  nonIdempotentUnsubscribe = false,
} = {}) {
  const listeners = new Set();
  let sharedReport = { totalWindow: null, freeSpace: null };
  function make(label) {
    let report = { totalWindow: null, freeSpace: null };
    const ownListeners = new Set();
    const adapter = {
      agent: "claude-code",
      rounds: unsupportedRounds
        ? unsupported
        : {
            supported: true,
            use(listener) {
              const target = sharedListeners ? listeners : ownListeners;
              target.add(listener);
              let subscribed = true;
              return () => {
                if (nonIdempotentUnsubscribe && !subscribed)
                  throw new Error("listener already removed");
                subscribed = false;
                target.delete(listener);
              };
            },
          },
      contextSize: unsupportedContext
        ? unsupported
        : {
            supported: true,
            async use() {
              return sharedContext ? sharedReport : report;
            },
          },
    };
    return {
      label,
      adapter,
      async deliverRound(event) {
        const target = sharedListeners ? listeners : ownListeners;
        for (const listener of [...target]) listener(event);
      },
      async observeContext(next) {
        if (sharedContext) sharedReport = next;
        else report = next;
      },
    };
  }
  return [make("session-a"), make("session-b")];
}

test("independent instances isolate rounds, unsubscribe, and interleaved context", async () => {
  const result = await checkPairedAdapterSessions(makePair());
  assert.deepEqual(result, { problems: [], unsupported: [] });
});

test("calls a non-idempotent unsubscribe only once", async () => {
  const result = await checkPairedAdapterSessions(
    makePair({ nonIdempotentUnsubscribe: true }),
  );
  assert.deepEqual(result, { problems: [], unsupported: [] });
});

test("detects a listener registry shared by concurrent instances", async () => {
  const result = await checkPairedAdapterSessions(
    makePair({ sharedListeners: true }),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes("other instance session"),
    ),
  );
  assert.ok(result.problems.some((problem) => problem.includes("rounds")));
});

test("detects a shared measurement store after an interleaved update", async () => {
  const result = await checkPairedAdapterSessions(
    makePair({ sharedContext: true }),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "session-b: contextSize changed after the other instance's interleaved update",
      ),
    ),
  );
});

test("reports unsupported capabilities with their per-instance reasons", async () => {
  const result = await checkPairedAdapterSessions(
    makePair({ unsupportedRounds: true, unsupportedContext: true }),
  );
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-a: rounds unsupported (not provided by this adapter)",
    "session-b: rounds unsupported (not provided by this adapter)",
    "session-a: contextSize unsupported (not provided by this adapter)",
    "session-b: contextSize unsupported (not provided by this adapter)",
  ]);
});

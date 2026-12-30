import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";
import { checkPairedAdapterSessions } from "../packages/adapters/src/adapter-paired-session-kit.ts";

function setupClaude(sessionId) {
  const openedUrls = [];
  const savedPins = [];
  const created = createClaudeCodeAdapter({
    sessionId,
    openPage: async (url) => {
      openedUrls.push(url);
      return "opened";
    },
    savePin: async (pin) => {
      savedPins.push({ ...pin });
    },
  });
  return {
    ...created,
    sessionId,
    openedUrls,
    savedPins,
  };
}

function makeStatus(sessionId, windowSize, inputTokens, extra = {}) {
  const contextWindow = {
    context_window_size: windowSize,
    ...extra,
  };
  if (inputTokens !== undefined) {
    contextWindow.total_input_tokens = inputTokens;
  }
  return {
    session_id: sessionId,
    context_window: contextWindow,
  };
}

function makeHook(sessionId, eventName = "Stop") {
  return {
    session_id: sessionId,
    hook_event_name: eventName,
  };
}

function toPairedFixture(instance) {
  return {
    label: instance.sessionId,
    adapter: instance.adapter,
    deliverRound(event) {
      instance.receiveHook(makeHook(event.sessionId, "Stop"));
    },
    observeContext(report) {
      const inputTokens =
        report.totalWindow !== null && report.freeSpace !== null
          ? report.totalWindow - report.freeSpace
          : undefined;
      instance.receiveStatus(
        makeStatus(instance.sessionId, report.totalWindow, inputTokens),
      );
    },
  };
}

test("two Claude Code adapters pass the paired session isolation kit", async () => {
  const sessionA = setupClaude("claude-session-a");
  const sessionB = setupClaude("claude-session-b");

  const result = await checkPairedAdapterSessions([
    toPairedFixture(sessionA),
    toPairedFixture(sessionB),
  ]);

  assert.deepEqual(result, { problems: [], unsupported: [] });
  assert.deepEqual(sessionA.openedUrls, []);
  assert.deepEqual(sessionA.savedPins, []);
  assert.deepEqual(sessionB.openedUrls, []);
  assert.deepEqual(sessionB.savedPins, []);
});

test("interleaved status and Stop events isolate rounds, context, cross-session noise, subagents, and unsubscribe", async () => {
  const sessionA = setupClaude("claude-session-a");
  const sessionB = setupClaude("claude-session-b");
  const unrelatedSession = "claude-session-other";

  const observedA = [];
  const observedB = [];
  const pendingReads = [];

  const unsubscribeA = sessionA.adapter.rounds.use((event) => {
    const contextPromise = readContext(sessionA.adapter);
    const entry = { sessionId: event.sessionId, context: null };
    observedA.push(entry);
    pendingReads.push(
      contextPromise.then((context) => {
        entry.context = context;
      }),
    );
  });

  const unsubscribeB = sessionB.adapter.rounds.use((event) => {
    const contextPromise = readContext(sessionB.adapter);
    const entry = { sessionId: event.sessionId, context: null };
    observedB.push(entry);
    pendingReads.push(
      contextPromise.then((context) => {
        entry.context = context;
      }),
    );
  });

  // Initial distinct window sizes and input totals.
  sessionA.receiveStatus(makeStatus(sessionA.sessionId, 200000, 40000));
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 128000, 96000));

  // Deliver another session's status (both unrelated and the peer's) to each adapter.
  sessionA.receiveStatus(makeStatus(unrelatedSession, 50000, 49000));
  sessionA.receiveStatus(makeStatus(sessionB.sessionId, 128000, 96000));
  sessionB.receiveStatus(makeStatus(unrelatedSession, 32000, 31000));
  sessionB.receiveStatus(makeStatus(sessionA.sessionId, 200000, 40000));

  // Subagent completions and wrong-session Stop events must not notify observers.
  sessionA.receiveHook(makeHook(sessionA.sessionId, "SubagentStop"));
  sessionB.receiveHook(makeHook(sessionB.sessionId, "SubagentStop"));
  sessionA.receiveHook(makeHook(unrelatedSession, "Stop"));
  sessionA.receiveHook(makeHook(sessionB.sessionId, "Stop"));
  sessionB.receiveHook(makeHook(unrelatedSession, "Stop"));
  sessionB.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  await Promise.all(pendingReads);
  assert.deepEqual(observedA, []);
  assert.deepEqual(observedB, []);

  // True completion for A reads A's context.
  sessionA.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  // Update B immediately, then complete A again; A must keep its own context.
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 128000, 100000));
  sessionA.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  // Complete B right after updating A with an unknown input count.
  sessionA.receiveStatus(
    makeStatus(sessionA.sessionId, 200000, undefined, {
      used_percentage: 99,
      remaining_percentage: 1,
    }),
  );
  sessionB.receiveHook(makeHook(sessionB.sessionId, "Stop"));

  // Complete A while its input count is unknown; freeSpace must be null, not zero.
  sessionA.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  // Update B again while A recovers, then send unrelated status noise to A.
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 128000, 112000));
  sessionA.receiveStatus(makeStatus(sessionA.sessionId, 200000, 55000));
  sessionA.receiveStatus(makeStatus(unrelatedSession, 16000, 15999));

  // Complete A after recovery.
  sessionA.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  // Remove A's listener halfway through; B must keep receiving its own completions.
  unsubscribeA();

  sessionA.receiveStatus(makeStatus(sessionA.sessionId, 200000, 70000));
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 128000, 12000));

  // Subagent completion on B is ignored; Stop on A no longer reaches removed listener.
  sessionB.receiveHook(makeHook(sessionB.sessionId, "SubagentStop"));
  sessionA.receiveHook(makeHook(sessionA.sessionId, "Stop"));

  // Final true completion on B sees B's latest status.
  sessionB.receiveHook(makeHook(sessionB.sessionId, "Stop"));

  unsubscribeB();

  // After B unsubscribes, further Stop events must not fire.
  sessionB.receiveHook(makeHook(sessionB.sessionId, "Stop"));

  await Promise.all(pendingReads);

  assert.deepEqual(observedA, [
    {
      sessionId: "claude-session-a",
      context: { totalWindow: 200000, freeSpace: 160000 },
    },
    {
      sessionId: "claude-session-a",
      context: { totalWindow: 200000, freeSpace: 160000 },
    },
    {
      sessionId: "claude-session-a",
      context: { totalWindow: 200000, freeSpace: null },
    },
    {
      sessionId: "claude-session-a",
      context: { totalWindow: 200000, freeSpace: 145000 },
    },
  ]);

  assert.deepEqual(observedB, [
    {
      sessionId: "claude-session-b",
      context: { totalWindow: 128000, freeSpace: 28000 },
    },
    {
      sessionId: "claude-session-b",
      context: { totalWindow: 128000, freeSpace: 116000 },
    },
  ]);

  // Direct reads after all events match each session's own last status.
  assert.deepEqual(await readContext(sessionA.adapter), {
    totalWindow: 200000,
    freeSpace: 130000,
  });
  assert.deepEqual(await readContext(sessionB.adapter), {
    totalWindow: 128000,
    freeSpace: 116000,
  });

  // No real hooks, permission rules, or side-effect callbacks ran.
  assert.deepEqual(sessionA.openedUrls, []);
  assert.deepEqual(sessionA.savedPins, []);
  assert.deepEqual(sessionB.openedUrls, []);
  assert.deepEqual(sessionB.savedPins, []);
});

test("unknown input count on one session does not affect the peer and recovers cleanly", async () => {
  const sessionA = setupClaude("claude-session-a");
  const sessionB = setupClaude("claude-session-b");

  sessionA.receiveStatus(makeStatus(sessionA.sessionId, 160000, 40000));
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 100000, 25000));

  // B loses input count (null freeSpace) while A stays known.
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 100000, undefined));

  assert.deepEqual(await readContext(sessionA.adapter), {
    totalWindow: 160000,
    freeSpace: 120000,
  });
  assert.deepEqual(await readContext(sessionB.adapter), {
    totalWindow: 100000,
    freeSpace: null,
  });

  // A changes while B is still unknown, then B recovers with a new total.
  sessionA.receiveStatus(makeStatus(sessionA.sessionId, 160000, 80000));
  sessionB.receiveStatus(makeStatus(sessionB.sessionId, 100000, 60000));

  assert.deepEqual(await readContext(sessionA.adapter), {
    totalWindow: 160000,
    freeSpace: 80000,
  });
  assert.deepEqual(await readContext(sessionB.adapter), {
    totalWindow: 100000,
    freeSpace: 40000,
  });
});

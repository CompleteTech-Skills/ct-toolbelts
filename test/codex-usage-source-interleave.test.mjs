import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";

function samplingUsage(session, thread, totalTokens) {
  return {
    kind: "sampling",
    session,
    thread,
    usage: { total_tokens: totalTokens },
  };
}

function statusLine(context) {
  return {
    "com.openai/codex-statusline-state": {
      thread: { usage: { context } },
    },
  };
}

function makeAdapter(threadId, manualSize) {
  let manualCalls = 0;
  const created = createCodexAdapter({
    threadId,
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow: async () => {
      manualCalls += 1;
      return manualSize;
    },
  });
  return {
    ...created,
    manualCalls: () => manualCalls,
  };
}

test("alternating sampling and status line updates transition from manual to reported window without re-consulting manualWindow", async () => {
  const { adapter, receiveUsage, receiveStatusLine, manualCalls } = makeAdapter(
    "thread-main",
    200,
  );

  // Step 1: manual size with a valid sampling count.
  receiveUsage(samplingUsage("thread-main", "thread-main", 50));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 200,
    freeSpace: 150,
  });
  assert.equal(manualCalls(), 1);

  // Interleave another thread's sampling events (mismatched session/thread).
  receiveUsage(samplingUsage("thread-other", "thread-other", 190));
  receiveUsage(samplingUsage("thread-main", "thread-other", 180));
  receiveUsage(samplingUsage("thread-other", "thread-main", 170));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 200,
    freeSpace: 150,
  });
  // Before any reported window arrives, manualWindow is still consulted on reads.
  assert.equal(manualCalls(), 2);

  // Step 2: introduce a reported size without a new count.
  receiveStatusLine(statusLine({ context_window_size: 300 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 300,
    freeSpace: 250,
  });
  assert.equal(manualCalls(), 2);

  // Interleave another thread's sampling event after reported size is set.
  receiveUsage(samplingUsage("thread-other", "thread-other", 295));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 300,
    freeSpace: 250,
  });
  assert.equal(manualCalls(), 2);

  // Step 3a: replace only the count via status line (no context_window_size).
  receiveStatusLine(statusLine({ used_tokens: 120 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 300,
    freeSpace: 180,
  });
  assert.equal(manualCalls(), 2);

  // Step 3b: replace only the count via sampling event.
  receiveUsage(samplingUsage("thread-main", "thread-main", 140));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 300,
    freeSpace: 160,
  });
  assert.equal(manualCalls(), 2);

  // Step 4: replace both fields via status line.
  receiveStatusLine(statusLine({ context_window_size: 400, used_tokens: 160 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 400,
    freeSpace: 240,
  });
  assert.equal(manualCalls(), 2);
});

test("handles zero remaining space, overshoot clamping, and a later decrease in used tokens", async () => {
  const { adapter, receiveUsage, receiveStatusLine, manualCalls } = makeAdapter(
    "thread-main",
    150,
  );

  // Start with manual size and a sampling count matching the manual window.
  receiveUsage(samplingUsage("thread-main", "thread-main", 150));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 150,
    freeSpace: 0,
  });
  assert.equal(manualCalls(), 1);

  // Introduce a reported window smaller than the current count (overshoot clamps to 0).
  receiveStatusLine(statusLine({ context_window_size: 120 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 120,
    freeSpace: 0,
  });
  assert.equal(manualCalls(), 1);

  // Another thread's smaller sampling count must not lower this thread's usage.
  receiveUsage(samplingUsage("thread-other", "thread-other", 10));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 120,
    freeSpace: 0,
  });
  assert.equal(manualCalls(), 1);

  // Exact match via status line keeps freeSpace at 0.
  receiveStatusLine(statusLine({ used_tokens: 120 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 120,
    freeSpace: 0,
  });
  assert.equal(manualCalls(), 1);

  // Later decrease in used tokens via sampling raises freeSpace.
  receiveUsage(samplingUsage("thread-main", "thread-main", 45));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 120,
    freeSpace: 75,
  });
  assert.equal(manualCalls(), 1);

  // Both fields updated with a further decrease down to 0 used tokens.
  receiveStatusLine(statusLine({ context_window_size: 250, used_tokens: 0 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 250,
    freeSpace: 250,
  });
  assert.equal(manualCalls(), 1);
});

test("invalid interleaved events keep the last reported window and count without consulting manualWindow", async () => {
  const { adapter, receiveUsage, receiveStatusLine, manualCalls } = makeAdapter(
    "thread-main",
    100,
  );

  // Manual size + valid sampling count.
  receiveUsage(samplingUsage("thread-main", "thread-main", 30));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 100,
    freeSpace: 70,
  });
  assert.equal(manualCalls(), 1);

  // Reported size only.
  receiveStatusLine(statusLine({ context_window_size: 200 }));
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 200,
    freeSpace: 170,
  });
  assert.equal(manualCalls(), 1);

  // Malformed or non-matching events must not clear either field or re-read manualWindow.
  receiveStatusLine(statusLine({ context_window_size: 0, used_tokens: -5 }));
  receiveStatusLine(
    statusLine({ context_window_size: Number.NaN, used_tokens: null }),
  );
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: Number.POSITIVE_INFINITY },
  });
  receiveUsage({
    kind: "foreground_compaction",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: 199 },
  });
  receiveUsage(samplingUsage("thread-other", "thread-main", 180));

  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 200,
    freeSpace: 170,
  });
  assert.equal(manualCalls(), 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function statusLine(context) {
  return {
    "com.openai/codex-statusline-state": {
      thread: { usage: { context } },
    },
  };
}

function samplingUsage(threadId, totalTokens) {
  return {
    kind: "sampling",
    session: threadId,
    thread: threadId,
    usage: { total_tokens: totalTokens },
  };
}

function makeDeps(threadId, manualWindow) {
  return {
    threadId,
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow,
  };
}

test("rechecks reported window after manualWindow resolves and skips manual on subsequent reads", async () => {
  const manual = deferred();
  let manualCalls = 0;
  const { adapter, receiveStatusLine } = createCodexAdapter(
    makeDeps("thread-a", () => {
      manualCalls += 1;
      return manual.promise;
    }),
  );

  const pending = adapter.contextSize.use();
  assert.equal(manualCalls, 1);

  receiveStatusLine(statusLine({ context_window_size: 200, used_tokens: 150 }));
  manual.resolve(100);

  assert.deepEqual(await pending, { totalWindow: 200, freeSpace: 50 });
  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 200,
    freeSpace: 50,
  });
  assert.equal(manualCalls, 1);
});

test("rechecks reported window after manualWindow rejects or returns empty", async () => {
  for (const settle of [
    (d) => d.reject(new Error("manual read failed")),
    (d) => d.resolve(null),
    (d) => d.resolve(0),
    (d) => d.resolve(-10),
    (d) => d.resolve(Number.NaN),
  ]) {
    const manual = deferred();
    let manualCalls = 0;
    const { adapter, receiveStatusLine } = createCodexAdapter(
      makeDeps("thread-b", () => {
        manualCalls += 1;
        return manual.promise;
      }),
    );

    const pending = adapter.contextSize.use();
    receiveStatusLine(
      statusLine({ context_window_size: 160, used_tokens: 60 }),
    );
    settle(manual);

    assert.deepEqual(await pending, { totalWindow: 160, freeSpace: 100 });
    assert.deepEqual(await adapter.contextSize.use(), {
      totalWindow: 160,
      freeSpace: 100,
    });
    assert.equal(manualCalls, 1);
  }
});

test("preserves manual fallback when only a usage count arrives during await", async () => {
  const manual = deferred();
  const { adapter, receiveUsage } = createCodexAdapter(
    makeDeps("thread-c", () => manual.promise),
  );

  const pending = adapter.contextSize.use();
  receiveUsage(samplingUsage("thread-c", 40));
  manual.resolve(120);

  assert.deepEqual(await pending, { totalWindow: 120, freeSpace: 80 });
});

test("clamps free space to zero when reported usage reaches or exceeds the window", async () => {
  const manualExact = deferred();
  const first = createCodexAdapter(
    makeDeps("thread-zero-1", () => manualExact.promise),
  );
  const p1 = first.adapter.contextSize.use();
  first.receiveStatusLine(
    statusLine({ context_window_size: 100, used_tokens: 100 }),
  );
  manualExact.resolve(80);
  assert.deepEqual(await p1, { totalWindow: 100, freeSpace: 0 });

  const manualOver = deferred();
  const second = createCodexAdapter(
    makeDeps("thread-zero-2", () => manualOver.promise),
  );
  const p2 = second.adapter.contextSize.use();
  second.receiveStatusLine(
    statusLine({ context_window_size: 100, used_tokens: 140 }),
  );
  manualOver.resolve(80);
  assert.deepEqual(await p2, { totalWindow: 100, freeSpace: 0 });

  const manualFallbackOver = deferred();
  const third = createCodexAdapter(
    makeDeps("thread-zero-3", () => manualFallbackOver.promise),
  );
  const p3 = third.adapter.contextSize.use();
  third.receiveUsage(samplingUsage("thread-zero-3", 120));
  manualFallbackOver.resolve(90);
  assert.deepEqual(await p3, { totalWindow: 90, freeSpace: 0 });
});

test("multiple simultaneous readers all observe the arrived reported window", async () => {
  const manuals = [deferred(), deferred(), deferred()];
  let callIndex = 0;
  const { adapter, receiveStatusLine } = createCodexAdapter(
    makeDeps("thread-multi", () => {
      const next = manuals[callIndex];
      callIndex += 1;
      return next.promise;
    }),
  );

  const r1 = adapter.contextSize.use();
  const r2 = adapter.contextSize.use();
  const r3 = adapter.contextSize.use();
  assert.equal(callIndex, 3);

  receiveStatusLine(statusLine({ context_window_size: 250, used_tokens: 200 }));
  manuals[0].resolve(100);
  manuals[1].reject(new Error("boom"));
  manuals[2].resolve(null);

  const results = await Promise.all([r1, r2, r3]);
  assert.deepEqual(results, [
    { totalWindow: 250, freeSpace: 50 },
    { totalWindow: 250, freeSpace: 50 },
    { totalWindow: 250, freeSpace: 50 },
  ]);

  assert.deepEqual(await adapter.contextSize.use(), {
    totalWindow: 250,
    freeSpace: 50,
  });
  assert.equal(callIndex, 3);
});

test("two isolated thread adapters do not leak reported windows or usage", async () => {
  const manualA = deferred();
  const manualB = deferred();
  let callsA = 0;
  let callsB = 0;

  const adapterA = createCodexAdapter(
    makeDeps("thread-a", () => {
      callsA += 1;
      return manualA.promise;
    }),
  );
  const adapterB = createCodexAdapter(
    makeDeps("thread-b", () => {
      callsB += 1;
      return manualB.promise;
    }),
  );

  const pendingA = adapterA.adapter.contextSize.use();
  const pendingB = adapterB.adapter.contextSize.use();

  adapterA.receiveStatusLine(
    statusLine({ context_window_size: 300, used_tokens: 180 }),
  );
  adapterB.receiveUsage(samplingUsage("thread-a", 999));
  adapterB.receiveUsage(samplingUsage("thread-b", 30));

  manualA.resolve(100);
  manualB.resolve(90);

  assert.deepEqual(await pendingA, { totalWindow: 300, freeSpace: 120 });
  assert.deepEqual(await pendingB, { totalWindow: 90, freeSpace: 60 });

  assert.deepEqual(await adapterA.adapter.contextSize.use(), {
    totalWindow: 300,
    freeSpace: 120,
  });
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(sessionId, openPageImpl) {
  const openedUrls = [];
  const savedPins = [];
  const created = createClaudeCodeAdapter({
    sessionId,
    openPage: async (url) => {
      openedUrls.push(url);
      return openPageImpl(url, openedUrls.length);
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

function makeStatus(sessionId, contextWindow) {
  if (contextWindow === undefined) {
    return { session_id: sessionId };
  }
  return {
    session_id: sessionId,
    context_window: contextWindow,
  };
}

test("delayed picker launch settling successfully keeps latest status and handles next open", async () => {
  const firstOpenGate = deferred();
  const secondOpenGate = deferred();
  const gates = [firstOpenGate, secondOpenGate];
  const sessionId = "claude-session-a";
  const otherSessionId = "claude-session-b";

  const { adapter, receiveStatus, openedUrls, savedPins } = setup(
    sessionId,
    async (_url, attempt) => gates[attempt - 1].promise,
  );

  // Establish a known baseline before opening the picker.
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 200000,
      total_input_tokens: 40000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200000,
    freeSpace: 160000,
  });

  // Start the first picker launch and keep it pending.
  const firstUrl = "http://127.0.0.1:0/picker?session=a&open=1";
  const firstOpen = adapter.openPicker.use(firstUrl);
  assert.deepEqual(openedUrls, [firstUrl]);

  // Interleaved update for a second session is ignored.
  receiveStatus(
    makeStatus(otherSessionId, {
      context_window_size: 50000,
      total_input_tokens: 49000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200000,
    freeSpace: 160000,
  });

  // Complete update while pending replaces the baseline; percentages are ignored.
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 160000,
      total_input_tokens: 60000,
      used_percentage: 99,
      remaining_percentage: 1,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 160000,
    freeSpace: 100000,
  });

  // Partial update missing total_input_tokens leaves freeSpace unknown (null).
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 160000,
      used_percentage: 10,
      remaining_percentage: 90,
    }),
  );
  receiveStatus(
    makeStatus(otherSessionId, {
      context_window_size: 100000,
      total_input_tokens: 1000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 160000,
    freeSpace: null,
  });

  // Partial update missing context_window_size leaves both counts unknown.
  receiveStatus(
    makeStatus(sessionId, {
      total_input_tokens: 25000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Populate again, then verify missing context_window clears both values.
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 120000,
      total_input_tokens: 30000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 120000,
    freeSpace: 90000,
  });

  receiveStatus(makeStatus(sessionId, undefined));
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Overfull window clamps freeSpace to 0 instead of going negative.
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 100000,
      total_input_tokens: 125000,
    }),
  );
  receiveStatus(
    makeStatus(otherSessionId, {
      context_window_size: 200000,
      total_input_tokens: 10000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 0,
  });

  // Settle the opener successfully; old measurements must not be restored.
  firstOpenGate.resolve("opened");
  assert.equal(await firstOpen, "opened");
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 0,
  });

  // The next open also observes only the latest applicable report.
  const secondUrl = "http://127.0.0.1:0/picker?session=a&open=2";
  const secondOpen = adapter.openPicker.use(secondUrl);
  assert.deepEqual(openedUrls, [firstUrl, secondUrl]);

  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 180000,
      total_input_tokens: 45000,
    }),
  );
  receiveStatus(
    makeStatus(otherSessionId, {
      context_window_size: 64000,
      total_input_tokens: 60000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 180000,
    freeSpace: 135000,
  });

  secondOpenGate.resolve("link-shown");
  assert.equal(await secondOpen, "link-shown");
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 180000,
    freeSpace: 135000,
  });
  assert.deepEqual(savedPins, []);
});

test("delayed picker launch settling with an error keeps latest status and allows next open", async () => {
  const firstOpenGate = deferred();
  const secondOpenGate = deferred();
  const gates = [firstOpenGate, secondOpenGate];
  const sessionId = "claude-session-a";
  const otherSessionId = "claude-session-b";

  const { adapter, receiveStatus, openedUrls, savedPins } = setup(
    sessionId,
    async (_url, attempt) => gates[attempt - 1].promise,
  );

  // Baseline before picker launch.
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 200000,
      total_input_tokens: 20000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200000,
    freeSpace: 180000,
  });

  const firstUrl = "http://127.0.0.1:0/picker?session=a&open=1";
  const firstOpen = adapter.openPicker.use(firstUrl);
  assert.deepEqual(openedUrls, [firstUrl]);

  // Interleave second session noise with complete, overfull, partial, and missing data.
  receiveStatus(
    makeStatus(otherSessionId, {
      context_window_size: 90000,
      total_input_tokens: 80000,
    }),
  );
  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 150000,
      total_input_tokens: 180000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 150000,
    freeSpace: 0,
  });

  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 150000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 150000,
    freeSpace: null,
  });

  receiveStatus(makeStatus(sessionId, null));
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Settle with an error; neither the baseline nor intermediate reports return.
  firstOpenGate.reject(new Error("opener failed"));
  await assert.rejects(firstOpen, { message: "opener failed" });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Next open after the failure succeeds and reflects the new report.
  const secondUrl = "http://127.0.0.1:0/picker?session=a&open=2";
  const secondOpen = adapter.openPicker.use(secondUrl);
  assert.deepEqual(openedUrls, [firstUrl, secondUrl]);

  receiveStatus(
    makeStatus(sessionId, {
      context_window_size: 100000,
      total_input_tokens: 120000,
    }),
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 0,
  });

  secondOpenGate.resolve("opened");
  assert.equal(await secondOpen, "opened");
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 0,
  });
  assert.deepEqual(savedPins, []);
});

test("fresh adapter for a new session starts unknown and stays isolated from the prior session", async () => {
  const firstSessionOpen = deferred();
  const secondSessionOpen = deferred();

  const first = setup(
    "claude-session-old",
    async () => firstSessionOpen.promise,
  );
  first.receiveStatus(
    makeStatus(first.sessionId, {
      context_window_size: 200000,
      total_input_tokens: 50000,
    }),
  );
  const oldOpenPromise = first.adapter.openPicker.use(
    "http://127.0.0.1:0/picker?session=old",
  );

  const fresh = setup(
    "claude-session-new",
    async () => secondSessionOpen.promise,
  );
  assert.deepEqual(await readContext(fresh.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Settling the previous session's picker must not leak into the fresh adapter.
  firstSessionOpen.resolve("opened");
  assert.equal(await oldOpenPromise, "opened");
  assert.deepEqual(await readContext(first.adapter), {
    totalWindow: 200000,
    freeSpace: 150000,
  });
  assert.deepEqual(await readContext(fresh.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  const newOpenPromise = fresh.adapter.openPicker.use(
    "http://127.0.0.1:0/picker?session=new",
  );

  // Old session reports sent to the fresh adapter are ignored.
  fresh.receiveStatus(
    makeStatus(first.sessionId, {
      context_window_size: 200000,
      total_input_tokens: 199000,
    }),
  );
  assert.deepEqual(await readContext(fresh.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Fresh adapter tracks only its own updates across the pending launch.
  fresh.receiveStatus(
    makeStatus(fresh.sessionId, {
      context_window_size: 128000,
      total_input_tokens: 32000,
    }),
  );
  first.receiveStatus(
    makeStatus(first.sessionId, {
      context_window_size: 200000,
      total_input_tokens: 80000,
    }),
  );
  assert.deepEqual(await readContext(fresh.adapter), {
    totalWindow: 128000,
    freeSpace: 96000,
  });
  assert.deepEqual(await readContext(first.adapter), {
    totalWindow: 200000,
    freeSpace: 120000,
  });

  secondSessionOpen.resolve("link-shown");
  assert.equal(await newOpenPromise, "link-shown");
  assert.deepEqual(await readContext(fresh.adapter), {
    totalWindow: 128000,
    freeSpace: 96000,
  });
  assert.deepEqual(await readContext(first.adapter), {
    totalWindow: 200000,
    freeSpace: 120000,
  });
  assert.deepEqual(first.savedPins, []);
  assert.deepEqual(fresh.savedPins, []);
});

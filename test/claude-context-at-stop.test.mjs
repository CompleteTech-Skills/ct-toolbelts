import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";

test("Stop callbacks see the context report that starts the next round", async () => {
  const sessionId = "claude-session";
  const { adapter, receiveHook, receiveStatus } = createClaudeCodeAdapter({
    sessionId,
    openPage: async () => "opened",
    savePin: async () => {},
  });
  const callbackReads = [];
  const unsubscribe = adapter.rounds.use(() => {
    callbackReads.push(readContext(adapter));
  });

  const observe = (context_window, id = sessionId) => {
    receiveStatus({ session_id: id, context_window });
  };
  const stop = (id = sessionId) => {
    receiveHook({ session_id: id, hook_event_name: "Stop" });
  };
  const startNextRound = async (callbackIndex) => {
    const [atStop, atStart] = await Promise.all([
      callbackReads[callbackIndex],
      readContext(adapter),
    ]);
    assert.deepEqual(atStop, atStart);
    return atStart;
  };

  observe({ context_window_size: 200000, total_input_tokens: 50000 });
  observe(
    { context_window_size: 9000, total_input_tokens: 100 },
    "another-session",
  );
  stop();
  const firstRound = await startNextRound(0);
  assert.deepEqual(firstRound, { totalWindow: 200000, freeSpace: 150000 });

  // A later update cannot mutate the report already delivered to the round.
  observe({ context_window_size: 180000, total_input_tokens: 60000 });
  assert.deepEqual(firstRound, { totalWindow: 200000, freeSpace: 150000 });

  // A changed window and a missing token count leave free space unknown.
  observe({ context_window_size: 120000 });
  stop();
  const secondRound = await startNextRound(1);
  assert.deepEqual(secondRound, { totalWindow: 120000, freeSpace: null });

  // Missing context data clears both values; an overfull count clamps to zero.
  observe(undefined);
  stop();
  const thirdRound = await startNextRound(2);
  assert.deepEqual(thirdRound, { totalWindow: null, freeSpace: null });

  observe({ context_window_size: 100000, total_input_tokens: 125000 });
  stop();
  const fourthRound = await startNextRound(3);
  assert.deepEqual(fourthRound, { totalWindow: 100000, freeSpace: 0 });

  // A missing count is followed by a valid observation to prove recovery.
  observe({ context_window_size: 90000 });
  stop();
  const fifthRound = await startNextRound(4);
  assert.deepEqual(fifthRound, { totalWindow: 90000, freeSpace: null });

  observe({ context_window_size: 90000, total_input_tokens: 25000 });
  stop();
  const sixthRound = await startNextRound(5);
  assert.deepEqual(sixthRound, { totalWindow: 90000, freeSpace: 65000 });

  unsubscribe();
});

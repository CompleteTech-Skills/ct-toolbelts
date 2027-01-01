import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createWarningChangeAnnouncementQueue } from "../packages/picker/src/warning-change-announcement-queue.ts";

const options = { estimate: false, personPresent: true };

function scoreAt(value) {
  if (value === "unknown") {
    return {
      itemCount: 0,
      tokensUsed: 0,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
    multiplier: (Number(value) * 2 - 1) / 10,
  });
}

test("delayed rendering delivers only the latest warning and skips identical updates", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  queue.update("picker", scoreAt(10), options);
  queue.update("picker", scoreAt(25), options);
  queue.update("picker", scoreAt(25), options);
  queue.update("picker", scoreAt(50), options);
  assert.deepEqual(delivered, []);

  queue.markRendered("picker");
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].text, /^50 Slow down /);

  queue.update("picker", scoreAt(50), options);
  assert.equal(delivered.length, 1);
});

test("a render before the first score delivers the first warning", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  queue.markRendered("picker");
  queue.update("picker", scoreAt(25), options);

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].viewId, "picker");
  assert.match(delivered[0].text, /^25 Warning /);
});

test("a presence change at 75 announces the confirmation transition at the same score", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });
  queue.update("picker", scoreAt(75), { ...options, personPresent: false });
  queue.markRendered("picker");
  queue.update("picker", scoreAt(75), { ...options, personPresent: true });

  assert.equal(delivered.length, 2);
  assert.equal(delivered[0], delivered[1]);
});

test("crossing 50 and unknown scores preserve the formatter's warning text", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });
  queue.update("picker", scoreAt(49.9), options);
  queue.markRendered("picker");
  queue.update("picker", scoreAt(50), options);
  queue.update("picker", scoreAt("unknown"), options);

  assert.equal(delivered.length, 3);
  assert.match(delivered[0], /^49\.9 Warning /);
  assert.match(delivered[1], /^50 Slow down /);
  assert.match(delivered[2], /^unknown Unknown /);
});

test("simultaneous views stay isolated and abandoning one drops its undelivered notice", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });
  queue.update("old", scoreAt(75), options);
  queue.update("new", scoreAt(25), options);
  queue.abandon("old");
  queue.markRendered("old");
  queue.markRendered("new");
  queue.update("old", scoreAt(10), options);
  queue.markRendered("old");

  assert.deepEqual(
    delivered.map(({ viewId }) => viewId),
    ["new", "old"],
  );
  assert.match(delivered[0].text, /^25 Warning /);
  assert.match(delivered[1].text, /^10 Good$/);
});

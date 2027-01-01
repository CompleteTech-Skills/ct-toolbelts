import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";

const item = (id, overrides = {}) => ({
  id,
  name: `${id} name`,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
  ...overrides,
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function assertFullCancelledResult(result, items) {
  const baseline = await suggestItems(
    suggestionOptions(items, null, undefined),
  );
  assert.deepEqual(result.keep, items);
  assert.deepEqual(result.leaveOut, []);
  assert.deepEqual(result.choices, ["full", "cancel"]);
  assert.deepEqual(result.suggestedScore, baseline.fullScore);
  assert.deepEqual(result.fullScore, baseline.fullScore);
  assert.deepEqual(chooseSuggestion(result, "full"), {
    status: "load",
    items,
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(result, "suggested"), {
    status: "needs-choice",
  });
}

function suggestionOptions(items, ask, signal) {
  return {
    job: "job",
    items,
    ask,
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
    signal,
  };
}

test("an already cancelled series never asks and returns the full belt", async () => {
  const items = [item("first"), item("second")];
  const controller = new AbortController();
  controller.abort();
  let asks = 0;

  const result = await suggestItems(
    suggestionOptions(
      items,
      async () => {
        asks += 1;
        return { needed: false, confidence: 1 };
      },
      controller.signal,
    ),
  );

  assert.equal(asks, 0);
  await assertFullCancelledResult(result, items);
});

test("cancellation during an answer discards prior omissions and ignores late success", async () => {
  const items = [item("first"), item("second"), item("third")];
  const controller = new AbortController();
  const pending = deferred();
  const asked = [];
  const running = suggestItems(
    suggestionOptions(
      items,
      ({ item: askedItem }) => {
        asked.push(askedItem.name);
        return asked.length === 1
          ? Promise.resolve({ needed: false, confidence: 1 })
          : pending.promise;
      },
      controller.signal,
    ),
  );

  while (asked.length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  pending.resolve({ needed: false, confidence: 1 });
  const result = await running;

  assert.deepEqual(asked, ["first name", "second name"]);
  await assertFullCancelledResult(result, items);
});

test("cancellation during the last answer ignores late rejection and keeps private items in order", async () => {
  const items = [
    item("first"),
    item("private", { private: true, kind: "tool", tokens: 250 }),
    item("last", { kind: "tool", tokens: 400 }),
  ];
  const controller = new AbortController();
  const pending = deferred();
  const asked = [];
  const running = suggestItems(
    suggestionOptions(
      items,
      ({ item: askedItem }) => {
        asked.push(askedItem.name);
        return asked.length === 1
          ? Promise.resolve({ needed: false, confidence: 1 })
          : pending.promise;
      },
      controller.signal,
    ),
  );

  while (asked.length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  pending.reject(new Error("late failure"));
  const result = await running;

  assert.deepEqual(asked, ["first name", "last name"]);
  await assertFullCancelledResult(result, items);
});

test("a failed answer keeps its item when the series continues normally", async () => {
  const items = [item("failed"), item("omitted"), item("needed")];
  const result = await suggestItems(
    suggestionOptions(items, async ({ item: askedItem }) => {
      if (askedItem.name === "failed name") throw new Error("unavailable");
      return { needed: askedItem.name === "needed name", confidence: 1 };
    }),
  );

  assert.deepEqual(
    result.keep.map(({ id }) => id),
    ["failed", "needed"],
  );
  assert.deepEqual(
    result.leaveOut.map(({ id }) => id),
    ["omitted"],
  );
  assert.deepEqual(result.choices, ["suggested", "full", "cancel"]);
  assert.deepEqual(chooseSuggestion(result, "full").items, items);
});

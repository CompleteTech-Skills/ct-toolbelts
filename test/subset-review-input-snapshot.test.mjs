import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeItem = (id, overrides = {}) => ({
  id,
  name: `${id} name`,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
  ...overrides,
});

const cloneItem = (item) => ({
  id: item.id,
  name: item.name,
  description: item.description,
  kind: item.kind,
  tokens: item.tokens,
  private: item.private,
});

const expectedScore = (items, context) =>
  calculateLoadScore({
    ...context,
    items: items.map(({ kind, tokens }) => ({ kind, tokens, loaded: true })),
  });

test("caller edits during deferred answers do not change asked questions, choices, order, omissions, or scores", async () => {
  const first = makeItem("alpha", { kind: "skill", tokens: 120 });
  const second = makeItem("beta", { kind: "tool", tokens: 240 });
  const third = makeItem("gamma", { kind: "skill", tokens: 360 });
  const originalItems = [first, second, third].map(cloneItem);
  const originalContext = { totalContext: 10_000 };

  const items = [first, second, third];
  const options = {
    job: "audit release notes",
    items,
    ask: null,
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
  };

  const gates = [deferred(), deferred(), deferred()];
  const askedGates = [deferred(), deferred(), deferred()];
  const asked = [];
  options.ask = async (input) => {
    const index = asked.length;
    asked.push({
      job: input.job,
      item: { name: input.item.name, description: input.item.description },
    });
    askedGates[index].resolve();
    return gates[index].promise;
  };

  const reviewPromise = suggestItems(options);
  await askedGates[0].promise;
  assert.equal(asked.length, 1);

  // Reorder mixed belt, remove a member, append a new one, and mutate fields in place.
  options.job = "rewritten job";
  options.mayAsk = false;
  options.mayAskPrivate = true;
  options.minConfidence = 0.99;
  options.context.totalContext = 500;
  options.context.multiplier = 20;

  first.id = "alpha-mutated";
  first.name = "alpha mutated";
  first.description = "alpha mutated desc";
  first.kind = "tool";
  first.tokens = 9_999;
  first.private = true;

  second.name = "beta mutated";
  second.description = "beta mutated desc";
  second.tokens = 8_888;
  second.private = true;

  third.name = "gamma mutated";
  third.description = "gamma mutated desc";
  third.tokens = 7_777;

  items.splice(
    0,
    items.length,
    third,
    first,
    makeItem("delta", { tokens: 50 }),
  );

  gates[0].resolve({ needed: true, confidence: 0.95 });
  await askedGates[1].promise;
  assert.equal(asked.length, 2);

  gates[1].resolve({ needed: false, confidence: 0.9 });
  await askedGates[2].promise;
  assert.equal(asked.length, 3);

  gates[2].resolve({ needed: true, confidence: 0.85 });
  const result = await reviewPromise;

  assert.deepEqual(asked, [
    {
      job: "audit release notes",
      item: {
        name: originalItems[0].name,
        description: originalItems[0].description,
      },
    },
    {
      job: "audit release notes",
      item: {
        name: originalItems[1].name,
        description: originalItems[1].description,
      },
    },
    {
      job: "audit release notes",
      item: {
        name: originalItems[2].name,
        description: originalItems[2].description,
      },
    },
  ]);

  assert.deepEqual(result.keep, [originalItems[0], originalItems[2]]);
  assert.deepEqual(result.leaveOut, [originalItems[1]]);
  assert.deepEqual(result.choices, ["suggested", "full", "cancel"]);
  assert.deepEqual(
    result.suggestedScore,
    expectedScore([originalItems[0], originalItems[2]], originalContext),
  );
  assert.deepEqual(
    result.fullScore,
    expectedScore(originalItems, originalContext),
  );

  const fullChoice = chooseSuggestion(result, "full");
  assert.deepEqual(fullChoice, {
    status: "load",
    items: originalItems,
    canLoadLater: [],
  });

  const suggestedChoice = chooseSuggestion(result, "suggested");
  assert.deepEqual(suggestedChoice, {
    status: "load",
    items: [originalItems[0], originalItems[2]],
    canLoadLater: [originalItems[1]],
  });
});

test("reordered mixed belt, removed member, and simultaneous second review stay isolated", async () => {
  const sharedA = makeItem("skill-a", { kind: "skill", tokens: 100 });
  const sharedB = makeItem("tool-b", { kind: "tool", tokens: 200 });
  const sharedC = makeItem("skill-c", { kind: "skill", tokens: 300 });
  const sharedD = makeItem("tool-d", { kind: "tool", tokens: 400 });

  const firstBeltSnapshot = [sharedA, sharedB, sharedC].map(cloneItem);
  const firstContext = { totalContext: 8_000 };
  const sharedItems = [sharedA, sharedB, sharedC];

  const firstGates = [deferred(), deferred(), deferred()];
  const firstAskedGates = [deferred(), deferred(), deferred()];
  const firstAsked = [];
  const firstReview = suggestItems({
    job: "first review",
    items: sharedItems,
    ask: async (input) => {
      const index = firstAsked.length;
      firstAsked.push(input);
      firstAskedGates[index].resolve();
      return firstGates[index].promise;
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 8_000 },
  });
  await firstAskedGates[0].promise;

  // Mutate the shared array for a simultaneous second review:
  // remove tool-b, reorder remaining, add tool-d, and rename skill-a.
  sharedItems.splice(0, sharedItems.length, sharedC, sharedD, sharedA);
  sharedA.name = "skill-a v2";
  sharedA.tokens = 500;
  const secondBeltSnapshot = [sharedC, sharedD, sharedA].map(cloneItem);
  const secondContext = { totalContext: 4_000 };

  const secondGates = [deferred(), deferred(), deferred()];
  const secondAskedGates = [deferred(), deferred(), deferred()];
  const secondAsked = [];
  const secondReview = suggestItems({
    job: "second review",
    items: sharedItems,
    ask: async (input) => {
      const index = secondAsked.length;
      secondAsked.push(input);
      secondAskedGates[index].resolve();
      return secondGates[index].promise;
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 4_000 },
  });
  await secondAskedGates[0].promise;

  // Interleave deferred answers across both reviews.
  secondGates[0].resolve({ needed: false, confidence: 0.95 });
  firstGates[0].resolve({ needed: true, confidence: 0.9 });
  await Promise.all([firstAskedGates[1].promise, secondAskedGates[1].promise]);

  firstGates[1].resolve({ needed: false, confidence: 0.9 });
  secondGates[1].resolve({ needed: true, confidence: 0.9 });
  await Promise.all([firstAskedGates[2].promise, secondAskedGates[2].promise]);

  secondGates[2].resolve({ needed: true, confidence: 0.95 });
  firstGates[2].resolve({ needed: false, confidence: 0.95 });

  const [firstResult, secondResult] = await Promise.all([
    firstReview,
    secondReview,
  ]);

  assert.deepEqual(
    firstAsked.map(({ job, item }) => ({ job, name: item.name })),
    firstBeltSnapshot.map((item) => ({ job: "first review", name: item.name })),
  );
  assert.deepEqual(
    secondAsked.map(({ job, item }) => ({ job, name: item.name })),
    secondBeltSnapshot.map((item) => ({
      job: "second review",
      name: item.name,
    })),
  );

  assert.deepEqual(firstResult.keep, [firstBeltSnapshot[0]]);
  assert.deepEqual(firstResult.leaveOut, [
    firstBeltSnapshot[1],
    firstBeltSnapshot[2],
  ]);
  assert.deepEqual(
    firstResult.suggestedScore,
    expectedScore([firstBeltSnapshot[0]], firstContext),
  );
  assert.deepEqual(
    firstResult.fullScore,
    expectedScore(firstBeltSnapshot, firstContext),
  );
  assert.deepEqual(chooseSuggestion(firstResult, "full"), {
    status: "load",
    items: firstBeltSnapshot,
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(firstResult, "suggested"), {
    status: "load",
    items: [firstBeltSnapshot[0]],
    canLoadLater: [firstBeltSnapshot[1], firstBeltSnapshot[2]],
  });

  assert.deepEqual(secondResult.keep, [
    secondBeltSnapshot[1],
    secondBeltSnapshot[2],
  ]);
  assert.deepEqual(secondResult.leaveOut, [secondBeltSnapshot[0]]);
  assert.deepEqual(
    secondResult.suggestedScore,
    expectedScore(
      [secondBeltSnapshot[1], secondBeltSnapshot[2]],
      secondContext,
    ),
  );
  assert.deepEqual(
    secondResult.fullScore,
    expectedScore(secondBeltSnapshot, secondContext),
  );
  assert.deepEqual(chooseSuggestion(secondResult, "full"), {
    status: "load",
    items: secondBeltSnapshot,
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(secondResult, "suggested"), {
    status: "load",
    items: [secondBeltSnapshot[1], secondBeltSnapshot[2]],
    canLoadLater: [secondBeltSnapshot[0]],
  });
});

test("uncertain answers fall back to the snapshotted full belt and preserve private gating", async () => {
  const pubLow = makeItem("low", { tokens: 100 });
  const pubErr = makeItem("err", { kind: "tool", tokens: 200 });
  const priv = makeItem("priv", { private: true, tokens: 300 });
  const originalItems = [pubLow, pubErr, priv].map(cloneItem);
  const context = { totalContext: 10_000 };
  const items = [pubLow, pubErr, priv];

  const gates = [deferred(), deferred()];
  const askedGates = [deferred(), deferred()];
  const asked = [];
  const reviewPromise = suggestItems({
    job: "check fallback",
    items,
    ask: async (input) => {
      const index = asked.length;
      asked.push(input);
      askedGates[index].resolve();
      return gates[index].promise;
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });
  await askedGates[0].promise;

  // Flip privacy flags and edit costs/names while answers are pending.
  priv.private = false;
  priv.tokens = 999;
  pubLow.tokens = 777;
  pubErr.name = "err renamed";
  items.reverse();
  items.pop();

  // Uncertain answers: low confidence no, then thrown error.
  gates[0].resolve({ needed: false, confidence: 0.4 });
  await askedGates[1].promise;
  gates[1].reject(new Error("local helper failed"));

  const result = await reviewPromise;

  assert.deepEqual(
    asked.map(({ job, item }) => ({ job, name: item.name })),
    [
      { job: "check fallback", name: "low name" },
      { job: "check fallback", name: "err name" },
    ],
  );
  assert.deepEqual(result.keep, originalItems);
  assert.deepEqual(result.leaveOut, []);
  assert.deepEqual(result.choices, ["full", "cancel"]);
  assert.deepEqual(
    result.suggestedScore,
    expectedScore(originalItems, context),
  );
  assert.deepEqual(result.fullScore, expectedScore(originalItems, context));
  assert.deepEqual(chooseSuggestion(result, "full"), {
    status: "load",
    items: originalItems,
    canLoadLater: [],
  });
});

test("mutating returned suggestion or choice objects does not affect subsequent full or suggested choices", async () => {
  const first = makeItem("one", { tokens: 100 });
  const second = makeItem("two", { kind: "tool", tokens: 200 });
  const originalItems = [first, second].map(cloneItem);

  const result = await suggestItems({
    job: "job",
    items: [first, second],
    ask: async ({ item }) => ({
      needed: item.name === "one name",
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
  });

  const firstFull = chooseSuggestion(result, "full");
  assert.equal(firstFull.status, "load");
  firstFull.items[0].name = "tampered";
  firstFull.items.pop();

  const firstSuggested = chooseSuggestion(result, "suggested");
  assert.equal(firstSuggested.status, "load");
  firstSuggested.items[0].name = "tampered kept";
  firstSuggested.canLoadLater[0].name = "tampered omitted";

  assert.deepEqual(chooseSuggestion(result, "full"), {
    status: "load",
    items: originalItems,
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(result, "suggested"), {
    status: "load",
    items: [originalItems[0]],
    canLoadLater: [originalItems[1]],
  });
});

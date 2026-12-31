import assert from "node:assert/strict";
import test from "node:test";
import { createPiPartialBeltBuilder } from "../packages/adapters/pi/src/pi-partial-belt-builder.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";

const listing = (name, repo, path) => ({
  source: "skills.sh",
  name,
  listingUrl: `https://example.test/${path}`,
  repo,
  path,
  scores: [],
});
const item = (name, repo, path) => ({
  ref: { kind: "skill", id: `${repo}:${path}` },
  item: { kind: "skill", name, repo, path, commit: "a".repeat(40) },
  foundOn: "skills.sh",
});
const results = combineSearchResults({
  found: [
    {
      source: "skills.sh",
      more: false,
      results: [
        listing("same-name", "example/one", "skills/one"),
        listing("same-name", "example/two", "skills/two"),
        listing("other", "example/three", "skills/three"),
      ],
    },
  ],
  skipped: [],
});
const resultsFor = (ids) => ({
  ...results,
  results: results.results.filter((candidate) => ids.includes(candidate.id)),
});
const pools = new Map([
  ["one", resultsFor([results.results[0].id, results.results[1].id])],
  ["two", resultsFor([results.results[2].id])],
]);
const searchResultsForNeed = (need) => pools.get(need) ?? resultsFor([]);

async function completion() {
  const needs = ["one", "two"];
  const discovery = await searchBelts({
    needs,
    local: async () => [],
    publicBelts: async () => [],
  });
  return startPartialBeltCompletion({
    needs,
    discovery,
    searchResults: results,
  });
}

test("selects by result identity, switches needs, removes additions, and keeps initial items separate", async () => {
  const c = await completion();
  const outcomes = ["loaded", "loaded"];
  let loadIndex = 0;
  const finished = [];
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => async () => ({ status: outcomes[loadIndex++] }),
    onFinish: (result) => finished.push(result),
  });
  assert.equal(builder.view().need, "one");
  assert.deepEqual(
    builder.view().candidates.map((candidate) => candidate.id),
    pools.get("one").results.map((candidate) => candidate.id),
  );

  await builder.add(results.results[1].id);
  assert.equal(c.added().length, 1);
  assert.deepEqual(c.missing(), ["two"]);

  builder.switchNeed(1);
  assert.equal(builder.view().need, "two");
  assert.deepEqual(
    builder.view().candidates.map((candidate) => candidate.id),
    [results.results[2].id],
  );
  await builder.add(results.results[2].id);
  assert.equal(c.missing().length, 0);

  // The public remove method is the screen's row action, retaining the explicit reference.
  const added = c.added();
  assert.equal(builder.remove(added[0].ref), true);
  assert.deepEqual(c.missing(), ["one"]);
  assert.equal(c.startBeltId, null);
  builder.finish();
  assert.deepEqual(
    finished[0].added.map((entry) => entry.ref),
    [added[1].ref],
  );
});

test("waiting and refused additions remain uncovered with their reasons, and cancel returns no final set", async () => {
  const c = await completion();
  const finished = [];
  let loadIndex = 0;
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: (_result, _need) => {
      const result =
        loadIndex++ === 0
          ? { status: "waiting", message: "approval is pending" }
          : { status: "refused", message: "load was refused" };
      return async () => result;
    },
    onFinish: (result) => finished.push(result),
  });
  const first = builder.view().candidates[0];
  await builder.add(first.id);
  assert.deepEqual(builder.view().missing, ["one", "two"]);
  assert.match(builder.view().notices.join(" "), /approval is pending/);
  await builder.switchNeed(1);
  await builder.add(builder.view().candidates[0].id);
  assert.deepEqual(builder.view().missing, ["one", "two"]);
  assert.match(builder.view().notices.join(" "), /load was refused/);
  builder.cancel();
  assert.deepEqual(finished, [{ status: "cancelled", added: [] }]);
});

test("keyboard Add sends the focused candidate identity to the completion interface", async () => {
  const c = await completion();
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => async () => ({ status: "loaded" }),
    onFinish: () => {},
  });
  const screen = builder.screen;
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    c.added().map(({ ref }) => ref.id),
    ["example/one:skills/one"],
  );
});

test("Finish waits for a pending Add before returning the final additions", async () => {
  const c = await completion();
  let resolveLoad;
  const finished = [];
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    onFinish: (result) => finished.push(result),
  });
  const candidate = builder.view().candidates[0];
  const adding = builder.add(candidate.id);
  builder.finish();
  assert.deepEqual(finished, []);
  resolveLoad({ status: "loaded" });
  await adding;
  assert.equal(finished.length, 1);
  assert.deepEqual(
    finished[0].added.map(({ ref }) => ref.id),
    [`${candidate.origin.repo}:${candidate.origin.path}`],
  );
});

test("Cancel waits for pending additions and reports items that loaded", async () => {
  const c = await completion();
  let resolveLoad;
  const finished = [];
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    onFinish: (result) => finished.push(result),
  });
  const candidate = builder.view().candidates[0];
  const adding = builder.add(candidate.id);
  builder.cancel();
  assert.deepEqual(finished, []);
  resolveLoad({ status: "loaded" });
  await adding;
  assert.deepEqual(
    finished.map(({ status, added }) => ({
      status,
      ids: added.map(({ ref }) => ref.id),
    })),
    [
      {
        status: "cancelled",
        ids: [`${candidate.origin.repo}:${candidate.origin.path}`],
      },
    ],
  );
});

test("Escape waits for a pending Add and reports items that loaded", async () => {
  const c = await completion();
  let resolveLoad;
  const finished = [];
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    onFinish: (result) => finished.push(result),
  });
  const candidate = builder.view().candidates[0];
  const adding = builder.add(candidate.id);
  builder.screen.handleInput("\x1b");
  assert.doesNotThrow(() => builder.screen.handleInput("\x1b"));
  assert.deepEqual(finished, []);
  resolveLoad({ status: "loaded" });
  await adding;
  assert.deepEqual(
    finished[0].added.map(({ ref }) => ref.id),
    [`${candidate.origin.repo}:${candidate.origin.path}`],
  );
  assert.equal(finished[0].status, "cancelled");
  assert.equal(finished.length, 1);
});

test("Escape is ignored while Finish waits for a pending Add", async () => {
  const c = await completion();
  let resolveLoad;
  const finished = [];
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    onFinish: (result) => finished.push(result),
  });
  const candidate = builder.view().candidates[0];
  const adding = builder.add(candidate.id);
  builder.finish();
  assert.doesNotThrow(() => builder.screen.handleInput("\x1b"));
  resolveLoad({ status: "loaded" });
  await adding;
  assert.equal(finished.length, 1);
  assert.equal(finished[0].status, "finished");
});

test("keyboard Add reports a rejected load and leaves the need uncovered", async () => {
  const c = await completion();
  const builder = createPiPartialBeltBuilder({
    completion: c,
    searchResultsForNeed,
    resolveDraftItem: (result, need) => ({
      ...item(result.name, result.origin.repo, result.origin.path),
      need,
    }),
    load: () => async () => {
      throw new Error("synthetic load failure");
    },
    onFinish: () => {},
  });
  builder.screen.handleInput("\t");
  builder.screen.handleInput("\x1b[B");
  builder.screen.handleInput("\t");
  builder.screen.handleInput("\x1b[B");
  builder.screen.handleInput("\x1b[B");
  builder.screen.handleInput("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(c.missing(), ["one", "two"]);
  assert.match(
    builder.view().notices.join(" "),
    /same-name could not be added: synthetic load failure/,
  );
});

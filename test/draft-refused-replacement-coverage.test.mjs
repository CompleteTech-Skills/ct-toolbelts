import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/site-checks",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  };
}

function combined(source, names) {
  const results = names.map(skill).map(({ name, repo, path }) => ({
    source,
    name,
    listingUrl: `https://example.com/${source}/${name}`,
    repo,
    path,
    scores: [],
  }));
  return combineSearchResults({
    found: [{ source, results, more: false }],
    skipped: [],
  });
}

function selection(results, need, name) {
  const hit = results.results.find((result) => result.name === name);
  assert.ok(hit);
  return {
    need,
    resultId: hit.id,
    draftItem: {
      ref: { kind: "skill", id: name },
      item: { ...skill(name), found_on: [...hit.foundOn] },
      foundOn: hit.foundOn.join(", "),
    },
  };
}

test("a refused replacement leaves the need open until the original loads again", async () => {
  const contrast = "check contrast";
  const links = "check links";
  const needs = ["check spelling", contrast, links];
  const belt = {
    format_version: 1,
    name: "site-review",
    version: "1.0.0",
    tasks: ["check spelling"],
    items: [skill("spelling")],
  };
  const entry = {
    id: "a".repeat(64),
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
  };
  const snapshot = await readLibrarySearchSnapshot({
    list: async () => ({ entries: [entry], unreadable: [] }),
  });
  assert.deepEqual(snapshot.unreadable, []);
  const discovery = await searchBelts({
    needs,
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");

  const initial = combined("skills.sh", [
    "contrast-a",
    "contrast-b",
    "link-check",
  ]);
  const original = selection(initial, contrast, "contrast-a");
  const replacement = selection(initial, contrast, "contrast-b");
  const companion = selection(initial, links, "link-check");
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: [{ id: entry.id, belt }],
    searchResults: initial,
  });
  assert.equal(completion.offer.id, entry.id);
  assert.deepEqual(completion.offer.missing, [contrast, links]);

  function check(missing, ...successful) {
    assert.deepEqual(completion.missing(), missing);
    const byRef = (a, b) => a.ref.id.localeCompare(b.ref.id);
    const pair = ({ ref, item }) => ({ ref, item });
    const expected = successful
      .map(({ draftItem }) => pair(draftItem))
      .sort(byRef);
    const candidates = completion.added();
    assert.deepEqual(candidates.toSorted(byRef), expected);

    const question = buildSaveQuestion({
      candidates,
      events: [],
      takenNames: [],
    });
    assert.deepEqual(question.items.map(pair).sort(byRef), expected);

    const items = candidates.map(({ item }) => item);
    const update = offerBeltUpdate(entry, belt, items);
    if (expected.length === 0) {
      assert.equal(update, null);
    } else {
      assert.deepEqual(
        update.gained.toSorted(),
        expected.map(({ item }) => item.name).sort(),
      );
      const byName = (a, b) => a.name.localeCompare(b.name);
      assert.deepEqual(
        update.gainedItems.toSorted(byName),
        items.toSorted(byName),
      );
    }
    assert.deepEqual(belt, JSON.parse(entry.text));
  }

  const calls = [];
  function start(choice, searchResults) {
    const { promise, resolve } = Promise.withResolvers();
    const result = completion.addSelected({
      ...structuredClone(choice),
      searchResults,
      load() {
        calls.push(choice.resultId);
        return promise;
      },
    });
    return { result, resolve };
  }

  check([contrast, links]);
  const first = start(original);
  check([contrast, links]);
  first.resolve({ status: "loaded" });
  assert.deepEqual(await first.result, { status: "added" });
  check([links], original);

  const second = start(companion);
  check([links], original);
  second.resolve({ status: "loaded" });
  assert.deepEqual(await second.result, { status: "added" });
  check([], original, companion);

  assert.equal(completion.remove(original.draftItem.ref), true);
  check([contrast], companion);

  for (const outcome of [
    { status: "waiting", message: "Load pending" },
    { status: "refused", message: "Load declined" },
  ]) {
    const attempt = start(replacement);
    check([contrast], companion);
    attempt.resolve({ ...outcome });
    assert.deepEqual(await attempt.result, outcome);
    check([contrast], companion);
  }

  // The same skill now has a new listing ID and source.
  const refreshed = combined("skillsmp", ["contrast-a"]);
  const restored = selection(refreshed, contrast, "contrast-a");
  assert.notEqual(restored.resultId, original.resultId);
  const retry = start(restored, refreshed);
  assert.deepEqual(completion.candidates(), refreshed);
  check([contrast], companion);
  retry.resolve({ status: "loaded" });
  assert.deepEqual(await retry.result, { status: "added" });
  check([], companion, restored);
  assert.deepEqual(calls, [
    original.resultId,
    companion.resultId,
    replacement.resultId,
    replacement.resultId,
    restored.resultId,
  ]);
});

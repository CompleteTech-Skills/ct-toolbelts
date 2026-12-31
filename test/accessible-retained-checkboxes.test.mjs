import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function row(id, provider = "same-provider") {
  return {
    id,
    kind: "skill",
    name: "Similar skill",
    provider,
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  };
}

function retained(id, tokens) {
  return { id, kind: "skill", name: "Similar skill", tokens };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function checkboxFor(view, resultId) {
  return findElements(
    view.body,
    (node) => node.tag === "input" && node.attrs.value === resultId,
  )[0];
}

function assertBadgeReferencesResolve(view, searchState) {
  const ids = new Set(
    findElements(view.body, (node) => typeof node.attrs.id === "string").map(
      (node) => node.attrs.id,
    ),
  );
  for (const checkbox of findElements(
    view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  )) {
    const describedBy = checkbox.attrs["aria-describedby"];
    if (typeof describedBy !== "string") continue;
    for (const id of describedBy.trim().split(/\s+/)) {
      assert.ok(ids.has(id), `missing description target ${id}`);
    }
  }
  assert.deepEqual(
    accessibilityProblems(view),
    accessibilityProblems(searchView(searchState)),
  );
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("retained badges describe only their matching checkboxes across result updates", () => {
  const first = row("result-first", "provider-one");
  const second = row("result-second", "provider-two");
  const unrelated = row("result-unrelated", "provider-three");
  const retainedFirst = retained("usage-first", 700);
  const retainedSecond = retained("usage-second", 450);
  const mapping = new Map([
    [first.id, retainedFirst.id],
    [second.id, retainedSecond.id],
  ]);
  const newSession = { supported: true };

  const reorderedState = {
    state: "results",
    text: "similar",
    rows: [second, unrelated, first],
    skipped: [],
    selectedIds: [second.id],
  };
  const reordered = composeRetainedSearchView({
    searchState: reorderedState,
    retainedSnapshot: { staying: [retainedFirst, retainedSecond] },
    resultToUsageIds: mapping,
    newSession,
  }).view;

  assertBadgeReferencesResolve(reordered, reorderedState);
  assert.equal(
    checkboxFor(reordered, second.id).attrs["aria-describedby"],
    "result-0-details result-retained-0",
  );
  assert.equal(
    checkboxFor(reordered, first.id).attrs["aria-describedby"],
    "result-2-details result-retained-2",
  );
  assert.equal(
    checkboxFor(reordered, unrelated.id).attrs["aria-describedby"],
    "result-1-details",
  );
  assert.equal(checkboxFor(reordered, second.id).attrs.checked, true);
  assert.equal(checkboxFor(reordered, second.id).attrs.value, second.id);
  assert.match(renderNodes(reordered.body), /Select Similar skill/);
  assert.equal(
    countOccurrences(renderPage(reordered), 'value="new-session"'),
    1,
  );

  const removedState = {
    state: "results",
    text: "similar",
    rows: [second, unrelated, first],
    skipped: [],
    selectedIds: [second.id],
  };
  const removed = composeRetainedSearchView({
    searchState: removedState,
    retainedSnapshot: { staying: [retainedFirst] },
    resultToUsageIds: mapping,
    newSession,
  }).view;

  assertBadgeReferencesResolve(removed, removedState);
  assert.equal(
    checkboxFor(removed, second.id).attrs["aria-describedby"],
    "result-0-details",
  );
  assert.equal(
    checkboxFor(removed, first.id).attrs["aria-describedby"],
    "result-2-details result-retained-2",
  );
  assert.equal(checkboxFor(removed, second.id).attrs.value, second.id);
  assert.equal(
    countOccurrences(renderUpdate(removed).main, 'value="new-session"'),
    1,
  );

  const offlineState = {
    state: "offline",
    text: "similar",
    rows: [first, second, unrelated],
    skipped: [{ source: "skills.sh", reason: "offline", message: "Offline" }],
    selectedIds: [first.id],
  };
  const offline = composeRetainedSearchView({
    searchState: offlineState,
    retainedSnapshot: { staying: [retainedFirst, retainedSecond] },
    resultToUsageIds: mapping,
    newSession,
  }).view;

  assertBadgeReferencesResolve(offline, offlineState);
  assert.equal(
    checkboxFor(offline, first.id).attrs["aria-describedby"],
    "result-0-details result-retained-0",
  );
  assert.equal(
    checkboxFor(offline, second.id).attrs["aria-describedby"],
    "result-1-details result-retained-1",
  );
  assert.equal(checkboxFor(offline, first.id).attrs.checked, true);
  assert.match(renderPage(offline), /Offline/);
  assert.equal(
    countOccurrences(renderUpdate(offline).main, 'value="new-session"'),
    1,
  );
});

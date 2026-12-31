import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";
import { selectOmittedBeltItem } from "../packages/core/src/subset-later-selection.ts";

const beltRevision = "rev-1";
const item = (id, name = "same name") => ({
  id,
  name,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
});

async function omittedChoice() {
  const items = [item("one"), item("two"), item("three", "third name")];
  const suggestion = await suggestItems({
    job: "job",
    items,
    ask: async ({ item: asked }) => ({
      needed: asked.name === "third name",
      confidence: 1,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
  });
  return { items, suggestion };
}

test("full and cancelled choices do not offer later omitted items", async () => {
  const { suggestion, items } = await omittedChoice();
  assert.deepEqual(
    selectOmittedBeltItem({
      choice: chooseSuggestion(suggestion, "full"),
      originalBeltRevision: beltRevision,
      currentBeltRevision: beltRevision,
      currentMembership: [],
    }),
    { status: "ready", remaining: [], proposal: null },
  );
  assert.deepEqual(
    selectOmittedBeltItem({
      choice: chooseSuggestion(suggestion, "cancel"),
      originalBeltRevision: beltRevision,
      currentBeltRevision: beltRevision,
      currentMembership: [],
    }),
    { status: "unavailable", remaining: [] },
  );
  assert.equal(items.length, 3);
});

test("returns omitted items in belt order and selects by identifier across duplicate names", async () => {
  const { suggestion } = await omittedChoice();
  const choice = chooseSuggestion(suggestion, "suggested");
  const result = selectOmittedBeltItem({
    choice,
    originalBeltRevision: beltRevision,
    currentBeltRevision: beltRevision,
    currentMembership: [],
    selectedId: "two",
  });
  assert.deepEqual(result, {
    status: "ready",
    remaining: choice.canLoadLater,
    proposal: { type: "load", items: [choice.canLoadLater[1]] },
  });
  assert.equal(choice.canLoadLater[0].name, choice.canLoadLater[1].name);
});

test("a failed load stays outstanding; later membership removes a successful load", async () => {
  const { suggestion } = await omittedChoice();
  const choice = chooseSuggestion(suggestion, "suggested");
  const failedAttempt = selectOmittedBeltItem({
    choice,
    originalBeltRevision: beltRevision,
    currentBeltRevision: beltRevision,
    currentMembership: ["three"],
    selectedId: "one",
  });
  assert.equal(failedAttempt.status, "ready");
  assert.deepEqual(
    failedAttempt.proposal?.items.map(({ id }) => id),
    ["one"],
  );

  const afterFailure = selectOmittedBeltItem({
    choice,
    originalBeltRevision: beltRevision,
    currentBeltRevision: beltRevision,
    currentMembership: ["three"],
  });
  assert.deepEqual(
    afterFailure.remaining.map(({ id }) => id),
    ["one", "two"],
  );

  const afterSuccess = selectOmittedBeltItem({
    choice,
    originalBeltRevision: beltRevision,
    currentBeltRevision: beltRevision,
    currentMembership: ["one", "three"],
  });
  assert.deepEqual(
    afterSuccess.remaining.map(({ id }) => id),
    ["two"],
  );
  assert.deepEqual(
    selectOmittedBeltItem({
      choice,
      originalBeltRevision: beltRevision,
      currentBeltRevision: beltRevision,
      currentMembership: ["one", "three"],
      selectedId: "one",
    }),
    { status: "unavailable", remaining: [choice.canLoadLater[1]] },
  );
});

test("belt revision changes require a fresh subset selection", async () => {
  const { suggestion } = await omittedChoice();
  assert.deepEqual(
    selectOmittedBeltItem({
      choice: chooseSuggestion(suggestion, "suggested"),
      originalBeltRevision: beltRevision,
      currentBeltRevision: "rev-2",
      currentMembership: [],
      selectedId: "one",
    }),
    { status: "fresh-selection-required", remaining: [] },
  );
});

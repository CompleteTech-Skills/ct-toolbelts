import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";
import { selectOmittedBeltItem } from "../packages/core/src/subset-later-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readLaterChoice,
  subsetLaterChoiceView,
} from "../packages/picker/src/subset-later-choice-view.ts";

const makeItem = (id, overrides = {}) => ({
  id,
  name: "shared name",
  description: `${id} description`,
  kind: "skill",
  tokens: 150,
  private: false,
  ...overrides,
});

async function makeSuggestedChoice() {
  const items = [
    makeItem("alpha", { kind: "skill", tokens: 120 }),
    makeItem("beta", { kind: "tool", tokens: 240 }),
    makeItem("gamma", { name: "unique helper", tokens: 300 }),
  ];
  const suggestion = await suggestItems({
    job: "check a website",
    items,
    ask: async ({ item }) => ({
      needed: item.name === "unique helper",
      confidence: 1,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
  });
  return {
    items,
    suggestion,
    choice: chooseSuggestion(suggestion, "suggested"),
    fullChoice: chooseSuggestion(suggestion, "full"),
    cancelledChoice: chooseSuggestion(suggestion, "cancel"),
  };
}

function parseForms(html) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const values = {};
    const inputPattern =
      /<input\b[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g;
    for (const input of inner.matchAll(inputPattern)) {
      const name = input[1];
      const value = input[2];
      if (!Object.hasOwn(values, name)) values[name] = [];
      values[name].push(value);
    }
    forms.push({ values, inner });
  }
  return forms;
}

test("presents remaining items with kind, description, estimated size, and distinct labels for duplicate names", async () => {
  const { choice } = await makeSuggestedChoice();
  const view = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const html = renderNodes(view.body);

  assert.equal(view.title, "Choose an omitted belt item");
  assert.match(html, /skill: shared name \(alpha\)/);
  assert.match(html, /tool: shared name \(beta\)/);
  assert.match(html, /alpha description/);
  assert.match(html, /beta description/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.match(html, /about 240 tokens \(estimate\)/);
  assert.doesNotMatch(html, /unique helper/);
  assert.equal(view.announcement, "2 omitted items available to load.");
});

test("keeps distinct labels after one duplicate-named item is already loaded", async () => {
  const { choice } = await makeSuggestedChoice();
  const view = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["alpha", "gamma"],
  });
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /alpha description/);
  assert.match(html, /tool: shared name \(beta\)/);
  assert.equal(view.announcement, "1 omitted item available to load.");
});

test("keyboard submission after rows reorder returns the helper proposal for the chosen item id", async () => {
  const { choice } = await makeSuggestedChoice();
  const initialView = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const forms = parseForms(renderNodes(initialView.body));
  const betaForm = forms.find((form) => form.values.selectedId?.[0] === "beta");
  assert.ok(betaForm);

  // Reorder canLoadLater before submission without changing item ids.
  const reorderedChoice = {
    ...choice,
    canLoadLater: [...choice.canLoadLater].reverse(),
  };
  const submission = readLaterChoice(betaForm.values, {
    choice: reorderedChoice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const expected = selectOmittedBeltItem({
    choice: reorderedChoice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
    selectedId: "beta",
  });

  assert.equal(expected.status, "ready");
  assert.deepEqual(submission, {
    status: "proposal",
    proposal: expected.proposal,
  });
  assert.deepEqual(
    submission.proposal.items.map((entry) => entry.id),
    ["beta"],
  );
});

test("refuses an item added elsewhere before submission", async () => {
  const { choice } = await makeSuggestedChoice();
  const view = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const alphaForm = parseForms(renderNodes(view.body)).find(
    (form) => form.values.selectedId?.[0] === "alpha",
  );
  assert.ok(alphaForm);

  const submission = readLaterChoice(alphaForm.values, {
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["alpha", "gamma"],
  });
  assert.equal(submission.status, "unavailable");
  assert.match(submission.message, /no longer waiting to be added/i);
});

test("cancellation returns cancelled without proposing any item", async () => {
  const { choice } = await makeSuggestedChoice();
  const view = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const cancelForm = parseForms(renderNodes(view.body)).find(
    (form) => form.values.choice?.[0] === "cancel",
  );
  assert.ok(cancelForm);

  assert.deepEqual(
    readLaterChoice(cancelForm.values, {
      choice,
      originalBeltRevision: "rev-1",
      currentBeltRevision: "rev-1",
      currentMembership: ["gamma"],
    }),
    { status: "cancelled" },
  );
});

test("full-belt selection and fully loaded subsets explain everything has already been added", async () => {
  const { choice, fullChoice, items } = await makeSuggestedChoice();
  assert.deepEqual(fullChoice.items, items);
  assert.deepEqual(fullChoice.canLoadLater, []);

  const fullView = subsetLaterChoiceView({
    choice: fullChoice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: items.map((entry) => entry.id),
  });
  const fullHtml = renderNodes(fullView.body);
  assert.match(fullHtml, /full belt was selected/i);
  assert.match(fullHtml, /already been added/i);
  assert.doesNotMatch(fullHtml, /name="selectedId"/);

  const doneView = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["alpha", "beta", "gamma"],
  });
  const doneHtml = renderNodes(doneView.body);
  assert.match(doneHtml, /already been added/i);
  assert.doesNotMatch(doneHtml, /name="selectedId"/);

  const doneSubmit = readLaterChoice(
    {
      choice: ["load"],
      beltRevision: ["rev-1"],
      selectedId: ["alpha"],
    },
    {
      choice,
      originalBeltRevision: "rev-1",
      currentBeltRevision: "rev-1",
      currentMembership: ["alpha", "beta", "gamma"],
    },
  );
  assert.equal(doneSubmit.status, "unavailable");
  assert.match(doneSubmit.message, /already been added/i);
});

test("belt revision replacement requires a new selection in both view and submission", async () => {
  const { choice } = await makeSuggestedChoice();
  const initialView = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: ["gamma"],
  });
  const alphaForm = parseForms(renderNodes(initialView.body)).find(
    (form) => form.values.selectedId?.[0] === "alpha",
  );
  assert.ok(alphaForm);

  const replacedView = subsetLaterChoiceView({
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-2",
    currentMembership: ["gamma"],
  });
  const replacedHtml = renderNodes(replacedView.body);
  assert.match(replacedHtml, /belt changed/i);
  assert.match(replacedHtml, /new selection/i);
  assert.doesNotMatch(replacedHtml, /name="selectedId"/);

  const staleSubmit = readLaterChoice(alphaForm.values, {
    choice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-2",
    currentMembership: ["gamma"],
  });
  assert.equal(staleSubmit.status, "fresh-selection-required");
  assert.match(staleSubmit.message, /new selection/i);

  const mismatchedRevisionSubmit = readLaterChoice(
    {
      choice: ["load"],
      beltRevision: ["rev-old"],
      selectedId: ["alpha"],
    },
    {
      choice,
      originalBeltRevision: "rev-1",
      currentBeltRevision: "rev-1",
      currentMembership: ["gamma"],
    },
  );
  assert.equal(mismatchedRevisionSubmit.status, "fresh-selection-required");
});

test("unavailable prior choice and malformed submissions return clear non-loading results", async () => {
  const { choice, cancelledChoice } = await makeSuggestedChoice();
  const unavailableView = subsetLaterChoiceView({
    choice: cancelledChoice,
    originalBeltRevision: "rev-1",
    currentBeltRevision: "rev-1",
    currentMembership: [],
  });
  assert.match(renderNodes(unavailableView.body), /new selection/i);

  for (const badValues of [
    {},
    { choice: ["load"], beltRevision: ["rev-1"] },
    { choice: ["load"], beltRevision: ["rev-1"], selectedId: [""] },
    {
      choice: ["load"],
      beltRevision: ["rev-1"],
      selectedId: ["alpha", "beta"],
    },
    { choice: ["load"], selectedId: ["alpha"] },
    {
      choice: ["load", "cancel"],
      beltRevision: ["rev-1"],
      selectedId: ["alpha"],
    },
    { choice: ["unknown"], beltRevision: ["rev-1"], selectedId: ["alpha"] },
  ]) {
    const result = readLaterChoice(badValues, {
      choice,
      originalBeltRevision: "rev-1",
      currentBeltRevision: "rev-1",
      currentMembership: ["gamma"],
    });
    assert.equal(result.status, "needs-choice");
  }
});

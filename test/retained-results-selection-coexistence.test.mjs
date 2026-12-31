import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function* elements(nodes, ancestors = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    yield { node, ancestors };
    yield* elements(node.children, [...ancestors, node]);
  }
}

function byId(page, id) {
  const matches = page.filter(({ node }) => node.attrs.id === id);
  assert.equal(matches.length, 1, `expected one element with id ${id}`);
  return matches[0];
}

function isHidden({ attrs }) {
  return Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"] === "true";
}

function isVisible({ node, ancestors }) {
  return !isHidden(node) && !ancestors.some(isHidden);
}

function visibleText(node) {
  if (typeof node === "string") return node;
  if (isHidden(node)) return "";
  return node.children.map(visibleText).join("");
}

function visibleTexts(nodes, tag) {
  return [...elements(nodes)]
    .filter((entry) => entry.node.tag === tag && isVisible(entry))
    .map(({ node }) => visibleText(node));
}

function isEnabled({ node, ancestors }) {
  return (
    !Object.hasOwn(node.attrs, "disabled") &&
    !ancestors.some(
      (parent) =>
        parent.tag === "fieldset" && Object.hasOwn(parent.attrs, "disabled"),
    )
  );
}

function assertPickForm(page, rows, selectedId) {
  const { node: form } = byId(page, "pick-items-form");
  assert.equal(form.tag, "form");

  function belongsToPickForm({ node, ancestors }) {
    return node.attrs.form !== undefined
      ? node.attrs.form === form.attrs.id
      : ancestors.findLast((parent) => parent.tag === "form") === form;
  }

  // FormData(form, event.submitter) also includes a named submit button.
  const submitter = byId(page, "pick-items-submit");
  assert.equal(submitter.node.tag, "button");
  assert.equal(submitter.node.attrs.type, "submit");
  assert.ok(
    belongsToPickForm(submitter),
    "Choose selected must submit pick-items-form",
  );
  assert.ok(isEnabled(submitter), "Choose selected must be enabled");
  assert.equal(
    submitter.node.attrs.name,
    undefined,
    "Choose selected must be unnamed",
  );

  const fields = page.filter(
    (entry) =>
      (entry.node.tag === "input" || entry.node.tag === "select") &&
      belongsToPickForm(entry),
  );
  const actions = fields.filter(({ node }) => node.attrs.name === "action");
  assert.equal(actions.length, 1);
  assert.ok(isEnabled(actions[0]));
  assert.equal(actions[0].node.tag, "input");
  assert.equal(actions[0].node.attrs.type, "hidden");
  assert.equal(actions[0].node.attrs.value, "pick-items");

  const items = fields.filter(({ node }) => node.attrs.name === "item");
  assert.equal(items.length, rows.length);
  for (const { node } of items) {
    assert.equal(node.tag, "input");
    assert.equal(node.attrs.type, "checkbox");
  }
  const enabledItems = items.filter(isEnabled);
  assert.equal(enabledItems.length, rows.length, "each choice must be enabled");
  const submittedItems = enabledItems
    .filter(({ node }) => Object.hasOwn(node.attrs, "checked"))
    .map(({ node }) => node.attrs.value);
  assert.deepEqual(submittedItems, [selectedId]);
  assert.deepEqual(readPicks({ item: submittedItems }, rows), {
    ok: true,
    ids: [selectedId],
  });
  return enabledItems;
}

function descriptionIds(node) {
  return node.attrs["aria-describedby"]?.trim().split(/\s+/) ?? [];
}

function assertRestoredResults(body, searchState, selectedId, retainedIds) {
  const { rows } = searchState;
  const plainPage = [...elements(searchView(searchState).body)];
  const page = [...elements(body)];
  const items = assertPickForm(page, rows, selectedId);
  const { node: list } = byId(page, "search-results");
  const summary = byId(page, "selection-summary");
  assert.ok(isVisible(summary), "selection summary must be visible");
  assert.deepEqual(visibleTexts(summary.node.children, "p"), [
    "1 selected result: 1 skill, 0 tools.",
  ]);

  const badges = page.filter(({ node }) =>
    node.attrs.id?.startsWith("result-retained-"),
  );
  assert.equal(badges.length, retainedIds.length);
  const retainedMessage = "Unloaded, still in context";
  for (const [index, { id }] of rows.entries()) {
    const row = list.children[index];
    assert.equal(row.tag, "li");
    const checkbox = items.find((item) => item.ancestors.includes(row));
    assert.ok(checkbox, `missing pick checkbox for ${id}`);
    const { attrs } = checkbox.node;
    assert.equal(attrs.value, id);
    assert.equal(Object.hasOwn(attrs, "checked"), id === selectedId);

    const retained = retainedIds.includes(id);
    assert.equal(
      countOccurrences(visibleText(row), retainedMessage),
      retained ? 1 : 0,
      `unexpected visible retained message count for ${id}`,
    );
    // Retention appends one reference to the checkbox's existing descriptions.
    const plain = byId(plainPage, `result-item-${index}`);
    const existing = descriptionIds(plain.node);
    const badgeId = `result-retained-${index}`;
    assert.deepEqual(
      descriptionIds(checkbox.node),
      retained ? [...existing, badgeId] : existing,
      `unexpected description references for ${id}`,
    );
    for (const reference of existing) {
      const target = byId(page, reference);
      assert.ok(
        target.ancestors.includes(row),
        `${reference} belongs in the row for ${id}`,
      );
    }
    if (!retained) continue;
    const badge = byId(page, badgeId);
    assert.ok(
      badge.ancestors.includes(row),
      `${badgeId} belongs in the row for ${id}`,
    );
    assert.ok(isVisible(badge), `hidden retained badge for ${id}`);
    assert.ok(
      visibleText(badge.node).includes(retainedMessage),
      `missing visible retained message for ${id}`,
    );
  }
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

function assertNewSessionOffer(body, html) {
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
  assert.equal(countOccurrences(html, "Start a new session"), 1);
  assert.ok(visibleTexts(body, "button").includes("Start a new session"));
}

function makeFixture() {
  const skillRow = {
    id: "res-skill-lint",
    kind: "skill",
    name: "Lint helper",
    provider: "example-org",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [{ source: "skills.sh", label: "Stars", value: 42 }],
  };
  const toolRow = {
    id: "res-tool-format",
    kind: "tool",
    name: "JSON formatter",
    provider: "example-org",
    sources: ["local-tools"],
    trust: "Trust not known",
    scores: [],
  };
  const skillUsage = {
    id: 'usage:["skill","example-org/lint-helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 900,
  };
  const toolUsage = {
    id: 'usage:["tool","local-tools","json-formatter"]',
    kind: "tool",
    name: "JSON formatter",
    tokens: 450,
  };
  const rows = [skillRow, toolRow];
  const snapshot = {
    text: "lint",
    rows,
    skipped: [],
    state: {
      state: "results",
      text: "lint",
      rows,
      skipped: [],
    },
  };
  const resultToUsageIds = new Map([
    [skillRow.id, skillUsage.id],
    [toolRow.id, toolUsage.id],
  ]);

  let saved = startSearchPreviewReturn(snapshot);
  saved = updateSearchPreviewReturn(saved, snapshot, {
    action: ["pick-items"],
    item: [skillRow.id],
  });
  const returnedState = returnToSearchResults(snapshot, saved);

  return {
    skillRow,
    toolRow,
    skillUsage,
    toolUsage,
    resultToUsageIds,
    returnedState,
  };
}

test("retained badges and restored preview selections coexist across retention changes", () => {
  const {
    skillRow,
    toolRow,
    skillUsage,
    toolUsage,
    resultToUsageIds,
    returnedState,
  } = makeFixture();
  const newSession = { supported: true };

  assert.deepEqual(returnedState.selectedIds, [skillRow.id]);

  // 1. Checked skill remains in context after unloading; tool does not.
  const skillRetained = findRetained([
    { ...skillUsage, loaded: false, inContext: true },
    { ...toolUsage, loaded: true, inContext: true, definitionInContext: true },
  ]);
  const viewWithSkill = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: skillRetained },
    resultToUsageIds,
    newSession,
  });
  const htmlSkill = renderNodes(viewWithSkill.view.body);
  assertRestoredResults(viewWithSkill.view.body, returnedState, skillRow.id, [
    skillRow.id,
  ]);

  assert.deepEqual(
    viewWithSkill.matched.map(({ resultId, usageId }) => ({
      resultId,
      usageId,
    })),
    [{ resultId: skillRow.id, usageId: skillUsage.id }],
  );
  assert.match(htmlSkill, /id="result-retained-0"/);
  assert.doesNotMatch(htmlSkill, /id="result-retained-1"/);
  assertNewSessionOffer(viewWithSkill.view.body, htmlSkill);
  assert.match(
    viewWithSkill.view.announcement ?? "",
    /Still in the conversation: skill Lint helper\./,
  );

  // 2. Unchecked tool remains in context after unloading; skill is reloaded.
  const toolRetained = findRetained([
    { ...skillUsage, loaded: true, inContext: true },
    { ...toolUsage, loaded: false, inContext: true, definitionInContext: true },
  ]);
  const viewWithTool = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: toolRetained },
    resultToUsageIds,
    newSession,
  });
  const htmlTool = renderNodes(viewWithTool.view.body);
  assertRestoredResults(viewWithTool.view.body, returnedState, skillRow.id, [
    toolRow.id,
  ]);

  assert.deepEqual(
    viewWithTool.matched.map(({ resultId, usageId }) => ({
      resultId,
      usageId,
    })),
    [{ resultId: toolRow.id, usageId: toolUsage.id }],
  );
  assert.doesNotMatch(htmlTool, /id="result-retained-0"/);
  assert.match(htmlTool, /id="result-retained-1"/);
  assertNewSessionOffer(viewWithTool.view.body, htmlTool);
  assert.match(
    viewWithTool.view.announcement ?? "",
    /Still in the conversation: tool JSON formatter\./,
  );

  // 3. Both remain in context after unloading.
  const bothRetained = findRetained([
    { ...skillUsage, loaded: false, inContext: true },
    { ...toolUsage, loaded: false, inContext: true, definitionInContext: true },
  ]);
  const viewWithBoth = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: bothRetained },
    resultToUsageIds,
    newSession,
  });
  const htmlBoth = renderNodes(viewWithBoth.view.body);
  assertRestoredResults(viewWithBoth.view.body, returnedState, skillRow.id, [
    skillRow.id,
    toolRow.id,
  ]);

  assert.deepEqual(
    viewWithBoth.matched.map(({ resultId }) => resultId),
    [skillRow.id, toolRow.id],
  );
  assert.match(htmlBoth, /id="result-retained-0"/);
  assert.match(htmlBoth, /id="result-retained-1"/);
  assertNewSessionOffer(viewWithBoth.view.body, htmlBoth);

  // 4. Retention clears: badges and new-session offer disappear, selection stays.
  const clearedRetained = findRetained([
    { ...skillUsage, loaded: true, inContext: true },
    { ...toolUsage, loaded: true, inContext: true, definitionInContext: true },
  ]);
  assert.deepEqual(clearedRetained, []);

  const viewCleared = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: clearedRetained },
    resultToUsageIds,
    newSession,
  });
  const htmlCleared = renderNodes(viewCleared.view.body);
  assertRestoredResults(viewCleared.view.body, returnedState, skillRow.id, []);

  assert.deepEqual(viewCleared.matched, []);
  assert.deepEqual(viewCleared.retainedItems, []);
  assert.doesNotMatch(htmlCleared, /result-retained-/);
  assert.doesNotMatch(htmlCleared, /Unloaded, still in context/);
  assert.equal(countOccurrences(htmlCleared, 'value="new-session"'), 0);
  assert.equal(countOccurrences(htmlCleared, "Start a new session"), 0);
  assert.equal(viewCleared.view.announcement, "2 results, 0 skipped sources.");
  assert.deepEqual(returnedState.selectedIds, [skillRow.id]);
});

test("unsupported new-session guidance clears while restored selection remains", () => {
  const { skillRow, toolRow, toolUsage, resultToUsageIds, returnedState } =
    makeFixture();
  const newSession = {
    supported: false,
    reason: "This agent cannot start a new session from the picker.",
  };

  const toolRetained = findRetained([
    { ...toolUsage, loaded: false, inContext: true, definitionInContext: true },
  ]);
  const withRetained = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: toolRetained },
    resultToUsageIds,
    newSession,
  });
  const htmlWith = renderNodes(withRetained.view.body);
  assertRestoredResults(withRetained.view.body, returnedState, skillRow.id, [
    toolRow.id,
  ]);

  assert.doesNotMatch(htmlWith, /id="result-retained-0"/);
  assert.match(htmlWith, /id="result-retained-1"/);
  const guidance = visibleTexts(withRetained.view.body, "p");
  assert.ok(guidance.includes(newSession.reason));
  assert.ok(guidance.includes("Start a new session in your agent."));
  assert.equal(countOccurrences(htmlWith, 'value="new-session"'), 0);

  const cleared = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: [] },
    resultToUsageIds,
    newSession,
  });
  const htmlCleared = renderNodes(cleared.view.body);
  assertRestoredResults(cleared.view.body, returnedState, skillRow.id, []);

  assert.doesNotMatch(htmlCleared, /result-retained-/);
  assert.doesNotMatch(htmlCleared, /Start a new session in your agent\./);
  assert.doesNotMatch(
    htmlCleared,
    /This agent cannot start a new session from the picker\./,
  );
});

test("same-name unrelated row and mismatched kind do not badge or alter selection", () => {
  const { skillRow, toolRow, skillUsage, toolUsage, returnedState } =
    makeFixture();
  const unrelatedSameName = {
    id: "res-skill-other",
    kind: "skill",
    name: "Lint helper",
    provider: "other-org",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  };
  const searchState = {
    ...returnedState,
    rows: [skillRow, toolRow, unrelatedSameName],
  };
  const retained = findRetained([
    { ...skillUsage, loaded: false, inContext: true },
    { ...toolUsage, loaded: false, inContext: true, definitionInContext: true },
  ]);

  // Deliberately map the unrelated same-name skill to the tool usage id.
  const resultToUsageIds = {
    [toolRow.id]: toolUsage.id,
    [unrelatedSameName.id]: toolUsage.id,
  };
  const composed = composeRetainedSearchView({
    searchState,
    retainedSnapshot: { staying: retained },
    resultToUsageIds,
    newSession: { supported: true },
  });
  assertRestoredResults(composed.view.body, searchState, skillRow.id, [
    toolRow.id,
  ]);
});

test("restored choices keep their row descriptions as a badge appears and clears after reordering", () => {
  const { skillRow, toolRow, skillUsage, resultToUsageIds, returnedState } =
    makeFixture();
  const searchState = {
    ...returnedState,
    rows: [
      { ...toolRow, description: "Format a JSON document." },
      { ...skillRow, description: "Check a file for lint errors." },
    ],
  };
  const retained = findRetained([
    { ...skillUsage, loaded: false, inContext: true },
  ]);
  for (const [staying, expectedIds] of [
    [retained, [skillRow.id]],
    [[], []],
  ]) {
    const { view } = composeRetainedSearchView({
      searchState,
      retainedSnapshot: { staying },
      resultToUsageIds,
      newSession: { supported: true },
    });
    assertRestoredResults(view.body, searchState, skillRow.id, expectedIds);
  }
});

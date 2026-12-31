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
import { readPicks } from "../packages/picker/src/search-view.ts";

function isElement(node) {
  return typeof node === "object" && node !== null && "tag" in node;
}

function collectElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (predicate(node)) found.push(node);
    collectElements(node.children, predicate, found);
  }
  return found;
}

function nodeText(node) {
  if (typeof node === "string") return node;
  if (!isElement(node)) return "";
  return node.children.map(nodeText).join("");
}

function readPickFormState(body) {
  const checkboxes = collectElements(
    body,
    (el) =>
      el.tag === "input" &&
      el.attrs.type === "checkbox" &&
      el.attrs.name === "item" &&
      el.attrs.form === "pick-items-form",
  );
  const byValue = new Map(
    checkboxes.map((el) => [
      String(el.attrs.value),
      {
        id: el.attrs.id,
        checked: el.attrs.checked === true,
        ariaDescribedBy: el.attrs["aria-describedby"] ?? null,
      },
    ]),
  );
  const submittedItems = checkboxes
    .filter((el) => el.attrs.checked === true)
    .map((el) => String(el.attrs.value));
  return { byValue, submittedItems };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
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
    rows,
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
    rows,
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
  const formSkill = readPickFormState(viewWithSkill.view.body);

  assert.deepEqual(
    viewWithSkill.matched.map(({ resultId, usageId }) => ({
      resultId,
      usageId,
    })),
    [{ resultId: skillRow.id, usageId: skillUsage.id }],
  );
  assert.match(htmlSkill, /id="result-retained-0"/);
  assert.doesNotMatch(htmlSkill, /id="result-retained-1"/);
  assert.equal(formSkill.byValue.get(skillRow.id)?.checked, true);
  assert.equal(
    formSkill.byValue.get(skillRow.id)?.ariaDescribedBy,
    "result-retained-0",
  );
  assert.equal(formSkill.byValue.get(toolRow.id)?.checked, false);
  assert.equal(formSkill.byValue.get(toolRow.id)?.ariaDescribedBy, null);
  assert.deepEqual(formSkill.submittedItems, [skillRow.id]);
  assert.deepEqual(readPicks({ item: formSkill.submittedItems }, rows), {
    ok: true,
    ids: [skillRow.id],
  });
  assert.match(htmlSkill, /1 selected result: 1 skill, 0 tools\./);
  assert.equal(countOccurrences(htmlSkill, 'value="new-session"'), 1);
  assert.equal(countOccurrences(htmlSkill, "Start a new session"), 1);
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
  const formTool = readPickFormState(viewWithTool.view.body);

  assert.deepEqual(
    viewWithTool.matched.map(({ resultId, usageId }) => ({
      resultId,
      usageId,
    })),
    [{ resultId: toolRow.id, usageId: toolUsage.id }],
  );
  assert.doesNotMatch(htmlTool, /id="result-retained-0"/);
  assert.match(htmlTool, /id="result-retained-1"/);
  // Retention alone neither drops the checked skill nor selects the tool.
  assert.equal(formTool.byValue.get(skillRow.id)?.checked, true);
  assert.equal(formTool.byValue.get(skillRow.id)?.ariaDescribedBy, null);
  assert.equal(formTool.byValue.get(toolRow.id)?.checked, false);
  assert.equal(
    formTool.byValue.get(toolRow.id)?.ariaDescribedBy,
    "result-retained-1",
  );
  assert.deepEqual(formTool.submittedItems, [skillRow.id]);
  assert.deepEqual(readPicks({ item: formTool.submittedItems }, rows), {
    ok: true,
    ids: [skillRow.id],
  });
  assert.match(htmlTool, /1 selected result: 1 skill, 0 tools\./);
  assert.equal(countOccurrences(htmlTool, 'value="new-session"'), 1);
  assert.equal(countOccurrences(htmlTool, "Start a new session"), 1);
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
  const formBoth = readPickFormState(viewWithBoth.view.body);

  assert.deepEqual(
    viewWithBoth.matched.map(({ resultId }) => resultId),
    [skillRow.id, toolRow.id],
  );
  assert.match(htmlBoth, /id="result-retained-0"/);
  assert.match(htmlBoth, /id="result-retained-1"/);
  assert.equal(formBoth.byValue.get(skillRow.id)?.checked, true);
  assert.equal(
    formBoth.byValue.get(skillRow.id)?.ariaDescribedBy,
    "result-retained-0",
  );
  assert.equal(formBoth.byValue.get(toolRow.id)?.checked, false);
  assert.equal(
    formBoth.byValue.get(toolRow.id)?.ariaDescribedBy,
    "result-retained-1",
  );
  assert.deepEqual(formBoth.submittedItems, [skillRow.id]);
  assert.equal(countOccurrences(htmlBoth, 'value="new-session"'), 1);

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
  const formCleared = readPickFormState(viewCleared.view.body);

  assert.deepEqual(viewCleared.matched, []);
  assert.deepEqual(viewCleared.retainedItems, []);
  assert.doesNotMatch(htmlCleared, /result-retained-/);
  assert.doesNotMatch(htmlCleared, /Unloaded, still in context/);
  assert.equal(countOccurrences(htmlCleared, 'value="new-session"'), 0);
  assert.equal(countOccurrences(htmlCleared, "Start a new session"), 0);
  assert.equal(formCleared.byValue.get(skillRow.id)?.checked, true);
  assert.equal(formCleared.byValue.get(skillRow.id)?.ariaDescribedBy, null);
  assert.equal(formCleared.byValue.get(toolRow.id)?.checked, false);
  assert.equal(formCleared.byValue.get(toolRow.id)?.ariaDescribedBy, null);
  assert.deepEqual(formCleared.submittedItems, [skillRow.id]);
  assert.deepEqual(readPicks({ item: formCleared.submittedItems }, rows), {
    ok: true,
    ids: [skillRow.id],
  });
  assert.equal(viewCleared.view.announcement, "2 results, 0 skipped sources.");
  assert.deepEqual(returnedState.selectedIds, [skillRow.id]);
});

test("unsupported new-session guidance clears while restored selection remains", () => {
  const {
    skillRow,
    toolRow,
    toolUsage,
    rows,
    resultToUsageIds,
    returnedState,
  } = makeFixture();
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
  const formWith = readPickFormState(withRetained.view.body);

  assert.match(htmlWith, /id="result-retained-1"/);
  assert.match(
    htmlWith,
    /This agent cannot start a new session from the picker\./,
  );
  assert.match(htmlWith, /Start a new session in your agent\./);
  assert.equal(countOccurrences(htmlWith, 'value="new-session"'), 0);
  assert.deepEqual(formWith.submittedItems, [skillRow.id]);
  assert.equal(formWith.byValue.get(toolRow.id)?.checked, false);

  const cleared = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: [] },
    resultToUsageIds,
    newSession,
  });
  const htmlCleared = renderNodes(cleared.view.body);
  const formCleared = readPickFormState(cleared.view.body);

  assert.doesNotMatch(htmlCleared, /result-retained-/);
  assert.doesNotMatch(htmlCleared, /Start a new session in your agent\./);
  assert.doesNotMatch(
    htmlCleared,
    /This agent cannot start a new session from the picker\./,
  );
  assert.deepEqual(formCleared.submittedItems, [skillRow.id]);
  assert.deepEqual(readPicks({ item: formCleared.submittedItems }, rows), {
    ok: true,
    ids: [skillRow.id],
  });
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
  const form = readPickFormState(composed.view.body);
  const badgeNodes = collectElements(
    composed.view.body,
    (el) =>
      typeof el.attrs.id === "string" &&
      el.attrs.id.startsWith("result-retained-"),
  );

  assert.deepEqual(
    badgeNodes.map((el) => el.attrs.id),
    ["result-retained-1"],
  );
  assert.match(nodeText(badgeNodes[0]), /Unloaded, still in context/);
  assert.deepEqual(form.submittedItems, [skillRow.id]);
  assert.equal(form.byValue.get(skillRow.id)?.checked, true);
  assert.equal(form.byValue.get(toolRow.id)?.checked, false);
  assert.equal(form.byValue.get(unrelatedSameName.id)?.checked, false);
  assert.equal(form.byValue.get(unrelatedSameName.id)?.ariaDescribedBy, null);
});

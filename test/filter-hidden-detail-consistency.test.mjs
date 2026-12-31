import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { queryHiddenMatchDetail } from "../packages/core/src/query-hidden-match-detail.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryKindExamples,
  filterRecoveryKindExamplesSection,
} from "../packages/picker/src/filter-recovery-kind-examples.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { createHiddenMatchPickerPages } from "../packages/picker/src/hidden-match-picker-pages.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const QUERY_TEXT = "lantern guard";
const PUNCTUATED_TASK = "audit ci/cd secrets, v2!";
const SKILL_ID = "skill:lantern-guard";
const TOOL_ID = "tool:lantern-guard-cli";
const DECOY_ID = "belt:weather-notes";

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeRawEntries() {
  return [
    {
      // Category intentionally omitted so inferFields works it out as "security".
      id: SKILL_ID,
      name: "Lantern Guard",
      description: "Audit secrets, permissions, and security threats.",
      kind: marked("skill", "stated"),
      tasks: marked(
        [{ verb: "audit", object: "ci/cd secrets, v2!" }],
        "stated",
      ),
      useCases: marked(["check release pipelines"], "stated"),
      sourceTags: ["security", "audit"],
      sources: marked(["https://example.test/synthetic-skill"], "stated"),
      private: false,
      mayBeSaved: true,
    },
    {
      // Similarly named tool with a stated category.
      id: TOOL_ID,
      name: "Lantern Guard CLI",
      description: "Command-line utility for lantern guard checks.",
      kind: marked("tool", "stated"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked(
        [{ verb: "audit", object: "ci/cd secrets, v2!" }],
        "stated",
      ),
      useCases: marked(["run automated verification"], "stated"),
      sources: marked(["https://example.test/synthetic-tool"], "stated"),
      private: false,
      mayBeSaved: true,
    },
    {
      id: DECOY_ID,
      name: "Weather Notes",
      description: "Summarize weekly rainfall readings.",
      kind: marked("belt", "stated"),
      category: marked("data-and-analysis", "stated"),
      tasks: marked([{ verb: "summarize", object: "rain totals" }], "stated"),
      sources: marked(["https://example.test/synthetic-belt"], "stated"),
      private: false,
      mayBeSaved: true,
    },
  ];
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function formValuesOf(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const { name, value } = input.attrs;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function findFormByButtonId(view, buttonId) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

function findFilterForm(view) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "select" && node.attrs.name === "category",
      ).length > 0,
  );
}

function readSelectedOption(form, name) {
  const select = findElements(
    form.children,
    (node) => node.tag === "select" && node.attrs.name === name,
  )[0];
  assert.ok(select, `expected select[name="${name}"]`);
  const selected = findElements(
    select.children,
    (node) => node.tag === "option" && node.attrs.selected === true,
  )[0];
  return selected ? selected.attrs.value : "";
}

function submitFilterForm(index, view, overrides, previous) {
  const form = findFilterForm(view);
  assert.ok(form, "expected filter form in view");
  const values = { ...formValuesOf(form) };
  for (const name of ["task", "category", "kind"]) {
    values[name] = [readSelectedOption(form, name)];
  }
  const textInput = findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.name === "text",
  )[0];
  if (textInput && typeof textInput.attrs.value === "string") {
    values.text = [textInput.attrs.value];
  }
  for (const [key, value] of Object.entries(overrides)) {
    values[key] = [value];
  }
  const outcome = handleFilteredNavigation(
    index,
    values,
    previous ? { previous } : { limit: 5 },
  );
  assert.equal(outcome.ok, true);
  return outcome;
}

function originTextForStatus(status) {
  return status === "inferred"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function statusForOrigin(origin) {
  return origin === "worked-out" ? "inferred" : "stated";
}

test("cross-checks recovery examples against hidden detail from inferred category through type constraint and back", async () => {
  const rawEntries = makeRawEntries();
  const enriched = rawEntries.map((entry) =>
    inferFields(structuredClone(entry)),
  );

  // Confirm synthetic inference produced the expected worked-out category for the skill.
  const skillEntry = enriched.find((entry) => entry.id === SKILL_ID);
  const toolEntry = enriched.find((entry) => entry.id === TOOL_ID);
  assert.deepEqual(skillEntry?.category, marked("security", "worked-out"));
  assert.deepEqual(
    toolEntry?.category,
    marked("testing-and-quality", "stated"),
  );

  const index = await openLocalIndex(memoryFile());
  await index.add("saved", rawEntries);
  const storedBefore = structuredClone(index.all());
  assert.equal(index.get(SKILL_ID)?.category, undefined);

  // Step 1: start from an inferred category mismatch that hides the only matching skill
  // (and also hides the similarly named tool).
  const initialQuery = {
    text: QUERY_TEXT,
    filters: {
      task: PUNCTUATED_TASK,
      category: "documents-and-files",
    },
  };
  const initialNav = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: [QUERY_TEXT],
      task: [PUNCTUATED_TASK],
      category: ["documents-and-files"],
    },
    { limit: 5 },
  );
  assert.equal(initialNav.ok, true);
  assert.equal(initialNav.state.result?.total, 0);
  assert.equal(initialNav.state.result?.hidden.total, 2);
  assert.deepEqual(accessibilityProblems(initialNav.view), []);

  const skillHiddenBefore = queryHiddenMatchDetail(
    enriched,
    SKILL_ID,
    initialQuery,
  );
  const toolHiddenBefore = queryHiddenMatchDetail(
    enriched,
    TOOL_ID,
    initialQuery,
  );
  assert.deepEqual(skillHiddenBefore.status, "available");
  assert.deepEqual(skillHiddenBefore.failures, [
    {
      field: "category",
      requested: "documents-and-files",
      stored: { status: "inferred", value: "security" },
    },
  ]);
  assert.deepEqual(toolHiddenBefore.status, "available");
  assert.deepEqual(toolHiddenBefore.failures, [
    {
      field: "category",
      requested: "documents-and-files",
      stored: { status: "stated", value: "testing-and-quality" },
    },
  ]);

  // Verify the rendered hidden-match review pages expose the same provenance.
  const hiddenPages = createHiddenMatchPickerPages(
    initialNav.state,
    rawEntries,
  );
  const reviewForm = findFormByButtonId(
    hiddenPages.view,
    "review-hidden-matches",
  );
  assert.ok(reviewForm, "expected review-hidden-matches control");
  assert.equal(hiddenPages.handle(formValuesOf(reviewForm)), true);
  const hiddenHtml = renderNodes(hiddenPages.view.body);
  assert.match(hiddenHtml, /Lantern Guard<\/h3>/);
  assert.match(hiddenHtml, /security \(inferred by Tool Belts\)/);
  assert.match(hiddenHtml, /Lantern Guard CLI<\/h3>/);
  assert.match(hiddenHtml, /testing-and-quality \(stated by the source\)/);
  assert.deepEqual(accessibilityProblems(hiddenPages.view), []);

  // Step 2: add the second type constraint ("skill") through the rendered filter form.
  const constrainedNav = submitFilterForm(
    index,
    initialNav.view,
    { kind: "skill" },
    initialNav.state,
  );
  const constrainedFilters = {
    task: PUNCTUATED_TASK,
    category: "documents-and-files",
    kind: "skill",
  };
  assert.equal(constrainedNav.state.result?.total, 0);
  assert.deepEqual(constrainedNav.state.filters, constrainedFilters);
  assert.deepEqual(accessibilityProblems(constrainedNav.view), []);

  const skillHiddenConstrained = queryHiddenMatchDetail(enriched, SKILL_ID, {
    text: QUERY_TEXT,
    filters: constrainedFilters,
  });
  const toolHiddenConstrained = queryHiddenMatchDetail(enriched, TOOL_ID, {
    text: QUERY_TEXT,
    filters: constrainedFilters,
  });
  assert.deepEqual(skillHiddenConstrained.failures, [
    {
      field: "category",
      requested: "documents-and-files",
      stored: { status: "inferred", value: "security" },
    },
  ]);
  assert.deepEqual(toolHiddenConstrained.failures, [
    {
      field: "kind",
      requested: "skill",
      stored: { status: "stated", value: "tool" },
    },
    {
      field: "category",
      requested: "documents-and-files",
      stored: { status: "stated", value: "testing-and-quality" },
    },
  ]);

  // Cross-check the picker's recovery examples section against queryHiddenMatchDetail
  // and actual filtered results.
  const recovery = buildFilterRecoveryKindExamples(
    enriched,
    constrainedFilters,
  );
  assert.equal(recovery.hasEmptyResults, true);
  assert.equal(recovery.currentCount, 0);
  assert.deepEqual(
    recovery.suggestions.map((s) => ({ filter: s.filter, found: s.found })),
    suggestRemoval(enriched, constrainedFilters),
  );
  assert.deepEqual(recovery.suggestions, [
    {
      filter: "category",
      found: 1,
      examples: [
        {
          id: SKILL_ID,
          name: "Lantern Guard",
          kind: "skill",
          taskOrigin: "stated",
          categoryOrigin: null,
        },
      ],
    },
  ]);

  const recoverySection = filterRecoveryKindExamplesSection(
    enriched,
    constrainedFilters,
  );
  assert.ok(recoverySection);
  assert.deepEqual(
    accessibilityProblems({
      title: "Browse index",
      body: [recoverySection],
      announcement: null,
    }),
    [],
  );

  // Exercise the rendered recovery control for removing category.
  const removeCategoryForm = findFormByButtonId(
    { body: [recoverySection] },
    "filter-recovery-remove-category",
  );
  assert.ok(removeCategoryForm, "expected category recovery form");
  const removeCategoryValues = formValuesOf(removeCategoryForm);
  const parsedRecovery = readIndexFilters(removeCategoryValues);
  assert.equal(parsedRecovery.ok, true);
  assert.deepEqual(parsedRecovery.filters, {
    task: PUNCTUATED_TASK,
    kind: "skill",
  });
  const recoveredByFilterView = applyIndexFilters(
    enriched,
    parsedRecovery.filters,
  );
  assert.deepEqual(
    recoveredByFilterView.map((entry) => entry.id),
    [SKILL_ID],
  );

  // Exercise the rendered hidden-section recovery control in filtered navigation.
  const navClearCategory = findFormByButtonId(
    constrainedNav.view,
    "clear-hidden-category",
  );
  assert.ok(navClearCategory, "expected clear-hidden-category control");
  const navClearValues = formValuesOf(navClearCategory);
  assert.deepEqual(navClearValues.text, [QUERY_TEXT]);
  assert.deepEqual(navClearValues.task, [PUNCTUATED_TASK]);
  assert.deepEqual(navClearValues.kind, ["skill"]);
  assert.equal(navClearValues.category, undefined);

  const recoveredNav = handleFilteredNavigation(index, navClearValues, {
    previous: constrainedNav.state,
  });
  assert.equal(recoveredNav.ok, true);
  assert.equal(recoveredNav.state.result?.total, 1);
  assert.deepEqual(
    recoveredNav.state.result?.hits.map((hit) => hit.id),
    [SKILL_ID],
  );
  assert.deepEqual(recoveredNav.state.filters, {
    task: PUNCTUATED_TASK,
    kind: "skill",
  });

  // Compare provenance shown in the recovered row with the hidden detail before recovery.
  const hiddenCategoryFailure = skillHiddenConstrained.failures.find(
    (failure) => failure.field === "category",
  );
  assert.ok(hiddenCategoryFailure);
  assert.equal(hiddenCategoryFailure.stored.status, "inferred");
  assert.equal(
    statusForOrigin(skillEntry.category.origin),
    hiddenCategoryFailure.stored.status,
  );
  // After removing category, category is no longer an active filter in the example metadata.
  assert.equal(recovery.suggestions[0].examples[0].categoryOrigin, null);

  const recoveredRowText = textOf(
    findElements(
      recoveredNav.view.body,
      (node) => node.tag === "li" && node.attrs.id === "result-item-0",
    )[0],
  );
  assert.ok(
    recoveredRowText.includes(
      `${hiddenCategoryFailure.stored.value} (${originTextForStatus(hiddenCategoryFailure.stored.status)})`,
    ),
    `expected recovered row to include category provenance, got: ${recoveredRowText}`,
  );
  assert.ok(
    recoveredRowText.includes(`${PUNCTUATED_TASK} (stated by the source)`),
    `expected recovered row to include punctuated task provenance, got: ${recoveredRowText}`,
  );

  // Also check indexFilterView row text for the same recovered filters.
  const filterView = indexFilterView(enriched, parsedRecovery.filters);
  const filterViewHtml = renderNodes(filterView.body);
  assert.match(filterViewHtml, /security \(worked out by Tool Belts\)/);
  assert.match(
    filterViewHtml,
    /audit ci\/cd secrets, v2! \(stated by the source\)/,
  );
  assert.deepEqual(accessibilityProblems(filterView), []);

  // Step 3: switch category to the similarly named tool's stated category ("testing-and-quality")
  // while keeping task and kind="skill", so both category and kind relaxations are productive.
  const dualNav = submitFilterForm(
    index,
    recoveredNav.view,
    { category: "testing-and-quality", kind: "skill" },
    recoveredNav.state,
  );
  const dualFilters = {
    task: PUNCTUATED_TASK,
    category: "testing-and-quality",
    kind: "skill",
  };
  assert.equal(dualNav.state.result?.total, 0);
  assert.deepEqual(dualNav.state.filters, dualFilters);

  const dualRecovery = buildFilterRecoveryKindExamples(enriched, dualFilters);
  assert.deepEqual(
    dualRecovery.suggestions.map((s) => ({
      filter: s.filter,
      found: s.found,
      ids: s.examples.map((e) => e.id),
    })),
    [
      { filter: "category", found: 1, ids: [SKILL_ID] },
      { filter: "kind", found: 1, ids: [TOOL_ID] },
    ],
  );

  const dualSection = filterRecoveryKindExamplesSection(enriched, dualFilters);
  assert.ok(dualSection);

  // Removing kind exposes the similarly named tool with its stated category.
  const kindRemoval = dualRecovery.suggestions.find(
    (suggestion) => suggestion.filter === "kind",
  );
  assert.ok(kindRemoval);
  assert.equal(kindRemoval.examples[0].categoryOrigin, "stated");
  assert.equal(kindRemoval.examples[0].taskOrigin, "stated");
  const removeKindForm = findFormByButtonId(
    { body: [dualSection] },
    "filter-recovery-remove-kind",
  );
  assert.ok(removeKindForm);
  const parsedRemoveKind = readIndexFilters(formValuesOf(removeKindForm));
  assert.equal(parsedRemoveKind.ok, true);
  assert.deepEqual(parsedRemoveKind.filters, {
    task: PUNCTUATED_TASK,
    category: "testing-and-quality",
  });
  assert.deepEqual(
    applyIndexFilters(enriched, parsedRemoveKind.filters).map((e) => e.id),
    [TOOL_ID],
  );

  const toolHiddenBeforeKindRemoval = queryHiddenMatchDetail(
    enriched,
    TOOL_ID,
    { text: QUERY_TEXT, filters: dualFilters },
  );
  assert.deepEqual(toolHiddenBeforeKindRemoval.failures, [
    {
      field: "kind",
      requested: "skill",
      stored: { status: "stated", value: "tool" },
    },
  ]);

  const navClearKind = findFormByButtonId(dualNav.view, "clear-hidden-kind");
  assert.ok(navClearKind);
  const toolRecoveredNav = handleFilteredNavigation(
    index,
    formValuesOf(navClearKind),
    { previous: dualNav.state },
  );
  assert.equal(toolRecoveredNav.ok, true);
  assert.deepEqual(
    toolRecoveredNav.state.result?.hits.map((hit) => hit.id),
    [TOOL_ID],
  );
  const toolRowText = textOf(
    findElements(
      toolRecoveredNav.view.body,
      (node) => node.tag === "li" && node.attrs.id === "result-item-0",
    )[0],
  );
  assert.ok(
    toolRowText.includes("testing-and-quality (stated by the source)"),
    `expected tool row to show stated category provenance, got: ${toolRowText}`,
  );
  assert.ok(
    toolRowText.includes("tool (stated by the source)"),
    `expected tool row to show stated kind provenance, got: ${toolRowText}`,
  );

  // Step 4: return to the original empty result through the rendered filter controls.
  const returnedNav = submitFilterForm(
    index,
    toolRecoveredNav.view,
    {
      task: PUNCTUATED_TASK,
      category: "documents-and-files",
      kind: "skill",
    },
    toolRecoveredNav.state,
  );
  assert.equal(returnedNav.state.result?.total, 0);
  assert.deepEqual(returnedNav.state.filters, constrainedFilters);
  assert.deepEqual(
    buildFilterRecoveryKindExamples(enriched, returnedNav.state.filters),
    recovery,
  );
  assert.deepEqual(
    queryHiddenMatchDetail(enriched, SKILL_ID, {
      text: QUERY_TEXT,
      filters: returnedNav.state.filters,
    }),
    skillHiddenConstrained,
  );
  assert.deepEqual(accessibilityProblems(returnedNav.view), []);

  // Raw stored index entries must remain completely unchanged.
  assert.deepEqual(index.all(), storedBefore);
});

test("preserves punctuated task values and never substitutes similarly named entries for missing IDs", () => {
  const entries = makeRawEntries().map((entry) =>
    inferFields(structuredClone(entry)),
  );
  const filters = {
    task: PUNCTUATED_TASK,
    category: "documents-and-files",
    kind: "skill",
  };

  const view = indexFilterView(entries, filters);
  const form = findFilterForm(view);
  assert.ok(form, "expected filter form");
  assert.equal(readSelectedOption(form, "task"), PUNCTUATED_TASK);

  const missing = queryHiddenMatchDetail(entries, "skill:does-not-exist", {
    text: QUERY_TEXT,
    filters,
  });
  assert.deepEqual(missing, {
    status: "unavailable",
    reason: "missing-id",
    id: "skill:does-not-exist",
  });

  // Unrelated decoy is excluded from all single-filter recovery sets.
  const recovery = buildFilterRecoveryKindExamples(entries, filters);
  for (const suggestion of recovery.suggestions) {
    assert.equal(
      suggestion.examples.some((example) => example.id === DECOY_ID),
      false,
    );
  }
});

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
    (node) =>
      node.tag === "input" &&
      node.attrs.type === "hidden" &&
      node.attrs.disabled === undefined,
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
        (node) =>
          node.tag === "button" &&
          node.attrs.id === buttonId &&
          node.attrs.type === "submit" &&
          node.attrs.disabled === undefined,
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

function readFilterOption(form, name, requested) {
  const select = findElements(
    form.children,
    (node) =>
      node.tag === "select" &&
      node.attrs.name === name &&
      node.attrs.disabled === undefined,
  )[0];
  assert.ok(select, `expected enabled select[name="${name}"]`);
  const options = findElements(
    select.children,
    (node) => node.tag === "option" && node.attrs.disabled === undefined,
  );
  const option =
    requested === undefined
      ? (options.find((node) => node.attrs.selected === true) ?? options[0])
      : options.find((node) => node.attrs.value === requested);
  assert.ok(
    option,
    `expected enabled ${name} option for ${requested ?? "current selection"}`,
  );
  return option.attrs.value;
}

function submitFilterForm(index, view, overrides, previous) {
  const form = findFormByButtonId(view, "filter-submit");
  assert.ok(form, "expected enabled filter submit button");
  const values = formValuesOf(form);
  for (const name of ["task", "category", "kind"]) {
    values[name] = [readFilterOption(form, name, overrides[name])];
  }
  const textInput = findElements(
    form.children,
    (node) =>
      node.tag === "input" &&
      node.attrs.name === "text" &&
      node.attrs.disabled === undefined,
  )[0];
  assert.ok(textInput, "expected enabled search input");
  values.text = [textInput.attrs.value];
  const outcome = handleFilteredNavigation(
    index,
    values,
    previous ? { previous } : { limit: 5 },
  );
  assert.equal(outcome.ok, true);
  return outcome;
}

function checkedQuery(nav, expectedFilters) {
  const { text, filters } = nav.state;
  assert.equal(text, QUERY_TEXT);
  assert.deepEqual(filters, expectedFilters);
  assert.deepEqual(accessibilityProblems(nav.view), []);
  return { text, filters };
}

function checkRecoverySection(entries, filters, suggestions) {
  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  assert.deepEqual(
    accessibilityProblems({
      title: "Browse index",
      body: [section],
      announcement: null,
    }),
    [],
  );

  const expectedText = {
    [SKILL_ID]: `Lantern Guard (skill) — matching task (${PUNCTUATED_TASK}): stated by the source`,
    [TOOL_ID]: `Lantern Guard CLI (tool) — matching task (${PUNCTUATED_TASK}): stated by the source — matching category (testing-and-quality): stated by the source`,
  };
  const groups = findElements(
    section.children,
    (node) => node.tag === "section",
  );
  assert.equal(groups.length, suggestions.length);
  for (const { filter, examples } of suggestions) {
    const group = groups.find(
      (node) => node.attrs.id === `filter-recovery-group-${filter}`,
    );
    assert.ok(group, `expected recovery group for ${filter}`);
    const items = findElements(group.children, (node) => node.tag === "li");
    assert.deepEqual(
      items.map(textOf),
      examples.map(({ id }) => expectedText[id]),
    );

    const form = findFormByButtonId(
      { body: group.children },
      `filter-recovery-remove-${filter}`,
    );
    assert.ok(form, `expected ${filter} removal in its own group`);
    assert.equal(textOf(form), `Remove the ${filter} filter (1 result)`);
    const values = formValuesOf(form);
    assert.deepEqual(values.action, ["filter-index"]);
    const parsed = readIndexFilters(values);
    assert.equal(parsed.ok, true);
    const remaining = { ...filters };
    delete remaining[filter];
    assert.deepEqual(parsed.filters, remaining);
    assert.deepEqual(
      applyIndexFilters(entries, parsed.filters).map((entry) => entry.id),
      examples.map((example) => example.id),
    );
  }
}

function recoverHidden(index, nav, { filter, examples }) {
  const form = findFormByButtonId(nav.view, `clear-hidden-${filter}`);
  assert.ok(form, `expected clear-hidden-${filter} control`);
  const remaining = { ...nav.state.filters };
  delete remaining[filter];
  const values = formValuesOf(form);
  assert.deepEqual(values.text, [QUERY_TEXT]);
  assert.equal(values[filter], undefined);
  for (const [name, value] of Object.entries(remaining)) {
    assert.deepEqual(values[name], [value]);
  }
  const recovered = handleFilteredNavigation(index, values, {
    previous: nav.state,
  });
  assert.equal(recovered.ok, true);
  checkedQuery(recovered, remaining);
  assert.equal(recovered.state.result?.total, examples.length);
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    examples.map((example) => example.id),
  );
  // Each removal in this fixture reveals just one entry.
  const [row] = findElements(
    recovered.view.body,
    (node) => node.tag === "li" && node.attrs.id === "result-item-0",
  );
  assert.ok(row, "expected a recovered result row");
  assert.deepEqual(
    findElements(row.children, (node) => node.tag === "h3").map(textOf),
    [examples[0].name],
  );
  const rowText = textOf(row);
  assert.ok(rowText.includes(`${PUNCTUATED_TASK} (stated by the source)`));
  return { nav: recovered, rowText };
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
  const initialQuery = checkedQuery(initialNav, {
    task: PUNCTUATED_TASK,
    category: "documents-and-files",
  });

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
  assert.deepEqual(accessibilityProblems(hiddenPages.view), []);
  const reviewForm = findFormByButtonId(
    hiddenPages.view,
    "review-hidden-matches",
  );
  assert.ok(reviewForm, "expected review-hidden-matches control");
  assert.equal(hiddenPages.handle(formValuesOf(reviewForm)), true);
  const hiddenRows = findElements(
    hiddenPages.view.body,
    (node) => node.tag === "li",
  );
  assert.deepEqual(
    new Set(
      hiddenRows.map((row) =>
        findElements(
          row.children,
          (node) => node.tag === "h3" || node.tag === "dd",
        ).map(textOf),
      ),
    ),
    new Set([
      ["Lantern Guard", "security (inferred by Tool Belts)"],
      ["Lantern Guard CLI", "testing-and-quality (stated by the source)"],
    ]),
  );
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
  const constrainedQuery = checkedQuery(constrainedNav, constrainedFilters);

  const skillHiddenConstrained = queryHiddenMatchDetail(
    enriched,
    SKILL_ID,
    constrainedQuery,
  );
  const toolHiddenConstrained = queryHiddenMatchDetail(
    enriched,
    TOOL_ID,
    constrainedQuery,
  );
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

  checkRecoverySection(enriched, constrainedFilters, recovery.suggestions);
  const { nav: recoveredNav, rowText: recoveredRowText } = recoverHidden(
    index,
    constrainedNav,
    recovery.suggestions[0],
  );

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

  assert.ok(
    recoveredRowText.includes(
      `${hiddenCategoryFailure.stored.value} (${originTextForStatus(hiddenCategoryFailure.stored.status)})`,
    ),
    `expected recovered row to include category provenance, got: ${recoveredRowText}`,
  );

  // Also check indexFilterView row text for the same recovered filters.
  const filterView = indexFilterView(enriched, recoveredNav.state.filters);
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
    { category: "testing-and-quality" },
    recoveredNav.state,
  );
  const dualFilters = {
    task: PUNCTUATED_TASK,
    category: "testing-and-quality",
    kind: "skill",
  };
  assert.equal(dualNav.state.result?.total, 0);
  const dualQuery = checkedQuery(dualNav, dualFilters);

  const dualRecovery = buildFilterRecoveryKindExamples(enriched, dualFilters);
  assert.deepEqual(dualRecovery.suggestions, [
    recovery.suggestions[0],
    {
      filter: "kind",
      found: 1,
      examples: [
        {
          id: TOOL_ID,
          name: "Lantern Guard CLI",
          kind: "tool",
          taskOrigin: "stated",
          categoryOrigin: "stated",
        },
      ],
    },
  ]);
  checkRecoverySection(enriched, dualFilters, dualRecovery.suggestions);

  const skillHiddenDual = queryHiddenMatchDetail(enriched, SKILL_ID, dualQuery);
  assert.deepEqual(skillHiddenDual.failures, [
    {
      field: "category",
      requested: "testing-and-quality",
      stored: { status: "inferred", value: "security" },
    },
  ]);
  const toolHiddenBeforeKindRemoval = queryHiddenMatchDetail(
    enriched,
    TOOL_ID,
    dualQuery,
  );
  assert.deepEqual(toolHiddenBeforeKindRemoval.failures, [
    {
      field: "kind",
      requested: "skill",
      stored: { status: "stated", value: "tool" },
    },
  ]);

  // Start both recoveries from the same empty view.
  const [removeCategory, removeKind] = dualRecovery.suggestions;
  recoverHidden(index, dualNav, removeCategory);
  const { nav: toolRecoveredNav, rowText: toolRowText } = recoverHidden(
    index,
    dualNav,
    removeKind,
  );
  assert.ok(
    toolRowText.includes("testing-and-quality (stated by the source)"),
    `expected tool row to show stated category provenance, got: ${toolRowText}`,
  );
  assert.ok(
    toolRowText.includes("tool (stated by the source)"),
    `expected tool row to show stated kind provenance, got: ${toolRowText}`,
  );

  // Step 4: return to the constrained empty result without reselecting the task.
  const returnedNav = submitFilterForm(
    index,
    toolRecoveredNav.view,
    { category: "documents-and-files", kind: "skill" },
    toolRecoveredNav.state,
  );
  assert.equal(returnedNav.state.result?.total, 0);
  const returnedQuery = checkedQuery(returnedNav, constrainedFilters);
  assert.deepEqual(
    buildFilterRecoveryKindExamples(enriched, returnedQuery.filters),
    recovery,
  );
  assert.deepEqual(
    queryHiddenMatchDetail(enriched, SKILL_ID, returnedQuery),
    skillHiddenConstrained,
  );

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
  assert.deepEqual(accessibilityProblems(view), []);
  const form = findFilterForm(view);
  assert.ok(form, "expected filter form");
  assert.equal(readFilterOption(form, "task"), PUNCTUATED_TASK);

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

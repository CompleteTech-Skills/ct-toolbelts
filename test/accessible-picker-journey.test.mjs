import assert from "node:assert/strict";
import test from "node:test";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import {
  accessibilityProblems,
  announceScoreChange,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import {
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import {
  PICKER_COLOURS,
  PICKER_STYLE,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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
  return node.children.map(textOf).join("").trim();
}

function appendValue(values, name, value) {
  values[name] = [...(values[name] ?? []), value];
}

function readFormValues(
  view,
  form,
  { overrides = {}, includeCheckboxValues = [] } = {},
) {
  const values = {};
  const formId = typeof form.attrs.id === "string" ? form.attrs.id : undefined;

  const controls = [
    ...findElements(form.children, (node) =>
      ["input", "select"].includes(node.tag.toLowerCase()),
    ),
    ...(formId === undefined
      ? []
      : findElements(
          view.body,
          (node) =>
            ["input", "select"].includes(node.tag.toLowerCase()) &&
            node.attrs.form === formId,
        )),
  ];

  const seen = new Set();
  for (const control of controls) {
    if (seen.has(control)) continue;
    seen.add(control);
    const name = control.attrs.name;
    if (typeof name !== "string" || name === "") continue;

    if (Object.hasOwn(overrides, name)) {
      continue;
    }

    const tag = control.tag.toLowerCase();
    if (tag === "select") {
      const options = findElements(
        control.children,
        (node) => node.tag.toLowerCase() === "option",
      );
      const selected =
        options.find((option) => option.attrs.selected === true) ?? options[0];
      if (selected && typeof selected.attrs.value === "string") {
        appendValue(values, name, selected.attrs.value);
      }
      continue;
    }

    const type =
      typeof control.attrs.type === "string"
        ? control.attrs.type.toLowerCase()
        : "text";
    const value =
      typeof control.attrs.value === "string" ? control.attrs.value : "";

    if (type === "checkbox" || type === "radio") {
      if (
        control.attrs.checked === true ||
        includeCheckboxValues.includes(value)
      ) {
        appendValue(values, name, value);
      }
      continue;
    }

    appendValue(values, name, value);
  }

  for (const [name, list] of Object.entries(overrides)) {
    if (list !== undefined) {
      values[name] = [...list];
    }
  }

  return values;
}

function findFormByButtonId(view, buttonId) {
  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) =>
          node.tag.toLowerCase() === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

function findFormByButtonText(view, text) {
  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag.toLowerCase() === "button" && textOf(node) === text,
      ).length > 0,
  );
}

function findFormById(view, id) {
  return findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form" && node.attrs.id === id,
  )[0];
}

function assertAccessibleView(view, step) {
  const problems = accessibilityProblems(view);
  assert.deepEqual(problems, [], `${step}: expected no accessibility problems`);

  const ids = new Set();
  for (const node of findElements(
    view.body,
    (element) => typeof element.attrs.id === "string",
  )) {
    const id = node.attrs.id;
    assert.equal(ids.has(id), false, `${step}: duplicate id ${id}`);
    ids.add(id);
  }

  for (const node of findElements(
    view.body,
    (element) =>
      element.tag.toLowerCase() === "button" ||
      element.tag.toLowerCase() === "a",
  )) {
    assert.ok(
      textOf(node) !== "" ||
        (typeof node.attrs["aria-label"] === "string" &&
          node.attrs["aria-label"].trim() !== ""),
      `${step}: native action needs a visible or aria label`,
    );
  }

  const submitButtons = findElements(
    view.body,
    (element) =>
      element.tag.toLowerCase() === "button" &&
      (element.attrs.type === undefined || element.attrs.type === "submit"),
  );
  assert.ok(submitButtons.length > 0, `${step}: expected native submit action`);

  const update = renderUpdate(view);
  assert.equal(typeof update.title, "string");
  assert.equal(typeof update.main, "string");
  assert.doesNotMatch(
    update.main,
    /\sstyle=/i,
    `${step}: view must not rely on inline styles`,
  );
  return update;
}

function assertWarningUnderstandableWithoutColor(update, warning, step) {
  assert.ok(warning.symbol.trim() !== "", `${step}: missing text symbol`);
  assert.ok(warning.label.trim() !== "", `${step}: missing level label`);
  assert.ok(
    warning.message !== null && warning.message.trim() !== "",
    `${step}: missing warning message`,
  );

  assert.ok(
    update.main.includes(warning.symbol),
    `${step}: main view should include non-color symbol`,
  );
  assert.ok(
    update.main.includes(warning.label),
    `${step}: main view should include warning label`,
  );
  assert.ok(
    update.main.includes(warning.score),
    `${step}: main view should include numeric score`,
  );
  assert.ok(
    update.main.includes(warning.message),
    `${step}: main view should include plain-language warning message`,
  );

  const announcement = update.announcement ?? "";
  assert.ok(
    announcement.includes(warning.label) &&
      announcement.includes(warning.score) &&
      announcement.includes(warning.message),
    `${step}: announcement must explain warning without color`,
  );
  assert.doesNotMatch(
    update.main,
    /#[0-9a-f]{6}\b|\b(?:red|green|yellow|amber)\b/i,
    `${step}: warning must not rely on color names or hex colors`,
  );
}

function makeSyntheticEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
  };
}

test("composed search, filter, selection and unload journey keeps labels, keyboard actions and announcements", async () => {
  // 1. Contrast and visible focus style checks on exported picker tokens.
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      `colour token ${colour.name} must meet contrast`,
    );
  }
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline\s*:/s);
  assert.doesNotMatch(PICKER_STYLE, /outline\s*:\s*none\b/i);

  // 2. Filter journey: hide a match with a category filter, then recover it.
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeSyntheticEntry({
      id: "skill:security-audit",
      name: "Security Audit",
      category: marked("security"),
      description: "Audit packages for known vulnerabilities.",
      tasks: marked([{ verb: "audit", object: "packages" }]),
    }),
    makeSyntheticEntry({
      id: "skill:quality-audit",
      name: "Quality Audit",
      category: marked("testing-and-quality"),
      description: "Audit test coverage and flaky assertions.",
      tasks: marked([{ verb: "audit", object: "tests" }]),
    }),
  ]);

  const browseState = startFilteredNavigation(index);
  const browseUpdate = assertAccessibleView(browseState.view, "browse");
  assert.match(browseUpdate.announcement ?? "", /browse by category/i);

  const filterForm = findFormByButtonId(browseState.view, "filter-submit");
  assert.ok(filterForm, "filter form should be present");
  const filterValues = readFormValues(browseState.view, filterForm, {
    overrides: {
      text: ["audit"],
      category: ["security"],
    },
  });
  const filtered = handleFilteredNavigation(index, filterValues, {
    previous: browseState,
  });
  assert.equal(filtered.ok, true);
  const filteredUpdate = assertAccessibleView(filtered.view, "filtered");
  assert.match(filteredUpdate.announcement ?? "", /1 of 1 result/i);
  assert.match(
    filteredUpdate.announcement ?? "",
    /1 text match is hidden by the category filter/i,
  );

  const clearHiddenForm = findFormByButtonId(
    filtered.view,
    "clear-hidden-category",
  );
  assert.ok(clearHiddenForm, "recovery form should be present");
  assert.match(filteredUpdate.main, /Clear the category filter/i);
  const clearHiddenValues = readFormValues(filtered.view, clearHiddenForm);
  const recovered = handleFilteredNavigation(index, clearHiddenValues, {
    previous: filtered.state,
  });
  assert.equal(recovered.ok, true);
  const recoveredUpdate = assertAccessibleView(recovered.view, "recovered");
  assert.match(recoveredUpdate.announcement ?? "", /2 of 2 results/i);
  assert.doesNotMatch(recoveredUpdate.announcement ?? "", /hidden by/i);

  const selectResultForm = findFormByButtonId(
    recovered.view,
    "select-result-0",
  );
  assert.ok(selectResultForm, "result selection form should be present");
  const selectResultValues = readFormValues(recovered.view, selectResultForm);
  const selectedDetail = handleFilteredNavigation(index, selectResultValues, {
    previous: recovered.state,
  });
  assert.equal(selectedDetail.ok, true);
  const detailUpdate = assertAccessibleView(
    selectedDetail.view,
    "selected detail",
  );
  assert.match(detailUpdate.announcement ?? "", /^Selected /);

  // 3. Search and selection journey: drive the search view form and cross a warning level.
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Security Audit",
            listingUrl: "https://skills.sh/example/security-audit",
            description: "Checks dependency risks.",
            repo: "github.com/example-org/security-skills",
            path: "skills/security-audit",
            scores: [{ label: "Installs", value: 42 }],
          },
          {
            source: "skills.sh",
            name: "Quality Audit",
            listingUrl: "https://skills.sh/example/quality-audit",
            description: "Checks test suites.",
            repo: "github.com/example-org/quality-skills",
            path: "skills/quality-audit",
            scores: [{ label: "Installs", value: 18 }],
          },
        ],
      },
    ],
    skipped: [
      {
        source: "agentskill.sh",
        reason: "offline",
        message: "Offline.",
      },
    ],
  });

  const beltMatches = rankBelts(
    ["audit packages"],
    [
      {
        source: "saved",
        entry: makeSyntheticEntry({
          id: "belt:audit-kit",
          name: "Audit Kit",
          kind: marked("belt"),
          description: "Combined audit workflow.",
          tasks: marked([{ verb: "audit", object: "packages" }]),
        }),
      },
    ],
  );

  const snapshot = buildSearchSelection({
    text: "audit",
    combined,
    belts: {
      matches: beltMatches,
      next: "offer-belt",
      message: "Found 1 matching belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
    trustLabels: {
      "belt:audit-kit": "Approved locally",
    },
  });

  const searchUpdate = assertAccessibleView(snapshot.view, "search results");
  assert.match(
    searchUpdate.announcement ?? "",
    /3 results, 1 skipped source\./i,
  );

  const pickForm = findFormById(snapshot.view, "pick-items-form");
  assert.ok(pickForm, "pick-items form should be present");
  const skillRows = snapshot.rows.filter((row) => row.kind === "skill");
  assert.equal(skillRows.length, 2);
  const firstSkill = skillRows[0];
  const secondSkill = skillRows[1];

  // First selection: score stays Good.
  const firstPickValues = readFormValues(snapshot.view, pickForm, {
    includeCheckboxValues: [firstSkill.id],
  });
  const goodScore = calculateLoadScore({
    items: [{ kind: "skill", tokens: 600, loaded: true }],
    totalContext: 10000,
  });
  assert.equal(goodScore.level, "good");

  const goodSelection = await selectSearchResult({
    requestId: "req-good",
    values: firstPickValues,
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Selected audit item",
        items: [
          {
            id: firstSkill.id,
            kind: "skill",
            name: firstSkill.name,
            provider: firstSkill.provider,
            trust: firstSkill.trust,
            tokens: 600,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: goodScore,
      estimate: false,
      personPresent: true,
    }),
  });
  assert.equal(goodSelection.ok, true);
  const goodUpdate = assertAccessibleView(
    goodSelection.view,
    "belt preview good",
  );
  assert.match(goodUpdate.announcement ?? "", /Good/);

  // Second selection: adding another item pushes score into Strong warning.
  const bothPickValues = readFormValues(snapshot.view, pickForm, {
    includeCheckboxValues: [firstSkill.id, secondSkill.id],
  });
  const warningScore = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 600, loaded: true },
      { kind: "skill", tokens: 3000, loaded: true },
    ],
    totalContext: 10000,
  });
  assert.equal(warningScore.level, "strong-warning");

  const warningSelection = await selectSearchResult({
    requestId: "req-warning",
    values: bothPickValues,
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Selected audit items",
        items: [
          {
            id: firstSkill.id,
            kind: "skill",
            name: firstSkill.name,
            provider: firstSkill.provider,
            trust: firstSkill.trust,
            tokens: 600,
          },
          {
            id: secondSkill.id,
            kind: "skill",
            name: secondSkill.name,
            provider: secondSkill.provider,
            trust: secondSkill.trust,
            tokens: 3000,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: warningScore,
      estimate: false,
      personPresent: true,
    }),
  });
  assert.equal(warningSelection.ok, true);
  const warningUpdate = assertAccessibleView(
    warningSelection.view,
    "belt preview warning",
  );
  assertWarningUnderstandableWithoutColor(
    warningUpdate,
    warningSelection.beltInput.warning,
    "belt preview warning",
  );
  assert.match(
    announceScoreChange(
      describeScore(goodScore, { estimate: false, personPresent: true }),
      warningSelection.beltInput.warning,
    ) ?? "",
    /Strong warning/i,
  );

  // Confirm strong-warning gating using the form exposed by beltView.
  const beltForm = findElements(
    warningSelection.view.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.ok(beltForm, "belt load form should be present");
  const unconfirmedValues = readFormValues(warningSelection.view, beltForm);
  const refusedLoad = readLoadRequest(
    unconfirmedValues,
    warningSelection.beltInput,
  );
  assert.equal(refusedLoad.ok, false);
  const confirmedValues = readFormValues(warningSelection.view, beltForm, {
    includeCheckboxValues: ["yes"],
  });
  const allowedLoad = readLoadRequest(
    confirmedValues,
    warningSelection.beltInput,
  );
  assert.equal(allowedLoad.ok, true);
  assert.deepEqual(allowedLoad.items, [firstSkill.id, secondSkill.id]);

  // 4. Unload journey: submit exposed unload form, confirm refusal has no side effect,
  //    then unload successfully and inspect announcement after score changes again.
  let loadedRows = [
    { id: firstSkill.id, kind: "skill", name: firstSkill.name, tokens: 600 },
    { id: secondSkill.id, kind: "skill", name: secondSkill.name, tokens: 3000 },
  ];
  const currentSnapshot = () => {
    const score = calculateLoadScore({
      items: loadedRows.map((row) => ({
        kind: row.kind,
        tokens: row.tokens,
        loaded: true,
      })),
      totalContext: 10000,
    });
    return {
      loaded: loadedRows.map((row) => ({ ...row })),
      staying: [],
      warning: describeScore(score, { estimate: false, personPresent: true }),
    };
  };

  const beforeUnload = currentSnapshot();
  const loadedView = loadedItemsView(beforeUnload);
  const loadedUpdate = assertAccessibleView(loadedView, "loaded items");
  assert.match(loadedUpdate.main, /Strong warning/);

  const unloadForm = findFormByButtonText(
    loadedView,
    `Unload ${secondSkill.name}`,
  );
  assert.ok(unloadForm, "unload form should be present");
  const unloadValues = readFormValues(loadedView, unloadForm);

  const refusedUnloadView = await handleUnload(unloadValues, {
    read: async () => currentSnapshot(),
    unload: async () => ({ ok: false, message: "Still in use." }),
  });
  const refusedUnloadUpdate = assertAccessibleView(
    refusedUnloadView,
    "refused unload",
  );
  assert.match(
    refusedUnloadUpdate.announcement ?? "",
    /was not unloaded\. Still in use\./i,
  );
  assert.equal(loadedRows.length, 2);

  const afterUnloadView = await handleUnload(unloadValues, {
    read: async () => currentSnapshot(),
    unload: async (id) => {
      loadedRows = loadedRows.filter((row) => row.id !== id);
      return { ok: true };
    },
  });
  const afterUnloadUpdate = assertAccessibleView(
    afterUnloadView,
    "after unload",
  );
  assert.equal(loadedRows.length, 1);
  assert.match(
    afterUnloadUpdate.announcement ?? "",
    new RegExp(`${secondSkill.name} unloaded\\.`, "i"),
  );
  assert.match(afterUnloadUpdate.announcement ?? "", /\bGood\b/);
  assert.doesNotMatch(afterUnloadUpdate.announcement ?? "", /Strong warning/i);
});

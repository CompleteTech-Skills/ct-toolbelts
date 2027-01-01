import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

function withFirstMatch(nodes, predicate, update) {
  let matched = false;
  const visit = (node) => {
    if (matched || typeof node === "string") return node;
    if (predicate(node)) {
      matched = true;
      return update(node);
    }
    return { ...node, children: node.children.map(visit) };
  };
  const body = nodes.map(visit);
  assert.equal(matched, true, "expected to alter a matching view node");
  return body;
}

const sampleSearchState = {
  state: "results",
  text: "lint",
  rows: [
    {
      id: "skill-1",
      kind: "skill",
      name: "Lint helper",
      description: "Checks formatting rules.",
      provider: "Example Org",
      sources: ["skills.sh"],
      trust: "verified",
      scores: [{ source: "skills.sh", label: "Stars", value: 42, max: 100 }],
    },
    {
      id: "belt-1",
      kind: "belt",
      name: "Frontend basics",
      provider: "Team",
      sources: ["local"],
      trust: "local",
      scores: [],
    },
  ],
  skipped: [{ source: "skillsmp", reason: "offline", message: "Offline." }],
};

const sampleImportPreview = {
  status: "preview",
  text: "format_version: 1\nname: sample-belt\nversion: 1.0.0\n",
  description: "Sample belt for keyboard reading order checks.",
  belt: {
    format_version: 1,
    name: "sample-belt",
    version: "1.0.0",
    description: "Sample belt for keyboard reading order checks.",
    license: "CC-BY-4.0",
    tasks: ["check formatting"],
    category: "testing-and-quality",
    items: [],
  },
  rows: [
    {
      kind: "skill",
      name: "Lint helper",
      provider: "Example Org",
      repo: "github.com/example-org/sample-skills",
      path: "skills/lint-helper",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  ],
};

const sampleScoreSettings = {
  warning: 25,
  slowDown: 40,
  strongWarning: 60,
  multiplier: 1,
};

test("matches document order for default tab stops, explicit tabindex 0, and non-diverging positive tabindex", () => {
  const defaultView = view(
    el("label", { for: "query" }, "Query"),
    el("input", { id: "query", type: "text" }),
    el("button", { tabindex: "0" }, "Run"),
    el("a", { href: "https://example.com" }, "Help"),
  );
  const defaultReport = checkKeyboardReadingOrder(defaultView);
  assert.equal(defaultReport.matchesDocumentOrder, true);
  assert.equal(defaultReport.hasPositiveTabindex, false);
  assert.equal(defaultReport.firstDivergence, null);
  assert.deepEqual(
    defaultReport.documentOrder.map((control) => control.label),
    ["Query", "Run", "Help"],
  );
  assert.deepEqual(
    defaultReport.keyboardOrder.map((control) => control.label),
    ["Query", "Run", "Help"],
  );
  assert.deepEqual(keyboardReadingOrderProblems(defaultView), []);

  const leadingPositive = view(
    el("button", { tabindex: "1" }, "First"),
    el("button", {}, "Second"),
    el("button", { tabindex: "0" }, "Third"),
  );
  const leadingReport = checkKeyboardReadingOrder(leadingPositive);
  assert.equal(leadingReport.matchesDocumentOrder, true);
  assert.equal(leadingReport.hasPositiveTabindex, true);
  assert.equal(leadingReport.firstDivergence, null);
});

test("reports first divergence by accessible label across synthetic multi-section forms", () => {
  const multiSection = view(
    el(
      "section",
      {},
      el("h2", {}, "Instructions"),
      el("p", {}, "Choose filters first, then review results."),
      el("label", { for: "filter-name" }, "Filter name"),
      el("input", { id: "filter-name", type: "text" }),
      el(
        "label",
        {},
        "Category",
        el(
          "select",
          { name: "category" },
          el("option", { value: "all" }, "All"),
        ),
      ),
    ),
    el(
      "section",
      {},
      el("h2", {}, "Actions"),
      el("p", { id: "apply-title" }, "Apply selection"),
      el("button", { "aria-labelledby": "apply-title" }, "Go"),
      el("button", { tabindex: "1" }, "Reset all"),
    ),
  );

  const report = checkKeyboardReadingOrder(multiSection);
  assert.equal(report.matchesDocumentOrder, false);
  assert.equal(report.hasPositiveTabindex, true);
  assert.equal(report.firstDivergence?.index, 0);
  assert.equal(report.firstDivergence?.expectedLabel, "Filter name");
  assert.equal(report.firstDivergence?.actualLabel, "Reset all");
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    ["Filter name", "Category", "Apply selection", "Reset all"],
  );
  assert.deepEqual(
    report.keyboardOrder.map((control) => control.label),
    ["Reset all", "Filter name", "Category", "Apply selection"],
  );
  assert.match(
    report.firstDivergence?.message ?? "",
    /expected "Filter name".*"Reset all"/,
  );

  const problems = keyboardReadingOrderProblems(multiSection);
  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.equal(problems[0]?.message, report.firstDivergence?.message);
});

test("preserves document order among equal positive tabindex values while ordering smaller positive values first", () => {
  const equalPositive = view(
    el("button", {}, "Default A"),
    el("button", { tabindex: "2" }, "Priority 2 First"),
    el("button", { tabindex: "1" }, "Priority 1 First"),
    el("button", { tabindex: "2" }, "Priority 2 Second"),
    el("button", { tabindex: "1" }, "Priority 1 Second"),
    el("button", {}, "Default B"),
  );

  const report = checkKeyboardReadingOrder(equalPositive);
  assert.equal(report.matchesDocumentOrder, false);
  assert.deepEqual(
    report.keyboardOrder.map((control) => control.label),
    [
      "Priority 1 First",
      "Priority 1 Second",
      "Priority 2 First",
      "Priority 2 Second",
      "Default A",
      "Default B",
    ],
  );
  assert.equal(report.firstDivergence?.index, 0);
  assert.equal(report.firstDivergence?.expectedLabel, "Default A");
  assert.equal(report.firstDivergence?.actualLabel, "Priority 1 First");

  const alreadySortedEqual = view(
    el("button", { tabindex: "2" }, "First"),
    el("button", { tabindex: "2" }, "Second"),
    el("button", {}, "Third"),
  );
  assert.equal(
    checkKeyboardReadingOrder(alreadySortedEqual).matchesDocumentOrder,
    true,
  );
});

test("excludes negative tabindex, disabled controls, disabled fieldsets (except first legend), and hidden inputs", () => {
  const filtered = view(
    el("input", {
      type: "hidden",
      name: "action",
      value: "save",
      tabindex: "1",
    }),
    el("input", {
      type: "HIDDEN",
      name: "token",
      value: "abc",
      tabindex: "2",
    }),
    el("button", { disabled: true, tabindex: "1" }, "Disabled button"),
    el(
      "fieldset",
      { disabled: true },
      el("legend", {}, el("button", {}, "Unlock section")),
      el("button", { tabindex: "1" }, "Locked button"),
      el("input", {
        type: "text",
        "aria-label": "Locked field",
        tabindex: "2",
      }),
    ),
    el("button", { tabindex: "-1" }, "Skipped button"),
    el("a", { href: "https://example.com", tabindex: "-2" }, "Skipped link"),
    el("div", { tabindex: "-1" }, "Programmatic target"),
    el("button", {}, "Confirm"),
  );

  const report = checkKeyboardReadingOrder(filtered);
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.hasPositiveTabindex, false);
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    ["Unlock section", "Confirm"],
  );
  assert.deepEqual(
    report.keyboardOrder.map((control) => control.label),
    ["Unlock section", "Confirm"],
  );
});

test("detects positive tabindex injected into non-native elements", () => {
  const customFocusable = view(
    el("button", {}, "Search"),
    el("div", { tabindex: "1", "aria-label": "Shortcut banner" }, "Jump"),
  );
  const report = checkKeyboardReadingOrder(customFocusable);
  assert.equal(report.matchesDocumentOrder, false);
  assert.equal(report.firstDivergence?.expectedLabel, "Search");
  assert.equal(report.firstDivergence?.actualLabel, "Shortcut banner");
});

test("regression: actual searchView matches document order until positive tabindex is injected", () => {
  const baseline = searchView(sampleSearchState);
  assert.deepEqual(accessibilityProblems(baseline), []);
  const baselineReport = checkKeyboardReadingOrder(baseline);
  assert.equal(baselineReport.matchesDocumentOrder, true);
  assert.equal(baselineReport.hasPositiveTabindex, false);
  assert.deepEqual(
    baselineReport.documentOrder.map((control) => control.label),
    [
      "Search",
      "Search",
      "Select Lint helper",
      "View belt: Frontend basics",
      "Choose selected",
    ],
  );

  const altered = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) => node.tag === "button" && node.attrs.id === "pick-items-submit",
      (node) => ({ ...node, attrs: { ...node.attrs, tabindex: "1" } }),
    ),
  };
  const alteredReport = checkKeyboardReadingOrder(altered);
  assert.equal(alteredReport.matchesDocumentOrder, false);
  assert.equal(alteredReport.firstDivergence?.index, 0);
  assert.equal(alteredReport.firstDivergence?.expectedLabel, "Search");
  assert.equal(alteredReport.firstDivergence?.actualLabel, "Choose selected");
  assert.equal(keyboardReadingOrderProblems(altered).length, 1);
  assert.equal(checkKeyboardReadingOrder(baseline).matchesDocumentOrder, true);
});

test("regression: actual importReviewView matches document order until positive tabindex is injected", () => {
  const baseline = importReviewView(sampleImportPreview);
  assert.deepEqual(accessibilityProblems(baseline), []);
  const baselineReport = checkKeyboardReadingOrder(baseline);
  assert.equal(baselineReport.matchesDocumentOrder, true);
  assert.equal(baselineReport.hasPositiveTabindex, false);
  assert.deepEqual(
    baselineReport.documentOrder.map((control) => control.label),
    ["Continue to review", "Cancel import"],
  );

  const altered = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) =>
        node.tag === "button" &&
        node.children.some((c) => c === "Cancel import"),
      (node) => ({ ...node, attrs: { ...node.attrs, tabindex: "1" } }),
    ),
  };
  const alteredReport = checkKeyboardReadingOrder(altered);
  assert.equal(alteredReport.matchesDocumentOrder, false);
  assert.equal(alteredReport.firstDivergence?.index, 0);
  assert.equal(
    alteredReport.firstDivergence?.expectedLabel,
    "Continue to review",
  );
  assert.equal(alteredReport.firstDivergence?.actualLabel, "Cancel import");
  assert.equal(checkKeyboardReadingOrder(baseline).matchesDocumentOrder, true);
});

test("regression: actual scoreSettingsView matches document order until positive tabindex is injected", () => {
  const baseline = scoreSettingsView(sampleScoreSettings);
  assert.deepEqual(accessibilityProblems(baseline), []);
  const baselineReport = checkKeyboardReadingOrder(baseline);
  assert.equal(baselineReport.matchesDocumentOrder, true);
  assert.equal(baselineReport.hasPositiveTabindex, false);
  assert.deepEqual(
    baselineReport.documentOrder.map((control) => control.label),
    [
      "Warning limit",
      "Slow down limit",
      "Strong warning limit",
      "Multiplier",
      "Save",
      "Restore defaults",
    ],
  );

  const altered = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) =>
        node.tag === "button" &&
        node.children.some((c) => c === "Restore defaults"),
      (node) => ({ ...node, attrs: { ...node.attrs, tabindex: "1" } }),
    ),
  };
  const alteredReport = checkKeyboardReadingOrder(altered);
  assert.equal(alteredReport.matchesDocumentOrder, false);
  assert.equal(alteredReport.firstDivergence?.index, 0);
  assert.equal(alteredReport.firstDivergence?.expectedLabel, "Warning limit");
  assert.equal(alteredReport.firstDivergence?.actualLabel, "Restore defaults");
  assert.equal(checkKeyboardReadingOrder(baseline).matchesDocumentOrder, true);
});

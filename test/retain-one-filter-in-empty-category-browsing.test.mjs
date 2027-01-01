import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    kind: options.kind ?? marked("skill"),
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function collectElements(nodes, predicate, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) out.push(node);
    collectElements(node.children, predicate, out);
  }
  return out;
}

function buttonText(form) {
  return collectElements(form.children, (node) => node.tag === "button")
    .flatMap((button) => button.children)
    .filter((child) => typeof child === "string")
    .join("");
}

function formValues(form) {
  const values = {};
  for (const node of form.children) {
    if (node.tag === "input") {
      assert.equal(node.attrs.type, "hidden");
      values[node.attrs.name] = [
        ...(values[node.attrs.name] ?? []),
        node.attrs.value,
      ];
    } else if (node.tag === "label") {
      const select = node.children.find((child) => child.tag === "select");
      assert.ok(select);
      const options = select.children.filter((child) => child.tag === "option");
      const selected = options.find((option) => option.attrs.selected);
      const chosen = selected ?? options[0];
      assert.ok(chosen);
      values[select.attrs.name] = [
        ...(values[select.attrs.name] ?? []),
        chosen.attrs.value,
      ];
    }
  }
  return values;
}

function recoveryForms(view) {
  return collectElements(view.body, (node) => node.tag === "form").filter(
    (form) => /^Remove (the |all )/.test(buttonText(form)),
  );
}

test("offers two-filter removals in deterministic order with retired task, missing categories, and worked-out origins", () => {
  const entries = [
    makeEntry("skill:sec-a", "Security Audit Skill", {
      kind: marked("skill", "worked-out"),
      category: marked("security", "stated"),
      tasks: marked([{ verb: "audit", object: "packages" }], "worked-out"),
    }),
    makeEntry("tool:sec-b", "Security Log Scanner", {
      kind: marked("tool", "stated"),
      category: marked("security", "worked-out"),
      tasks: marked([{ verb: "scan", object: "logs" }], "stated"),
    }),
    makeEntry("belt:no-cat-a", "Link Check Belt", {
      kind: marked("belt", "worked-out"),
      tasks: marked([{ verb: "check", object: "links" }], "worked-out"),
    }),
    makeEntry("belt:no-cat-b", "Report Builder Belt", {
      kind: marked("belt", "stated"),
      tasks: marked([{ verb: "build", object: "reports" }], "stated"),
    }),
    makeEntry("skill:docs", "Notes Formatter", {
      kind: marked("skill", "stated"),
      category: marked("documents-and-files", "stated"),
      tasks: marked([{ verb: "format", object: "notes" }], "stated"),
    }),
  ];

  const filters = {
    task: "legacy audit",
    category: "security",
    kind: "belt",
  };
  assert.deepEqual(applyIndexFilters(entries, filters), []);
  assert.deepEqual(suggestRemoval(entries, filters), []);

  const view = indexFilterView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.slice(0, 4).map(({ tag, label }) => [tag, label]),
    [
      ["select", "Task"],
      ["select", "Category"],
      ["select", "Type"],
      ["button", "Show results"],
    ],
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /<option value="legacy audit" selected>legacy audit \(no longer available\)<\/option>/,
  );
  assert.match(html, /No results match these filters\./);

  const forms = recoveryForms(view);
  assert.deepEqual(forms.map(buttonText), [
    "Remove the task and type filters, keeping category “security” (2 results)",
    "Remove the task and category filters, keeping type “belt” (2 results)",
    "Remove all filters",
  ]);
  assert.equal(
    view.announcement,
    "0 results; remove the task and type filters, keeping category “security” (2 results)",
  );
  assert.match(
    renderPage(view),
    /<div id="announcement" aria-live="polite" aria-atomic="true">0 results; remove the task and type filters, keeping category “security” \(2 results\)<\/div>/,
  );

  // Submit the leading suggestion keeping category="security".
  const keepCategoryParsed = readIndexFilters(formValues(forms[0]));
  assert.deepEqual(keepCategoryParsed, {
    ok: true,
    filters: { category: "security" },
  });
  const byCategoryView = indexFilterView(entries, keepCategoryParsed.filters);
  assert.deepEqual(accessibilityProblems(byCategoryView), []);
  assert.equal(byCategoryView.announcement, "2 results");
  const byCategoryHtml = renderNodes(byCategoryView.body);
  assert.match(byCategoryHtml, /Security Audit Skill/);
  assert.match(byCategoryHtml, /Type: skill \(worked out by Tool Belts\)/);
  assert.match(byCategoryHtml, /Category: security \(stated by the source\)/);
  assert.match(byCategoryHtml, /audit packages \(worked out by Tool Belts\)/);
  assert.match(byCategoryHtml, /Security Log Scanner/);
  assert.match(byCategoryHtml, /Type: tool \(stated by the source\)/);
  assert.match(
    byCategoryHtml,
    /Category: security \(worked out by Tool Belts\)/,
  );
  assert.match(byCategoryHtml, /scan logs \(stated by the source\)/);
  assert.doesNotMatch(byCategoryHtml, /Link Check Belt/);
  assert.doesNotMatch(byCategoryHtml, /Notes Formatter/);

  // Submit the second suggestion keeping kind="belt".
  const keepKindParsed = readIndexFilters(formValues(forms[1]));
  assert.deepEqual(keepKindParsed, {
    ok: true,
    filters: { kind: "belt" },
  });
  const byKindView = indexFilterView(entries, keepKindParsed.filters);
  assert.deepEqual(accessibilityProblems(byKindView), []);
  assert.equal(byKindView.announcement, "2 results");
  const byKindHtml = renderNodes(byKindView.body);
  assert.match(byKindHtml, /Link Check Belt/);
  assert.match(byKindHtml, /Type: belt \(worked out by Tool Belts\)/);
  assert.match(byKindHtml, /Category: Category not known/);
  assert.match(byKindHtml, /check links \(worked out by Tool Belts\)/);
  assert.match(byKindHtml, /Report Builder Belt/);
  assert.match(byKindHtml, /Type: belt \(stated by the source\)/);
  assert.match(byKindHtml, /build reports \(stated by the source\)/);
  assert.doesNotMatch(byKindHtml, /Security Audit Skill/);
  assert.doesNotMatch(byKindHtml, /Notes Formatter/);

  // Submit the full reset form.
  const resetParsed = readIndexFilters(formValues(forms[2]));
  assert.deepEqual(resetParsed, { ok: true, filters: {} });
  const resetView = indexFilterView(entries, resetParsed.filters);
  assert.deepEqual(accessibilityProblems(resetView), []);
  assert.equal(resetView.announcement, "5 results");
});

test("uses case-insensitive full-task matching for pair recovery", () => {
  const entries = [
    makeEntry("skill:a", "Audit Skill", {
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "audit", object: "PDFs" }], "worked-out"),
    }),
  ];

  // Full task matches case-insensitively and beats nothing else.
  const fullMatchView = indexFilterView(entries, {
    task: "AUDIT pdfs",
    category: "security",
    kind: "belt",
  });
  const fullMatchForms = recoveryForms(fullMatchView);
  assert.deepEqual(fullMatchForms.map(buttonText), [
    "Remove the category and type filters, keeping task “AUDIT pdfs” (1 result)",
    "Remove all filters",
  ]);
  assert.equal(
    fullMatchView.announcement,
    "0 results; remove the category and type filters, keeping task “AUDIT pdfs” (1 result)",
  );
  const parsed = readIndexFilters(formValues(fullMatchForms[0]));
  assert.deepEqual(parsed, { ok: true, filters: { task: "AUDIT pdfs" } });
  const recovered = indexFilterView(entries, parsed.filters);
  assert.equal(recovered.announcement, "1 result");
  assert.match(
    renderNodes(recovered.body),
    /audit PDFs \(worked out by Tool Belts\)/,
  );

  // Partial substring does not match, so full reset is required.
  const partialView = indexFilterView(entries, {
    task: "audit",
    category: "security",
    kind: "belt",
  });
  assert.deepEqual(recoveryForms(partialView).map(buttonText), [
    "Remove all filters",
  ]);
  assert.equal(partialView.announcement, "0 results");
});

test("offers only full reset when no retained single filter has matches", () => {
  const entries = [
    makeEntry("skill:docs", "Docs Skill", {
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "format", object: "notes" }]),
    }),
  ];

  const view = indexFilterView(entries, {
    task: "retired task",
    category: "security",
    kind: "belt",
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const forms = recoveryForms(view);
  assert.deepEqual(forms.map(buttonText), ["Remove all filters"]);
  assert.equal(view.announcement, "0 results");

  const resetParsed = readIndexFilters(formValues(forms[0]));
  assert.deepEqual(resetParsed, { ok: true, filters: {} });
  assert.equal(
    indexFilterView(entries, resetParsed.filters).announcement,
    "1 result",
  );
});

test("retains single-removal preference and empty-index explanation", () => {
  const entries = [
    makeEntry("skill:sec", "Security Skill", {
      kind: marked("skill"),
      category: marked("security"),
      tasks: marked([{ verb: "audit", object: "packages" }]),
    }),
  ];

  // Removing kind alone yields 1 match, so two-filter removals must not appear.
  const singleView = indexFilterView(entries, {
    task: "audit packages",
    category: "security",
    kind: "belt",
  });
  assert.deepEqual(recoveryForms(singleView).map(buttonText), [
    "Remove the kind filter (1 results)",
  ]);
  assert.equal(
    singleView.announcement,
    "0 results; remove the kind filter (1 results)",
  );

  // Empty index keeps its own explanation without removal buttons.
  const emptyView = indexFilterView([], {
    task: "legacy audit",
    category: "security",
    kind: "belt",
  });
  assert.deepEqual(accessibilityProblems(emptyView), []);
  assert.deepEqual(recoveryForms(emptyView), []);
  assert.equal(
    emptyView.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.match(
    renderNodes(emptyView.body),
    /There are no indexed items to browse\. Removing filters will not show results until items are indexed\./,
  );
});

test("escapes hostile retired task text in pair-removal controls and announcements", () => {
  const hostile = "check <script>alert(1)</script>";
  const entries = [
    makeEntry("skill:hostile", "Hostile Task Entry", {
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "check", object: "<script>alert(1)</script>" }]),
    }),
  ];

  const view = indexFilterView(entries, {
    task: hostile,
    category: "security",
    kind: "belt",
  });
  const html = renderPage(view);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryTermRetention,
  filterRecoveryTermRetentionView,
} from "../packages/picker/src/filter-recovery-term-retention.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const indexOf = (entries) => ({ all: () => entries });

function entry(id, fields = {}) {
  return {
    id,
    name: "Helper",
    kind: marked("skill"),
    category: marked("testing-and-quality"),
    tasks: marked([{ verb: "check", object: "links" }]),
    sources: marked(["Sample"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function formValues(form) {
  const values = {};
  for (const { attrs } of elements(form.children, "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  return values;
}

test("two equally sized recoveries show which original query words each candidate retains and keeps provenance visible", () => {
  const entries = [
    // Removing category recovers "audit" only (with worked-out category provenance).
    entry("cat-1", {
      name: "Audit runner",
      sourceTags: ["PDF", "documents"],
      category: undefined,
      kind: marked("skill", "stated"),
      tasks: marked([{ verb: "check", object: "links" }], "stated"),
    }),
    // Removing kind recovers "ledger" only (with worked-out kind and task provenance).
    entry("kind-1", {
      name: "Ledger helper",
      description: "Check links.",
      category: marked("testing-and-quality", "stated"),
      kind: marked("tool", "worked-out"),
      tasks: undefined,
    }),
    // Exists under a different category AND kind, so "schema" is filtered out of both single removals.
    entry("both-blocked", {
      name: "Schema mapper",
      category: marked("other", "stated"),
      kind: marked("belt", "stated"),
      tasks: marked([{ verb: "check", object: "links" }], "stated"),
    }),
  ];

  const query = {
    text: "Audit Ledger Schema",
    filters: {
      task: "check links",
      category: "testing-and-quality",
      kind: "skill",
    },
    limit: 5,
  };

  const index = indexOf(entries);
  const current = handleFilteredNavigation(index, {
    text: [query.text],
    task: [query.filters.task],
    category: [query.filters.category],
    kind: [query.filters.kind],
  });
  assert.ok(current.ok);
  assert.equal(current.state.result.total, 0);

  const retention = buildFilterRecoveryTermRetention(index, current.state);
  assert.equal(retention.mode, "search");
  assert.deepEqual(retention.queryTerms, ["Audit", "Ledger", "Schema"]);
  assert.equal(retention.candidates.length, 2);

  const [byCategory, byKind] = retention.candidates;
  assert.equal(byCategory.filter, "category");
  assert.equal(byCategory.total, 1);
  assert.deepEqual(byCategory.onPageTerms, ["Audit"]);
  assert.deepEqual(byCategory.beyondPageTerms, []);
  assert.deepEqual(byCategory.absentTerms, ["Ledger", "Schema"]);
  assert.deepEqual(byCategory.retainedTerms, ["Audit"]);

  assert.equal(byKind.filter, "kind");
  assert.equal(byKind.total, 1);
  assert.deepEqual(byKind.onPageTerms, ["Ledger"]);
  assert.deepEqual(byKind.beyondPageTerms, []);
  assert.deepEqual(byKind.absentTerms, ["Audit", "Schema"]);
  assert.deepEqual(byKind.retainedTerms, ["Ledger"]);

  const view = filterRecoveryTermRetentionView(retention);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);

  const order = checkKeyboardReadingOrder(view);
  assert.ok(order.matchesDocumentOrder);
  assert.equal(order.hasPositiveTabindex, false);
  assert.equal(order.keyboardOrder.length, 2);

  const html = renderPage(view);
  assert.match(html, /Without the category filter “testing-and-quality”/);
  assert.match(html, /Without the type filter “skill”/);
  assert.match(html, /documents-and-files \(worked out by Tool Belts\)/);
  assert.match(html, /tool \(worked out by Tool Belts\)/);
  assert.match(html, /check links \(worked out by Tool Belts\)/);
  assert.match(html, /On current page: Audit\./);
  assert.match(html, /Absent throughout recovered results: Ledger/);
  assert.match(html, /On current page: Ledger\./);
  assert.match(html, /Absent throughout recovered results: Audit/);
  assert.match(html, /hidden by remaining filters/);
  assert.match(view.announcement, /category filter/i);
  assert.match(view.announcement, /On current page: Audit/i);
});

test("distinguishes a term occurring only beyond the current page from one absent throughout recovered results", () => {
  const entries = [
    // Ranks first (name match on "Release") and stays on page 1 (limit = 1).
    entry("a-first", {
      name: "Release helper",
      category: marked("other"),
      kind: marked("skill"),
    }),
    // Ranks second (description match on "Notes") so it falls beyond page 1.
    entry("z-later", {
      name: "Archive",
      description: "Contains notes for review.",
      category: marked("other"),
      kind: marked("skill"),
    }),
    // "Hiddenword" exists only under a different kind filter.
    entry("blocked-word", {
      name: "Hiddenword tool",
      category: marked("testing-and-quality"),
      kind: marked("tool"),
    }),
  ];

  const query = {
    text: "Release Notes Hiddenword Missingword",
    filters: {
      category: "testing-and-quality",
      kind: "skill",
    },
    limit: 1,
  };

  const retention = buildFilterRecoveryTermRetention(indexOf(entries), query);
  const byCategory = retention.candidates.find(
    (candidate) => candidate.filter === "category",
  );
  assert.ok(byCategory);
  assert.equal(byCategory.total, 2);
  assert.equal(byCategory.beyondFirstPage, 1);
  assert.deepEqual(byCategory.onPageTerms, ["Release"]);
  assert.deepEqual(byCategory.beyondPageTerms, ["Notes"]);
  assert.deepEqual(byCategory.retainedTerms, ["Release", "Notes"]);
  assert.deepEqual(byCategory.absentTerms, ["Hiddenword", "Missingword"]);

  const hiddenTerm = byCategory.terms.find((t) => t.term === "Hiddenword");
  const missingTerm = byCategory.terms.find((t) => t.term === "Missingword");
  assert.equal(hiddenTerm?.status, "absent");
  assert.equal(hiddenTerm?.absenceReason, "filtered");
  assert.equal(missingTerm?.status, "absent");
  assert.equal(missingTerm?.absenceReason, "unmatched");

  const view = filterRecoveryTermRetentionView(retention);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.match(html, /On current page: Release\./);
  assert.match(html, /Only beyond current page: Notes\./);
  assert.match(html, /Hiddenword \(hidden by remaining filters\)/);
  assert.match(html, /Missingword \(not in index\)/);
  assert.match(view.announcement, /Only beyond current page: Notes\./);
});

test("deduplicates repeated query words and plural variants consistently with queryTermCoverage", () => {
  const entries = [
    entry("ledger-1", {
      name: "Ledger audit",
      category: marked("other"),
      kind: marked("skill"),
    }),
  ];

  const retention = buildFilterRecoveryTermRetention(indexOf(entries), {
    text: "the LEDGERS ledger Ledgers missing missing",
    filters: { category: "testing-and-quality" },
    limit: 5,
  });

  assert.equal(retention.mode, "search");
  assert.deepEqual(retention.queryTerms, ["LEDGERS", "missing"]);
  assert.equal(retention.candidates.length, 1);
  assert.deepEqual(retention.candidates[0].onPageTerms, ["LEDGERS"]);
  assert.deepEqual(retention.candidates[0].absentTerms, ["missing"]);
  assert.equal(retention.candidates[0].terms.length, 2);

  const view = filterRecoveryTermRetentionView(retention);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.match(html, /On current page: LEDGERS\./);
  assert.match(html, /missing \(not in index\)/);
});

test("handles a category-only browse with no typed query words", () => {
  const entries = [
    entry("a", {
      name: "Alpha",
      category: undefined,
    }),
    entry("b", {
      name: "Beta",
      category: marked("security", "stated"),
    }),
  ];

  const retention = buildFilterRecoveryTermRetention(indexOf(entries), {
    text: "   ",
    filters: { category: "testing-and-quality" },
    limit: 5,
  });

  assert.equal(retention.mode, "category-browse");
  assert.equal(retention.text, "");
  assert.deepEqual(retention.queryTerms, []);
  assert.equal(retention.candidates.length, 1);
  assert.deepEqual(retention.candidates[0].retainedTerms, []);
  assert.deepEqual(retention.candidates[0].onPageTerms, []);
  assert.deepEqual(retention.candidates[0].beyondPageTerms, []);
  assert.deepEqual(retention.candidates[0].absentTerms, []);
  assert.deepEqual(retention.candidates[0].terms, []);

  const view = filterRecoveryTermRetentionView(retention);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.match(
    html,
    /No typed query words to compare \(category-only browse\)/,
  );
  assert.match(html, /other \(worked out by Tool Belts\)/);
  assert.match(html, /security \(stated by the source\)/);
  assert.match(view.announcement, /category-only browse/i);
});

test("reports no viable recovery for double blockers, unmatched text, empty index, and no active filters", () => {
  const blocked = entry("x", {
    name: "Release notes",
    category: marked("other"),
    kind: marked("belt"),
  });

  const cases = [
    {
      entries: [blocked],
      query: {
        text: "Release",
        filters: { category: "testing-and-quality", kind: "skill" },
        limit: 5,
      },
      pattern: /No single filter removal reveals additional results\./,
    },
    {
      entries: [entry("y", { kind: marked("tool") })],
      query: {
        text: "nonexistent",
        filters: { category: "testing-and-quality", kind: "skill" },
        limit: 5,
      },
      pattern: /No single filter removal reveals additional results\./,
    },
    {
      entries: [],
      query: {
        text: "Release",
        filters: { category: "testing-and-quality" },
        limit: 5,
      },
      pattern: /No single filter removal reveals additional results\./,
    },
    {
      entries: [blocked],
      query: {
        text: "Release",
        filters: {},
        limit: 5,
      },
      pattern: /No active filters to remove\./,
    },
  ];

  for (const { entries, query, pattern } of cases) {
    const retention = buildFilterRecoveryTermRetention(indexOf(entries), query);
    assert.deepEqual(retention.candidates, []);
    const view = filterRecoveryTermRetentionView(retention);
    assert.deepEqual(accessibilityProblems(view), []);
    assert.equal(checkKeyboardReadingOrder(view).keyboardOrder.length, 0);
    assert.match(view.announcement, pattern);
    assert.doesNotMatch(renderPage(view), /<form|<button/);
  }
});

test("preserves query and selection until an explicit submit, and checks navigation announcement after submit", () => {
  const entries = [
    entry("sel", {
      name: "Release base",
      category: marked("testing-and-quality"),
      kind: marked("skill"),
    }),
    entry("alt-cat", {
      name: "Audit check",
      category: marked("other"),
      kind: marked("skill"),
    }),
    entry("alt-kind", {
      name: "Ledger tool",
      category: marked("testing-and-quality"),
      kind: marked("tool"),
    }),
  ];
  const index = indexOf(entries);

  const start = handleFilteredNavigation(
    index,
    {
      text: ["Release Audit Ledger"],
      category: ["testing-and-quality"],
      kind: ["skill"],
    },
    { limit: 2 },
  );
  assert.ok(start.ok);
  const selected = handleFilteredNavigation(
    index,
    { action: ["select-result"], id: ["sel"] },
    { previous: start.state },
  );
  assert.ok(selected.ok);
  const before = structuredClone({
    text: selected.state.text,
    filters: selected.state.filters,
    offset: selected.state.offset,
    selectedEntry: selected.state.selectedEntry,
    result: selected.state.result,
  });

  const retention = buildFilterRecoveryTermRetention(index, selected.state);
  const view = filterRecoveryTermRetentionView(retention);
  assert.deepEqual(accessibilityProblems(view), []);

  // Reading the comparison view must not mutate the existing query or selection.
  assert.deepEqual(
    {
      text: selected.state.text,
      filters: selected.state.filters,
      offset: selected.state.offset,
      selectedEntry: selected.state.selectedEntry,
      result: selected.state.result,
    },
    before,
  );

  // Explicit submit uses filter-index action (no live search / no extra handlers).
  const forms = elements(view.body, "form");
  assert.equal(forms.length, 2);
  const categoryButton = elements(forms[0].children, "button")[0];
  assert.equal(categoryButton.attrs.type, "submit");
  assert.equal(categoryButton.attrs.id, "filter-term-retention-category");
  assert.ok(categoryButton.attrs["aria-describedby"]);
  assert.ok(categoryButton.attrs["aria-details"]);

  const submitted = formValues(forms[0]);
  assert.deepEqual(submitted, {
    action: ["filter-index"],
    text: ["Release Audit Ledger"],
    kind: ["skill"],
  });

  const after = handleFilteredNavigation(index, submitted, {
    previous: selected.state,
  });
  assert.equal(after.ok, true);
  assert.equal(after.kind, "results");
  assert.equal(after.state.text, "Release Audit Ledger");
  assert.deepEqual(after.state.filters, { kind: "skill" });
  assert.equal(after.state.offset, 0);
  assert.equal(after.state.result.total, 2);
  assert.match(after.view.announcement, /2 of 2 results, page 1/i);
  assert.deepEqual(accessibilityProblems(after.view), []);
});

test("reads the index once per comparison and rejects invalid queries before reading", () => {
  const entries = [
    entry("a", { name: "Audit helper", category: marked("other") }),
  ];
  let reads = 0;
  const trackingIndex = {
    all() {
      reads += 1;
      return entries;
    },
  };

  assert.throws(
    () =>
      buildFilterRecoveryTermRetention(trackingIndex, {
        text: "a".repeat(201),
        filters: { category: "testing-and-quality" },
        limit: 5,
      }),
    RangeError,
  );
  assert.equal(reads, 0);

  const retention = buildFilterRecoveryTermRetention(trackingIndex, {
    text: "Audit",
    filters: { category: "testing-and-quality" },
    limit: 5,
  });
  assert.equal(reads, 1);
  assert.equal(retention.candidates.length, 1);

  const view = filterRecoveryTermRetentionView(retention);
  assert.doesNotMatch(renderPage(view), /oninput|onchange|onkeyup|keydown/i);
});

test("escapes hostile query text and does not mutate caller inputs", () => {
  const entries = [
    entry("a", {
      name: "script alert x helper",
      category: marked("other"),
    }),
  ];
  const query = {
    text: '<script>alert("x")</script>',
    filters: { category: "testing-and-quality" },
    limit: 5,
  };
  const entriesCopy = structuredClone(entries);
  const queryCopy = structuredClone(query);

  const retention = buildFilterRecoveryTermRetention(indexOf(entries), query);
  const view = filterRecoveryTermRetentionView(retention);
  const html = renderPage(view);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);

  const sectionText = textOf(view.body[0]);
  assert.match(sectionText, /Keep the search/);

  assert.deepEqual(entries, entriesCopy);
  assert.deepEqual(query, queryCopy);
});

import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function snapshot(text, rows, skipped = [], stateName = "results") {
  return {
    text,
    rows,
    skipped,
    state: {
      state: stateName,
      text,
      rows,
      skipped,
    },
  };
}

function checkedIdsFromHtml(html) {
  const matches = html.matchAll(
    /<input\b[^>]*name="item"[^>]*value="([^"]*)"[^>]*checked\b[^>]*>/g,
  );
  return [...matches].map((match) => match[1]);
}

function summarySection(html) {
  const match = html.match(
    /<section id="selection-summary">([\s\S]*?)<\/section>/,
  );
  assert.ok(match, "expected selection summary section");
  return match[1];
}

function summarySelectedIds(html) {
  const section = summarySection(html);
  const matches = section.matchAll(/<li\b[^>]*data-selected-id="([^"]*)"/g);
  return [...matches].map((match) => match[1]);
}

const skillAlpha = {
  id: "skill-alpha",
  kind: "skill",
  name: "Format helper",
  description: "Formats files from Alpha Org.",
  provider: "Alpha Org",
  sources: ["skills.sh"],
  trust: "verified",
  scores: [{ source: "skills.sh", label: "Stars", value: 40, max: 100 }],
};

const skillBeta = {
  id: "skill-beta",
  kind: "skill",
  name: "Format helper",
  description: "Formats files from Beta Org.",
  provider: "Beta Org",
  sources: ["skillsmp"],
  trust: "local",
  scores: [{ source: "skillsmp", label: "Quality", value: 7, max: 10 }],
};

const toolNoProvider = {
  id: "tool-1",
  kind: "tool",
  name: "Format helper",
  provider: null,
  sources: ["npm"],
  trust: "unknown",
  scores: [{ source: "npm", label: "Health", value: "good" }],
};

const beltRow = {
  id: "belt-1",
  kind: "belt",
  name: "Formatting belt",
  description: "Starter belt.",
  provider: "Team",
  sources: ["local"],
  trust: "local",
  scores: [],
};

test("return with partial results summarizes selected skills and tools, distinguishes duplicate names, and preserves announcements and belt navigation", () => {
  const skipped = [
    {
      source: "skillsmp",
      reason: "limit-reached",
      message: "Try again later.",
    },
  ];
  const current = snapshot(
    "format",
    [skillAlpha, skillBeta, toolNoProvider, beltRow],
    skipped,
  );
  let saved = startSearchPreviewReturn(current);
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
    item: [skillAlpha.id, skillBeta.id, toolNoProvider.id],
  });
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["view-belt"],
    belt: [beltRow.id],
  });

  const returned = returnToSearchResults(current, saved);
  const view = searchView(returned);
  const html = renderNodes(view.body);
  const summary = summarySection(html);
  assert.deepEqual(
    view.body
      .filter((node) => typeof node !== "string")
      .map((node) => node.attrs["aria-label"])
      .filter(Boolean),
    ["Skipped sources"],
  );

  assert.deepEqual(summarySelectedIds(html), checkedIdsFromHtml(html));
  assert.deepEqual(summarySelectedIds(html), [
    skillAlpha.id,
    skillBeta.id,
    toolNoProvider.id,
  ]);
  assert.match(summary, /3 selected results: 2 skills, 1 tool\./);
  assert.match(summary, /Format helper \(skill, Alpha Org\)/);
  assert.match(summary, /Format helper \(skill, Beta Org\)/);
  assert.match(summary, /Format helper \(tool, Provider not known\)/);
  assert.doesNotMatch(summary, /Formatting belt|belt-1|view-belt|pick-items/);

  // Existing partial-result content, skipped-source notice, and announcement survive.
  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp: Rate limit reached/);
  assert.equal(view.announcement, "4 results, 1 skipped source.");

  // Form names and submitted values are preserved, and belt navigation stays separate.
  assert.match(html, /name="action" value="pick-items"/);
  assert.match(html, /name="item" value="skill-alpha"/);
  assert.match(html, /name="item" value="skill-beta"/);
  assert.match(html, /name="item" value="tool-1"/);
  assert.match(html, /name="action" value="view-belt"/);
  assert.match(html, /name="belt" value="belt-1"/);
  assert.equal((html.match(/<form\b/g) ?? []).length, 3);
  assert.deepEqual(
    readPicks(
      { item: [skillAlpha.id, skillBeta.id, toolNoProvider.id] },
      returned.rows,
    ),
    {
      ok: true,
      ids: [skillAlpha.id, skillBeta.id, toolNoProvider.id],
    },
  );
  assert.deepEqual(accessibilityProblems(view), []);
});

test("the selection heading follows all result rows and precedes Choose selected", () => {
  const rows = [skillAlpha, skillBeta, beltRow];
  const timeout = {
    source: "skillsmp",
    reason: "timeout",
    message: "Timed out",
  };
  const offline = { source: "skillsmp", reason: "offline", message: "Offline" };

  for (const state of [
    snapshot("format", rows, [timeout]).state,
    snapshot("format", rows).state,
    snapshot("format", rows, [offline], "offline").state,
  ]) {
    const view = searchView({ ...state, selectedIds: [skillBeta.id] });
    const html = renderNodes(view.body);
    const listEnd = html.indexOf("</ol>");
    const heading = html.indexOf("<h2>Selected results</h2>");
    const submit = html.indexOf('id="pick-items-submit"');
    assert.ok(listEnd >= 0 && listEnd < heading && heading < submit);
    assert.deepEqual(summarySelectedIds(html), [skillBeta.id]);
    assert.deepEqual(
      accessibilityProblems(view),
      accessibilityProblems(searchView(state)),
    );
  }
});

test("returns with no rows keep the empty summary without a list or submit button", () => {
  for (const state of ["results", "offline"]) {
    const view = searchView({
      state,
      text: "format",
      rows: [],
      skipped: [],
      selectedIds: [skillAlpha.id],
    });
    const html = renderNodes(view.body);
    assert.match(summarySection(html), /No individual results selected/);
    assert.doesNotMatch(html, /id="search-results"|id="pick-items-submit"/);
    assert.deepEqual(accessibilityProblems(view), []);
  }
});

test("return with a reordered set keeps summary order and identities aligned with checkboxes", () => {
  const original = snapshot("format", [skillAlpha, toolNoProvider, skillBeta]);
  const saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(original),
    original,
    {
      action: ["pick-items"],
      item: [skillAlpha.id, toolNoProvider.id, skillBeta.id],
    },
  );

  const reordered = snapshot("format", [
    skillBeta,
    beltRow,
    toolNoProvider,
    skillAlpha,
  ]);
  const returned = returnToSearchResults(reordered, saved);
  const view = searchView(returned);
  const html = renderNodes(view.body);
  const summary = summarySection(html);

  const expectedOrder = [skillBeta.id, toolNoProvider.id, skillAlpha.id];
  assert.deepEqual(checkedIdsFromHtml(html), expectedOrder);
  assert.deepEqual(summarySelectedIds(html), expectedOrder);

  const betaPos = summary.indexOf("Beta Org");
  const toolPos = summary.indexOf("Provider not known");
  const alphaPos = summary.indexOf("Alpha Org");
  assert.ok(betaPos > -1 && toolPos > betaPos && alphaPos > toolPos);
  assert.match(summary, /3 selected results: 2 skills, 1 tool\./);
  assert.equal(view.announcement, "4 results, 0 skipped sources.");
});

test("return drops items no longer displayed and ignores belt or duplicate ids", () => {
  const original = snapshot("format", [skillAlpha, toolNoProvider, beltRow]);
  const saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(original),
    original,
    {
      action: ["pick-items"],
      item: [skillAlpha.id, toolNoProvider.id],
    },
  );

  const missingItem = snapshot("format", [skillAlpha, beltRow]);
  const returned = returnToSearchResults(missingItem, saved);
  const view = searchView(returned);
  const html = renderNodes(view.body);
  const summary = summarySection(html);

  assert.deepEqual(checkedIdsFromHtml(html), [skillAlpha.id]);
  assert.deepEqual(summarySelectedIds(html), [skillAlpha.id]);
  assert.match(summary, /1 selected result: 1 skill, 0 tools\./);
  assert.doesNotMatch(summary, /tool-1/);

  // Explicit state with stale, duplicate, and belt ids still agrees with checkboxes.
  const directHtml = renderNodes(
    searchView({
      state: "results",
      text: "format",
      rows: [skillAlpha, beltRow],
      skipped: [],
      selectedIds: [skillAlpha.id, skillAlpha.id, "gone-id", beltRow.id],
    }).body,
  );
  assert.deepEqual(checkedIdsFromHtml(directHtml), [skillAlpha.id]);
  assert.deepEqual(summarySelectedIds(directHtml), [skillAlpha.id]);
  assert.match(
    summarySection(directHtml),
    /1 selected result: 1 skill, 0 tools\./,
  );
});

test("return with no selections shows zero counts and agrees with empty checkboxes", () => {
  const current = snapshot("format", [skillAlpha, toolNoProvider]);
  const saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(current),
    current,
    { action: ["pick-items"], item: [skillAlpha.id] },
  );
  const cleared = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
  });

  const returned = returnToSearchResults(current, cleared);
  const view = searchView(returned);
  const html = renderNodes(view.body);
  const summary = summarySection(html);

  assert.deepEqual(checkedIdsFromHtml(html), []);
  assert.deepEqual(summarySelectedIds(html), []);
  assert.match(
    summary,
    /No individual results selected \(0 skills, 0 tools\)\./,
  );
  assert.equal(view.announcement, "2 results, 0 skipped sources.");
});

test("offline return keeps offline announcement and skipped sources while escaping text", () => {
  const hostile = {
    id: 'skill-"<x>',
    kind: "skill",
    name: "<script>alert(1)</script>",
    provider: '<img src=x onerror="alert(2)">',
    sources: ["saved"],
    trust: "local",
    scores: [],
  };
  const skipped = [
    { source: "skills.sh", reason: "offline", message: "Offline." },
  ];
  const view = searchView({
    state: "offline",
    text: "format",
    rows: [hostile],
    skipped,
    selectedIds: [hostile.id],
  });
  const html = renderNodes(view.body);
  const summary = summarySection(html);

  assert.equal(view.announcement, "Offline. 1 result, 1 skipped source.");
  assert.match(html, /skills\.sh: Offline/);
  assert.match(summary, /1 selected result: 1 skill, 0 tools\./);
  assert.doesNotMatch(summary, /<script>|<img\b/i);
  assert.match(summary, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(summary, /&lt;img src=x onerror=&quot;alert\(2\)&quot;&gt;/);
  assert.deepEqual(summarySelectedIds(html), checkedIdsFromHtml(html));
});

test("omits selection summary when selectedIds is absent and leaves loading/empty untouched", () => {
  const withoutSelection = renderNodes(
    searchView({
      state: "results",
      text: "format",
      rows: [skillAlpha],
      skipped: [],
    }).body,
  );
  assert.doesNotMatch(withoutSelection, /id="selection-summary"/);

  const loadingView = searchView({ state: "loading", text: "format" });
  assert.equal(loadingView.announcement, "Searching for format.");
  assert.doesNotMatch(renderNodes(loadingView.body), /id="selection-summary"/);

  const emptyView = searchView({ state: "empty" });
  assert.equal(emptyView.announcement, null);
  assert.doesNotMatch(renderNodes(emptyView.body), /id="selection-summary"/);
});

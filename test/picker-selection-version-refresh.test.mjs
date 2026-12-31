import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionVersionRefresh,
  pickerSelectionVersionRefreshView,
} from "../packages/picker/src/picker-selection-version-refresh.ts";

function row(id, name = "Same name") {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources: [],
    trust: "Trusted",
    scores: [],
  };
}

function state(rows, selectedIds = []) {
  return { state: "results", text: "helper", rows, skipped: [], selectedIds };
}

function listing(source, sourceVersion, overrides = {}) {
  return {
    source,
    name: `Item from ${source}`,
    provider: `Provider ${source}`,
    listingUrl: `https://${source}.example/item`,
    scores: [],
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
    ...overrides,
  };
}

test("compares each contributing site independently for a selected result", () => {
  const previous = state([row("selected")], ["selected"]);
  const current = state([row("selected")]);
  const previousListings = new Map([
    ["selected", [listing("site-a", "a1"), listing("site-b", "b1")]],
  ]);
  const currentListings = new Map([
    ["selected", [listing("site-a", "a2"), listing("site-b", "b2")]],
  ]);
  const view = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });

  assert.deepEqual(
    view.summary.changed.map((item) => [
      item.source,
      item.previousVersion,
      item.currentVersion,
    ]),
    [
      ["site-a", "a1", "a2"],
      ["site-b", "b1", "b2"],
    ],
  );
  const rendered = renderNodes([view.section]);
  assert.match(rendered, /Provider site-a, Item from site-a/);
  assert.match(rendered, /Version changed from a1 to a2/);
  assert.match(rendered, /Version changed from b1 to b2/);
  assert.equal(view.summary.selectionChanged, false);
  assert.equal(view.summary.loadInvoked, false);
});

test("compares every listing from one source by listing URL", () => {
  const previous = state([row("selected")], ["selected"]);
  const current = state([row("selected")]);
  const first = listing("site-a", "1", {
    listingUrl: "https://site-a.example/one",
  });
  const second = listing("site-a", "1", {
    listingUrl: "https://site-a.example/two",
  });
  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings: new Map([
      [
        "selected",
        [
          first,
          second,
          listing("site-a", "gone", {
            listingUrl: "https://site-a.example/gone",
          }),
        ],
      ],
    ]),
    currentListings: new Map([
      [
        "selected",
        [
          first,
          { ...second, sourceVersion: "2" },
          listing("site-a", "new", {
            listingUrl: "https://site-a.example/new",
          }),
        ],
      ],
    ]),
  });

  assert.deepEqual(
    summary.items.map((item) => [
      item.listingUrl,
      item.previousVersion,
      item.currentVersion,
      item.status,
    ]),
    [
      ["https://site-a.example/one", "1", "1", "unchanged"],
      ["https://site-a.example/two", "1", "2", "changed"],
      ["https://site-a.example/gone", "gone", null, "disappeared-source"],
      ["https://site-a.example/new", null, "new", "added-listing"],
    ],
  );
});

test("retains duplicate listing identities instead of dropping entries", () => {
  const previous = state([row("selected")], ["selected"]);
  const current = state([row("selected")]);
  const duplicate = listing("site-a", "1");
  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings: new Map([["selected", [duplicate, duplicate]]]),
    currentListings: new Map([
      ["selected", [duplicate, { ...duplicate, sourceVersion: "2" }]],
    ]),
  });

  assert.deepEqual(
    summary.items.map((item) => [
      item.previousVersion,
      item.currentVersion,
      item.status,
    ]),
    [
      ["1", "1", "unchanged"],
      ["1", "2", "changed"],
    ],
  );
});

test("matches reordered same-name results by stable ID", () => {
  const previous = state([row("first"), row("second")], ["second", "first"]);
  const current = state([row("first"), row("second")]);
  const before = new Map([
    ["first", [listing("site", "first-v1")]],
    ["second", [listing("site", "second-v1")]],
  ]);
  const after = new Map([
    ["second", [listing("site", "second-v2")]],
    ["first", [listing("site", "first-v1")]],
  ]);
  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings: before,
    currentListings: after,
  });

  assert.deepEqual(
    summary.items.map((item) => [item.resultId, item.status]),
    [
      ["second", "changed"],
      ["first", "unchanged"],
    ],
  );
});

test("keeps missing versions, added listings, and disappeared sources distinct", () => {
  const previous = state([row("selected")], ["selected"]);
  const current = state([row("selected")]);
  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings: new Map([
      [
        "selected",
        [listing("unknown-before", undefined), listing("gone", "g1")],
      ],
    ]),
    currentListings: new Map([
      ["selected", [listing("unknown-before", "v2"), listing("new", "n1")]],
    ]),
  });

  assert.deepEqual(
    summary.missingInformation.map((item) => item.source),
    ["unknown-before"],
  );
  assert.deepEqual(
    summary.addedListings.map((item) => item.source),
    ["new"],
  );
  assert.deepEqual(
    summary.disappearedSources.map((item) => item.source),
    ["gone"],
  );
});

test("reports a skipped source as unavailable instead of disappeared", () => {
  const previous = state([row("selected")], ["selected"]);
  const current = {
    ...state([row("selected")]),
    skipped: [{ source: "site-b", reason: "offline" }],
  };
  const view = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings: new Map([
      ["selected", [listing("site-a", "a1"), listing("site-b", "b1")]],
    ]),
    currentListings: new Map([["selected", [listing("site-a", "a1")]]]),
  });

  assert.deepEqual(
    view.summary.unavailableSources.map((item) => [
      item.source,
      item.currentVersion,
      item.status,
    ]),
    [["site-b", null, "unavailable"]],
  );
  assert.deepEqual(
    view.summary.disappearedSources.map((item) => item.source),
    [],
  );
  assert.match(
    renderNodes([view.section]),
    /Source unavailable; previous version b1/,
  );
});

test("does not report previous listings as disappeared while search is loading", () => {
  const previous = state([row("selected")], ["selected"]);
  const view = pickerSelectionVersionRefreshView({
    previous,
    current: { state: "loading", text: "x" },
    previousListings: new Map([["selected", [listing("site-a", "v1")]]]),
    currentListings: new Map(),
  });

  assert.deepEqual(view.summary.items, []);
  assert.deepEqual(view.summary.disappearedSources, []);
  assert.equal(view.section, null);
});

test("does not report previous listings as disappeared after search error", () => {
  const previous = state([row("selected")], ["selected"]);
  const view = pickerSelectionVersionRefreshView({
    previous,
    current: { state: "error", text: "x", message: "failed" },
    previousListings: new Map([["selected", [listing("site-a", "v1")]]]),
    currentListings: new Map(),
  });

  assert.deepEqual(view.summary.items, []);
  assert.deepEqual(view.summary.disappearedSources, []);
  assert.equal(view.section, null);
});

test("does not report previous listings as disappeared for empty results", () => {
  const previous = state([row("selected")], ["selected"]);
  const view = pickerSelectionVersionRefreshView({
    previous,
    current: { state: "empty" },
    previousListings: new Map([["selected", [listing("site-a", "v1")]]]),
    currentListings: new Map(),
  });

  assert.deepEqual(view.summary.items, []);
  assert.deepEqual(view.summary.disappearedSources, []);
  assert.equal(view.section, null);
});

test("ignores a version change for an unselected result", () => {
  const previous = state([row("selected"), row("other")], ["selected"]);
  const current = state([row("selected"), row("other")]);
  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings: new Map([
      ["selected", [listing("site", "same")]],
      ["other", [listing("site", "old")]],
    ]),
    currentListings: new Map([
      ["selected", [listing("site", "same")]],
      ["other", [listing("site", "new")]],
    ]),
  });

  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].resultId, "selected");
  assert.deepEqual(summary.changed, []);
});

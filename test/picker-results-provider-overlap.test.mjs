import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";
import {
  resultsProviderOverlapSection,
  summarizeResultsProviderOverlap,
} from "../packages/picker/src/picker-results-provider-overlap.ts";

const row = (id, provider, sources, kind = "skill") => ({
  id,
  kind,
  name: "Check links",
  provider,
  sources,
  trust: "row trust label",
  scores: [],
});
const results = (rows, skipped = []) =>
  searchStateFrom("links", rows, skipped, 1);
const render = (state) => renderNodes([resultsProviderOverlapSection(state)]);
const timeout = {
  source: "North",
  reason: "timeout",
  message: "internal detail",
};

test("counts one result on three sites once and keeps namesakes and kinds distinct", () => {
  const state = results(
    [
      row("a", "River", ["West", "East", "West", "South"]),
      row("b", "Grove", ["East"]),
      row("c", "River", ["South", " South ", ""]),
      row("d", "River", ["East"], "tool"),
      row("e", "River", [], "belt"),
    ],
    [timeout],
  );
  state.selectedIds = ["d", "b", "missing"];
  const before = structuredClone(state);
  const originalView = searchView(state);

  const { providers, skipped } = summarizeResultsProviderOverlap(state);
  assert.deepEqual(
    providers.map((group) => group.provider),
    ["River", "Grove"],
  );
  const [river, grove] = providers;
  assert.equal(river.total, 4);
  assert.deepEqual(river.byKind, { skill: 2, tool: 1, belt: 1 });
  assert.equal(river.shared, 1);
  assert.equal(river.singleSource, 2);
  assert.equal(river.noSource, 1);
  assert.deepEqual(river.sources, ["West", "East", "South"]);
  assert.deepEqual(
    river.results.map((item) => item.id),
    ["a", "c", "d", "e"],
  );
  assert.deepEqual(grove.byKind, { skill: 1, tool: 0, belt: 0 });
  assert.deepEqual(grove.sources, ["East"]);
  assert.deepEqual(skipped, [{ source: "North", reason: "timeout" }]);

  const html = render(state);
  assert.match(html, /Partial results/);
  assert.match(html, /4 results.*2 skills, 1 tool, 1 belt/);
  assert.match(
    html,
    /2 on one source, 1 on multiple sources, 1 with no source/,
  );
  assert.match(html, /3 reporting sources — West, East, South/);
  assert.match(html, /Check links \(skill, a\) — West, East, South<\/li>/);
  assert.match(html, /Check links \(skill, c\) — South<\/li>/);
  assert.match(html, /Check links \(belt, e\) — No source listed/);
  assert.match(html, /Skipped sources.*North.*Timed out/);
  assert.doesNotMatch(html, /internal detail|<form|<input|<button/);
  assert.deepEqual(state, before);
  assert.deepEqual(searchView(state), originalView);
});

test("unions sources across repeated IDs before classifying overlap within each kind", () => {
  const state = results([
    row("one", "River", ["West"]),
    row("one", "River", ["East", "West"]),
    row("one", "River", ["East"], "tool"),
    row("one", "Grove", ["West"]),
  ]);
  const {
    providers: [river, grove],
  } = summarizeResultsProviderOverlap(state);
  assert.deepEqual(river.byKind, { skill: 1, tool: 1, belt: 0 });
  assert.deepEqual(
    river.results.map((item) => item.sources),
    [["West", "East"], ["East"]],
  );
  assert.equal(river.shared, 1);
  assert.equal(river.singleSource, 1);
  assert.equal(grove.singleSource, 1);
  assert.equal(grove.shared, 0);
});

test("keeps absent providers separate from literal labels and renders only plain attribution", () => {
  const state = results(
    [
      row("a", null, ["  "]),
      row("b", "  ", ["East"]),
      row("c", "Provider not known", ["West"]),
      {
        ...row("d", "Lake & <Grove>", ["<East>"]),
        name: "Links & <notes>",
        scores: [{ source: "Score only", label: "Stars", value: 5 }],
      },
    ],
    [{ ...timeout, source: "Hill & <Dale>" }],
  );
  const { providers } = summarizeResultsProviderOverlap(state);
  assert.deepEqual(
    providers.map((p) => [p.provider, p.total]),
    [
      [null, 2],
      ["Provider not known", 1],
      ["Lake & <Grove>", 1],
    ],
  );
  assert.equal(providers[0].noSource, 1);
  const html = render(state);
  assert.match(html, /<h3>Provider not known<\/h3>/);
  assert.match(html, /<h3>Listed provider .*Provider not known<\/h3>/);
  assert.match(html, /Lake &amp; &lt;Grove&gt;/);
  assert.match(html, /Links &amp; &lt;notes&gt;/);
  assert.match(html, /&lt;East&gt;/);
  assert.match(html, /Hill &amp; &lt;Dale&gt;/);
  assert.match(html, /do not establish trust/);
  assert.doesNotMatch(html, /row trust label|Score only|<notes>|<East>/);
});

test("offline refresh keeps saved attributions separate from skipped attempts", () => {
  const initial = results([row("a", "River", ["West", "East"])]);
  const offline = searchStateFrom(
    "links",
    [row("a", "River", ["West"])],
    [
      { source: "West", reason: "offline", message: "offline" },
      { source: "North", reason: "offline", message: "offline" },
    ],
    0,
  );
  assert.equal(summarizeResultsProviderOverlap(initial).providers[0].shared, 1);
  const {
    providers: [river],
  } = summarizeResultsProviderOverlap(offline);
  assert.equal(river.shared, 0);
  assert.equal(river.singleSource, 1);
  assert.deepEqual(river.sources, ["West"]);
  const html = render(offline);
  assert.match(html, /Offline.*saved results/);
  assert.match(html, /West.*Skipped sources.*West.*Offline.*North.*Offline/);
  assert.doesNotMatch(html, /East/);
});

test("retry drops the missing provider and stale skips without changing selection", () => {
  const initial = results(
    [row("a", "River", ["West"]), row("b", "Grove", ["East"])],
    [timeout],
  );
  initial.selectedIds = ["b", "a"];
  assert.match(render(initial), /Grove.*North/);
  const retry = {
    ...initial,
    rows: [row("a", "River", ["North"])],
    skipped: [],
  };
  const html = render(retry);
  assert.match(html, /River.*North/);
  assert.doesNotMatch(html, /Grove|East|West|Timed out|Partial results/);
  assert.deepEqual(retry.selectedIds, ["b", "a"]);
  assert.match(render(initial), /Grove.*North/);
});

test("shows skips even without rows and omits the section outside result states", () => {
  for (const state of [
    { state: "empty" },
    { state: "loading", text: "links" },
    { state: "error", text: "links", message: "failed" },
  ]) {
    assert.equal(summarizeResultsProviderOverlap(state), null);
    assert.equal(resultsProviderOverlapSection(state), null);
  }
  assert.match(render(results([], [timeout])), /No results.*North.*Timed out/);
  assert.match(
    render(searchStateFrom("links", [], [timeout], 0)),
    /All sources failed.*North/,
  );
  assert.match(
    render({ ...results([]), pendingSources: ["West"] }),
    /Partial results/,
  );
  assert.match(render(results([])), /No results/);
  const recovered = { ...results([]), allSourcesFailed: true };
  assert.doesNotMatch(render(recovered), /All sources failed/);
});

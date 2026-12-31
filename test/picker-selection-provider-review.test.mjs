import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  pickerSelectionProviderReview,
  pickerSelectionProviderReviewView,
} from "../packages/picker/src/picker-selection-provider-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const row = (id, provider, trust, sources = []) => ({
  id,
  kind: "skill",
  name: "Check links",
  provider,
  sources,
  trust,
  scores: [],
});
const results = (rows, selectedIds) => ({
  state: "results",
  text: "links",
  rows,
  selectedIds,
  skipped: [],
});
const render = (state) => renderNodes([pickerSelectionProviderReview(state)]);

test("groups namesakes by selected ID and keeps each source and trust label with its row", () => {
  const state = results(
    [
      row("a", "Ash", "Version reviewed", ["North", "West"]),
      row("b", "Birch", "Trust not known", ["West"]),
      { ...row("c", "Ash", "Ask each time", ["East"]), kind: "tool" },
      row("d", "Cedar", "Unselected", ["South"]),
    ],
    ["b", "a", "c", "a"],
  );
  const before = structuredClone(state);
  const html = render(state);
  const groups = html.split("<h3>");
  assert.equal(groups.length, 3);
  assert.match(
    groups[1],
    /Birch.*Check links.*skill.*>b<.*West.*Trust not known/,
  );
  assert.match(
    groups[2],
    /Ash.*Check links.*skill.*>a<.*North, West.*Version reviewed.*Check links.*tool.*>c<.*East.*Ask each time/,
  );
  assert.equal(html.match(/Check links/g).length, 3);
  assert.doesNotMatch(html, /Cedar|Unselected|South|<form|<button|<input/);
  assert.deepEqual(state, before);
});

test("keeps missing providers distinct from a literal provider with the same label", () => {
  const html = render(
    results(
      [
        row("a", null, "Check version", ["River"]),
        row("b", "  ", "Ask first"),
        row("c", "Provider not known", "Local copy"),
      ],
      ["a", "b", "c"],
    ),
  );
  assert.match(
    html,
    /<h3>Provider not known<\/h3>.*River.*Check version.*No source listed.*Ask first/,
  );
  assert.match(
    html,
    /<h3>Listed provider — Provider not known<\/h3>.*Local copy/,
  );
  assert.equal(html.match(/<h3>/g).length, 2);
});

test("reordered offline results keep selection order and a belt stays one selection", () => {
  const belt = {
    ...row("kit", "Ash", "Review belt", ["Saved"]),
    kind: "belt",
    name: "Link kit",
    beltMatch: {
      covers: true,
      matched: ["Check pages", "Check assets"],
      missing: [],
    },
  };
  const state = {
    ...results([belt, row("a", "Birch", "Ask first")], ["a", "kit", "kit"]),
    state: "offline",
    skipped: [{ source: "West", reason: "offline", message: "Unavailable" }],
  };
  const html = render(state);
  assert.equal(render({ ...state, rows: [...state.rows].reverse() }), html);
  assert.match(html, /Offline.*Birch.*Ash.*Link kit.*belt.*Saved.*Review belt/);
  assert.equal(html.match(/Link kit/g).length, 1);
  assert.doesNotMatch(html, /Check pages|Check assets|West/);
});

test("reports missing and ambiguous IDs without borrowing a namesake's attribution", () => {
  const state = results(
    [
      row("new", "Replacement", "New copy"),
      row("shared", "Ash", "First"),
      row("shared", "Birch", "Second"),
      row("kept", "Cedar", "Ask first"),
    ],
    ["Check links", "shared", "kept", "Check links"],
  );
  const html = render(state);
  assert.match(html, /Cedar.*Ask first/);
  assert.match(html, /No longer in current results.*<li>Check links<\/li>/);
  assert.match(html, /Ambiguous result IDs.*<li>shared<\/li>/);
  assert.doesNotMatch(html, /Replacement|New copy|Ash|Birch|First|Second/);
  const stale = render(results([], ["gone"]));
  assert.match(stale, /No longer in current results.*gone/);
  assert.doesNotMatch(stale, /No results selected|Provider not known/);
});

test("renders all supplied labels and IDs as plain text", () => {
  const item = {
    ...row("<id>", "Ash & <Birch>", "Review <version>", ["<West>"]),
    name: "Check <links>",
  };
  const html = render(results([item], ["<id>", "<missing>"]));
  assert.match(
    html,
    /Ash &amp; &lt;Birch&gt;.*Check &lt;links&gt;.*&lt;id&gt;.*&lt;West&gt;.*Review &lt;version&gt;.*&lt;missing&gt;/,
  );
});

test("distinguishes empty selection from states without results", () => {
  for (const ids of [undefined, []]) {
    const html = render(results([row("a", "Ash", "Ask first")], ids));
    assert.match(html, /No results selected/);
    assert.doesNotMatch(html, /Ash|Ask first|<ul>/);
  }
  for (const state of [
    { state: "empty" },
    { state: "loading", text: "links" },
    { state: "error", text: "links", message: "Unavailable" },
  ]) {
    assert.equal(pickerSelectionProviderReview(state), null);
    assert.deepEqual(
      pickerSelectionProviderReviewView(state),
      searchView(state),
    );
  }
});

test("places the review before choosing items and preserves search controls and skipped sources", () => {
  const state = {
    ...results([row("a", "Ash", "Ask first")], ["a"]),
    skipped: [{ source: "West", reason: "timeout", message: "Unavailable" }],
  };
  const base = searchView(state);
  const view = pickerSelectionProviderReviewView(state);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /West: Timed out.*Selected results by provider.*Choose selected/,
  );
  assert.equal(html.replace(render(state), ""), renderNodes(base.body));
  assert.equal(view.announcement, base.announcement);
  assert.deepEqual(accessibilityProblems(view), []);
});

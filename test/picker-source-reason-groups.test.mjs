import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const skipped = [
  { source: "North <A> & B", reason: "timeout", message: "First diagnostic" },
  {
    source: "East",
    reason: "limit-reached",
    message: "Limit diagnostic",
    retryAt: Date.UTC(2026, 11, 30, 12),
  },
  { source: "West", reason: "timeout", message: "Second diagnostic" },
];

test("groups nonadjacent timeouts while a fourth source responds with no matches", () => {
  const view = searchView(searchStateFrom("lint", [], skipped, 1));
  const html = renderNodes(view.body);
  assert.match(html, /Partial results/);
  assert.match(html, /No results from the sources that responded/);
  assert.doesNotMatch(html, /All sources failed|diagnostic|<A>/);
  assert.equal(view.announcement, "0 results, 3 skipped sources.");
  assert.ok(
    html.includes(
      [
        "<p>3 skipped sources · Timed out (2) · Rate limit reached (1)</p>",
        "<ul>",
        '<li id="skipped-0">North &lt;A&gt; &amp; B: Timed out</li>',
        '<li id="skipped-1">East: Rate limit reached (retry at 2026-12-30T12:00:00.000Z)</li>',
        '<li id="skipped-2">West: Timed out</li>',
        "</ul>",
      ].join(""),
    ),
  );
});

test("counts only current failures through a full recovery and a different query", () => {
  const failures = [
    ...skipped,
    { source: "South", reason: "offline", message: "Source is offline." },
  ];
  const failed = searchView(searchStateFrom("lint", [], failures, 0));
  assert.match(renderNodes(failed.body), /All sources failed/);
  assert.match(
    renderNodes(failed.body),
    /4 skipped sources · Timed out \(2\) · Rate limit reached \(1\) · Offline \(1\)/,
  );

  const recovered = searchView(searchStateFrom("lint", [], [], 4));
  const html = renderNodes(recovered.body);
  assert.match(html, /<p>No results<\/p>/);
  assert.doesNotMatch(
    html,
    /Skipped sources|skipped source|Timed out|retry at|All sources failed|Partial results/,
  );
  assert.equal(recovered.announcement, "0 results, 0 skipped sources.");

  const later = searchView(
    searchStateFrom(
      "format",
      [],
      [{ source: "South", reason: "sign-in-needed", message: "Sign in." }],
      3,
    ),
  );
  const next = renderNodes(later.body);
  assert.match(next, /<p>1 skipped source · Sign-in needed \(1\)<\/p>/);
  assert.match(next, /South: Sign-in needed/);
  assert.doesNotMatch(
    next,
    /Timed out|Rate limit reached|Offline|retry at|North|East|West/,
  );
  assert.equal(later.announcement, "0 results, 1 skipped source.");
});

function* checkedItems(nodes, formId) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const { form, name, value, checked } = node.attrs;
    if (form === formId && name === "item" && checked) yield value;
    yield* checkedItems(node.children, formId);
  }
}

test("partial, offline and recovered searches submit the same checked items in row order", () => {
  const base = {
    provider: null,
    sources: ["saved"],
    trust: "local",
    scores: [],
  };
  const rows = [
    { ...base, id: "skill:z", name: "Lint", kind: "skill" },
    { ...base, id: "skill:b", name: "Format", kind: "skill" },
    { ...base, id: "tool:a", name: "Check", kind: "tool" },
  ];
  const selectedIds = ["skill:z", "tool:a"];
  const offline = ["North", "East", "West", "South"].map((source) => ({
    source,
    reason: "offline",
    message: "Source is offline.",
  }));
  const offlineState = searchStateFrom("lint", rows, offline, 0);
  assert.equal(offlineState.state, "offline");
  for (const state of [
    searchStateFrom("lint", rows, skipped, 1),
    offlineState,
    searchStateFrom("lint", rows, [], 4),
  ]) {
    const view = searchView({ ...state, selectedIds });
    const html = renderNodes(view.body);
    if (state.state === "offline") {
      assert.match(html, /<h2>Offline<\/h2>/);
      assert.match(html, /<p>4 skipped sources · Offline \(4\)<\/p>/);
      for (const { source } of offline) {
        assert.ok(html.includes(`${source}: Offline`));
      }
      assert.doesNotMatch(html, /Timed out|retry at/);
    }
    const form = view.body.find(
      (node) => node.tag === "form" && node.attrs.id === "pick-items-form",
    );
    assert.ok(form);
    assert.match(renderNodes([form]), /name="action" value="pick-items"/);
    const item = [...checkedItems(view.body, form.attrs.id)];
    assert.deepEqual(readPicks({ item }, rows), {
      ok: true,
      ids: ["skill:z", "tool:a"],
    });
  }
});

test("an offline view with no skipped rows omits the breakdown", () => {
  const view = searchView({
    state: "offline",
    text: "lint",
    rows: [],
    skipped: [],
  });
  assert.match(renderNodes(view.body), /No saved results/);
  assert.doesNotMatch(renderNodes(view.body), /Skipped sources|skipped source/);
  assert.equal(view.announcement, "Offline. 0 results, 0 skipped sources.");
});

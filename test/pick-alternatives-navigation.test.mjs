import assert from "node:assert/strict";
import test from "node:test";
import {
  handlePickAlternativesNavigation,
  startPickAlternativesNavigation,
} from "../packages/picker/src/pick-alternatives-navigation.ts";

const rows = [
  { id: "a", line: "Same name — first" },
  { id: "b", line: "Same name — second" },
  { id: "c", line: "Third" },
  { id: "d", line: "Fourth" },
  { id: "e", line: "Fifth" },
];

function recommendation(overrides = {}) {
  return {
    pick: { kind: "item", id: "c", line: "Third" },
    confidence: 0.82,
    basis: "model",
    reason: "Decision model suggested a listed option.",
    alternatives: rows.filter((row) => row.id !== "c"),
    ...overrides,
  };
}

function buttonIds(view) {
  const ids = [];
  const visit = (nodes) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "button") ids.push(node.attrs.id);
      visit(node.children);
    }
  };
  visit(view.body);
  return ids;
}

function act(state, action, extra = {}) {
  return handlePickAlternativesNavigation(state, {
    action: [action],
    ...Object.fromEntries(
      Object.entries(extra).map(([key, value]) => [key, [String(value)]]),
    ),
  });
}

test("shows the recommendation, confidence, and reason, then pages alternatives and returns", () => {
  const start = startPickAlternativesNavigation(recommendation(), {
    pageSize: 2,
  });
  assert.match(JSON.stringify(start.view), /Suggested item: Third/);
  assert.match(JSON.stringify(start.view), /Confidence: 82%/);
  assert.match(
    JSON.stringify(start.view),
    /Decision model suggested a listed option/,
  );

  const opened = act(start, "show-pick-alternatives");
  assert.equal(opened.ok, true);
  assert.match(JSON.stringify(opened.view), /Same name — first/);
  assert.match(JSON.stringify(opened.view), /Same name — second/);
  assert.deepEqual(buttonIds(opened.view), [
    "pick-alternatives-next",
    "return-to-pick",
  ]);

  const next = act(opened.state, "pick-alternatives-page", { offset: 2 });
  assert.equal(next.ok, true);
  assert.match(JSON.stringify(next.view), /Fourth/);
  assert.match(JSON.stringify(next.view), /Fifth/);
  assert.deepEqual(buttonIds(next.view), [
    "pick-alternatives-previous",
    "return-to-pick",
  ]);

  const returned = act(next.state, "return-to-pick");
  assert.equal(returned.ok, true);
  assert.equal(returned.state.recommendation, start.recommendation);
  assert.match(JSON.stringify(returned.view), /Suggested item: Third/);
});

test("keeps a deliberate neither answer distinct from unavailable advice and shows fallback reason", () => {
  const neither = startPickAlternativesNavigation(
    recommendation({
      pick: { kind: "neither" },
      reason: "Decision model judged that no listed option fits.",
    }),
  );
  const fallback = startPickAlternativesNavigation(
    recommendation({
      pick: null,
      confidence: null,
      basis: "index",
      reason: "Decision model request failed.",
    }),
  );
  assert.match(JSON.stringify(neither.view), /recommendation is neither/);
  assert.match(JSON.stringify(neither.view), /no listed item fits/);
  assert.doesNotMatch(
    JSON.stringify(neither.view),
    /No recommendation is available/,
  );
  assert.match(JSON.stringify(fallback.view), /No recommendation is available/);
  assert.match(JSON.stringify(fallback.view), /index order/);
  assert.match(JSON.stringify(fallback.view), /Decision model request failed/);
  assert.doesNotMatch(JSON.stringify(fallback.view), /Confidence:/);
});

test("empty alternatives show no paging controls", () => {
  const state = startPickAlternativesNavigation(
    recommendation({ alternatives: [] }),
    { pageSize: 2 },
  );
  const opened = act(state, "show-pick-alternatives");
  assert.equal(opened.ok, true);
  assert.match(JSON.stringify(opened.view), /There are no alternatives/);
  assert.deepEqual(buttonIds(opened.view), ["return-to-pick"]);
});

test("replacement shortlist clamps a later page and retains the current view", () => {
  const start = startPickAlternativesNavigation(recommendation(), {
    pageSize: 2,
  });
  const page2 = act(
    act(start, "show-pick-alternatives").state,
    "pick-alternatives-page",
    { offset: 2 },
  );
  assert.equal(page2.ok, true);
  const replacement = recommendation({ alternatives: rows.slice(0, 3) });
  const refreshed = startPickAlternativesNavigation(replacement, {
    previous: page2.state,
  });
  assert.equal(refreshed.showing, "alternatives");
  assert.equal(refreshed.offset, 2);
  assert.match(JSON.stringify(refreshed.view), /Third/);
  assert.doesNotMatch(JSON.stringify(refreshed.view), /pick-alternatives-next/);
});

test("invalid and missing selected rows are presented as unavailable advice", () => {
  const state = startPickAlternativesNavigation(
    recommendation({
      pick: null,
      confidence: null,
      basis: "index",
      reason: "Selected row was missing; using index order.",
    }),
  );
  assert.match(JSON.stringify(state.view), /No recommendation is available/);
  assert.match(JSON.stringify(state.view), /Selected row was missing/);
  const bad = act(state, "pick-alternatives-page", { offset: 999 });
  assert.deepEqual(bad, { ok: false, message: "Invalid alternatives page." });
});

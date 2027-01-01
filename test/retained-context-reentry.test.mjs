import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedContextReentry } from "../packages/picker/src/retained-context-reentry.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";

const guide = { id: "a", kind: "skill", name: "guide", tokens: 80 };
const lookup = { id: "b", kind: "tool", name: "lookup", tokens: 20 };
const kept = (item) => ({ ...item, loaded: false, inContext: true });
const loaded = (item) => ({ ...kept(item), loaded: true });
const check = (...items) => ({ sessionId: "first", items });
const supported = { supported: true };
const review = (observations, newSession = supported) =>
  composeRetainedContextReentry({ observations, newSession });

test("tracks load, retention, return and confirmed absence without a stale offer", () => {
  const observations = [
    check(loaded(guide)),
    check(kept(guide)),
    check(loaded(guide)),
    check(loaded(guide)),
    check(),
  ];
  const active = review(observations.slice(0, 4));
  assert.deepEqual(active.returned, [
    { item: guide, returnedAt: 2, lastRetainedAt: 1, retainedTokens: 80 },
  ]);
  assert.deepEqual(active.remaining, []);
  assert.equal(active.retained, null);
  const html = renderNodes(active.body);
  assert.match(html, /skill guide .*check 2.*loaded again.*check 3/i);
  assert.match(active.announcement, /skill guide .*loaded again/i);
  assert.doesNotMatch(html, /<form|<button|Start a new session/);

  const gone = review(observations);
  assert.deepEqual(
    gone.history.map(({ at, state }) => [at, state]),
    [
      [0, "loaded"],
      [1, "retained"],
      [2, "returned"],
      [4, "absent"],
    ],
  );
  assert.deepEqual(gone.history.at(-1).item, guide);
  assert.deepEqual(gone.returned, []);
  assert.deepEqual(gone.remaining, []);
  assert.deepEqual(gone.body, []);
  assert.equal(gone.announcement, null);
});

test("uses corrected estimates and counts only transitions across repeated cycles", () => {
  const corrected = { ...lookup, tokens: 135 };
  const renamed = { ...lookup, tokens: 50, name: "find" };
  const observations = [
    check(loaded(lookup)),
    check(kept(lookup)),
    check(kept(corrected)),
    check(loaded(renamed)),
    check(kept(renamed)),
    check(loaded(renamed)),
    check(loaded(lookup)),
  ];
  const original = structuredClone(observations);
  const first = review(observations.slice(0, 4));
  assert.deepEqual(first.returned, [
    { item: renamed, returnedAt: 3, lastRetainedAt: 2, retainedTokens: 135 },
  ]);
  assert.match(renderNodes(first.body), /tool find .*135 tokens.*loaded again/);
  const secondStay = review(observations.slice(0, 5));
  assert.deepEqual(secondStay.returned, []);
  assert.deepEqual(secondStay.remaining, [renamed]);
  const result = review(observations);
  assert.deepEqual(
    result.history.map(({ state }) => state),
    ["loaded", "retained", "returned", "retained", "returned"],
  );
  assert.deepEqual(result.returned, [
    { item: lookup, returnedAt: 5, lastRetainedAt: 4, retainedTokens: 50 },
  ]);
  assert.deepEqual(observations, original);
  assert.deepEqual(review(observations), result);
});

test("namesakes, case changes in IDs and a different kind at the same ID start fresh", () => {
  const other = { ...guide, id: "A" };
  const changedKind = { ...guide, kind: "tool" };
  const result = review([
    check(kept(guide)),
    check(loaded(other), loaded(changedKind)),
    check(loaded(guide)),
  ]);
  assert.deepEqual(result.returned, []);
  assert.deepEqual(
    result.history.filter((e) => e.state === "absent").map((e) => e.item),
    [guide, other, changedKind],
  );
  assert.ok(!result.history.some((e) => e.state === "returned"));

  const both = review([
    check(kept(guide), kept(other)),
    check(loaded(other), loaded(guide)),
  ]);
  assert.deepEqual(
    both.returned.map((row) => row.item),
    [other, guide],
  );
  for (const text of [renderNodes(both.body), both.announcement]) {
    assert.match(text, /guide \(A\)/);
    assert.match(text, /guide \(a\)/);
  }
});

test("a gap preserves evidence, never presents stale rows and qualifies the next return", () => {
  const before = check(kept(guide), kept(lookup));
  const gap = review([before, check(loaded(guide), kept(lookup)), null]);
  assert.equal(gap.status, "unavailable");
  assert.deepEqual(gap.history.at(-1), { state: "gap", at: 2 });
  assert.deepEqual(gap.remaining, []);
  assert.deepEqual(gap.returned, []);
  assert.match(gap.announcement, /unavailable/i);
  assert.doesNotMatch(renderNodes(gap.body), /absent|<form|guide|lookup/);

  const after = review([before, null, null, check(loaded(guide))]);
  assert.equal(after.status, "observed");
  assert.deepEqual(after.returned, [
    { item: guide, returnedAt: 3, lastRetainedAt: 0, retainedTokens: 80 },
  ]);
  assert.match(after.announcement, /gap/i);
  assert.deepEqual(
    after.history.filter((e) => e.state === "absent"),
    [{ at: 3, state: "absent", item: lookup }],
  );
  const empty = review([before, check()]);
  assert.equal(empty.status, "observed");
  assert.equal(empty.history.at(-1).state, "absent");
  assert.deepEqual(
    review([before, check(), check(loaded(guide))]).returned,
    [],
  );
  assert.equal(review([]).status, "unavailable");
});

test("a changed session ID discards all previous history even after a gap", () => {
  const next = { sessionId: "second", items: [loaded(guide), loaded(lookup)] };
  const observations = [
    check(kept(lookup), kept(guide)),
    check(loaded(lookup), kept(guide)),
    null,
    next,
  ];
  const result = review(observations);
  assert.deepEqual(result.history, [
    { state: "loaded", at: 3, item: guide },
    { state: "loaded", at: 3, item: lookup },
  ]);
  assert.deepEqual(result.returned, []);
  assert.equal(result.announcement, null);
  assert.deepEqual(
    review([...observations, { ...next, items: [kept(guide)] }, next]).returned,
    [{ item: guide, returnedAt: 5, lastRetainedAt: 4, retainedTokens: 80 }],
  );
});

test("only findRetained rows get the existing explanation and single session offer", () => {
  const hidden = { ...kept(lookup), id: "hidden", definitionInContext: false };
  const missing = { ...kept(guide), id: "missing", inContext: false };
  const large = {
    ...guide,
    id: "large",
    tokens: 250,
    definitionInContext: false,
  };
  const observations = [
    check(kept(lookup), kept(guide)),
    check(kept(lookup), loaded(guide), kept(large), hidden, missing),
    check(
      loaded(lookup),
      loaded(guide),
      loaded(large),
      loaded(hidden),
      loaded(missing),
    ),
  ];
  for (const [index, snapshot] of observations.entries()) {
    const result = review(observations.slice(0, index + 1));
    const expected = findRetained(snapshot.items);
    assert.deepEqual(result.remaining, expected);
    assert.deepEqual(result.retained, retainedSection(expected, supported));
    const html = renderNodes(result.body);
    assert.equal((html.match(/<form/g) ?? []).length, expected.length ? 1 : 0);
    assert.equal(
      (html.match(/value="new-session"/g) ?? []).length,
      expected.length ? 1 : 0,
    );
    assert.doesNotMatch(html, /value="unload"|>Unload /);
  }
  assert.deepEqual(
    review(observations).returned.map((row) => row.item.id),
    ["b", "a", "large"],
  );
  const fallback = review(observations.slice(0, 2), {
    supported: false,
    reason: "Manual restart only.",
  });
  const html = renderNodes(fallback.body);
  assert.match(html, /Manual restart only.*Start a new session in your agent/);
  assert.doesNotMatch(html, /<button|<form/);
});

test("loaded rows can return before the tool definition or skill text is visible", () => {
  const result = review([
    check(kept(lookup), kept(guide)),
    check(
      { ...loaded(lookup), definitionInContext: false },
      { ...loaded(guide), inContext: false },
    ),
  ]);
  assert.deepEqual(
    result.returned.map(({ item }) => item),
    [lookup, guide],
  );
  assert.deepEqual(result.remaining, []);
  assert.equal(result.retained, null);
  assert.doesNotMatch(renderNodes(result.body), /load score|<form/);
});

test("explicit loss of context or of a tool definition ends retention", () => {
  for (const flag of [{ inContext: false }, { definitionInContext: false }]) {
    const result = review([
      check(kept(lookup)),
      check({ ...kept(lookup), ...flag }),
      check(loaded(lookup)),
    ]);
    assert.deepEqual(
      result.history.map((e) => e.state),
      ["retained", "absent", "loaded"],
    );
    assert.deepEqual(result.returned, []);
  }
});

test("checks every snapshot for duplicate IDs and invalid estimates before reporting", () => {
  for (const invalid of [
    check(kept(guide), loaded({ ...guide, kind: "tool" })),
    ...[-1, Infinity, NaN].map((tokens) => check(loaded({ ...guide, tokens }))),
  ]) {
    assert.throws(() => review([invalid, check()]), RangeError);
  }
});

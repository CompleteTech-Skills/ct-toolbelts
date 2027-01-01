import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";
import {
  compareSkippedSourceResultImpact,
  searchViewWithSkippedSourceResultImpact,
} from "../packages/picker/src/skipped-source-result-impact.ts";

function row(id, sources, name = "Review") {
  return {
    id,
    name,
    kind: "skill",
    provider: null,
    sources,
    scores: [],
    trust: "unknown",
  };
}

function skipped(source, reason = "offline") {
  return { source, reason, message: "Source detail" };
}

function snapshot(rows, failures = [], text = "review") {
  return { state: searchStateFrom(text, rows, failures, 1) };
}

const ids = (rows) => rows.map(({ id }) => id);

test("matches IDs across repeated names, reordered rows and a rename", () => {
  const previous = snapshot(
    [
      row("one", ["North", "North"]),
      row("two", ["North", "East"]),
      row("three", ["North"]),
      row("four", ["East"]),
      row("five", []),
    ],
    [],
    " review ",
  );
  const current = snapshot(
    [
      row("new", ["East"]),
      row("three", ["West"], "Review notes"),
      row("two", ["East", "East"]),
    ],
    [skipped("North", "timeout"), skipped("South")],
  );

  const impact = compareSkippedSourceResultImpact(previous, current);
  const [north, south] = impact.sources;
  assert.deepEqual(
    impact.sources.map((group) => group.source),
    ["North", "South"],
  );
  assert.deepEqual(north.reasons, ["timeout"]);
  assert.deepEqual(ids(north.absentOnlyHere), ["one"]);
  assert.deepEqual(north.absentShared, []);
  assert.deepEqual(ids(north.stillVisible), ["two", "three"]);
  assert.deepEqual(
    north.stillVisible.map((item) => item.otherSources),
    [["East"], ["West"]],
  );
  assert.equal(north.stillVisible[1].currentName, "Review notes");
  assert.deepEqual(ids(impact.otherAbsent), ["four", "five"]);
  assert.deepEqual(south.absentOnlyHere, []);
  assert.deepEqual(south.absentShared, []);
  assert.deepEqual(south.stillVisible, []);
  assert.equal(impact.totals.absent, 3);
  assert.equal(impact.totals.stillVisible, 2);
});

test("shared rows appear for each earlier source but count once, including mixed coverage", () => {
  const previous = snapshot([
    row("exclusive", ["A"]),
    row("shared", ["A", "B", "A"]),
    row("mixed", ["B", "C"]),
    row("visible", ["A", "B", "C"]),
    row("unrelated", ["C"]),
  ]);
  const current = snapshot(
    [row("visible", ["C"]), row("unrelated", ["C"])],
    [
      skipped("A"),
      skipped("B", "error"),
      skipped("A", "timeout"),
      skipped("A"),
    ],
  );
  const { impact, view } = searchViewWithSkippedSourceResultImpact(
    previous,
    current,
  );
  assert.equal(impact.sources.length, 2);
  const [a, b] = impact.sources;
  assert.deepEqual(a.reasons, ["offline", "timeout"]);
  assert.deepEqual(b.reasons, ["error"]);
  assert.deepEqual(ids(a.absentOnlyHere), ["exclusive"]);
  assert.deepEqual(ids(b.absentOnlyHere), []);
  assert.deepEqual(ids(a.absentShared), ["shared"]);
  assert.deepEqual(ids(b.absentShared), ["shared", "mixed"]);
  assert.deepEqual(b.absentShared[1].previousSources, ["B", "C"]);
  for (const group of [a, b]) {
    assert.deepEqual(ids(group.stillVisible), ["visible"]);
  }
  assert.deepEqual(impact.totals, {
    absent: 3,
    absentOnlyHere: 1,
    absentShared: 2,
    stillVisible: 1,
  });
  assert.match(view.announcement, /3 earlier results are absent/);
  assert.match(view.announcement, /1 .*still visible/);
});

test("all sources offline keeps saved rows distinct from listings at other sources", () => {
  const previous = snapshot([
    row("lost", ["A", "B"]),
    row("saved", ["A"]),
    row("local", ["B"]),
  ]);
  const offline = (rows) => ({
    state: searchStateFrom("review", rows, [skipped("A"), skipped("B")], 0),
  });
  const { impact, view } = searchViewWithSkippedSourceResultImpact(
    previous,
    offline([row("saved", ["A", "B"]), row("local", [])]),
  );
  assert.equal(impact.totals.absent, 1);
  assert.equal(impact.totals.stillVisible, 2);
  for (const group of impact.sources) {
    assert.deepEqual(ids(group.absentShared), ["lost"]);
    assert.deepEqual(group.stillVisible[0].otherSources, []);
  }
  assert.match(view.announcement, /^Offline\./);
  assert.match(renderNodes(view.body), /No other source shown/);
  const empty = compareSkippedSourceResultImpact(previous, offline([]));
  assert.deepEqual(empty.totals, {
    absent: 3,
    absentOnlyHere: 2,
    absentShared: 1,
    stillVisible: 0,
  });
});

test("adds only a read-only section, preserves the original reason and escapes listing text", () => {
  const source = "North & South";
  const previous = snapshot([
    row("s<1>", [source], "<Review>"),
    row("shared", [source, "East"]),
    row("renamed", [source], "Old name"),
    row("local", []),
  ]);
  const current = snapshot(
    [row("renamed", ["West & East"], "New name")],
    [
      { ...skipped(source, "limit-reached"), retryAt: 0 },
      skipped("Other", "sign-in-needed"),
    ],
  );
  const originals = structuredClone([previous, current]);
  const base = searchView(current.state);
  const { view } = searchViewWithSkippedSourceResultImpact(previous, current);
  const section = view.body.find(
    (node) => node.attrs?.id === "skipped-source-result-impact",
  );
  assert.equal(section.tag, "section");
  assert.ok(section.attrs["aria-label"]);
  assert.deepEqual(
    view.body.filter((node) => node !== section),
    base.body,
  );
  assert.equal(view.title, base.title);
  assert.ok(view.announcement.startsWith(base.announcement));
  assert.match(
    renderNodes(view.body),
    /Rate limit reached \(retry at 1970-01-01T00:00:00.000Z\)/,
  );
  const html = renderNodes([section]);
  assert.match(html, /North &amp; South.*Rate limit reached/);
  assert.match(html, /Other.*Sign-in needed.*No earlier results/);
  assert.match(html, /Previously listed only here.*&lt;Review&gt;.*s&lt;1&gt;/);
  assert.match(html, /Previously listed by multiple sources.*shared.*East/);
  assert.match(html, /Still visible.*Old name.*New name.*West &amp; East/);
  assert.match(html, /<h3>Other absent results \(1\)<\/h3>.*local/);
  assert.match(html, /cannot tell why/i);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|select|a|Review)\b|Source detail/,
  );
  assert.deepEqual([previous, current], originals);
});

test("keeps all-failed status and separates absent local rows from skipped sources", () => {
  const previous = snapshot([
    { ...row("belt", ["Library"]), kind: "belt" },
    { ...row("tool", ["A"]), kind: "tool" },
  ]);
  const current = {
    state: searchStateFrom(
      "review",
      [],
      [skipped("A", "timeout"), skipped("B")],
      0,
    ),
  };
  const { impact, view } = searchViewWithSkippedSourceResultImpact(
    previous,
    current,
  );
  assert.deepEqual(ids(impact.otherAbsent), ["belt"]);
  assert.deepEqual(ids(impact.sources[0].absentOnlyHere), ["tool"]);
  assert.match(
    view.announcement,
    /^All sources failed\..*2 earlier results are absent/,
  );
  const html = renderNodes(view.body);
  assert.match(html, /<h3>A .*Timed out.*tool/);
  assert.match(html, /<h3>Other absent results.*belt.*Library/);
});

test("omits the comparison on full recovery, different queries or pages and ambiguous snapshots", () => {
  const first = row("one", ["A"]);
  const previous = snapshot([first]);
  const partial = snapshot([], [skipped("A")]);
  const duplicate = snapshot([first, first], [skipped("A")]);
  const pending = { state: { ...partial.state, pendingSources: ["B"] } };
  for (const [before, after] of [
    [partial, previous],
    [partial, snapshot([])],
    [undefined, partial],
    [previous, snapshot([], [skipped("A")], "write")],
    [
      { ...previous, queryKey: "review-a" },
      { ...partial, queryKey: "review-b" },
    ],
    [previous, { ...partial, page: 2 }],
    [duplicate, partial],
    [previous, duplicate],
    [previous, pending],
    [pending, partial],
    [{ state: { state: "empty" } }, partial],
    [
      previous,
      { state: { state: "error", text: "review", message: "Unavailable" } },
    ],
  ]) {
    const { impact, view } = searchViewWithSkippedSourceResultImpact(
      before,
      after,
    );
    assert.equal(impact, null);
    assert.deepEqual(view, searchView(after.state));
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { progressSearchState } from "../packages/picker/src/search-progress-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareScoreScaleRevisions,
  scoreScaleRevisionsView,
} from "../packages/picker/src/picker-score-scale-revisions.ts";

function score(value, max, source = "North", label = "Quality") {
  return { source, label, value, ...(max === undefined ? {} : { max }) };
}

function row(id, scores, sources = [...new Set(scores.map((s) => s.source))]) {
  return {
    id,
    name: "Shared name",
    kind: "skill",
    provider: null,
    trust: "unknown",
    sources,
    scores,
  };
}

function snapshot(rows, overrides = {}) {
  return { state: "results", text: "lint", rows, skipped: [], ...overrides };
}

function single(...scores) {
  return snapshot([row("a", scores)]);
}

function revisions(before, after) {
  const result = compareScoreScaleRevisions(before, after);
  assert.equal(result.status, "compared");
  return result.revisions;
}

function render(before, after) {
  return renderNodes(scoreScaleRevisionsView(before, after).body);
}

test("separates maximum, value and simultaneous changes without ranking", () => {
  const cases = [
    [
      score(4, 5),
      score(4, 10),
      "unchanged",
      "changed",
      "Value unchanged. Maximum changed.",
    ],
    [
      score(4, 5),
      score(5, 5),
      "changed",
      "unchanged",
      "Value changed. Maximum unchanged.",
    ],
    [
      score(4, 5),
      score(8, 10),
      "changed",
      "changed",
      "Value changed. Maximum changed.",
    ],
  ];
  for (const [previous, current, valueChange, scale, wording] of cases) {
    const before = single(previous);
    const after = single(current);
    assert.deepEqual(revisions(before, after), [
      {
        id: "a",
        name: "Shared name",
        source: "North",
        label: "Quality",
        kind: "paired",
        previous,
        current,
        valueChange,
        scale,
      },
    ]);
    const html = render(before, after);
    assert.ok(html.includes(wording));
    assert.ok(html.includes("4 / 5"));
    assert.ok(html.includes(`${current.value} / ${current.max}`));
    assert.doesNotMatch(
      html,
      /improv|declin|better|worse|higher|lower|increase|decrease|%|[↑↓]/i,
    );
  }
});

test("missing maxima on either side are explicit and zero is a reported maximum", () => {
  const before = single(
    score(0),
    score(1, 10, "South"),
    score(2, undefined, "West"),
  );
  const after = single(
    score(0, 0),
    score(1, undefined, "South"),
    score(3, undefined, "West"),
  );
  const changes = revisions(before, after);
  assert.deepEqual(
    changes.map((c) => [c.scale, c.valueChange]),
    [
      ["missing-previous", "unchanged"],
      ["missing-current", "unchanged"],
      ["missing-both", "changed"],
    ],
  );
  assert.deepEqual(changes[0].previous, score(0));
  assert.deepEqual(changes[0].current, score(0, 0));
  const html = render(before, after);
  assert.match(html, /0 \/ 0/);
  assert.match(html, /Previous maximum unknown/);
  assert.match(html, /Current maximum unknown/);
  assert.match(html, /Both maxima unknown/);
  assert.doesNotMatch(html, /maximum changed|undefined|NaN/i);
});

test("matches by exact ID, site and label despite equal numbers, names and reordering", () => {
  const north = score(3, 5);
  const south = score(3, 5, "South");
  const other = score(3, 5, "South", "Stars");
  const before = snapshot([row("a", [north, south, other]), row("b", [north])]);
  const reordered = snapshot([
    row("b", [north]),
    row("a", [other, south, north]),
  ]);
  assert.deepEqual(revisions(before, reordered), []);
  assert.match(render(before, reordered), /No site score changes/);
  const after = snapshot([
    row("b", [score(2, 5)]),
    row("a", [other, score(3, 10, "South"), north]),
  ]);
  assert.deepEqual(
    revisions(before, after).map((r) => [r.id, r.source, r.label, r.scale]),
    [
      ["a", "South", "Quality", "changed"],
      ["b", "North", "Quality", "unchanged"],
    ],
  );
  const html = render(before, after);
  assert.match(html, /Shared name \(a\).*South.*Quality/);
  assert.match(html, /Shared name \(b\).*North.*Quality/);
});

test("preserves text grades and distinguishes numeric text from a number", () => {
  const before = single(score("B+"), score(4, 5, "South"));
  const after = single(score("A"), score("4", 10, "South"));
  const [grade, numeric] = revisions(before, after);
  assert.equal(grade.previous.value, "B+");
  assert.equal(grade.current.value, "A");
  assert.equal(grade.valueChange, "changed");
  assert.equal(grade.scale, "missing-both");
  assert.equal(numeric.valueChange, "type-changed");
  assert.equal(numeric.scale, "changed");
  const html = render(before, after);
  assert.match(html, /&quot;B\+&quot;.*&quot;A&quot;/);
  assert.match(html, /4 \/ 5.*&quot;4&quot; \/ 10/);
  assert.match(html, /Value type changed/);
});

test("partial results distinguish unavailable sources, absent listings and dropped scores", () => {
  const before = single(
    score(4, 5),
    score(2, 5, "South"),
    score(3, 5, "West"),
    score(1, 5, "East"),
  );
  const after = snapshot([row("a", [], ["North", "East"])], {
    skipped: [
      { source: "South", reason: "timeout", message: "timeout details" },
    ],
    pendingSources: ["East"],
  });
  const changes = revisions(before, after);
  assert.deepEqual(
    changes.map((r) => [r.source, r.kind]),
    [
      ["North", "dropped-by-source"],
      ["South", "source-unavailable"],
      ["West", "source-not-listed"],
      ["East", "source-unavailable"],
    ],
  );
  assert.equal(changes[1].previous.value, 2);
  const html = render(before, after);
  assert.match(html, /North.*returned this result without the score/);
  assert.match(html, /South.*skipped.*timeout/);
  assert.match(html, /West.*did not list/);
  assert.match(html, /East.*pending/);
  assert.doesNotMatch(html, /timeout details|Maximum changed/);
});

function progress(rows, pendingSources, respondingSources, skipped = []) {
  return progressSearchState({
    text: "lint",
    rows,
    pendingSources,
    respondingSources,
    skipped,
    exhaustive: !pendingSources.length && !skipped.length,
    selectedIds: [],
  }).state;
}

test("a pending source's first result appears without a recovery", () => {
  const waiting = progress([], ["North"], 0);
  const complete = progress([row("a", [score(4, 5)])], [], 1);
  assert.equal(revisions(waiting, complete)[0].kind, "result-appeared");
  assert.match(render(waiting, complete), /Result only in current search/);
  assert.doesNotMatch(render(waiting, complete), /recovered/i);
  assert.equal(revisions(complete, waiting)[0].kind, "source-unavailable");
});

test("a pending source can add a score to an existing result without a recovery", () => {
  const south = score(2, 5, "South");
  const waiting = progress([row("a", [south])], ["North"], 1);
  const complete = progress([row("a", [south, score(4, 5)])], [], 2);
  assert.equal(revisions(waiting, complete)[0].kind, "added");
  assert.match(render(waiting, complete), /Score only in current results/);
  assert.doesNotMatch(render(waiting, complete), /recovered/i);
});

test("only the source that timed out recovers when another was still searching", () => {
  const before = progress([], ["North"], 0, [
    { source: "South", reason: "timeout", message: "Timed out" },
  ]);
  const after = progress(
    [row("a", [score(4, 5), score(2, 5, "South")])],
    [],
    2,
  );
  assert.deepEqual(
    revisions(before, after).map((r) => [r.source, r.kind, r.reason]),
    [
      ["North", "result-appeared", undefined],
      ["South", "recovered", "skipped (timeout)"],
    ],
  );
});

for (const reason of ["timeout", "offline"]) {
  test(`North's first result is new when only South failed with ${reason}`, () => {
    const failed = progress([], [], 0, [
      { source: "South", reason, message: "Unavailable" },
    ]);
    const north = progress([row("a", [score(4, 5)])], [], 1);
    assert.equal(revisions(failed, north)[0].kind, "result-appeared");
    assert.doesNotMatch(render(failed, north), /recovered/i);

    const [missing] = revisions(north, failed);
    assert.equal(missing.kind, "source-unavailable");
    assert.equal(
      missing.reason,
      reason === "timeout" ? "all sources failed" : "offline",
    );

    const south = progress([row("a", [score(2, 5, "South")])], [], 1);
    const [recovery] = revisions(failed, south);
    assert.equal(recovery.kind, "recovered");
    assert.equal(recovery.reason, `skipped (${reason})`);
  });
}

test("offline recovery is limited to sites identified in saved rows or skips", () => {
  const offline = snapshot([row("a", [score(2, 5, "West")], ["South"])], {
    state: "offline",
    skipped: [{ source: "South", reason: "offline", message: "Offline" }],
  });
  const current = snapshot([
    row("a", [score(2, 5, "West"), score(4, 5), score(3, 5, "South")]),
    row("b", [score(1, 5, "West"), score(4, 5)]),
  ]);
  assert.deepEqual(
    revisions(offline, current).map((r) => [r.id, r.source, r.kind, r.reason]),
    [
      ["a", "North", "added", undefined],
      ["a", "South", "recovered", "skipped (offline)"],
      ["b", "West", "recovered", "offline"],
      ["b", "North", "result-appeared", undefined],
    ],
  );
});

test("an offline refresh can retain a saved score or lose a whole row before recovery", () => {
  const saved = score(4, 5);
  const first = snapshot([row("a", [saved]), row("b", [saved])]);
  const offline = snapshot([row("a", [saved])], {
    state: "offline",
    skipped: [{ source: "North", reason: "offline", message: "Offline" }],
  });
  const refreshed = snapshot([
    row("b", [score(2, 10)]),
    row("a", [score(4, 10)]),
  ]);
  assert.deepEqual(
    revisions(first, offline).map((r) => [r.id, r.kind]),
    [["b", "source-unavailable"]],
  );
  const [paired, recovered] = revisions(offline, refreshed);
  assert.equal(paired.id, "a");
  assert.equal(paired.scale, "changed");
  assert.equal(paired.valueChange, "unchanged");
  assert.equal(recovered.id, "b");
  assert.equal(recovered.kind, "recovered");
  assert.equal(recovered.previous, undefined);
  assert.deepEqual(recovered.current, score(2, 10));
  assert.match(
    render(offline, refreshed),
    /offline.*4 \/ 5.*4 \/ 10.*recovered.*2 \/ 10/i,
  );
  const noScores = snapshot([row("a", [], ["North"])], { state: "offline" });
  assert.equal(
    revisions(single(saved), noScores)[0].kind,
    "source-unavailable",
  );
  assert.equal(revisions(noScores, single(saved))[0].kind, "recovered");
});

test("does not pair different labels, IDs or ambiguous duplicates", () => {
  const before = single(score(1, 5));
  const relabeled = single(score(1, 10, "North", "Stars"));
  assert.deepEqual(
    revisions(before, relabeled).map((r) => r.kind),
    ["dropped-by-source", "added"],
  );
  const replaced = snapshot([row("b", [score(1, 10)])]);
  assert.deepEqual(
    revisions(before, replaced).map((r) => r.kind),
    ["result-absent", "result-appeared"],
  );
  const duplicates = single(score(1, 5), score(2, 5));
  const [change] = revisions(duplicates, before);
  assert.equal(change.kind, "ambiguous");
  assert.match(render(duplicates, before), /1 \/ 5.*2 \/ 5.*1 \/ 5/);
  assert.doesNotMatch(render(duplicates, before), /Maximum changed/);
});

test("omits comparison when a snapshot is unavailable or the query or IDs cannot be matched", () => {
  const base = single(score(2, 5));
  for (const [before, after, reason] of [
    [null, base, "no-previous"],
    [{ state: "empty" }, base, "non-comparable-state"],
    [base, { state: "loading", text: "lint" }, "non-comparable-state"],
    [
      base,
      { state: "error", text: "lint", message: "failed" },
      "non-comparable-state",
    ],
    [base, { ...base, text: "test" }, "different-query"],
    [base, snapshot([...base.rows, ...base.rows]), "ambiguous-ids"],
  ]) {
    assert.deepEqual(compareScoreScaleRevisions(before, after), {
      status: "omitted",
      reason,
    });
    assert.doesNotMatch(render(before, after), /2 \/ 5|No site score changes/);
  }
});

test("renders only text and leaves search state, selection and trust alone", () => {
  function state(grade) {
    const result = row("<id>", [score(grade, undefined, "A & B", "<label>")]);
    return snapshot([{ ...result, name: "<name>" }], {
      selectedIds: [result.id],
    });
  }
  const before = state("<B>");
  const after = state("<A>");
  const copies = structuredClone([before, after]);
  const html = render(before, after);
  assert.match(
    html,
    /&lt;name&gt;.*&lt;id&gt;.*A &amp; B.*&lt;label&gt;.*&lt;B&gt;.*&lt;A&gt;/,
  );
  assert.doesNotMatch(html, /<(?:form|input|button|label|name|id|a|b)\b/i);
  assert.deepEqual([before, after], copies);
});

test("another saved snapshot does not establish that the source recovered", () => {
  const missing = snapshot([row("a", [], ["North"])], { state: "offline" });
  const saved = { ...single(score(3, 5)), state: "offline" };
  assert.equal(revisions(missing, saved)[0].kind, "added");
  assert.doesNotMatch(render(missing, saved), /recovered|newly reported/i);
});

test("announces only confirmed scale changes, even alongside missing maxima", () => {
  const before = single(score(4, 5), score(1, undefined, "South"));
  const after = single(score(4, 10), score(1, 10, "South"));
  assert.match(
    scoreScaleRevisionsView(before, after).announcement,
    /1 confirmed scale change\./,
  );
  assert.match(
    scoreScaleRevisionsView(single(score(1)), single(score(1, 10)))
      .announcement,
    /No confirmed scale changes/,
  );
});

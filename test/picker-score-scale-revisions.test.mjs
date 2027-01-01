import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  progressSearchState,
  searchWithProgress,
} from "../packages/picker/src/search-progress-selection.ts";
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

function withReplies(state, idsBySource) {
  const returnedIdsBySource = new Map();
  for (const [source, ids] of Object.entries(idsBySource)) {
    returnedIdsBySource.set(source, new Set(ids));
  }
  return { ...state, returnedIdsBySource };
}

function revisions(before, after) {
  const result = compareScoreScaleRevisions(before, after);
  assert.equal(result.status, "compared");
  return result.revisions;
}

function render(before, after) {
  return renderNodes(scoreScaleRevisionsView(before, after).body);
}

function scoreText(before, after) {
  return render(before, after).replace(/<\/?span\b[^>]*>/g, "");
}

function collapsedText(before, after) {
  return render(before, after)
    .replace(/<[^>]*>/g, "")
    .replace(/[ \t\n\r\f]+/g, " ");
}

function listed(...scores) {
  const listing = checkListing({
    source: "skills.sh",
    name: "Lint",
    listingUrl: "https://example.org/lint",
    scores,
  });
  assert.ok(listing);
  return single(
    ...listing.scores.map((s) => ({ ...s, source: listing.source })),
  );
}

test("grade spacing and literal escapes stay distinct after HTML collapses spaces", () => {
  const grade = (value) => listed({ label: "Quality", value, max: 5 });
  const one = grade("Very good");
  const two = grade("Very  good");
  const literal = grade(String.raw`Very\u0020\u0020good`);
  const text = collapsedText(one, two);
  assert.ok(text.includes("&quot;Very good&quot; / 5"));
  assert.ok(text.includes(String.raw`&quot;Very\u0020\u0020good&quot; / 5`));
  assert.match(text, /Value changed/);
  assert.ok(
    collapsedText(two, literal).includes(
      String.raw`&quot;Very\\u0020\\u0020good&quot;`,
    ),
  );
});

test("the changed label stays identifiable after HTML collapses spaces", () => {
  const labels = [
    "Code quality",
    "Code  quality",
    String.raw`Code\u0020\u0020quality`,
  ];
  const ratings = (changed) =>
    listed(
      ...labels.map((label) => ({
        label,
        value: 4,
        max: label === changed ? 10 : 5,
      })),
    );
  const before = ratings();
  const texts = labels.map((label) => collapsedText(before, ratings(label)));
  for (const text of texts) assert.match(text, /Maximum changed/);
  assert.equal(new Set(texts).size, labels.length);
  assert.ok(texts[0].includes("Code quality"));
  assert.ok(texts[1].includes(String.raw`Code\u0020\u0020quality`));
  assert.ok(texts[2].includes(String.raw`Code\\u0020\\u0020quality`));
});

test("spaces in the result name, ID and source also survive HTML rendering", () => {
  const result = (max) =>
    snapshot([
      {
        ...row("lint  check", [score(4, max, "North  site")]),
        name: "Shared  name",
      },
    ]);
  const text = collapsedText(result(5), result(10));
  assert.ok(
    text.includes(String.raw`Shared\u0020\u0020name (lint\u0020\u0020check)`),
  );
  assert.ok(text.includes(String.raw`North\u0020\u0020site`));
});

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
        confirmed: false,
        reason: undefined,
      },
    ]);
    const text = scoreText(before, after);
    assert.ok(text.includes(wording));
    assert.ok(text.includes("4 / 5"));
    assert.ok(text.includes(`${current.value} / ${current.max}`));
    assert.doesNotMatch(
      text,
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
  const text = scoreText(before, after);
  assert.match(text, /0 \/ 0/);
  assert.match(text, /Previous maximum unknown/);
  assert.match(text, /Current maximum unknown/);
  assert.match(text, /Both maxima unknown/);
  assert.doesNotMatch(text, /maximum changed|undefined|NaN/i);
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
  const text = scoreText(before, after);
  assert.match(text, /&quot;B\+&quot;.*&quot;A&quot;/);
  assert.match(text, /4 \/ 5.*&quot;4&quot; \/ 10/);
  assert.match(text, /Value type changed/);
});

test("isolates each quoted Arabic grade from the slash and maximum", () => {
  const before = single(score("جيد", 5));
  const after = single(score("جيد", 10));
  const grade = `<span dir="auto">${renderNodes(['"جيد"'])}</span>`;
  const rating = (max) =>
    `<span dir="ltr">${grade} / <span dir="ltr">${max}</span></span>`;
  assert.ok(
    render(before, after).includes(
      `Previously ${rating(5)}, now ${rating(10)}.`,
    ),
  );
  assert.ok(render(single(), after).includes(`Now ${rating(10)}.`));
  const duplicates = single(score("جيد", 0), score("جيد", 5));
  assert.ok(
    render(duplicates, after).includes(
      `Previously ${rating(0)}, ${rating(5)}, now ${rating(10)}.`,
    ),
  );
});

test("partial results distinguish unavailable sources, absent listings and dropped scores", async () => {
  const before = await search({
    North: [row("a", [score(4, 5)])],
    South: [row("a", [score(2, 5, "South")])],
    West: [row("a", [score(3, 5, "West")])],
    East: [row("a", [score(1, 5, "East")])],
  });
  const after = {
    ...(await search({ North: [row("a", [], ["North", "East"])], West: [] })),
    skipped: [
      { source: "South", reason: "timeout", message: "timeout details" },
    ],
    pendingSources: ["East"],
  };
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

function progress(rows, pendingSources, replies, skipped = []) {
  const { state } = progressSearchState({
    text: "lint",
    rows,
    pendingSources,
    respondingSources: Object.keys(replies).length,
    skipped,
    exhaustive: !pendingSources.length && !skipped.length,
    selectedIds: [],
  });
  return withReplies(state, replies);
}

// A null reply means the site was offline. Omitted sites were never queried.
async function search(replies) {
  const repliesBySource = new Map();
  const snapshot = await searchWithProgress({
    text: "lint",
    input: "lint",
    timeLimitMs: 1000,
    sources: Object.entries(replies).map(([source, results]) => ({
      source,
      search: async () => {
        if (results === null)
          return { ok: false, kind: "offline", message: "Offline" };
        repliesBySource.set(source, results);
        return { ok: true, results };
      },
    })),
    rowFromResult: (result) => result,
  });
  return { ...progressSearchState(snapshot).state, repliesBySource };
}

test("duplicate IDs in either site's unmerged reply prevent comparison", async () => {
  const lint = { ...row("a", [score(4, 5)]), name: "Lint" };
  const deploy = { ...row("a", [score(4, 10)]), name: "Deploy" };
  const before = await search({ North: [lint] });
  const after = await search({ North: [deploy] });
  const first = await search({ North: [lint, { ...deploy, scores: [] }] });
  const second = await search({ North: [{ ...lint, scores: [] }, deploy] });
  assert.equal(first.rows.length, 1);
  assert.equal(second.rows[0].name, "Lint");
  for (const [a, b] of [
    [first, after],
    [before, second],
    [first, second],
  ]) {
    assert.deepEqual(compareScoreScaleRevisions(a, b), {
      status: "omitted",
      reason: "ambiguous-ids",
    });
    assert.match(render(a, b), /Duplicate result IDs/);
  }
  const shared = await search({ North: [deploy], South: [row("a", [])] });
  assert.equal(revisions(before, shared)[0].confirmed, true);
});

test("a new kind using the same ID has its own score history", async () => {
  const lint = { ...row("a", [score(4, 5)]), name: "Lint" };
  const deploy = { ...row("a", [score(4, 10)]), name: "Deploy", kind: "tool" };
  const before = await search({ North: [lint] });
  const after = await search({ North: [deploy] });
  for (const current of [after, { ...after, state: "offline" }]) {
    assert.deepEqual(
      revisions(before, current).map((r) => [
        r.id,
        r.name,
        r.kind,
        r.previous ?? r.current,
      ]),
      [
        ["a", "Lint", "result-absent", score(4, 5)],
        ["a", "Deploy", "result-appeared", score(4, 10)],
      ],
    );
    assert.doesNotMatch(render(before, current), /Maximum changed/);
  }
  const unscored = await search({ North: [{ ...deploy, scores: [] }] });
  assert.deepEqual(
    revisions(before, unscored).map((r) => [r.kind, r.name]),
    [["result-absent", "Lint"]],
  );
  const copied = await search({
    North: [{ ...deploy, scores: [] }],
    catalog: [deploy],
  });
  assert.deepEqual(revisions(before, copied), revisions(before, after));
});

test("a different kind in a reply cannot confirm a score or a drop for a merged row", async () => {
  const skill = row("a", [score(4, 5)]);
  const tool = { ...row("a", [score(4, 10)]), kind: "tool" };
  const before = await search({ North: [skill] });
  for (const scores of [tool.scores, []]) {
    const mixed = await search({
      catalog: [row("a", [])],
      North: [{ ...tool, scores }],
    });
    assert.equal(mixed.rows[0].kind, "skill");
    assert.deepEqual(compareScoreScaleRevisions(before, mixed), {
      status: "omitted",
      reason: "ambiguous-ids",
    });
  }
});

test("blank grades do not establish a maximum, an addition or a drop", async () => {
  const blank = (max) => listed({ label: "Quality", value: " ", max }).rows[0];
  assert.equal(blank(5).scores[0].value, "");
  const before = await search({ "skills.sh": [blank(5)] });
  const after = await search({ "skills.sh": [blank(10)] });
  const empty = await search({ "skills.sh": [row("a", [])] });
  assert.deepEqual(revisions(before, after), []);
  assert.deepEqual(revisions(before, empty), []);
  assert.deepEqual(revisions(empty, after), []);
  const offline = { ...single(score(" \t ", 10)), state: "offline" };
  assert.deepEqual(revisions(single(), offline), []);
  assert.deepEqual(revisions(offline, snapshot([])), []);
});

test("blank entries in replies and displayed rows leave numeric zero published", async () => {
  const before = await search({ North: [row("a", [score(0, 0)])] });
  const blank = score("  ", 5);
  const after = await search({ North: [row("a", [blank, score(0, 10)])] });
  const [change] = revisions(before, after);
  assert.equal(change.confirmed, true);
  assert.match(scoreText(before, after), /0 \/ 0.*0 \/ 10/);
  const missing = await search({ North: [row("a", [blank])] });
  assert.equal(revisions(before, missing)[0].kind, "dropped-by-source");
  assert.doesNotMatch(render(before, missing), /&quot;/);
  assert.equal(revisions(missing, before)[0].kind, "added");
});

test("retained scores need a matching reply before the view credits another site", async () => {
  const quality = score(4, 5);
  const before = await search({ North: [row("a", [quality])] });
  for (const North of [[row("a", [])], []]) {
    const current = await search({ North });
    const retained = { ...current, rows: before.rows };
    const text = scoreText(before, retained);
    assert.match(text, /snapshot still shows 4 \/ 5/i);
    assert.doesNotMatch(text, /Other sources show/);

    const catalog = await search({ North, catalog: before.rows });
    assert.match(scoreText(before, catalog), /Other sources show 4 \/ 5/);
    const pending = { ...catalog, pendingSources: ["catalog"] };
    assert.doesNotMatch(render(before, pending), /Other sources show/);
  }
});

test("each retained score needs the same ID, source, label, value type and maximum in a reply", async () => {
  const quality = score(4, 5);
  const before = await search({ North: [row("a", [quality])] });
  const copy = score(4, 10);
  const after = await search({
    North: [row("a", [])],
    catalog: [
      row("a", [
        copy,
        score("4", 5),
        score(4, 5, "South"),
        score(4, 5, "North", "Stars"),
      ]),
      row("b", [quality]),
    ],
  });
  const retained = { ...after, rows: [row("a", [quality, copy])] };
  const text = scoreText(before, retained);
  assert.match(text, /Other sources show 4 \/ 10\./);
  assert.match(text, /snapshot still shows 4 \/ 5\./i);
});

test("a skipped or pending site cannot confirm a cached maximum on a partial refresh", async () => {
  const live = row("a", [score(4, 10, "skills.sh")]);
  const cached = row("a", [score(4, 5, "skills.sh")]);
  const before = await search({ "skills.sh": [live] });
  const skipped = await search({ "skills.sh": null, catalog: [cached] });
  const pending = progress(skipped.rows, ["skills.sh"], { catalog: ["a"] });

  for (const [after, reason] of [
    [skipped, "skipped (offline)"],
    [pending, "pending"],
  ]) {
    const [pair] = revisions(before, after);
    assert.equal(pair.kind, "paired");
    assert.equal(pair.scale, "changed");
    assert.equal(pair.reason, reason);
    assert.equal(pair.confirmed, false);
    const text = scoreText(before, after);
    assert.ok(text.includes(`Source ${reason}.`));
    assert.match(text, /4 \/ 10.*4 \/ 5/);
    assert.match(text, /No confirmed scale changes/);
  }
});

test("only a site's own reply can establish a change when the catalog lists the same ID", async () => {
  const old = row("a", [score(4, 5, "skills.sh")]);
  const updated = row("a", [score(4, 10, "skills.sh")]);
  const empty = row("a", [], ["skills.sh"]);
  const before = await search({ "skills.sh": [old] });
  const direct = await search({ "skills.sh": [updated], catalog: [empty] });
  const filled = await search({ "skills.sh": [empty], catalog: [updated] });
  assert.deepEqual(direct.rows, filled.rows);
  assert.equal(revisions(before, direct)[0].confirmed, true);
  assert.match(render(before, direct), /1 confirmed scale change\./);
  assert.equal(revisions(before, filled)[0].kind, "dropped-by-source");
  const text = scoreText(before, filled);
  assert.match(text, /returned this result without the score/);
  assert.match(text, /4 \/ 5.*4 \/ 10/);
  assert.match(text, /No confirmed scale changes/);
  assert.doesNotMatch(text, /Maximum changed/);
});

test("an identical catalog score cannot conceal an omitted label or listing", async () => {
  const quality = score(4, 5);
  const stars = score(4, 5, "North", "Stars");
  const before = await search({
    North: [row("a", [quality, stars]), row("b", [quality])],
  });
  const catalog = [row("a", [quality, stars]), row("b", [quality])];
  const after = await search({ catalog, North: [row("a", [stars])] });
  assert.deepEqual(
    revisions(before, after).map(({ id, label, kind }) => [id, label, kind]),
    [
      ["a", "Quality", "dropped-by-source"],
      ["b", "Quality", "source-not-listed"],
    ],
  );
  assert.match(render(before, after), /without the score.*did not list/);
});

test("a catalog on either side or ID-only evidence permits only a snapshot comparison", async () => {
  const before = await search({ North: [row("a", [score(4, 5)])] });
  const after = await search({ North: [row("a", [score(4, 10)])] });
  const cached = await search({ catalog: before.rows, North: [row("a", [])] });
  const onlyIds = (s) => withReplies(snapshot(s.rows), { North: ["a"] });
  for (const [a, b] of [
    [cached, after],
    [before, await search({ catalog: after.rows })],
    [onlyIds(before), after],
    [before, onlyIds(after)],
    [snapshot(before.rows), snapshot(after.rows)],
  ]) {
    const text = scoreText(a, b);
    assert.match(text, /No confirmed scale changes/);
    assert.match(text, /snapshot.*4 \/ 5.*4 \/ 10/i);
    assert.equal(revisions(a, b)[0].confirmed, false);
  }
  const missing = await search({ North: [row("a", [])] });
  assert.equal(revisions(cached, missing)[0].kind, "score-absent");
});

test("inconsistent reply data cannot replace a displayed score or prove a drop", async () => {
  const before = await search({ North: [row("a", [score(4, 5)])] });
  const after = await search({ North: [row("a", [score(4, 10)])] });
  const stale = await search({ North: [row("a", [score("4", 5)])] });
  const uncertain = { ...before, repliesBySource: stale.repliesBySource };
  for (const [a, b] of [
    [uncertain, after],
    [after, uncertain],
  ]) {
    assert.match(render(a, b), /No confirmed scale changes/);
    assert.equal(revisions(a, b)[0].valueChange, "unchanged");
  }
  const empty = await search({ North: [row("a", [])] });
  assert.equal(revisions(uncertain, empty)[0].kind, "score-absent");
  const inconsistent = { ...empty, repliesBySource: after.repliesBySource };
  assert.equal(revisions(before, inconsistent)[0].kind, "score-absent");
});

test("stale replies during an outage cannot confirm either side of a pair", async () => {
  const before = await search({ North: [row("a", [score(4, 5)])] });
  const after = await search({ North: [row("a", [score(4, 10)])] });
  for (const unavailable of [
    {
      ...after,
      skipped: [{ source: "North", reason: "timeout", message: "Timed out" }],
    },
    { ...after, pendingSources: ["North"] },
    { ...after, allSourcesFailed: true },
    { ...after, state: "offline" },
  ]) {
    for (const [a, b] of [
      [before, unavailable],
      [unavailable, before],
    ]) {
      assert.match(render(a, b), /No confirmed scale changes/);
      assert.equal(revisions(a, b)[0].confirmed, false);
    }
  }
});

test("a conflicting catalog copy cannot obscure the site's own maximum", async () => {
  const old = row("a", [score(4, 5)]);
  const updated = row("a", [score(4, 10)]);
  const before = await search({ North: [old], catalog: [updated] });
  const after = await search({ catalog: [old], North: [updated] });
  assert.deepEqual(before.rows[0].scores, after.rows[0].scores);
  const text = scoreText(before, after);
  assert.match(text, /1 confirmed scale change\..*4 \/ 5.*4 \/ 10/);
  const duplicate = await search({
    North: [row("a", [score(4, 5), score(4, 10)])],
  });
  assert.equal(revisions(before, duplicate)[0].kind, "ambiguous");
  assert.match(render(before, duplicate), /No confirmed scale changes/);
});

for (const max of [5, 10]) {
  test(`a successful retry recovers the only saved score at 4/${max}`, async () => {
    const before = progress([row("a", [score(4, 5)])], [], {}, [
      { source: "North", reason: "offline", message: "Offline" },
    ]);
    const after = await search({ North: [row("a", [score(4, max)])] });
    const result = compareScoreScaleRevisions(before, after);
    assert.deepEqual(result.recoveries, [
      { source: "North", reason: "skipped (offline)" },
    ]);
    const text = scoreText(before, after);
    assert.match(text, /North.*Source recovered\. It was skipped \(offline\)/);
    assert.equal(text.match(/Source recovered/g).length, 1);
    if (max === 5) {
      assert.deepEqual(result.revisions, []);
    } else {
      assert.match(text, /No confirmed scale changes.*4 \/ 5.*4 \/ 10/);
    }
  });
}

test("recovery needs a live reply but no new score or result", async () => {
  const before = await search({ North: null, South: null });
  const after = await search({ North: [], South: [] });
  const view = scoreScaleRevisionsView(before, after);
  assert.match(
    view.announcement,
    /North.*Source recovered.*South.*Source recovered/,
  );
  assert.equal(renderNodes(view.body).match(/Source recovered/g).length, 2);
  for (const failed of [
    { ...after, allSourcesFailed: true },
    { ...after, state: "offline" },
    { ...after, pendingSources: ["North", "South"] },
    { ...after, skipped: before.skipped },
  ]) {
    assert.doesNotMatch(render(before, failed), /recovered/i);
  }
});

test("a catalog credit cannot establish recovery after skills.sh went offline", async () => {
  const before = await search({ "skills.sh": null });
  const match = score(8, 10, "skills.sh", "match");
  const catalog = [row("res-1", [match], ["skills.sh"])];
  const onlyCatalog = await search({ catalog });
  assert.deepEqual(onlyCatalog.rows[0].sources, ["skills.sh", "catalog"]);
  assert.equal(revisions(before, onlyCatalog)[0].kind, "result-appeared");
  assert.doesNotMatch(render(before, onlyCatalog), /recovered/i);

  // An empty but successful reply establishes that the site is available.
  const both = await search({ catalog, "skills.sh": [] });
  assert.deepEqual(both.rows, onlyCatalog.rows);
  assert.equal(revisions(before, both)[0].kind, "result-appeared");
  assert.deepEqual(compareScoreScaleRevisions(before, both).recoveries, [
    { source: "skills.sh", reason: "skipped (offline)" },
  ]);
  assert.match(render(before, both), /Source recovered/);
});

test("a catalog credit cannot establish that skills.sh dropped a score", async () => {
  const match = score(8, 10, "skills.sh", "match");
  const before = await search({ "skills.sh": [row("res-1", [match])] });
  const catalog = [row("res-1", [], ["skills.sh"])];
  const onlyCatalog = await search({ catalog });
  assert.equal(revisions(before, onlyCatalog)[0].kind, "score-absent");
  assert.match(
    scoreText(before, onlyCatalog),
    /Score only in previous results.*8 \/ 10/,
  );
  assert.doesNotMatch(
    render(before, onlyCatalog),
    /returned this result|did not list/,
  );

  const otherId = await search({ catalog, "skills.sh": [row("res-2", [])] });
  assert.equal(revisions(before, otherId)[0].kind, "source-not-listed");
  const both = await search({ catalog, "skills.sh": [row("res-1", [])] });
  assert.deepEqual(both.rows, onlyCatalog.rows);
  assert.equal(revisions(before, both)[0].kind, "dropped-by-source");
  assert.match(render(before, both), /returned this result without the score/);
});

test("bare snapshots with credits only describe the presence of scores", () => {
  const missing = snapshot([row("a", [], ["North"])]);
  const present = single(score(3, 5), score(4, 5));
  const skipped = {
    ...missing,
    skipped: [{ source: "North", reason: "offline", message: "Offline" }],
  };
  assert.deepEqual(
    revisions(skipped, present).map((r) => r.kind),
    ["added", "added"],
  );
  assert.deepEqual(
    revisions(present, missing).map((r) => r.kind),
    ["score-absent", "score-absent"],
  );
  assert.doesNotMatch(render(skipped, present), /recovered/i);
  assert.doesNotMatch(
    render(present, missing),
    /returned this result|did not list/,
  );
});

for (const kind of ["added", "result-appeared"]) {
  test(`an unlisted North score from South stays ${kind} after North failed`, async () => {
    const before = await search(
      kind === "added"
        ? { North: null, South: [row("a", [])] }
        : { North: null },
    );
    const South = [row("a", [score(4, 5)], [])];
    const after = await search({ South });
    assert.deepEqual(after.rows[0].sources, ["South"]);
    const [change] = revisions(before, after);
    assert.equal(change.kind, kind);
    assert.deepEqual(change.current, score(4, 5));
    assert.doesNotMatch(render(before, after), /recovered/i);

    // A separate live listing is evidence that North responded.
    const retry = await search({ South, North: [row("b", [])] });
    assert.equal(revisions(before, retry)[0].kind, kind);
    assert.deepEqual(compareScoreScaleRevisions(before, retry).recoveries, [
      { source: "North", reason: "skipped (offline)" },
    ]);
  });
}

test("one-sided duplicates distinguish a skipped site, a missing listing and a drop", async () => {
  const South = [row("a", [])];
  const scores = [score(3, 5), score(4, 5)];
  const before = await search({ South, North: [row("a", scores)] });
  for (const [North, kind, wording] of [
    [null, "source-unavailable", /skipped \(offline\)/],
    [[row("b", [])], "source-not-listed", /did not list this result/],
    [
      [row("a", [])],
      "dropped-by-source",
      /returned this result without the score/,
    ],
  ]) {
    const after = await search({ South, North });
    const changes = revisions(before, after);
    assert.deepEqual(
      changes.map((r) => r.kind),
      [kind, kind],
    );
    assert.deepEqual(
      changes.map((r) => r.previous),
      scores,
    );
    const text = scoreText(before, after);
    assert.match(text, wording);
    assert.match(text, /3 \/ 5.*4 \/ 5/);
    assert.doesNotMatch(text, /now none|maximum changed/i);
  }
});

test("duplicate scores show a single recovery only when the site responded", async () => {
  const South = [row("a", [])];
  const before = await search({ South, North: null });
  const scores = [score(3, 5), score(4, 5)];
  const retry = await search({ South, North: [row("a", scores)] });
  const changes = revisions(before, retry);
  assert.deepEqual(
    changes.map((r) => [r.kind, r.current]),
    scores.map((s) => ["added", s]),
  );
  const text = scoreText(before, retry);
  assert.match(text, /Source recovered.*3 \/ 5.*4 \/ 5/);
  assert.equal(text.match(/Source recovered/g).length, 1);

  const unlisted = await search({ South: [row("a", scores, [])] });
  assert.deepEqual(
    revisions(before, unlisted).map((r) => r.kind),
    ["added", "added"],
  );
  assert.doesNotMatch(render(before, unlisted), /recovered/i);
});

test("a pending source's first result appears without a recovery", () => {
  const waiting = progress([], ["North"], {});
  const complete = progress([row("a", [score(4, 5)])], [], { North: ["a"] });
  assert.equal(revisions(waiting, complete)[0].kind, "result-appeared");
  assert.match(render(waiting, complete), /Result only in current search/);
  assert.doesNotMatch(render(waiting, complete), /recovered/i);
  assert.equal(revisions(complete, waiting)[0].kind, "source-unavailable");
});

test("a pending source can add a score to an existing result without a recovery", () => {
  const south = score(2, 5, "South");
  const waiting = progress([row("a", [south])], ["North"], { South: ["a"] });
  const complete = progress([row("a", [south, score(4, 5)])], [], {
    North: ["a"],
    South: ["a"],
  });
  assert.equal(revisions(waiting, complete)[0].kind, "added");
  assert.match(render(waiting, complete), /Score only in current results/);
  assert.doesNotMatch(render(waiting, complete), /recovered/i);
});

test("only the source that timed out recovers when another was still searching", () => {
  const before = progress([], ["North"], {}, [
    { source: "South", reason: "timeout", message: "Timed out" },
  ]);
  const after = progress([row("a", [score(4, 5), score(2, 5, "South")])], [], {
    North: ["a"],
    South: ["a"],
  });
  assert.deepEqual(
    revisions(before, after).map((r) => [r.source, r.kind]),
    [
      ["North", "result-appeared"],
      ["South", "result-appeared"],
    ],
  );
  assert.deepEqual(compareScoreScaleRevisions(before, after).recoveries, [
    { source: "South", reason: "skipped (timeout)" },
  ]);
});

test("a saved catalog credit does not turn a site's first reply into recovery", async () => {
  const saved = [row("a", [], ["skills.sh"])];
  const offline = (source) =>
    progress(saved, [], {}, [
      { source, reason: "offline", message: "Offline" },
    ]);
  const quality = score(4, 5, "skills.sh");
  const reply = await search({
    "skills.sh": [row("a", [quality]), row("b", [quality])],
  });

  const before = offline("south");
  assert.deepEqual(
    revisions(before, reply).map((r) => [r.id, r.kind]),
    [
      ["a", "added"],
      ["b", "result-appeared"],
    ],
  );
  assert.match(render(before, reply), /saved offline results/i);
  assert.doesNotMatch(render(before, reply), /recovered/i);

  const skipped = offline("skills.sh");
  assert.deepEqual(revisions(skipped, reply), revisions(before, reply));
  assert.deepEqual(compareScoreScaleRevisions(skipped, reply).recoveries, [
    { source: "skills.sh", reason: "skipped (offline)" },
  ]);
  assert.match(
    render(skipped, reply),
    /Source recovered\. It was skipped \(offline\)/,
  );
});

for (const reason of ["timeout", "offline"]) {
  test(`North's first result is new when only South failed with ${reason}`, () => {
    const failed = progress([], [], {}, [
      { source: "South", reason, message: "Unavailable" },
    ]);
    const north = progress([row("a", [score(4, 5)])], [], {
      North: ["a"],
    });
    assert.equal(revisions(failed, north)[0].kind, "result-appeared");
    assert.doesNotMatch(render(failed, north), /recovered/i);

    const [missing] = revisions(north, failed);
    assert.equal(missing.kind, "result-absent");
    assert.equal(missing.reason, undefined);
    assert.match(render(north, failed), /Result absent/);
    if (reason === "offline")
      assert.match(render(north, failed), /no saved results/i);

    const south = progress([row("a", [score(2, 5, "South")])], [], {
      South: ["a"],
    });
    assert.deepEqual(compareScoreScaleRevisions(failed, south).recoveries, [
      { source: "South", reason: `skipped (${reason})` },
    ]);
    const [unavailable] = revisions(south, failed);
    assert.equal(unavailable.kind, "source-unavailable");
    assert.equal(unavailable.reason, `skipped (${reason})`);
  });

  test(`a failed refresh (${reason}) reports the search failure once and leaves unqueried scores absent`, () => {
    const quality = score(4, 5, "skills.sh");
    const before = progress([row("a", [quality]), row("b", [quality])], [], {
      "skills.sh": ["a", "b"],
    });
    const after = progress([row("a", [], ["skills.sh"])], [], {}, [
      { source: "south", reason, message: "Unavailable" },
    ]);
    assert.deepEqual(
      revisions(before, after).map((r) => [r.id, r.kind, r.reason]),
      [
        ["a", "score-absent", undefined],
        ["b", "result-absent", undefined],
      ],
    );
    const view = scoreScaleRevisionsView(before, after);
    const notice =
      reason === "offline" ? /offline/gi : /all attempted sources failed/gi;
    const html = renderNodes(view.body);
    assert.equal(view.announcement.match(notice)?.length, 1);
    assert.equal(html.match(notice)?.length, 1);
    assert.match(html, /Score only in previous results.*Result absent/);
    assert.doesNotMatch(html, /Source offline|Source all|Source skipped/i);
  });

  test(`a failed refresh (${reason}) cannot reuse saved reply IDs as proof of a drop or recovery`, () => {
    const before = progress([row("a", [score(4, 5)])], [], { North: ["a"] }, [
      { source: "West", reason: "offline", message: "Offline" },
    ]);
    const failed = progress([row("a", [score(2, 5, "West")])], [], {}, [
      { source: "South", reason, message: "Unavailable" },
    ]);
    const saved = withReplies(failed, { North: ["a"], West: ["a"] });
    assert.deepEqual(
      revisions(before, saved).map((r) => [r.source, r.kind]),
      [
        ["North", "score-absent"],
        ["West", "added"],
      ],
    );
  });
}

test("failure notices identify each search even when neither has any scores", () => {
  const offline = progress([], [], {}, [
    { source: "North", reason: "offline", message: "Offline" },
  ]);
  const timeout = progress([], [], {}, [
    { source: "South", reason: "timeout", message: "Timed out" },
  ]);
  assert.match(
    scoreScaleRevisionsView(offline, timeout).announcement,
    /previous search was offline.*All attempted sources failed in the current search/i,
  );
  assert.match(
    scoreScaleRevisionsView(timeout, offline).announcement,
    /All attempted sources failed in the previous search.*current search was offline/i,
  );
});

test("a saved score is not evidence that its site failed", () => {
  const offline = snapshot([row("a", [score(2, 5, "West")], ["South"])], {
    state: "offline",
    skipped: [{ source: "South", reason: "offline", message: "Offline" }],
  });
  const current = withReplies(
    snapshot([
      row("a", [score(2, 5, "West"), score(4, 5), score(3, 5, "South")]),
      row("b", [score(1, 5, "West"), score(4, 5)]),
    ]),
    { West: ["a", "b"], North: ["a", "b"], South: ["a"] },
  );
  assert.deepEqual(
    revisions(offline, current).map((r) => [r.id, r.source, r.kind]),
    [
      ["a", "North", "added"],
      ["a", "South", "added"],
      ["b", "West", "result-appeared"],
      ["b", "North", "result-appeared"],
    ],
  );
  assert.deepEqual(compareScoreScaleRevisions(offline, current).recoveries, [
    { source: "South", reason: "skipped (offline)" },
  ]);
});

test("an offline refresh can retain a saved score or lose a whole row before recovery", () => {
  const saved = score(4, 5);
  const first = snapshot([row("a", [saved]), row("b", [saved])]);
  const offline = snapshot([row("a", [saved])], {
    state: "offline",
    skipped: [{ source: "North", reason: "offline", message: "Offline" }],
  });
  const refreshed = withReplies(
    snapshot([row("b", [score(2, 10)]), row("a", [score(4, 10)])]),
    { North: ["a", "b"] },
  );
  assert.deepEqual(
    revisions(first, offline).map((r) => [r.id, r.kind]),
    [["b", "source-unavailable"]],
  );
  const [paired, appeared] = revisions(offline, refreshed);
  assert.equal(paired.id, "a");
  assert.equal(paired.scale, "changed");
  assert.equal(paired.valueChange, "unchanged");
  assert.equal(appeared.id, "b");
  assert.equal(appeared.kind, "result-appeared");
  assert.equal(appeared.previous, undefined);
  assert.deepEqual(appeared.current, score(2, 10));
  assert.match(
    scoreText(offline, refreshed),
    /offline.*recovered.*4 \/ 5.*4 \/ 10.*2 \/ 10/i,
  );
  const noScores = snapshot([row("a", [], ["North"])], { state: "offline" });
  assert.equal(revisions(single(saved), noScores)[0].kind, "score-absent");
  assert.equal(
    revisions(noScores, withReplies(single(saved), { North: ["a"] }))[0].kind,
    "added",
  );
});

test("does not pair different labels, IDs or ambiguous duplicates", async () => {
  const before = await search({ North: [row("a", [score(1, 5)])] });
  const relabeled = await search({
    North: [row("a", [score(1, 10, "North", "Stars")])],
  });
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
  assert.match(scoreText(duplicates, before), /1 \/ 5.*2 \/ 5.*1 \/ 5/);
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
    assert.doesNotMatch(
      scoreText(before, after),
      /2 \/ 5|No site score changes/,
    );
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

test("announces only confirmed scale changes, even alongside missing maxima and cached scores", async () => {
  const before = await search({
    North: [row("a", [score(4, 5)])],
    South: [row("a", [score(1, undefined, "South")])],
    East: [row("a", [score(2, 5, "East")])],
  });
  const after = await search({
    North: [row("a", [score(4, 10)])],
    South: [row("a", [score(1, 10, "South")])],
    East: null,
    catalog: [row("a", [score(2, 10, "East")])],
  });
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

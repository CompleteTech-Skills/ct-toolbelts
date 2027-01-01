import assert from "node:assert/strict";
import test from "node:test";
import { siteScoreView } from "../packages/core/src/site-scores.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const source = "agentskill.sh";

function skill(id, scores) {
  return {
    id,
    kind: "skill",
    name: "Check links",
    provider: "example",
    sources: [source],
    trust: "Reviewed locally",
    scores,
  };
}

function checkScores(item, row, expected, selected) {
  const details = item.children.find((node) => node.tag === "dl");
  const list = item.children.find((node) => node.tag === "ul");
  const checkbox = item.children
    .flatMap((node) => node.children)
    .find((node) => node.attrs?.type === "checkbox");

  assert.equal(checkbox.attrs.value, row.id);
  assert.equal(checkbox.attrs.checked, selected ? true : undefined);
  assert.equal(checkbox.attrs.disabled, undefined);
  assert.deepEqual(checkbox.attrs["aria-describedby"].split(/\s+/), [
    details.attrs.id,
    list.attrs.id,
  ]);
  assert.equal(list.attrs["aria-label"], undefined);
  assert.equal(list.attrs["aria-labelledby"], undefined);
  assert.deepEqual(
    list.children.map((li) => li.children.join("")),
    expected,
  );
  assert.ok(
    renderNodes([details]).includes(`<dt>Trust</dt><dd>${row.trust}</dd>`),
  );
}

test("search warnings follow the core security score boundary without rounding", () => {
  const values = [0, 49.99, 50, 100];
  const rows = values.map((value) =>
    skill(String(value), [
      { source, label: "Security score", value, max: 100 },
    ]),
  );
  const view = searchView({
    state: "results",
    text: "links",
    rows,
    skipped: [],
  });
  const results = view.body.find((node) => node.attrs.id === "search-results");
  const listing = {
    source,
    listingUrl: "https://example.test/check-links",
    scores: rows.flatMap((row) => row.scores),
  };
  const passed = siteScoreView([listing], "passed");
  assert.equal(passed.pauses, false);
  assert.deepEqual(
    passed.lines.map((line) => line.tone),
    ["warning", "warning", "plain", "plain"],
  );
  for (const [index, row] of rows.entries()) {
    const prefix = passed.lines[index].tone === "warning" ? "Warning — " : "";
    checkScores(
      results.children[index],
      row,
      [`${prefix}agentskill.sh: Security score ${values[index]} / 100`],
      false,
    );
  }

  const failed = siteScoreView([listing], "failed");
  assert.equal(failed.pauses, true);
  assert.match(failed.lines.at(-1).text, /does not clear the local scan/);
  const custom = siteScoreView([listing], "passed", {
    poorBelow: 40,
    poorGrades: [],
  });
  assert.equal(custom.lines[1].tone, "plain");
});

for (const state of ["results", "offline"]) {
  test(`${state} with skipped sources warns only on the selected row's low security score`, () => {
    const mixed = {
      ...skill("mixed", [
        { source, label: "installCount", value: 0 },
        { source, label: "agentskill.sh security score", value: 12, max: 100 },
        { source, label: "githubStars", value: 3 },
        { source: "other", label: "Security score", value: 1, max: 5 },
      ]),
      sources: ["other", source],
    };
    const rows = [
      mixed,
      skill("text", [{ source, label: "Security", value: "12" }]),
    ];
    const skipped =
      state === "offline"
        ? [{ source, reason: "offline", message: "Offline." }]
        : [{ source: "third", reason: "timeout", message: "Timed out." }];
    const selectedIds = [mixed.id];
    const view = searchView({
      state,
      text: "links",
      rows,
      skipped,
      selectedIds,
    });
    const html = renderNodes(view.body);
    assert.ok(
      html.includes(
        state === "offline" ? "agentskill.sh: Offline" : "third: Timed out",
      ),
    );
    assert.ok(html.includes("<dt>Sources</dt><dd>other, agentskill.sh</dd>"));
    assert.equal(html.match(/warning/gi)?.length, 1);
    const results = view.body.find(
      (node) => node.attrs.id === "search-results",
    );
    checkScores(
      results.children[0],
      mixed,
      [
        "agentskill.sh: installCount 0",
        "Warning — agentskill.sh: agentskill.sh security score 12 / 100",
        "agentskill.sh: githubStars 3",
        "other: Security score 1 / 5",
      ],
      true,
    );
    checkScores(
      results.children[1],
      rows[1],
      ["agentskill.sh: Security 12"],
      false,
    );
    assert.deepEqual(readPicks({ item: selectedIds }, rows), {
      ok: true,
      ids: [mixed.id],
    });
  });
}

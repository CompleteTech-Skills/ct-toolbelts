import assert from "node:assert/strict";
import test from "node:test";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const repo = "github.com/example-org/shared-skills";

function listing(path, score) {
  return {
    source: "catalog",
    name: "shared-helper",
    listingUrl: `https://catalog.example/${path}`,
    description: `Helper from ${path}`,
    provider: "Ignored provider hint",
    repo,
    path,
    scores: [{ label: "Popularity", value: score, max: 100 }],
  };
}

test("keeps same-name folders distinct through reversed picker results and picks", () => {
  const before = mergeListings([listing("skills/first", 41)]);
  const after = mergeListings([
    listing("skills/first", 41),
    listing("packages/second", 73),
  ]);

  assert.equal(before.length, 1);
  assert.equal(after.length, 2);
  assert.notEqual(after[0].id, after[1].id);

  const [comparison] = compareSourcePathsAcrossSnapshots(
    before,
    after,
  ).comparisons;
  assert.equal(comparison.repo, repo);
  assert.equal(comparison.name, "shared-helper");
  assert.deepEqual(comparison.previous.paths, [
    { path: "skills/first", sources: ["catalog"] },
  ]);
  assert.deepEqual(comparison.refreshed.paths, [
    { path: "packages/second", sources: ["catalog"] },
    { path: "skills/first", sources: ["catalog"] },
  ]);
  assert.deepEqual(comparison.refreshed.sourcesWithMultipleFolders, [
    "catalog",
  ]);
  assert.equal(comparison.refreshed.disagrees, true);

  const skipped = [
    {
      source: "private-index",
      reason: "sign-in-needed",
      message: "Sign-in required.",
    },
  ];
  const combined = { results: after, moreSources: [], skipped };
  const snapshot = buildSearchSelection({
    text: "shared helper",
    combined,
    respondingSources: 1,
    trustLabels: Object.fromEntries(
      after.map((merged) => [merged.id, "Listed"]),
    ),
  });
  const rows = [...snapshot.rows].reverse();
  const view = searchView({ ...snapshot.state, rows });
  const html = renderNodes(view.body);

  assert.deepEqual(
    rows.map((row) => [
      row.name,
      row.provider,
      row.sources,
      row.trust,
      row.scores,
    ]),
    [
      [
        "shared-helper",
        "example-org",
        ["catalog"],
        "Listed",
        [{ source: "catalog", label: "Popularity", value: 41, max: 100 }],
      ],
      [
        "shared-helper",
        "example-org",
        ["catalog"],
        "Listed",
        [{ source: "catalog", label: "Popularity", value: 73, max: 100 }],
      ],
    ],
  );
  assert.match(html, /catalog: Popularity 41 \/ 100/);
  assert.match(html, /catalog: Popularity 73 \/ 100/);
  assert.match(html, /Provider<\/dt><dd>example-org/);
  assert.match(html, /catalog<\/dd>/);
  assert.match(html, /private-index: Sign-in needed/);

  const chosen = rows.find((row) => row.scores[0].value === 73);
  assert.ok(chosen);
  assert.deepEqual(readPicks({ item: [chosen.id] }, rows), {
    ok: true,
    ids: [chosen.id],
  });
  assert.deepEqual(
    snapshot.skillsById.get(chosen.id).listings.map(({ path }) => path),
    ["packages/second"],
  );
});

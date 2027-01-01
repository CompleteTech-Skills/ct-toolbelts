import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example/skills";
const mixedRepo = "github.com/Example/Skills";
const otherRepo = "github.com/example/other";

function listing(source, fields) {
  return {
    source,
    name: "check",
    listingUrl: `https://${source}.example/skill`,
    repo,
    ...fields,
  };
}

// Only for small inputs with a repo and either a concrete path or a ref.
function exhaustiveGroups(rows) {
  const groups = Map.groupBy(rows, (row) => {
    const folded = row.repo.toLowerCase();
    if (row.path !== undefined) return JSON.stringify([folded, row.path]);

    const parts = row.refAndPath.split("/");
    const candidates = new Set(row.refAndPath ? ["."] : []);
    for (let split = 1; split < parts.length; split++) {
      candidates.add(parts.slice(split).join("/"));
    }
    const matches = new Set(
      rows
        .filter(
          (known) =>
            known.repo.toLowerCase() === folded &&
            known.name === row.name &&
            candidates.has(known.path),
        )
        .map((known) => known.path),
    );
    return matches.size === 1
      ? JSON.stringify([folded, ...matches])
      : JSON.stringify([folded, row.name, row.refAndPath]);
  });
  return [...groups.values()];
}

// Compute the existing ID from the expected rows, including repeated listings.
function expectedId(rows) {
  const signature = JSON.stringify(
    rows.map((row) => [
      row.source,
      row.name,
      row.listingUrl,
      row.repo,
      row.path,
      row.refAndPath,
      row.contentHash,
    ]),
  );
  function lane(hash, prime) {
    for (let i = 0; i < signature.length; i++) {
      hash = Math.imul(hash ^ signature.charCodeAt(i), prime);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }
  return `listing-${lane(0x811c9dc5, 0x01000193)}${lane(0x9e3779b9, 0x85ebca6b)}`;
}

function checkOrders(rows, groups) {
  // In these fixtures only identical rows share a source.
  const bySource = (a, b) =>
    a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
  const expected = groups
    .map((group) => {
      const listings = group.toSorted(bySource);
      const origin = { repo: listings[0].repo.toLowerCase() };
      const concrete = listings.find((row) => row.path !== undefined);
      if (concrete) origin.path = concrete.path;
      return {
        id: expectedId(listings),
        name: listings[0].name,
        origin,
        foundOn: [...new Set(listings.map((row) => row.source))],
        listings,
      };
    })
    .sort((a, b) => bySource(a.listings[0], b.listings[0]));

  for (const input of [
    rows,
    rows.toReversed(),
    [...rows.filter((_, i) => i % 2), ...rows.filter((_, i) => !(i % 2))],
  ]) {
    assert.deepEqual(mergeListings(input), expected);
  }
}

test("all subsets of overlapping paths agree with exhaustive branch splits", () => {
  const paths = [
    listing("root", { path: "." }),
    listing("short", { path: "check" }),
    listing("folder", { path: "tools/check" }),
    listing("nested", { path: "next/tools/check" }),
  ];
  const refAndPath = "release/next/tools/check";
  const copy = listing("copy", { repo: mixedRepo, refAndPath });
  for (let mask = 0; mask < 1 << paths.length; mask++) {
    const known = paths.filter((_, i) => mask & (1 << i));
    const rows = [
      ...known,
      ...known.map((row) => ({ ...row })),
      listing("case", { path: "Tools/check" }),
      listing("alias", { path: "tools/check", name: "lint" }),
      listing("foreign", { repo: otherRepo, path: "check" }),
      listing("full", { path: refAndPath }),
      listing("alias-ref", { name: "lint", refAndPath }),
      listing("name-case", { name: "Check", refAndPath }),
      listing("other-ref", { repo: otherRepo, refAndPath }),
      copy,
      { ...copy },
      ...[
        "",
        "main",
        "main/.",
        "check",
        "tools/check",
        refAndPath,
        "release/Tools/check",
        "release/tools/Check",
        "release/mytools/check",
        "release/tools/missing",
      ].map((refAndPath, i) => listing(`ref-${i}`, { refAndPath })),
    ];
    checkOrders(rows, exhaustiveGroups(rows));
  }
});

const branch = "feature/".repeat(16_384);
const ref = listing("ref", { refAndPath: branch + "tools/check" });
const duplicate = listing("repeat", {
  repo: mixedRepo,
  refAndPath: ref.refAndPath,
});
const folder = listing("folder", { path: "tools/check" });
const sibling = listing("sibling", { path: "other/check" });
const short = listing("short", { path: "check" });

for (const [scenario, groups] of [
  ["one short matching tail", [[ref, duplicate, folder], [sibling]]],
  ["no matching path", [[ref, duplicate], [sibling]]],
  ["two competing tails", [[ref, duplicate], [short], [folder]]],
]) {
  test(`deep branch with ${scenario}`, (t) => {
    const rows = groups.flat();
    // Allow linear serialization for IDs, metadata and all input orders.
    // Stop a regression before it can materialize every long suffix.
    const budget = 32 * JSON.stringify(rows).length;
    const stringify = JSON.stringify;
    let serialized = 0;
    t.mock.method(JSON, "stringify", (...args) => {
      const result = stringify(...args);
      serialized += result.length;
      assert.ok(serialized <= budget, "repeatedly serialized the branch");
      return result;
    });
    checkOrders(rows, groups);
  });
}

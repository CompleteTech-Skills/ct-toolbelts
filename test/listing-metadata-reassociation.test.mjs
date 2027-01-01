import assert from "node:assert/strict";
import test from "node:test";
import {
  compareMergedListingMetadata,
  compareMergedListingMetadataDetailed,
} from "../packages/core/src/merge-listing-metadata-refresh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const origin = { repo: "github.com/example-org/skills", path: "skills/check" };
const listing = (source, metadata = {}) => ({
  source,
  name: "check",
  listingUrl: `https://${source}.example/check`,
  ...origin,
  ...metadata,
});
const beta = listing("beta");
const gamma = listing("gamma");
const low = [{ label: "quality", value: 2, max: 5 }];
const high = [{ label: "quality", value: 4, max: 5 }];
const original = [
  { description: "Links", scores: low },
  { description: "Images", scores: high },
];
const swapped = [
  { description: "Links", scores: high },
  { description: "Images", scores: low },
];

function snapshot(observations, others = [beta, gamma]) {
  return mergeListings([
    ...observations.map((row) => listing("alpha", row)),
    ...others,
  ]);
}

function expectReassociation(previous, current) {
  const before = previous.find((item) => item.origin.path === origin.path);
  const after = current.find((item) => item.origin.path === origin.path);
  assert.equal(before.id, after.id);
  assert.deepEqual(compareMergedListingMetadata(previous, current), []);
  assert.deepEqual(compareMergedListingMetadataDetailed(previous, current), {
    refreshes: [],
    reassociations: [{ id: before.id, before, after }],
  });
}

function expectNoChange(previous, current) {
  assert.deepEqual(compareMergedListingMetadata(previous, current), []);
  assert.deepEqual(compareMergedListingMetadataDetailed(previous, current), {
    refreshes: [],
    reassociations: [],
  });
}

test("swapped scores affect only the three-site result, leaving its namesake separate", () => {
  const other = listing("beta", { path: "other/check", ...original[0] });
  const previous = snapshot(original, [beta, gamma, other]);
  const current = snapshot(swapped.toReversed(), [
    other,
    gamma,
    beta,
  ]).reverse();
  for (const results of [previous, current]) {
    assert.equal(results.length, 2);
    const target = results.find((item) => item.origin.path === origin.path);
    const separate = results.find((item) => item.origin.path === other.path);
    assert.deepEqual(target.origin, origin);
    assert.deepEqual(target.foundOn, ["alpha", "beta", "gamma"]);
    assert.equal(target.listings.length, 4);
    assert.equal(target.name, separate.name);
    assert.notEqual(target.id, separate.id);
    assert.deepEqual(separate.listings, [other]);
  }
  expectReassociation(previous, current);
});

test("moving tags between providers distinguishes a missing value from an empty list", () => {
  const previous = snapshot([
    { provider: "North", tags: [] },
    { provider: "South" },
  ]);
  const current = snapshot([
    { provider: "North" },
    { provider: "South", tags: [] },
  ]);
  expectReassociation(previous, current);
});

test("counts identical repetitions even when every combination still occurs", () => {
  const all = [...original, ...swapped];
  expectReassociation(
    snapshot([...all, ...original]),
    snapshot([...all, ...swapped]),
  );
});

test("detects a change even when every three-field combination is preserved", () => {
  const group = (provider, tag, rows) =>
    rows.map((row) => ({ ...row, provider, tags: [tag] }));
  const observations = (first, second) =>
    snapshot([
      ...group("North", "web", first),
      ...group("North", "docs", second),
      ...group("South", "web", second),
      ...group("South", "docs", first),
    ]);
  expectReassociation(
    observations(original, swapped),
    observations(swapped, original),
  );
});

test("opposite tag moves cannot cancel across two listing addresses at one site", () => {
  const first = [
    { description: "Links", tags: ["web"] },
    { description: "Images" },
  ];
  const second = [
    { description: "Links" },
    { description: "Images", tags: ["web"] },
  ];
  const alternate = (rows) =>
    rows.map((row) => ({
      ...row,
      listingUrl: "https://alpha.example/alternate",
    }));
  expectReassociation(
    snapshot([...first, ...alternate(second)]),
    snapshot([...second, ...alternate(first)]),
  );
});

test("ignores row and score key order, repeated observations and unrelated fields", () => {
  const previous = snapshot([...original, original[0]]);
  const current = snapshot(
    [
      original[1],
      {
        description: "Links",
        scores: [{ max: 5, value: 2, label: "quality" }],
      },
      { ...original[0], tags: undefined, rank: 3 },
    ],
    [gamma, beta],
  );
  current[0].listings.reverse();
  const saved = structuredClone([previous, current]);
  expectNoChange(previous, current);
  assert.deepEqual([previous, current], saved);
});

test("ordinary edits retain field order and are never also reported as reassociations", () => {
  const previous = snapshot(original);
  const current = snapshot([
    { scores: high, tags: ["web"], provider: "North", description: "Pages" },
    original[1],
  ]);
  const [before] = previous;
  const [after] = current;
  const refreshes = [
    {
      id: before.id,
      before,
      after,
      changedFields: ["description", "provider", "tags", "scores"],
    },
  ];
  assert.deepEqual(compareMergedListingMetadata(previous, current), refreshes);
  assert.deepEqual(compareMergedListingMetadataDetailed(previous, current), {
    refreshes,
    reassociations: [],
  });
});

test("a swap alongside a provider moving between sites reports only the provider edit", () => {
  const previous = snapshot(original, [beta, { ...gamma, provider: "North" }]);
  const current = snapshot(swapped, [{ ...beta, provider: "North" }, gamma]);
  const refreshes = compareMergedListingMetadata(previous, current);
  assert.deepEqual(
    refreshes.map((row) => row.changedFields),
    [["provider"]],
  );
  assert.deepEqual(compareMergedListingMetadataDetailed(previous, current), {
    refreshes,
    reassociations: [],
  });
});

test("withdrawals and changes of origin exclude even a simultaneous score swap", () => {
  const previous = snapshot(original);
  expectNoChange(previous, snapshot(swapped, [beta]));
  expectNoChange(snapshot([...original, original[0]]), snapshot(swapped));
  const moved = snapshot(swapped)[0].listings.map((row) => ({
    ...row,
    path: "other/check",
  }));
  expectNoChange(previous, mergeListings(moved));
});

test("a reused result ID cannot hide a changed contributor or origin", () => {
  const previous = snapshot(original);
  const [replacement] = snapshot(swapped, [beta, beta]);
  expectNoChange(previous, [{ ...replacement, id: previous[0].id }]);
  const [after] = snapshot(swapped);
  expectNoChange(previous, [
    { ...after, origin: { ...origin, repo: "github.com/example-org/other" } },
  ]);
});

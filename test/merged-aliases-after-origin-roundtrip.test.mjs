import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/tool-skills";
const CONTROL_REPO = "github.com/other-org/unrelated-skills";
const PATH_ORIGINAL = "skills/original";
const PATH_DUPLICATE = "skills/duplicate-copy";
const PATH_CONTROL = "skills/unrelated";
const SHARED_HASH = "sha256:synthetic-shared-content";
const CONTROL_HASH = "sha256:synthetic-control-content";
const COMMIT = "b".repeat(40);

const URLS = {
  alpha: "https://alpha.example/skills/helper-alpha",
  beta: "https://beta.example/catalog/helper-beta",
  gamma: "https://gamma.example/entries/helper-gamma",
  duplicate: "https://delta.example/skills/helper-copy",
  control: "https://control.example/skills/helper-alpha",
};

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

function makeStageInput({ gammaExplicit, includeDuplicate }) {
  const gamma = gammaExplicit
    ? listing("gamma.example", "helper-gamma", URLS.gamma, {
        repo: REPO,
        path: PATH_ORIGINAL,
        contentHash: SHARED_HASH,
      })
    : listing("gamma.example", "helper-gamma", URLS.gamma, {
        contentHash: SHARED_HASH,
      });

  const rows = [
    listing("alpha.example", "helper-alpha", URLS.alpha, {
      repo: REPO,
      path: PATH_ORIGINAL,
      contentHash: SHARED_HASH,
    }),
    listing("beta.example", "helper-beta", URLS.beta, {
      repo: REPO,
      path: PATH_ORIGINAL,
      contentHash: SHARED_HASH,
    }),
    gamma,
    listing("control.example", "helper-alpha", URLS.control, {
      repo: CONTROL_REPO,
      path: PATH_CONTROL,
      contentHash: CONTROL_HASH,
    }),
  ];

  if (includeDuplicate) {
    rows.push(
      listing("delta.example", "helper-copy", URLS.duplicate, {
        repo: REPO,
        path: PATH_DUPLICATE,
        contentHash: SHARED_HASH,
      }),
    );
  }

  return rows;
}

function groupForUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((row) => row.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `expected exactly one group for ${listingUrl}`,
  );
  return matches[0];
}

function assertListingAccounting(input, groups) {
  const expected = input.map((row) => ({
    source: row.source,
    name: row.name,
    listingUrl: row.listingUrl,
    repo: row.repo ?? null,
    path: row.path ?? null,
    contentHash: row.contentHash ?? null,
  }));
  const actual = groups.flatMap((group) =>
    group.listings.map((row) => ({
      source: row.source,
      name: row.name,
      listingUrl: row.listingUrl,
      repo: row.repo ?? null,
      path: row.path ?? null,
      contentHash: row.contentHash ?? null,
    })),
  );

  const byUrl = (left, right) =>
    left.listingUrl.localeCompare(right.listingUrl);
  assert.deepEqual(actual.sort(byUrl), expected.sort(byUrl));
  assert.equal(new Set(actual.map((row) => row.listingUrl)).size, input.length);
}

function summarizePipeline(groups) {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    origin: group.origin,
    foundOn: group.foundOn,
    listings: group.listings.map((row) => ({
      source: row.source,
      name: row.name,
      listingUrl: row.listingUrl,
      repo: row.repo ?? null,
      path: row.path ?? null,
    })),
    resolvedOrigin: resolveMergedSkillOrigin(group),
    beltDiscovery: mergeOriginToBeltDiscovery(group, COMMIT),
  }));
}

function assertResolvedGroup(group, expected) {
  assert.deepEqual(group.foundOn, expected.sources);
  assert.deepEqual(
    group.listings.map((row) => [row.source, row.name, row.listingUrl]),
    expected.listings,
  );
  assert.deepEqual(resolveMergedSkillOrigin(group), {
    status: "resolved",
    repo: expected.repo,
    path: expected.path,
    foundOn: expected.sources,
  });
  assert.deepEqual(mergeOriginToBeltDiscovery(group, COMMIT), {
    status: "converted",
    item: {
      kind: "skill",
      name: expected.name,
      repo: expected.repo,
      path: expected.path,
      commit: COMMIT,
      found_on: expected.sources,
    },
  });
}

function assertStageMatchesReversed(input) {
  const forward = mergeListings(input);
  const reversed = mergeListings([...input].reverse());
  assert.deepEqual(summarizePipeline(reversed), summarizePipeline(forward));
  assertListingAccounting(input, forward);
  assertListingAccounting([...input].reverse(), reversed);
  return forward;
}

test("origin evidence round trip preserves listing attribution across ambiguity and restoration", () => {
  // Stage 1: three sites with different names agree on one explicit folder.
  const initialInput = makeStageInput({
    gammaExplicit: true,
    includeDuplicate: false,
  });
  const initialGroups = assertStageMatchesReversed(initialInput);
  assert.equal(initialGroups.length, 2);

  const initialOriginal = groupForUrl(initialGroups, URLS.alpha);
  assert.equal(initialOriginal, groupForUrl(initialGroups, URLS.beta));
  assert.equal(initialOriginal, groupForUrl(initialGroups, URLS.gamma));
  assertResolvedGroup(initialOriginal, {
    name: "helper-alpha",
    repo: REPO,
    path: PATH_ORIGINAL,
    sources: ["alpha.example", "beta.example", "gamma.example"],
    listings: [
      ["alpha.example", "helper-alpha", URLS.alpha],
      ["beta.example", "helper-beta", URLS.beta],
      ["gamma.example", "helper-gamma", URLS.gamma],
    ],
  });

  const initialControl = groupForUrl(initialGroups, URLS.control);
  assert.notEqual(initialControl.id, initialOriginal.id);
  assertResolvedGroup(initialControl, {
    name: "helper-alpha",
    repo: CONTROL_REPO,
    path: PATH_CONTROL,
    sources: ["control.example"],
    listings: [["control.example", "helper-alpha", URLS.control]],
  });

  // Stage 2: gamma loses explicit location while a second folder shares the content hash.
  const ambiguousInput = makeStageInput({
    gammaExplicit: false,
    includeDuplicate: true,
  });
  const ambiguousGroups = assertStageMatchesReversed(ambiguousInput);
  assert.equal(ambiguousGroups.length, 4);

  const ambiguousOriginal = groupForUrl(ambiguousGroups, URLS.alpha);
  const ambiguousDuplicate = groupForUrl(ambiguousGroups, URLS.duplicate);
  const ambiguousGamma = groupForUrl(ambiguousGroups, URLS.gamma);
  const ambiguousControl = groupForUrl(ambiguousGroups, URLS.control);

  assert.equal(ambiguousOriginal, groupForUrl(ambiguousGroups, URLS.beta));
  assert.equal(
    new Set([
      ambiguousOriginal.id,
      ambiguousDuplicate.id,
      ambiguousGamma.id,
      ambiguousControl.id,
    ]).size,
    4,
  );

  assertResolvedGroup(ambiguousOriginal, {
    name: "helper-alpha",
    repo: REPO,
    path: PATH_ORIGINAL,
    sources: ["alpha.example", "beta.example"],
    listings: [
      ["alpha.example", "helper-alpha", URLS.alpha],
      ["beta.example", "helper-beta", URLS.beta],
    ],
  });

  assertResolvedGroup(ambiguousDuplicate, {
    name: "helper-copy",
    repo: REPO,
    path: PATH_DUPLICATE,
    sources: ["delta.example"],
    listings: [["delta.example", "helper-copy", URLS.duplicate]],
  });

  assert.equal(ambiguousGamma.origin, null);
  assert.deepEqual(ambiguousGamma.foundOn, ["gamma.example"]);
  assert.deepEqual(
    ambiguousGamma.listings.map((row) => [
      row.source,
      row.name,
      row.listingUrl,
    ]),
    [["gamma.example", "helper-gamma", URLS.gamma]],
  );
  assert.deepEqual(resolveMergedSkillOrigin(ambiguousGamma), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["gamma.example"],
  });
  assert.deepEqual(mergeOriginToBeltDiscovery(ambiguousGamma, COMMIT), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["gamma.example"],
  });

  assertResolvedGroup(ambiguousControl, {
    name: "helper-alpha",
    repo: CONTROL_REPO,
    path: PATH_CONTROL,
    sources: ["control.example"],
    listings: [["control.example", "helper-alpha", URLS.control]],
  });

  // Stage 3: gamma restores its explicit path while both candidate folders remain present.
  const restoredInput = makeStageInput({
    gammaExplicit: true,
    includeDuplicate: true,
  });
  const restoredGroups = assertStageMatchesReversed(restoredInput);
  assert.equal(restoredGroups.length, 3);

  const restoredOriginal = groupForUrl(restoredGroups, URLS.alpha);
  const restoredDuplicate = groupForUrl(restoredGroups, URLS.duplicate);
  const restoredControl = groupForUrl(restoredGroups, URLS.control);

  assert.equal(restoredOriginal, groupForUrl(restoredGroups, URLS.beta));
  assert.equal(restoredOriginal, groupForUrl(restoredGroups, URLS.gamma));
  assert.equal(
    new Set([restoredOriginal.id, restoredDuplicate.id, restoredControl.id])
      .size,
    3,
  );

  assertResolvedGroup(restoredOriginal, {
    name: "helper-alpha",
    repo: REPO,
    path: PATH_ORIGINAL,
    sources: ["alpha.example", "beta.example", "gamma.example"],
    listings: [
      ["alpha.example", "helper-alpha", URLS.alpha],
      ["beta.example", "helper-beta", URLS.beta],
      ["gamma.example", "helper-gamma", URLS.gamma],
    ],
  });

  assertResolvedGroup(restoredDuplicate, {
    name: "helper-copy",
    repo: REPO,
    path: PATH_DUPLICATE,
    sources: ["delta.example"],
    listings: [["delta.example", "helper-copy", URLS.duplicate]],
  });

  assertResolvedGroup(restoredControl, {
    name: "helper-alpha",
    repo: CONTROL_REPO,
    path: PATH_CONTROL,
    sources: ["control.example"],
    listings: [["control.example", "helper-alpha", URLS.control]],
  });
});

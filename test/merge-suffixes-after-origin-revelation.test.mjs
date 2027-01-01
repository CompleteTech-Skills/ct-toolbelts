import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";

const NAME = "deploy-check";
const REPO_ALPHA = "github.com/example-alpha/skills";
const REPO_BETA = "github.com/example-beta/skills";

// Independent expected compact-label table keyed by `${repo}:${path}`.
// Covers a repository root, a path that is a suffix of another path,
// identical paths across two repositories, and shortest-unique sibling suffixes.
const EXPECTED_LABELS = new Map([
  [`${REPO_ALPHA}:.`, `${NAME} — (repository root)`],
  [`${REPO_ALPHA}:deploy`, `${NAME} — deploy (${REPO_ALPHA})`],
  [`${REPO_BETA}:deploy`, `${NAME} — deploy (${REPO_BETA})`],
  [`${REPO_ALPHA}:team/deploy`, `${NAME} — team/deploy`],
  [`${REPO_ALPHA}:ops/blue/deploy`, `${NAME} — blue/deploy`],
  [`${REPO_ALPHA}:ops/green/deploy`, `${NAME} — green/deploy`],
]);

const EXPECTED_ORIGINS = [...EXPECTED_LABELS.keys()].sort();

function listing(source, overrides = {}) {
  return {
    source,
    name: NAME,
    listingUrl: `https://${source}.example/skills/${NAME}`,
    ...overrides,
  };
}

function baseResolvedListings() {
  return [
    listing("site-root", {
      repo: REPO_ALPHA,
      path: ".",
      contentHash: "sha256:root-001",
    }),
    listing("site-suffix", {
      repo: REPO_ALPHA,
      path: "deploy",
      contentHash: "sha256:alpha-deploy-001",
    }),
    listing("site-other-repo", {
      repo: REPO_BETA,
      path: "deploy",
      contentHash: "sha256:beta-deploy-001",
    }),
    listing("site-nested", {
      repo: REPO_ALPHA,
      path: "team/deploy",
      contentHash: "sha256:team-deploy-001",
    }),
    listing("site-blue", {
      repo: REPO_ALPHA,
      path: "ops/blue/deploy",
      contentHash: "sha256:blue-deploy-001",
    }),
    listing("site-green", {
      repo: REPO_ALPHA,
      path: "ops/green/deploy",
      contentHash: "sha256:green-deploy-001",
    }),
  ];
}

function originKey(item) {
  return item.origin === null
    ? null
    : `${item.origin.repo}:${item.origin.path ?? ""}`;
}

function runPipeline(listings) {
  const merged = mergeListings(listings);
  const labelled = disambiguateMergedListingNames(merged);
  return { merged, labelled };
}

function rotateAndReversePermutations(items) {
  const result = [];
  for (let shift = 0; shift < items.length; shift += 1) {
    result.push([...items.slice(shift), ...items.slice(0, shift)]);
  }
  const reversed = items.slice().reverse();
  result.push(reversed);
  for (let shift = 1; shift < reversed.length; shift += 1) {
    result.push([...reversed.slice(shift), ...reversed.slice(0, shift)]);
  }
  // Interleave evens then odds for an extra non-cyclic order.
  result.push([
    ...items.filter((_, index) => index % 2 === 0),
    ...items.filter((_, index) => index % 2 === 1),
  ]);
  return result;
}

function assertMatchesExpectedLabels(labelled) {
  const resolved = labelled.filter((item) => item.origin !== null);
  const unresolved = labelled.filter((item) => item.origin === null);

  assert.deepEqual(
    resolved.map(originKey).sort(),
    EXPECTED_ORIGINS,
    "resolved origin keys must match the independent table exactly",
  );

  for (const item of resolved) {
    const key = originKey(item);
    assert.equal(item.disambiguation, "origin");
    assert.equal(item.label, EXPECTED_LABELS.get(key));
  }

  for (const item of unresolved) {
    assert.equal(item.disambiguation, "uncertain");
    assert.equal(item.label, `${NAME} — uncertain origin (${item.id})`);
  }

  assert.equal(
    new Set(labelled.map((item) => item.label)).size,
    labelled.length,
    "all compact labels must be unique",
  );
  return { resolved, unresolved };
}

function labelMap(labelled) {
  return new Map(
    labelled
      .filter((item) => item.origin !== null)
      .map((item) => [originKey(item), item.label]),
  );
}

function idMap(labelled) {
  return new Map(
    labelled
      .filter((item) => item.origin !== null)
      .map((item) => [originKey(item), item.id]),
  );
}

function sitesMap(labelled) {
  return new Map(
    labelled
      .filter((item) => item.origin !== null)
      .map((item) => [originKey(item), item.foundOn]),
  );
}

test("labels stay stable when an unresolved namesake gains and loses explicit folder evidence", () => {
  const targets = [
    { targetOrigin: `${REPO_ALPHA}:.`, repo: REPO_ALPHA, path: "." },
    { targetOrigin: `${REPO_ALPHA}:deploy`, repo: REPO_ALPHA, path: "deploy" },
    { targetOrigin: `${REPO_BETA}:deploy`, repo: REPO_BETA, path: "deploy" },
    {
      targetOrigin: `${REPO_ALPHA}:team/deploy`,
      repo: REPO_ALPHA,
      path: "team/deploy",
    },
  ];

  for (const target of targets) {
    const unresolvedListing = listing("site-mystery", {
      contentHash: "sha256:unmatched-mystery-001",
    });
    const revealedListing = listing("site-mystery", {
      repo: target.repo,
      path: target.path,
      contentHash: "sha256:unmatched-mystery-001",
    });

    const beforeInput = [...baseResolvedListings(), unresolvedListing];
    const afterInput = [...baseResolvedListings(), revealedListing];
    const removedInput = [...baseResolvedListings(), unresolvedListing];

    const before = runPipeline(beforeInput);
    const after = runPipeline(afterInput);
    const removed = runPipeline(removedInput);

    // Verify before state: 6 resolved + 1 unresolved row.
    const beforeParts = assertMatchesExpectedLabels(before.labelled);
    assert.equal(beforeParts.resolved.length, 6);
    assert.equal(beforeParts.unresolved.length, 1);
    assert.deepEqual(beforeParts.unresolved[0].foundOn, ["site-mystery"]);
    assert.deepEqual(
      beforeParts.unresolved[0].listings.map((entry) => entry.source),
      ["site-mystery"],
    );

    // Verify after state: 6 resolved + 0 unresolved rows, target gains site-mystery.
    const afterParts = assertMatchesExpectedLabels(after.labelled);
    assert.equal(afterParts.resolved.length, 6);
    assert.equal(afterParts.unresolved.length, 0);

    // Compact labels for every resolved origin must stay identical.
    assert.deepEqual(labelMap(after.labelled), labelMap(before.labelled));

    // Origin IDs and contributing sites: only the target origin changes.
    const beforeIds = idMap(before.labelled);
    const afterIds = idMap(after.labelled);
    const beforeSites = sitesMap(before.labelled);
    const afterSites = sitesMap(after.labelled);

    for (const key of EXPECTED_ORIGINS) {
      if (key === target.targetOrigin) {
        assert.notEqual(
          afterIds.get(key),
          beforeIds.get(key),
          `target origin ${key} id should reflect its newly added site`,
        );
        assert.deepEqual(
          afterSites.get(key),
          [...beforeSites.get(key), "site-mystery"].sort(),
        );
      } else {
        assert.equal(afterIds.get(key), beforeIds.get(key));
        assert.deepEqual(afterSites.get(key), beforeSites.get(key));
      }
    }

    // Removing the added evidence must restore the exact before state.
    assert.deepEqual(removed.merged, before.merged);
    assert.deepEqual(removed.labelled, before.labelled);
    const removedParts = assertMatchesExpectedLabels(removed.labelled);
    assert.equal(removedParts.unresolved.length, 1);
    assert.equal(
      removedParts.unresolved[0].id,
      beforeParts.unresolved[0].id,
      "restored unresolved row must keep its original id",
    );

    // Permute inputs across all three stages and confirm order independence.
    for (const ordered of rotateAndReversePermutations(beforeInput)) {
      const permuted = runPipeline(ordered);
      assert.deepEqual(permuted.merged, before.merged);
      assert.deepEqual(permuted.labelled, before.labelled);
    }
    for (const ordered of rotateAndReversePermutations(afterInput)) {
      const permuted = runPipeline(ordered);
      assert.deepEqual(permuted.merged, after.merged);
      assert.deepEqual(permuted.labelled, after.labelled);
    }
    for (const ordered of rotateAndReversePermutations(removedInput)) {
      const permuted = runPipeline(ordered);
      assert.deepEqual(permuted.merged, removed.merged);
      assert.deepEqual(permuted.labelled, removed.labelled);
    }
  }
});

test("unique content hash revelation merges without shifting labels and reverts cleanly when removed", () => {
  const beforeInput = [...baseResolvedListings(), listing("site-hash-mystery")];
  const afterInput = [
    ...baseResolvedListings(),
    listing("site-hash-mystery", { contentHash: "sha256:alpha-deploy-001" }),
  ];
  const removedInput = [
    ...baseResolvedListings(),
    listing("site-hash-mystery"),
  ];

  const before = runPipeline(beforeInput);
  const after = runPipeline(afterInput);
  const removed = runPipeline(removedInput);

  const beforeParts = assertMatchesExpectedLabels(before.labelled);
  const afterParts = assertMatchesExpectedLabels(after.labelled);

  assert.equal(beforeParts.unresolved.length, 1);
  assert.equal(afterParts.unresolved.length, 0);
  assert.deepEqual(labelMap(after.labelled), labelMap(before.labelled));

  const targetKey = `${REPO_ALPHA}:deploy`;
  const targetAfter = afterParts.resolved.find(
    (item) => originKey(item) === targetKey,
  );
  assert.deepEqual(targetAfter.foundOn, ["site-hash-mystery", "site-suffix"]);
  assert.deepEqual(targetAfter.origin, { repo: REPO_ALPHA, path: "deploy" });

  // Non-target resolved rows keep identical IDs and contributing sites.
  const beforeIds = idMap(before.labelled);
  const afterIds = idMap(after.labelled);
  const beforeSites = sitesMap(before.labelled);
  const afterSites = sitesMap(after.labelled);
  for (const key of EXPECTED_ORIGINS) {
    if (key === targetKey) continue;
    assert.equal(afterIds.get(key), beforeIds.get(key));
    assert.deepEqual(afterSites.get(key), beforeSites.get(key));
  }

  // Removing the hash restores the exact before state including unresolved row.
  assert.deepEqual(removed.merged, before.merged);
  assert.deepEqual(removed.labelled, before.labelled);

  // Permuted input orders produce identical output at every stage.
  for (const snapshot of [
    { input: beforeInput, expected: before },
    { input: afterInput, expected: after },
    { input: removedInput, expected: removed },
  ]) {
    for (const ordered of rotateAndReversePermutations(snapshot.input)) {
      const permuted = runPipeline(ordered);
      assert.deepEqual(permuted.merged, snapshot.expected.merged);
      assert.deepEqual(permuted.labelled, snapshot.expected.labelled);
    }
  }
});

test("ambiguous ref matching both root and suffix path stays unresolved", () => {
  const ambiguousRef = listing("site-ambiguous-ref", {
    repo: REPO_ALPHA,
    refAndPath: "main/deploy",
  });
  const input = [...baseResolvedListings(), ambiguousRef];
  const result = runPipeline(input);

  const resolved = result.labelled.filter(
    (item) => item.origin !== null && item.origin.path !== undefined,
  );
  const pathlessOrUnresolved = result.labelled.filter(
    (item) => item.origin === null || item.origin.path === undefined,
  );

  assert.equal(resolved.length, 6);
  assert.equal(pathlessOrUnresolved.length, 1);
  assert.equal(pathlessOrUnresolved[0].disambiguation, "uncertain");
  assert.deepEqual(pathlessOrUnresolved[0].foundOn, ["site-ambiguous-ref"]);
  assert.equal(
    pathlessOrUnresolved[0].label,
    `${NAME} — uncertain origin (${pathlessOrUnresolved[0].id})`,
  );

  // Verify resolved labels still match the independent table.
  for (const item of resolved) {
    assert.equal(item.label, EXPECTED_LABELS.get(originKey(item)));
  }

  for (const ordered of rotateAndReversePermutations(input)) {
    assert.deepEqual(runPipeline(ordered), result);
  }
});

test("matching labels alone never become evidence for a merge", () => {
  const sharedLabel = `${NAME} — deploy (${REPO_ALPHA})`;

  // Two unresolved listings with the same name and the same synthetic label string.
  const unresolvedOne = listing("site-label-only-1", { label: sharedLabel });
  const unresolvedTwo = listing("site-label-only-2", { label: sharedLabel });

  // A resolved listing carrying the same synthetic label at a distinct origin.
  const resolvedAlpha = listing("site-resolved-alpha", {
    repo: REPO_ALPHA,
    path: "deploy",
    label: sharedLabel,
  });
  const resolvedBeta = listing("site-resolved-beta", {
    repo: REPO_BETA,
    path: "deploy",
    label: sharedLabel,
  });
  const resolvedRoot = listing("site-resolved-root", {
    repo: REPO_ALPHA,
    path: ".",
    label: sharedLabel,
  });
  const resolvedNested = listing("site-resolved-nested", {
    repo: REPO_ALPHA,
    path: "team/deploy",
    label: sharedLabel,
  });

  const input = [
    unresolvedOne,
    unresolvedTwo,
    resolvedAlpha,
    resolvedBeta,
    resolvedRoot,
    resolvedNested,
  ];
  const result = runPipeline(input);

  // All 6 rows must remain completely separate.
  assert.equal(result.merged.length, 6);
  for (const group of result.merged) {
    assert.equal(group.listings.length, 1);
    assert.equal(group.foundOn.length, 1);
  }

  const unresolvedRows = result.labelled.filter((item) => item.origin === null);
  assert.equal(unresolvedRows.length, 2);
  assert.notEqual(unresolvedRows[0].id, unresolvedRows[1].id);
  assert.notEqual(unresolvedRows[0].label, unresolvedRows[1].label);
  for (const row of unresolvedRows) {
    assert.equal(row.disambiguation, "uncertain");
    assert.equal(row.label, `${NAME} — uncertain origin (${row.id})`);
  }

  // Verify the resolved rows are disambiguated by origin, not by the supplied label.
  const resolvedByOrigin = new Map(
    result.labelled
      .filter((item) => item.origin !== null)
      .map((item) => [originKey(item), item]),
  );
  assert.equal(
    resolvedByOrigin.get(`${REPO_ALPHA}:.`).label,
    `${NAME} — (repository root)`,
  );
  assert.equal(
    resolvedByOrigin.get(`${REPO_ALPHA}:deploy`).label,
    `${NAME} — deploy (${REPO_ALPHA})`,
  );
  assert.equal(
    resolvedByOrigin.get(`${REPO_BETA}:deploy`).label,
    `${NAME} — deploy (${REPO_BETA})`,
  );
  assert.equal(
    resolvedByOrigin.get(`${REPO_ALPHA}:team/deploy`).label,
    `${NAME} — team/deploy`,
  );

  // Permuting the label-only rows must not merge or reorder results.
  for (const ordered of rotateAndReversePermutations(input)) {
    assert.deepEqual(runPipeline(ordered), result);
  }
});

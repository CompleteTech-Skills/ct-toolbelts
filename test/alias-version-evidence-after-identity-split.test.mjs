import assert from "node:assert/strict";
import test from "node:test";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/tool-skills";
const PATH_A = "skills/alpha-check";
const PATH_B = "skills/beta-check";
const SHARED_HASH =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function listing(source, name, sourceVersion, listingUrl, overrides = {}) {
  return {
    source,
    name,
    sourceVersion,
    listingUrl,
    ...overrides,
  };
}

function analyze(rows) {
  const merged = mergeListings(rows);
  const provenance = collectAlternateNameProvenance(merged);
  const correlation = explainMergeLabelVersionCorrelation(rows, merged);
  return { merged, provenance, correlation };
}

function hasJointObservation(groupCorrelation, name, sourceVersion) {
  return groupCorrelation.witnesses.some(
    (witness) =>
      witness.name === name && witness.sourceVersion === sourceVersion,
  );
}

function hasSeparateEvidence(groupCorrelation, name, sourceVersion) {
  const hasName = groupCorrelation.witnesses.some(
    (witness) => witness.name === name,
  );
  const hasVersion = groupCorrelation.witnesses.some(
    (witness) => witness.sourceVersion === sourceVersion,
  );
  return (
    hasName &&
    hasVersion &&
    !hasJointObservation(groupCorrelation, name, sourceVersion)
  );
}

function assertWitnessesAndProvenanceConsistent(state) {
  const { merged, provenance, correlation } = state;
  assert.equal(provenance.length, merged.length);
  assert.equal(correlation.length, merged.length);

  for (let index = 0; index < merged.length; index += 1) {
    const group = merged[index];
    const prov = provenance[index];
    const corr = correlation[index];

    assert.equal(prov.id, group.id);
    assert.equal(prov.name, group.name);
    assert.deepEqual(prov.origin, group.origin);
    assert.deepEqual(prov.foundOn, [...new Set(group.foundOn)].sort(compare));

    assert.equal(corr.id, group.id);
    assert.equal(corr.primaryName, group.name);
    assert.deepEqual(corr.origin, group.origin);
    assert.deepEqual(corr.foundOn, [...new Set(group.foundOn)].sort(compare));
    assert.equal(corr.witnesses.length, group.listings.length);

    const countedNames = prov.names.reduce(
      (total, entry) => total + entry.listingCount,
      0,
    );
    assert.equal(countedNames, group.listings.length);

    for (let w = 0; w < corr.witnesses.length; w += 1) {
      const witness = corr.witnesses[w];
      const preserved = group.listings[w];

      // Every reported (name, version) witness must point to its exact original listing object.
      assert.equal(witness.listing, preserved);
      assert.equal(witness.source, preserved.source);
      assert.equal(witness.listingUrl, preserved.listingUrl);
      assert.equal(witness.name, preserved.name);
      assert.equal(witness.sourceVersion, preserved.sourceVersion ?? null);

      const provEntry = prov.names.find((entry) => entry.name === witness.name);
      assert.ok(provEntry, `missing provenance entry for ${witness.name}`);
      assert.ok(provEntry.sources.includes(witness.source));
      assert.ok(provEntry.listingUrls.includes(witness.listingUrl));

      for (const link of witness.evidence) {
        assert.ok(
          group.listings.some((row) => row.listingUrl === link.listingUrl),
          `evidence URL ${link.listingUrl} is not in the merged group`,
        );
      }
      for (const hopUrl of witness.connectedThrough) {
        assert.ok(
          group.listings.some((row) => row.listingUrl === hopUrl),
          `route URL ${hopUrl} is not in the merged group`,
        );
      }
    }
  }
}

test("alias and version witnesses stay accurate when a competing folder splits a unique match and is later removed", () => {
  const explicitAlpha = listing(
    "alpha",
    "alpha-check",
    "1.0.0",
    "https://alpha.example/skills/alpha-check",
    { repo: REPO, path: PATH_A, contentHash: SHARED_HASH },
  );
  const pathlessBeta = listing(
    "beta",
    "alpha-check",
    "1.2.0",
    "https://beta.example/catalog/alpha-check",
    { repo: REPO },
  );
  const contentGamma = listing(
    "gamma",
    "alpha-check-alias",
    "2.0.0",
    "https://gamma.example/mirror/alpha-check-alias",
    { contentHash: SHARED_HASH },
  );
  const competingDelta = listing(
    "delta",
    "alpha-check",
    "3.0.0",
    "https://delta.example/skills/beta-check",
    { repo: REPO, path: PATH_B, contentHash: SHARED_HASH },
  );

  const initialRows = [explicitAlpha, pathlessBeta, contentGamma];
  const splitRows = [explicitAlpha, pathlessBeta, contentGamma, competingDelta];
  const restoredRows = [explicitAlpha, pathlessBeta, contentGamma];

  // Phase 1: unique content and repo+name match joins all three sources.
  const before = analyze(initialRows);
  assertWitnessesAndProvenanceConsistent(before);
  assert.equal(before.merged.length, 1);
  assert.deepEqual(before.merged[0].origin, { repo: REPO, path: PATH_A });
  assert.deepEqual(before.merged[0].foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(
    before.provenance[0].names.map((entry) => ({
      name: entry.name,
      isCanonical: entry.isCanonical,
      sources: entry.sources,
      listingCount: entry.listingCount,
      listingUrls: entry.listingUrls,
    })),
    [
      {
        name: "alpha-check",
        isCanonical: true,
        sources: ["alpha", "beta"],
        listingCount: 2,
        listingUrls: [explicitAlpha.listingUrl, pathlessBeta.listingUrl],
      },
      {
        name: "alpha-check-alias",
        isCanonical: false,
        sources: ["gamma"],
        listingCount: 1,
        listingUrls: [contentGamma.listingUrl],
      },
    ],
  );

  // Joint observations vs cross-witness combinations inside the merged group.
  const beforeCorr = before.correlation[0];
  assert.equal(hasJointObservation(beforeCorr, "alpha-check", "1.0.0"), true);
  assert.equal(hasJointObservation(beforeCorr, "alpha-check", "1.2.0"), true);
  assert.equal(
    hasJointObservation(beforeCorr, "alpha-check-alias", "2.0.0"),
    true,
  );
  assert.equal(hasSeparateEvidence(beforeCorr, "alpha-check", "2.0.0"), true);
  assert.equal(
    hasSeparateEvidence(beforeCorr, "alpha-check-alias", "1.0.0"),
    true,
  );
  assert.equal(
    hasSeparateEvidence(beforeCorr, "alpha-check-alias", "1.2.0"),
    true,
  );

  assert.deepEqual(
    beforeCorr.witnesses.map((w) => ({
      source: w.source,
      name: w.name,
      sourceVersion: w.sourceVersion,
      connectedThrough: w.connectedThrough,
      evidence: w.evidence,
    })),
    [
      {
        source: "alpha",
        name: "alpha-check",
        sourceVersion: "1.0.0",
        connectedThrough: [],
        evidence: [
          { listingUrl: pathlessBeta.listingUrl, kind: "repository-name" },
          { listingUrl: contentGamma.listingUrl, kind: "content-hash" },
        ],
      },
      {
        source: "beta",
        name: "alpha-check",
        sourceVersion: "1.2.0",
        connectedThrough: [explicitAlpha.listingUrl],
        evidence: [
          { listingUrl: explicitAlpha.listingUrl, kind: "repository-name" },
        ],
      },
      {
        source: "gamma",
        name: "alpha-check-alias",
        sourceVersion: "2.0.0",
        connectedThrough: [explicitAlpha.listingUrl],
        evidence: [
          { listingUrl: explicitAlpha.listingUrl, kind: "content-hash" },
        ],
      },
    ],
  );

  // Phase 2: competing explicit folder makes both pathless and content-only matches ambiguous.
  const afterSplit = analyze(splitRows);
  assertWitnessesAndProvenanceConsistent(afterSplit);
  assert.equal(afterSplit.merged.length, 4);

  const groupAlpha = afterSplit.correlation.find((g) =>
    g.foundOn.includes("alpha"),
  );
  const groupBeta = afterSplit.correlation.find((g) =>
    g.foundOn.includes("beta"),
  );
  const groupDelta = afterSplit.correlation.find((g) =>
    g.foundOn.includes("delta"),
  );
  const groupGamma = afterSplit.correlation.find((g) =>
    g.foundOn.includes("gamma"),
  );
  assert.ok(groupAlpha && groupBeta && groupDelta && groupGamma);

  // Distinct known origins stay separate.
  assert.deepEqual(groupAlpha.origin, { repo: REPO, path: PATH_A });
  assert.deepEqual(groupDelta.origin, { repo: REPO, path: PATH_B });
  assert.notEqual(groupAlpha.id, groupDelta.id);
  // Pathless listing keeps repo without inventing a folder; content-only stays originless.
  assert.deepEqual(groupBeta.origin, { repo: REPO });
  assert.equal(groupGamma.origin, null);

  for (const [group, expectedName, expectedVersion] of [
    [groupAlpha, "alpha-check", "1.0.0"],
    [groupBeta, "alpha-check", "1.2.0"],
    [groupDelta, "alpha-check", "3.0.0"],
    [groupGamma, "alpha-check-alias", "2.0.0"],
  ]) {
    assert.equal(group.witnesses.length, 1);
    assert.equal(group.witnesses[0].name, expectedName);
    assert.equal(group.witnesses[0].sourceVersion, expectedVersion);
    assert.deepEqual(group.witnesses[0].evidence, []);
    assert.deepEqual(group.witnesses[0].connectedThrough, []);
    assert.equal(
      hasJointObservation(group, expectedName, expectedVersion),
      true,
    );
  }

  // Cross-group versions and aliases do not leak into each other after the split.
  assert.equal(hasJointObservation(groupAlpha, "alpha-check", "3.0.0"), false);
  assert.equal(
    hasJointObservation(groupAlpha, "alpha-check-alias", "2.0.0"),
    false,
  );
  assert.equal(hasJointObservation(groupAlpha, "alpha-check", "1.2.0"), false);
  assert.equal(hasJointObservation(groupDelta, "alpha-check", "1.0.0"), false);
  assert.equal(
    hasJointObservation(groupDelta, "alpha-check-alias", "2.0.0"),
    false,
  );

  // Provenance stays isolated to each group's single original listing.
  for (const prov of afterSplit.provenance) {
    assert.equal(prov.names.length, 1);
    assert.equal(prov.names[0].isCanonical, true);
    assert.equal(prov.names[0].listingCount, 1);
  }

  // Phase 3: removing the competing folder restores the exact pre-split state.
  const restored = analyze(restoredRows);
  assertWitnessesAndProvenanceConsistent(restored);
  assert.deepEqual(restored.merged, before.merged);
  assert.deepEqual(restored.provenance, before.provenance);
  assert.deepEqual(restored.correlation, before.correlation);

  // Phase 4: reversed site arrival order produces identical results at every stage.
  const beforeReversed = analyze([...initialRows].reverse());
  assertWitnessesAndProvenanceConsistent(beforeReversed);
  assert.deepEqual(beforeReversed.merged, before.merged);
  assert.deepEqual(beforeReversed.provenance, before.provenance);
  assert.deepEqual(beforeReversed.correlation, before.correlation);

  const splitReversed = analyze([...splitRows].reverse());
  assertWitnessesAndProvenanceConsistent(splitReversed);
  assert.deepEqual(splitReversed.merged, afterSplit.merged);
  assert.deepEqual(splitReversed.provenance, afterSplit.provenance);
  assert.deepEqual(splitReversed.correlation, afterSplit.correlation);

  const restoredReversed = analyze([...restoredRows].reverse());
  assertWitnessesAndProvenanceConsistent(restoredReversed);
  assert.deepEqual(restoredReversed.merged, before.merged);
  assert.deepEqual(restoredReversed.provenance, before.provenance);
  assert.deepEqual(restoredReversed.correlation, before.correlation);
});

test("distinct known origin with identical contents keeps its own alias and version provenance", () => {
  const explicitAlpha = listing(
    "alpha",
    "tool-primary",
    "1.0.0",
    "https://alpha.example/skills/alpha-check",
    { repo: REPO, path: PATH_A, contentHash: SHARED_HASH },
  );
  const pathlessBeta = listing(
    "beta",
    "tool-primary",
    "1.1.0",
    "https://beta.example/catalog/tool-primary",
    { repo: REPO },
  );
  const contentGamma = listing(
    "gamma",
    "tool-legacy",
    "2.0.0",
    "https://gamma.example/mirror/tool-legacy",
    { contentHash: SHARED_HASH },
  );
  const competingDelta = listing(
    "delta",
    "tool-renamed",
    "4.0.0",
    "https://delta.example/skills/beta-check",
    { repo: REPO, path: PATH_B, contentHash: SHARED_HASH },
  );

  // When competingDelta has a different name, pathlessBeta still uniquely matches explicitAlpha
  // by (repo, name), while contentGamma splits off because two known groups share SHARED_HASH.
  const rows = [explicitAlpha, pathlessBeta, contentGamma, competingDelta];
  const state = analyze(rows);
  const reversed = analyze([...rows].reverse());

  assertWitnessesAndProvenanceConsistent(state);
  assert.deepEqual(reversed, state);
  assert.equal(state.merged.length, 3);

  const alphaBetaGroup = state.correlation.find((g) =>
    g.foundOn.includes("alpha"),
  );
  const deltaGroup = state.correlation.find((g) => g.foundOn.includes("delta"));
  const gammaGroup = state.correlation.find((g) => g.foundOn.includes("gamma"));
  assert.ok(alphaBetaGroup && deltaGroup && gammaGroup);

  assert.deepEqual(alphaBetaGroup.origin, { repo: REPO, path: PATH_A });
  assert.deepEqual(alphaBetaGroup.foundOn, ["alpha", "beta"]);
  assert.equal(
    hasJointObservation(alphaBetaGroup, "tool-primary", "1.0.0"),
    true,
  );
  assert.equal(
    hasJointObservation(alphaBetaGroup, "tool-primary", "1.1.0"),
    true,
  );
  assert.equal(
    hasJointObservation(alphaBetaGroup, "tool-legacy", "2.0.0"),
    false,
  );

  assert.deepEqual(deltaGroup.origin, { repo: REPO, path: PATH_B });
  assert.deepEqual(deltaGroup.foundOn, ["delta"]);
  assert.equal(hasJointObservation(deltaGroup, "tool-renamed", "4.0.0"), true);
  assert.equal(hasJointObservation(deltaGroup, "tool-primary", "1.0.0"), false);

  assert.equal(gammaGroup.origin, null);
  assert.deepEqual(gammaGroup.foundOn, ["gamma"]);
  assert.equal(hasJointObservation(gammaGroup, "tool-legacy", "2.0.0"), true);
  assert.equal(hasJointObservation(gammaGroup, "tool-primary", "1.0.0"), false);
  assert.equal(hasJointObservation(gammaGroup, "tool-renamed", "4.0.0"), false);
});

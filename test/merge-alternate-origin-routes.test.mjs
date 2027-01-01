import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";

const REPO = "github.com/example-org/skills";
const KNOWN_PATH = "skills/audit";
const OTHER_PATH = "examples/audit";
const SHARED_HASH = "sha256:shared-audit-content";
const OTHER_HASH = "sha256:different-audit-content";

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function analyze(listings) {
  const merged = mergeListings(listings);
  const witnesses = explainListingMergeWitnesses(listings, merged);
  return { merged, witnesses };
}

function summarize(analysis) {
  return analysis.merged.map((group) => {
    const explanation = analysis.witnesses.find(
      (entry) => entry.id === group.id,
    );
    assert.ok(explanation, `missing witness explanation for ${group.id}`);
    return {
      id: group.id,
      name: group.name,
      origin: group.origin,
      foundOn: group.foundOn,
      listingUrls: group.listings.map((listing) => listing.listingUrl),
      witnesses: explanation.witnesses.map((witness) => ({
        listingUrl: witness.listing.listingUrl,
        evidence: witness.evidence,
        connectedThrough: witness.connectedThrough,
      })),
    };
  });
}

function isOriginAnchor(listing, origin) {
  return (
    origin !== null &&
    listing.repo?.toLowerCase() === origin.repo &&
    (origin.path === undefined || listing.path === origin.path)
  );
}

function assertWitnessIntegrity(listings, analysis, removedUrls = new Set()) {
  const currentUrls = new Set(listings.map((listing) => listing.listingUrl));
  assert.equal(analysis.witnesses.length, analysis.merged.length);

  const seenUrls = new Set();
  for (let index = 0; index < analysis.merged.length; index += 1) {
    const group = analysis.merged[index];
    const explanation = analysis.witnesses[index];
    assert.equal(explanation.id, group.id);
    assert.equal(explanation.name, group.name);
    assert.deepEqual(explanation.origin, group.origin);
    assert.equal(explanation.witnesses.length, group.listings.length);

    const groupByUrl = new Map(
      group.listings.map((listing) => [listing.listingUrl, listing]),
    );
    const witnessByUrl = new Map(
      explanation.witnesses.map((witness) => [
        witness.listing.listingUrl,
        witness,
      ]),
    );

    for (const witness of explanation.witnesses) {
      const url = witness.listing.listingUrl;
      assert.ok(currentUrls.has(url), `unexpected listing ${url}`);
      assert.ok(!removedUrls.has(url), `removed listing present: ${url}`);
      assert.ok(!seenUrls.has(url), `duplicate listing across groups: ${url}`);
      seenUrls.add(url);

      for (const edge of witness.evidence) {
        assert.ok(
          currentUrls.has(edge.listingUrl),
          `evidence references missing listing ${edge.listingUrl}`,
        );
        assert.ok(
          !removedUrls.has(edge.listingUrl),
          `evidence references removed listing ${edge.listingUrl}`,
        );
        assert.ok(
          groupByUrl.has(edge.listingUrl),
          `evidence leaves group: ${url} -> ${edge.listingUrl}`,
        );
        const reverse = witnessByUrl.get(edge.listingUrl);
        assert.ok(
          reverse.evidence.some(
            (candidate) =>
              candidate.listingUrl === url && candidate.kind === edge.kind,
          ),
          `missing symmetric evidence edge ${edge.listingUrl} -> ${url}`,
        );
      }

      for (const step of witness.connectedThrough) {
        assert.ok(
          currentUrls.has(step),
          `route references missing listing ${step}`,
        );
        assert.ok(
          !removedUrls.has(step),
          `route references removed listing ${step}`,
        );
        assert.ok(
          groupByUrl.has(step),
          `route leaves group: ${url} includes ${step}`,
        );
      }
      assert.equal(
        new Set(witness.connectedThrough).size,
        witness.connectedThrough.length,
        `route repeats a listing for ${url}`,
      );

      if (
        group.origin === null ||
        isOriginAnchor(witness.listing, group.origin)
      ) {
        assert.deepEqual(witness.connectedThrough, []);
      } else {
        assert.ok(
          witness.connectedThrough.length > 0,
          `non-anchor ${url} lacks route to origin`,
        );
        const anchorUrl = witness.connectedThrough[0];
        assert.ok(
          isOriginAnchor(groupByUrl.get(anchorUrl), group.origin),
          `route start ${anchorUrl} does not match origin`,
        );
        const chain = [...witness.connectedThrough, url];
        for (let step = 0; step < chain.length - 1; step += 1) {
          const from = chain[step];
          const to = chain[step + 1];
          assert.ok(
            witnessByUrl
              .get(from)
              .evidence.some((edge) => edge.listingUrl === to),
            `route step ${from} -> ${to} has no current evidence`,
          );
        }
      }
    }
  }
  assert.equal(seenUrls.size, listings.length);
}

function findEntry(analysis, targetUrl) {
  for (const group of analysis.merged) {
    if (!group.listings.some((listing) => listing.listingUrl === targetUrl)) {
      continue;
    }
    const explanation = analysis.witnesses.find(
      (entry) => entry.id === group.id,
    );
    const witness = explanation.witnesses.find(
      (entry) => entry.listing.listingUrl === targetUrl,
    );
    return { group, witness };
  }
  assert.fail(`missing listing ${targetUrl}`);
}

function assertAllPermutationsAgree(listings, removedUrls) {
  const perms = permutations(listings);
  const baseline = analyze(perms[0]);
  assertWitnessIntegrity(perms[0], baseline, removedUrls);
  const expected = summarize(baseline);
  for (const ordering of perms.slice(1)) {
    const current = analyze(ordering);
    assertWitnessIntegrity(ordering, current, removedUrls);
    assert.deepEqual(summarize(current), expected);
  }
  return baseline;
}

test("repo-less listing keeps attribution when one of two explicit-folder bridges is removed", () => {
  const origin = {
    source: "origin-site",
    name: "audit",
    listingUrl: "https://origin.example/skills/audit",
    repo: REPO,
    path: KNOWN_PATH,
  };
  const bridgeA = {
    source: "bridge-a",
    name: "audit",
    listingUrl: "https://bridge-a.example/listings/audit",
    repo: REPO,
    path: KNOWN_PATH,
    contentHash: SHARED_HASH,
  };
  const bridgeB = {
    source: "bridge-b",
    name: "audit",
    listingUrl: "https://bridge-b.example/listings/audit",
    repo: REPO,
    path: KNOWN_PATH,
    contentHash: SHARED_HASH,
  };
  const mirror = {
    source: "mirror-site",
    name: "audit",
    listingUrl: "https://mirror.example/listings/audit",
    contentHash: SHARED_HASH,
  };
  const control = {
    source: "control-site",
    name: "audit",
    listingUrl: "https://control.example/examples/audit",
    repo: REPO,
    path: OTHER_PATH,
    contentHash: OTHER_HASH,
  };

  const fullListings = [origin, bridgeA, bridgeB, mirror, control];
  const bridgeUrls = new Set([bridgeA.listingUrl, bridgeB.listingUrl]);
  const bridgeSourceByUrl = new Map([
    [bridgeA.listingUrl, bridgeA.source],
    [bridgeB.listingUrl, bridgeB.source],
  ]);

  const initial = assertAllPermutationsAgree(fullListings, new Set());
  assert.equal(initial.merged.length, 2);

  const initialMirror = findEntry(initial, mirror.listingUrl);
  assert.deepEqual(initialMirror.group.origin, {
    repo: REPO,
    path: KNOWN_PATH,
  });
  assert.deepEqual(initialMirror.group.foundOn, [
    "bridge-a",
    "bridge-b",
    "mirror-site",
    "origin-site",
  ]);
  assert.equal(initialMirror.witness.connectedThrough.length, 1);
  const reportedBridgeUrl = initialMirror.witness.connectedThrough[0];
  assert.ok(
    bridgeUrls.has(reportedBridgeUrl),
    `expected reported bridge to be one of the two folder bridges, got ${reportedBridgeUrl}`,
  );
  const remainingBridgeUrl = [...bridgeUrls].find(
    (url) => url !== reportedBridgeUrl,
  );
  assert.deepEqual(
    initialMirror.witness.evidence.map((edge) => edge.kind),
    ["content-hash", "content-hash"],
  );

  const initialControl = findEntry(initial, control.listingUrl);
  assert.notEqual(initialControl.group.id, initialMirror.group.id);
  assert.deepEqual(initialControl.group.origin, {
    repo: REPO,
    path: OTHER_PATH,
  });
  assert.deepEqual(initialControl.group.foundOn, ["control-site"]);

  const afterFirstRemovalListings = fullListings.filter(
    (listing) => listing.listingUrl !== reportedBridgeUrl,
  );
  const afterFirstRemoval = assertAllPermutationsAgree(
    afterFirstRemovalListings,
    new Set([reportedBridgeUrl]),
  );
  assert.equal(afterFirstRemoval.merged.length, 2);

  const mirrorAfterFirst = findEntry(afterFirstRemoval, mirror.listingUrl);
  assert.deepEqual(mirrorAfterFirst.group.origin, {
    repo: REPO,
    path: KNOWN_PATH,
  });
  assert.deepEqual(
    mirrorAfterFirst.group.foundOn,
    [
      bridgeSourceByUrl.get(remainingBridgeUrl),
      "mirror-site",
      "origin-site",
    ].sort(),
  );
  assert.deepEqual(mirrorAfterFirst.witness.connectedThrough, [
    remainingBridgeUrl,
  ]);
  assert.deepEqual(mirrorAfterFirst.witness.evidence, [
    { listingUrl: remainingBridgeUrl, kind: "content-hash" },
  ]);

  const controlAfterFirst = findEntry(afterFirstRemoval, control.listingUrl);
  assert.notEqual(controlAfterFirst.group.id, mirrorAfterFirst.group.id);
  assert.deepEqual(controlAfterFirst.group.origin, {
    repo: REPO,
    path: OTHER_PATH,
  });
  assert.deepEqual(controlAfterFirst.group.foundOn, ["control-site"]);

  const afterFinalRemovalListings = afterFirstRemovalListings.filter(
    (listing) => listing.listingUrl !== remainingBridgeUrl,
  );
  const afterFinalRemoval = assertAllPermutationsAgree(
    afterFinalRemovalListings,
    bridgeUrls,
  );
  assert.equal(afterFinalRemoval.merged.length, 3);

  const mirrorAfterFinal = findEntry(afterFinalRemoval, mirror.listingUrl);
  assert.equal(mirrorAfterFinal.group.origin, null);
  assert.deepEqual(mirrorAfterFinal.group.foundOn, ["mirror-site"]);
  assert.deepEqual(mirrorAfterFinal.witness.evidence, []);
  assert.deepEqual(mirrorAfterFinal.witness.connectedThrough, []);

  const originAfterFinal = findEntry(afterFinalRemoval, origin.listingUrl);
  assert.deepEqual(originAfterFinal.group.origin, {
    repo: REPO,
    path: KNOWN_PATH,
  });
  assert.deepEqual(originAfterFinal.group.foundOn, ["origin-site"]);
  assert.notEqual(originAfterFinal.group.id, mirrorAfterFinal.group.id);

  const controlAfterFinal = findEntry(afterFinalRemoval, control.listingUrl);
  assert.deepEqual(controlAfterFinal.group.origin, {
    repo: REPO,
    path: OTHER_PATH,
  });
  assert.deepEqual(controlAfterFinal.group.foundOn, ["control-site"]);
  assert.notEqual(controlAfterFinal.group.id, mirrorAfterFinal.group.id);
  assert.notEqual(controlAfterFinal.group.id, originAfterFinal.group.id);
});

test("repo-less listing keeps attribution when one of two intermediate ref bridges is removed", () => {
  const origin = {
    source: "origin-site",
    name: "audit",
    listingUrl: "https://origin.example/skills/audit",
    repo: REPO,
    path: KNOWN_PATH,
  };
  const bridgeMain = {
    source: "bridge-main",
    name: "audit",
    listingUrl: "https://bridge-main.example/listings/audit",
    repo: REPO,
    refAndPath: `main/${KNOWN_PATH}`,
    contentHash: SHARED_HASH,
  };
  const bridgeRelease = {
    source: "bridge-release",
    name: "audit",
    listingUrl: "https://bridge-release.example/listings/audit",
    repo: REPO,
    refAndPath: `release/${KNOWN_PATH}`,
    contentHash: SHARED_HASH,
  };
  const mirror = {
    source: "mirror-site",
    name: "audit",
    listingUrl: "https://mirror.example/listings/audit",
    contentHash: SHARED_HASH,
  };
  const control = {
    source: "control-site",
    name: "audit",
    listingUrl: "https://control.example/examples/audit",
    repo: REPO,
    path: OTHER_PATH,
    contentHash: OTHER_HASH,
  };

  const fullListings = [origin, bridgeMain, bridgeRelease, mirror, control];
  const bridgeUrls = new Set([bridgeMain.listingUrl, bridgeRelease.listingUrl]);
  const bridgeSourceByUrl = new Map([
    [bridgeMain.listingUrl, bridgeMain.source],
    [bridgeRelease.listingUrl, bridgeRelease.source],
  ]);

  const initial = assertAllPermutationsAgree(fullListings, new Set());
  assert.equal(initial.merged.length, 2);

  const initialMirror = findEntry(initial, mirror.listingUrl);
  assert.deepEqual(initialMirror.group.origin, {
    repo: REPO,
    path: KNOWN_PATH,
  });
  assert.deepEqual(initialMirror.group.foundOn, [
    "bridge-main",
    "bridge-release",
    "mirror-site",
    "origin-site",
  ]);
  assert.equal(initialMirror.witness.connectedThrough.length, 2);
  assert.equal(initialMirror.witness.connectedThrough[0], origin.listingUrl);
  const reportedBridgeUrl = initialMirror.witness.connectedThrough[1];
  assert.ok(
    bridgeUrls.has(reportedBridgeUrl),
    `expected intermediate ref bridge, got ${reportedBridgeUrl}`,
  );
  const remainingBridgeUrl = [...bridgeUrls].find(
    (url) => url !== reportedBridgeUrl,
  );

  const afterFirstRemovalListings = fullListings.filter(
    (listing) => listing.listingUrl !== reportedBridgeUrl,
  );
  const afterFirstRemoval = assertAllPermutationsAgree(
    afterFirstRemovalListings,
    new Set([reportedBridgeUrl]),
  );
  assert.equal(afterFirstRemoval.merged.length, 2);

  const mirrorAfterFirst = findEntry(afterFirstRemoval, mirror.listingUrl);
  assert.deepEqual(mirrorAfterFirst.group.origin, {
    repo: REPO,
    path: KNOWN_PATH,
  });
  assert.deepEqual(
    mirrorAfterFirst.group.foundOn,
    [
      bridgeSourceByUrl.get(remainingBridgeUrl),
      "mirror-site",
      "origin-site",
    ].sort(),
  );
  assert.deepEqual(mirrorAfterFirst.witness.connectedThrough, [
    origin.listingUrl,
    remainingBridgeUrl,
  ]);
  assert.deepEqual(mirrorAfterFirst.witness.evidence, [
    { listingUrl: remainingBridgeUrl, kind: "content-hash" },
  ]);
  assert.ok(
    findEntry(afterFirstRemoval, remainingBridgeUrl).witness.evidence.some(
      (edge) =>
        edge.listingUrl === origin.listingUrl && edge.kind === "repository-ref",
    ),
  );

  const afterFinalRemovalListings = afterFirstRemovalListings.filter(
    (listing) => listing.listingUrl !== remainingBridgeUrl,
  );
  const afterFinalRemoval = assertAllPermutationsAgree(
    afterFinalRemovalListings,
    bridgeUrls,
  );
  assert.equal(afterFinalRemoval.merged.length, 3);

  const mirrorAfterFinal = findEntry(afterFinalRemoval, mirror.listingUrl);
  assert.equal(mirrorAfterFinal.group.origin, null);
  assert.deepEqual(mirrorAfterFinal.group.foundOn, ["mirror-site"]);
  assert.deepEqual(mirrorAfterFinal.witness.evidence, []);
  assert.deepEqual(mirrorAfterFinal.witness.connectedThrough, []);

  const controlAfterFinal = findEntry(afterFinalRemoval, control.listingUrl);
  assert.deepEqual(controlAfterFinal.group.origin, {
    repo: REPO,
    path: OTHER_PATH,
  });
  assert.deepEqual(controlAfterFinal.group.foundOn, ["control-site"]);
});

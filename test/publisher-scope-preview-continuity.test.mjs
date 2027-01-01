import test from "node:test";
import assert from "node:assert/strict";
import { previewTrustCoverage } from "../packages/picker/src/trust-coverage-preview.ts";
import { trustTargetFromPublisher } from "../packages/picker/src/trust-target-from-publisher.ts";
import { readTrustScopeSelection } from "../packages/picker/src/trust-scope-review.ts";

const repo = "github.com/acme/skills";
const commit = "a".repeat(40);

function ownershipFacts(repository, revision, providerId = "acme") {
  return {
    identity: {
      status: "official",
      provider: {
        id: providerId,
        name: "Acme",
        organization: providerId,
        organizationId: 101,
      },
      repository,
      movedFrom: null,
    },
    membership: {
      status: "verified",
      repository,
      commit: revision,
      branch: "main",
      tip: "b".repeat(40),
    },
    movedFrom: null,
    repository,
    commit: revision,
    trustedItemFacts: {
      publisher: { status: "official", providerId },
      commitOnDefaultBranch: true,
    },
    reasons: [],
    grantsTrust: false,
  };
}

function coverageListing(listingId, skillName, skillPath, sources, publisher) {
  return {
    listingId,
    skillId: `${repo}:${skillPath}/SKILL.md`,
    skillName,
    repo,
    path: skillPath,
    version: "1.0.0",
    publisher,
    commitOnDefaultBranch: true,
    sources,
    scan: "passed",
  };
}

test("publisher review proposals flow into provider and selected-source previews", () => {
  const skillId = `${repo}:skills/helper/SKILL.md`;
  const target = trustTargetFromPublisher({
    reviewId: "publisher-preview-review",
    skillId,
    skillName: "Helper",
    listings: [
      {
        source: "skills.sh",
        repo,
        path: "skills/helper",
        commit,
        facts: ownershipFacts(repo, commit),
      },
      {
        source: "skillsmp",
        repo,
        path: "skills/helper",
        commit,
        facts: ownershipFacts(repo, commit),
      },
    ],
  });

  assert.deepEqual(target.provider, {
    status: "verified",
    id: "acme",
    name: "Acme",
  });
  assert.deepEqual(target.sources, ["skills.sh", "skillsmp"]);

  const providerSelection = readTrustScopeSelection(
    { reviewId: [target.reviewId], scope: ["provider"] },
    target,
  );
  const sourceSelection = readTrustScopeSelection(
    {
      reviewId: [target.reviewId],
      scope: ["source"],
      source: ["skillsmp"],
    },
    target,
  );
  assert.equal(providerSelection.status, "proposed");
  assert.equal(sourceSelection.status, "proposed");
  if (providerSelection.status !== "proposed") return;
  if (sourceSelection.status !== "proposed") return;

  const before = structuredClone(target);
  const listings = [
    coverageListing(
      "helper",
      "Helper",
      "skills/helper",
      ["skills.sh", "skillsmp"],
      {
        status: "official",
        providerId: "acme",
        name: "Acme",
      },
    ),
    coverageListing("deploy", "Deploy", "skills/deploy", ["skills.sh"], {
      status: "official",
      providerId: "acme",
      name: "Acme",
    }),
    coverageListing("mirror", "Mirror", "skills/mirror", ["skillsmp"], {
      status: "official",
      providerId: "acme-mirror",
      name: "Acme",
    }),
    coverageListing("disputed", "Disputed", "skills/disputed", ["skillsmp"], {
      status: "unofficial",
    }),
  ];
  const inputBefore = structuredClone(listings);

  const providerPreview = previewTrustCoverage(
    providerSelection.proposal,
    listings,
  );
  const sourcePreview = previewTrustCoverage(
    sourceSelection.proposal,
    listings,
  );

  assert.deepEqual(target, before);
  assert.deepEqual(listings, inputBefore);
  assert.deepEqual(providerPreview.warning, {
    level: "confirm",
    text: "Confirm that you trust provider Acme.",
  });
  assert.deepEqual(sourcePreview.warning, {
    level: "strong",
    text: "Anyone can be listed on skillsmp.",
  });

  assert.deepEqual(
    providerPreview.items.map((item) => item.withinScope),
    [true, true, false, false],
  );
  assert.deepEqual(
    providerPreview.items.map((item) => item.providerIdentity),
    [
      "verified-official",
      "verified-official",
      "verified-official",
      "unofficial",
    ],
  );
  assert.match(
    providerPreview.items[2].explanation,
    /Published by a different verified provider\./,
  );
  assert.match(
    providerPreview.items[3].explanation,
    /Publisher is unofficial and not covered by provider trust\./,
  );
  assert.deepEqual(providerPreview.counts, {
    total: 4,
    covered: 2,
    coveredPaused: 0,
    outsideScope: 2,
    outsideScopePaused: 0,
    multipleSources: 1,
    lackingSelectedSource: 0,
    unknownProvider: 0,
  });

  assert.deepEqual(
    sourcePreview.items.map((item) => item.withinScope),
    [true, false, true, true],
  );
  assert.deepEqual(
    sourcePreview.items.map((item) => item.matchedSources),
    [["skillsmp"], [], ["skillsmp"], ["skillsmp"]],
  );
  assert.deepEqual(
    sourcePreview.items.map((item) => item.otherSources),
    [["skills.sh"], ["skills.sh"], [], []],
  );
  assert.deepEqual(sourcePreview.counts, {
    total: 4,
    covered: 3,
    coveredPaused: 0,
    outsideScope: 1,
    outsideScopePaused: 0,
    multipleSources: 1,
    lackingSelectedSource: 1,
    unknownProvider: 0,
  });
  assert.match(sourcePreview.readOnlyNote, /No trust has been saved/);
  assert.deepEqual(
    providerPreview.items.map((item) => item.decision?.outcome ?? null),
    ["allowed", "allowed", null, null],
  );
});

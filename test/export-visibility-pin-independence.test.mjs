import assert from "node:assert/strict";
import test from "node:test";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportVisibilityCorrections } from "../packages/picker/src/export-visibility-corrections.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";

const REPO = "github.com/example-org/shared-skills";
const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_BETA = "2".repeat(40);
const COMMIT_BETA_NEW = "9".repeat(40);
const COMMIT_GAMMA = "3".repeat(40);
const FP_READ = `sha256:${"a".repeat(64)}`;
const FP_WRITE = `sha256:${"b".repeat(64)}`;

function makeEntry(overrides = {}) {
  const version = overrides.version ?? "1.0.0";
  const items = overrides.items ?? [
    {
      kind: "skill",
      name: "skill-alpha",
      repo: REPO,
      path: "skills/alpha",
      commit: COMMIT_ALPHA,
    },
    {
      kind: "skill",
      name: "skill-beta",
      repo: REPO,
      path: "skills/beta",
      commit: COMMIT_BETA,
    },
    {
      kind: "skill",
      name: "skill-gamma",
      repo: REPO,
      path: "skills/gamma",
      commit: COMMIT_GAMMA,
    },
    {
      kind: "tool",
      server: "local-helper",
      tools: [
        { name: "read_notes", fingerprint: FP_READ },
        { name: "write_notes", fingerprint: FP_WRITE },
      ],
    },
  ];
  return {
    id: overrides.id ?? "saved-shared-repo-1",
    origin: "saved",
    name: "shared-repo-belt",
    version,
    storedAt: overrides.storedAt ?? "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "shared-repo-belt",
      version,
      items,
    },
  };
}

function withSkillCommit(entry, targetPath, commit) {
  const next = structuredClone(entry);
  let replaced = false;
  for (const item of next.belt.items) {
    if (item.kind === "skill" && item.path === targetPath) {
      item.commit = commit;
      replaced = true;
    }
  }
  assert.equal(replaced, true, `Expected skill at path ${targetPath}`);
  return next;
}

function collectViewText(view) {
  const chunks = [view.title, view.announcement];
  const visit = (nodes) => {
    for (const node of nodes ?? []) {
      if (typeof node === "string") {
        chunks.push(node);
      } else if (
        node &&
        typeof node === "object" &&
        Array.isArray(node.children)
      ) {
        visit(node.children);
      }
    }
  };
  visit(view.body);
  return chunks.join("\n");
}

function assertMatchesSelectedCopy(view, entry, expectedVisibility) {
  const text = collectViewText(view);
  assert.match(text, /Nothing was exported\./);
  for (const item of entry.belt.items) {
    if (item.kind === "skill") {
      if (expectedVisibility !== "public") {
        assert.ok(text.includes(item.name), `missing skill name ${item.name}`);
        assert.ok(text.includes(item.path), `missing skill path ${item.path}`);
        assert.ok(text.includes(item.commit), `missing commit ${item.commit}`);
        assert.ok(
          text.includes(`Repository visibility: ${expectedVisibility}.`),
          `missing visibility ${expectedVisibility}`,
        );
      }
    } else {
      assert.ok(text.includes(item.server), `missing server ${item.server}`);
      assert.ok(text.includes("Affected tool positions: 1, 2."));
    }
  }
}

function assertInputsIntact(actual, snapshot) {
  assert.deepEqual(actual, snapshot);
}

test("baseline review and pin crosscheck match before either change", () => {
  const baseline = makeEntry();
  const initialVisibility = { [REPO]: "unknown" };
  const baselineSnapshot = structuredClone(baseline);
  const visibilitySnapshot = structuredClone(initialVisibility);

  const review = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: initialVisibility,
  });
  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.warnings.length, 4);

  const located = locateExportWarningsInSelectedBelt(review, baseline);
  assert.equal(located.status, "matched");
  assert.equal(located.exported, false);
  assert.deepEqual(
    located.locations.map((loc) => ({
      itemPosition: loc.itemPosition,
      code: loc.warning.code,
      skill: loc.skill,
      affectedToolPositions: loc.affectedToolPositions,
    })),
    [
      {
        itemPosition: 1,
        code: "unknown_repository_visibility",
        skill: {
          folder: "skills/alpha",
          pin: COMMIT_ALPHA,
          visibility: "unknown",
        },
        affectedToolPositions: [],
      },
      {
        itemPosition: 2,
        code: "unknown_repository_visibility",
        skill: {
          folder: "skills/beta",
          pin: COMMIT_BETA,
          visibility: "unknown",
        },
        affectedToolPositions: [],
      },
      {
        itemPosition: 3,
        code: "unknown_repository_visibility",
        skill: {
          folder: "skills/gamma",
          pin: COMMIT_GAMMA,
          visibility: "unknown",
        },
        affectedToolPositions: [],
      },
      {
        itemPosition: 4,
        code: "non_portable_server_origin",
        skill: null,
        affectedToolPositions: [1, 2],
      },
    ],
  );

  const view = renderExportWarningItemLocations(located);
  assertMatchesSelectedCopy(view, baseline, "unknown");

  const pinCheck = crosscheckExportPins(baseline.belt, baseline.belt);
  assert.deepEqual(pinCheck, {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-helper"],
  });

  assertInputsIntact(baseline, baselineSnapshot);
  assertInputsIntact(initialVisibility, visibilitySnapshot);
});

test("correcting only repository visibility updates warning locations without changing pins or revision", () => {
  const baseline = makeEntry();
  const initialVisibility = { [REPO]: "unknown" };
  const privateVisibility = { [REPO]: "private" };
  const publicVisibility = { [REPO]: "public" };

  const baselineSnapshot = structuredClone(baseline);
  const initialVisSnapshot = structuredClone(initialVisibility);
  const privateVisSnapshot = structuredClone(privateVisibility);
  const publicVisSnapshot = structuredClone(publicVisibility);

  const beforeReview = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: initialVisibility,
  });
  const privateReview = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: privateVisibility,
  });
  const publicReview = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: publicVisibility,
  });

  assert.equal(privateReview.entryRevision, beforeReview.entryRevision);
  assert.equal(publicReview.entryRevision, beforeReview.entryRevision);
  assert.equal(verifyExportPreflightRevision(privateReview, baseline).ok, true);
  assert.equal(verifyExportPreflightRevision(publicReview, baseline).ok, true);

  const visComparison = compareExportVisibilityCorrections(
    beforeReview,
    privateReview,
  );
  assert.equal(visComparison.status, "comparable");
  assert.equal(visComparison.exported, false);
  assert.equal(visComparison.contactedRepositories, false);
  assert.deepEqual(
    visComparison.newlyPrivateRepositories.map((group) => [
      group.repo,
      group.skills.map((skill) => [skill.path, skill.commit]),
    ]),
    [
      [
        REPO,
        [
          ["skills/alpha", COMMIT_ALPHA],
          ["skills/beta", COMMIT_BETA],
          ["skills/gamma", COMMIT_GAMMA],
        ],
      ],
    ],
  );
  assert.equal(
    visComparison.currentWarnings.some(
      (warning) =>
        warning.code === "non_portable_server_origin" &&
        warning.server === "local-helper",
    ),
    true,
  );

  const privateLocated = locateExportWarningsInSelectedBelt(
    privateReview,
    baseline,
  );
  assert.equal(privateLocated.status, "matched");
  assert.deepEqual(
    privateLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? loc.warning.server,
      loc.skill?.pin ?? null,
    ]),
    [
      [1, "private_repository_skill", "skills/alpha", COMMIT_ALPHA],
      [2, "private_repository_skill", "skills/beta", COMMIT_BETA],
      [3, "private_repository_skill", "skills/gamma", COMMIT_GAMMA],
      [4, "non_portable_server_origin", "local-helper", null],
    ],
  );
  assertMatchesSelectedCopy(
    renderExportWarningItemLocations(privateLocated),
    baseline,
    "private",
  );

  const publicLocated = locateExportWarningsInSelectedBelt(
    publicReview,
    baseline,
  );
  assert.equal(publicLocated.status, "matched");
  assert.equal(publicLocated.locations.length, 1);
  assert.equal(publicLocated.locations[0].itemPosition, 4);
  assert.equal(
    publicLocated.locations[0].warning.code,
    "non_portable_server_origin",
  );
  assert.deepEqual(publicLocated.locations[0].affectedToolPositions, [1, 2]);
  assertMatchesSelectedCopy(
    renderExportWarningItemLocations(publicLocated),
    baseline,
    "public",
  );

  const pinCheck = crosscheckExportPins(baseline.belt, baseline.belt);
  assert.equal(pinCheck.matches, true);
  assert.deepEqual(pinCheck.changedCommits, []);
  assert.deepEqual(pinCheck.localServers, ["local-helper"]);

  assertInputsIntact(baseline, baselineSnapshot);
  assertInputsIntact(initialVisibility, initialVisSnapshot);
  assertInputsIntact(privateVisibility, privateVisSnapshot);
  assertInputsIntact(publicVisibility, publicVisSnapshot);
});

test("changing only a single commit updates pin comparison and invalidates old reviews", () => {
  const baseline = makeEntry();
  const changed = withSkillCommit(baseline, "skills/beta", COMMIT_BETA_NEW);
  const initialVisibility = { [REPO]: "unknown" };

  const baselineSnapshot = structuredClone(baseline);
  const changedSnapshot = structuredClone(changed);
  const visibilitySnapshot = structuredClone(initialVisibility);

  const baselineReview = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: initialVisibility,
  });
  const changedReview = reviewExportPortability({
    entry: changed,
    repositoryVisibility: initialVisibility,
  });

  assert.notEqual(
    computeExportEntryRevision(changed),
    computeExportEntryRevision(baseline),
  );
  assert.notEqual(changedReview.entryRevision, baselineReview.entryRevision);

  const staleCheck = verifyExportPreflightRevision(baselineReview, changed);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  assert.equal(staleCheck.exported, false);

  const staleLocations = locateExportWarningsInSelectedBelt(
    baselineReview,
    changed,
  );
  assert.equal(staleLocations.status, "stale");
  assert.deepEqual(staleLocations.locations, []);

  const visComparison = compareExportVisibilityCorrections(
    baselineReview,
    changedReview,
  );
  assert.equal(visComparison.status, "unavailable");
  assert.equal(visComparison.reason, "different_entry_revision");
  assert.equal(visComparison.exported, false);

  const located = locateExportWarningsInSelectedBelt(changedReview, changed);
  assert.equal(located.status, "matched");
  assert.deepEqual(
    located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? loc.warning.server,
      loc.skill?.pin ?? null,
    ]),
    [
      [1, "unknown_repository_visibility", "skills/alpha", COMMIT_ALPHA],
      [2, "unknown_repository_visibility", "skills/beta", COMMIT_BETA_NEW],
      [3, "unknown_repository_visibility", "skills/gamma", COMMIT_GAMMA],
      [4, "non_portable_server_origin", "local-helper", null],
    ],
  );
  const view = renderExportWarningItemLocations(located);
  assertMatchesSelectedCopy(view, changed, "unknown");
  assert.equal(collectViewText(view).includes(COMMIT_BETA), false);

  const pinCheck = crosscheckExportPins(baseline.belt, changed.belt);
  assert.deepEqual(pinCheck, {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [{ repo: REPO, path: "skills/beta" }],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-helper"],
  });

  assertInputsIntact(baseline, baselineSnapshot);
  assertInputsIntact(changed, changedSnapshot);
  assertInputsIntact(initialVisibility, visibilitySnapshot);
});

test("applying visibility correction and single commit change in either order yields identical results", () => {
  const baseline = makeEntry();
  const changed = withSkillCommit(baseline, "skills/beta", COMMIT_BETA_NEW);
  const initialVisibility = { [REPO]: "unknown" };
  const privateVisibility = { [REPO]: "private" };
  const publicVisibility = { [REPO]: "public" };

  const baselineSnapshot = structuredClone(baseline);
  const changedSnapshot = structuredClone(changed);
  const initialVisSnapshot = structuredClone(initialVisibility);
  const privateVisSnapshot = structuredClone(privateVisibility);
  const publicVisSnapshot = structuredClone(publicVisibility);

  // Order A: correct visibility first, then change the single commit.
  const orderAIntermediate = reviewExportPortability({
    entry: baseline,
    repositoryVisibility: privateVisibility,
  });
  const orderAFinal = reviewExportPortability({
    entry: changed,
    repositoryVisibility: privateVisibility,
  });
  const orderALocations = locateExportWarningsInSelectedBelt(
    orderAFinal,
    changed,
  );
  const orderAView = renderExportWarningItemLocations(orderALocations);
  const orderAPins = crosscheckExportPins(baseline.belt, changed.belt);

  // Order B: change the single commit first, then correct visibility.
  const orderBIntermediate = reviewExportPortability({
    entry: changed,
    repositoryVisibility: initialVisibility,
  });
  const orderBFinal = reviewExportPortability({
    entry: changed,
    repositoryVisibility: privateVisibility,
  });
  const orderBLocations = locateExportWarningsInSelectedBelt(
    orderBFinal,
    changed,
  );
  const orderBView = renderExportWarningItemLocations(orderBLocations);
  const orderBPins = crosscheckExportPins(baseline.belt, changed.belt);

  // Intermediate review from Order A is stale after the commit changes.
  assert.equal(
    verifyExportPreflightRevision(orderAIntermediate, changed).ok,
    false,
  );
  assert.equal(
    locateExportWarningsInSelectedBelt(orderAIntermediate, changed).status,
    "stale",
  );

  // Order B's final visibility step is comparable because the revision matches.
  const orderBVisDiff = compareExportVisibilityCorrections(
    orderBIntermediate,
    orderBFinal,
  );
  assert.equal(orderBVisDiff.status, "comparable");
  assert.deepEqual(
    orderBVisDiff.newlyPrivateRepositories[0].skills.map((skill) => [
      skill.path,
      skill.commit,
    ]),
    [
      ["skills/alpha", COMMIT_ALPHA],
      ["skills/beta", COMMIT_BETA_NEW],
      ["skills/gamma", COMMIT_GAMMA],
    ],
  );

  // Both orders converge to identical review, locations, rendered text, and pin check.
  assert.deepEqual(orderAFinal, orderBFinal);
  assert.deepEqual(orderALocations, orderBLocations);
  assert.deepEqual(orderAView, orderBView);
  assert.deepEqual(orderAPins, orderBPins);

  assert.equal(orderAFinal.status, "warnings");
  assert.equal(orderAFinal.exported, false);
  assert.equal(orderALocations.status, "matched");
  assert.deepEqual(
    orderALocations.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? loc.warning.server,
      loc.skill?.pin ?? null,
    ]),
    [
      [1, "private_repository_skill", "skills/alpha", COMMIT_ALPHA],
      [2, "private_repository_skill", "skills/beta", COMMIT_BETA_NEW],
      [3, "private_repository_skill", "skills/gamma", COMMIT_GAMMA],
      [4, "non_portable_server_origin", "local-helper", null],
    ],
  );
  assertMatchesSelectedCopy(orderAView, changed, "private");
  assert.equal(collectViewText(orderAView).includes(COMMIT_BETA), false);

  assert.deepEqual(orderAPins, {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [{ repo: REPO, path: "skills/beta" }],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-helper"],
  });

  // Even when visibility is corrected to public, the local server remains visible
  // and the pin comparison still reports exactly the changed commit.
  const publicFinal = reviewExportPortability({
    entry: changed,
    repositoryVisibility: publicVisibility,
  });
  const publicLocations = locateExportWarningsInSelectedBelt(
    publicFinal,
    changed,
  );
  assert.equal(publicLocations.status, "matched");
  assert.equal(publicLocations.locations.length, 1);
  assert.equal(publicLocations.locations[0].warning.server, "local-helper");
  assertMatchesSelectedCopy(
    renderExportWarningItemLocations(publicLocations),
    changed,
    "public",
  );
  assert.deepEqual(
    crosscheckExportPins(baseline.belt, changed.belt),
    orderAPins,
  );

  assertInputsIntact(baseline, baselineSnapshot);
  assertInputsIntact(changed, changedSnapshot);
  assertInputsIntact(initialVisibility, initialVisSnapshot);
  assertInputsIntact(privateVisibility, privateVisSnapshot);
  assertInputsIntact(publicVisibility, publicVisSnapshot);
});

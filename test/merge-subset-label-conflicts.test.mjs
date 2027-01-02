import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  describeMergeOriginLabelConflicts,
  explainMergeOriginLabelConflicts,
} from "../packages/core/src/merge-origin-label-conflicts.ts";
import {
  FIRST_RELEASE_SOURCES,
  analyzeSourceSubsetCoverage,
} from "../packages/core/src/merge-source-subset-coverage.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO_MAIN = "github.com/example-org/release-toolkit";
const REPO_OTHER = "github.com/other-org/independent-skills";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example.test/skills/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function subsetKey(sources) {
  return [...sources].sort(compare).join("|");
}

function originKey(repo, path) {
  return JSON.stringify([repo.toLowerCase(), path]);
}

function rowIdentityKey(item) {
  return JSON.stringify([
    item.source,
    item.name,
    item.listingUrl,
    item.repo ?? null,
    item.path ?? null,
    item.refAndPath ?? null,
    item.contentHash ?? null,
  ]);
}

function multisetCounts(items, keyFn) {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map([...counts.entries()].sort(([a], [b]) => compare(a, b)));
}

function assertDeepFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) {
    assertDeepFrozen(child, seen);
  }
}

function findSummaryByOrigin(conflicts, repo, path) {
  const matches = conflicts.filter(
    (entry) =>
      entry.origin?.repo === repo.toLowerCase() && entry.origin?.path === path,
  );
  assert.equal(
    matches.length,
    1,
    `expected exactly one summary for ${repo}/${path}, found ${matches.length}`,
  );
  return matches[0];
}

function findAlias(summary, name) {
  return summary.aliases.find((alias) => alias.name === name);
}

/**
 * Run the four-source subset coverage helper on `rawFixtures`, then rebuild
 * `mergeListings` and `explainMergeOriginLabelConflicts` from the same raw
 * fixtures for all 16 subsets and reconcile every count, origin, primary label,
 * and alias witness against the surviving rows.
 */
function reconcileAllSubsets(rawFixtures) {
  const rawSnapshot = structuredClone(rawFixtures);
  const coverage = analyzeSourceSubsetCoverage(rawFixtures);
  assert.deepEqual(rawFixtures, rawSnapshot);

  assert.equal(coverage.subsets.length, 16);
  assert.equal(coverage.excludedRowCount, 0);
  assert.deepEqual(coverage.excludedSources, []);
  assert.deepEqual(coverage.sources, [...FIRST_RELEASE_SOURCES].sort(compare));

  const baselineMerged = mergeListings(rawFixtures);
  const baselineConflicts = explainMergeOriginLabelConflicts(baselineMerged);
  assert.equal(coverage.baseline.rawRowCount, rawFixtures.length);
  assert.equal(coverage.baseline.distinctResultCount, baselineMerged.length);
  assert.equal(baselineConflicts.length, baselineMerged.length);

  const baselineResolvedKeys = new Set(
    coverage.baseline.resolvedOrigins.map((origin) =>
      originKey(origin.repo, origin.path),
    ),
  );

  const bySubset = new Map();

  for (const subset of coverage.subsets) {
    const subsetSet = new Set(subset.sources);
    const missingSet = new Set(subset.missingSources);
    const survivingRaw = rawFixtures.filter((row) => subsetSet.has(row.source));
    const survivingSnapshot = structuredClone(survivingRaw);

    assert.equal(subset.rawRowCount, survivingRaw.length);
    assert.equal(subset.rawRowDelta, survivingRaw.length - rawFixtures.length);

    for (const source of FIRST_RELEASE_SOURCES) {
      const expectedCount = survivingRaw.filter(
        (row) => row.source === source,
      ).length;
      assert.equal(subset.sourceRowCounts[source], expectedCount);
    }

    const merged = mergeListings(survivingRaw);
    assert.deepEqual(survivingRaw, survivingSnapshot);
    const mergedSnapshot = structuredClone(merged);
    const conflicts = explainMergeOriginLabelConflicts(merged);
    assert.deepEqual(merged, mergedSnapshot);
    assertDeepFrozen(conflicts);

    assert.equal(subset.distinctResultCount, merged.length);
    assert.equal(
      subset.distinctResultDelta,
      merged.length - baselineMerged.length,
    );
    assert.equal(conflicts.length, merged.length);

    // Every surviving raw row must appear in the rebuilt merged groups with exact multiplicity.
    assert.deepEqual(
      multisetCounts(
        merged.flatMap((group) => group.listings),
        rowIdentityKey,
      ),
      multisetCounts(survivingRaw, rowIdentityKey),
    );

    const survivingRowKeys = new Set(
      survivingRaw.map((row) =>
        JSON.stringify([row.source, row.name, row.listingUrl]),
      ),
    );

    let resolvedCount = 0;
    let ambiguousCount = 0;
    let unknownCount = 0;
    const subsetResolvedOrigins = [];
    const seenResolvedOriginKeys = new Set();

    for (let index = 0; index < merged.length; index += 1) {
      const group = merged[index];
      const summary = conflicts[index];

      assert.deepEqual(summary, describeMergeOriginLabelConflicts(group));
      assert.equal(summary.id, group.id);
      assert.equal(summary.primaryName, group.name);
      assert.deepEqual(summary.origin, group.origin);

      // Different explicit origins must never merge into the same group.
      const explicitOrigins = new Set(
        group.listings.flatMap((row) =>
          row.repo !== undefined && row.path !== undefined
            ? [originKey(row.repo, row.path)]
            : [],
        ),
      );
      assert.ok(
        explicitOrigins.size <= 1,
        `merged group ${group.id} combined distinct origins: ${[...explicitOrigins].join(", ")}`,
      );

      const resolved = resolveMergedSkillOrigin(group);
      if (resolved.status === "resolved") {
        resolvedCount += 1;
        const key = originKey(resolved.repo, resolved.path);
        assert.equal(
          seenResolvedOriginKeys.has(key),
          false,
          `duplicate resolved origin ${resolved.repo}/${resolved.path} in subset [${subset.sources.join(", ")}]`,
        );
        seenResolvedOriginKeys.add(key);
        subsetResolvedOrigins.push({
          repo: resolved.repo,
          path: resolved.path,
        });
      } else if (
        resolved.reason === "multiple-repositories" ||
        resolved.reason === "multiple-folders" ||
        resolved.reason === "unresolved-branch-path"
      ) {
        ambiguousCount += 1;
      } else {
        unknownCount += 1;
      }

      const expectedFoundOn = [
        ...new Set(group.listings.map((row) => row.source)),
      ].sort(compare);
      assert.deepEqual(summary.foundOn, expectedFoundOn);
      for (const source of summary.foundOn) {
        assert.equal(subsetSet.has(source), true);
        assert.equal(missingSet.has(source), false);
      }

      // Reconcile primary label sources and repetition with surviving rows.
      const primaryRows = group.listings.filter(
        (row) => row.name === group.name,
      );
      assert.ok(
        primaryRows.length >= 1,
        `primary label ${group.name} has no surviving witness`,
      );
      const primaryCountsBySite = new Map();
      for (const row of primaryRows) {
        assert.equal(subsetSet.has(row.source), true);
        primaryCountsBySite.set(
          row.source,
          (primaryCountsBySite.get(row.source) ?? 0) + 1,
        );
      }
      assert.deepEqual(
        summary.primarySources,
        [...primaryCountsBySite.keys()].sort(compare),
      );
      assert.equal(
        summary.primaryRepeatedWithinSite,
        [...primaryCountsBySite.values()].some((count) => count > 1),
      );

      // Reconcile every alias's listing witnesses and distinct source counts.
      const aliasMap = new Map();
      for (const row of group.listings) {
        if (row.name === group.name) continue;
        const refs = aliasMap.get(row.name) ?? [];
        refs.push({ source: row.source, listingUrl: row.listingUrl });
        aliasMap.set(row.name, refs);
      }

      assert.equal(summary.hasConflicts, aliasMap.size > 0);
      assert.deepEqual(
        summary.aliases.map((alias) => alias.name),
        [...aliasMap.keys()].sort(compare),
      );

      let aliasWitnessCount = 0;
      for (const alias of summary.aliases) {
        assert.notEqual(alias.name, summary.primaryName);
        const expectedRefs = [...aliasMap.get(alias.name)].sort(
          (left, right) =>
            compare(left.source, right.source) ||
            compare(left.listingUrl, right.listingUrl),
        );
        const perSite = new Map();
        for (const ref of expectedRefs) {
          assert.equal(subsetSet.has(ref.source), true);
          assert.equal(missingSet.has(ref.source), false);
          assert.equal(
            survivingRowKeys.has(
              JSON.stringify([ref.source, alias.name, ref.listingUrl]),
            ),
            true,
          );
          perSite.set(ref.source, (perSite.get(ref.source) ?? 0) + 1);
        }

        const expectedSources = [...perSite.keys()].sort(compare);
        const expectedUrls = [
          ...new Set(expectedRefs.map((ref) => ref.listingUrl)),
        ].sort(compare);

        assert.deepEqual(alias.listings, expectedRefs);
        assert.equal(alias.listingCount, expectedRefs.length);
        assert.deepEqual(alias.sources, expectedSources);
        assert.equal(alias.siteCount, expectedSources.length);
        assert.equal(
          alias.repeatedWithinSite,
          [...perSite.values()].some((count) => count > 1),
        );
        assert.deepEqual(alias.listingUrls, expectedUrls);

        aliasWitnessCount += alias.listingCount;
      }

      assert.equal(
        primaryRows.length + aliasWitnessCount,
        group.listings.length,
      );
    }

    assert.equal(subset.resolvedOriginCount, resolvedCount);
    assert.equal(subset.ambiguousResultCount, ambiguousCount);
    assert.equal(subset.unknownOriginResultCount, unknownCount);

    const expectedRetained = subsetResolvedOrigins
      .filter((origin) =>
        baselineResolvedKeys.has(originKey(origin.repo, origin.path)),
      )
      .sort(
        (left, right) =>
          compare(left.repo, right.repo) || compare(left.path, right.path),
      );
    assert.deepEqual(subset.retainedOrigins, expectedRetained);

    bySubset.set(subsetKey(subset.sources), {
      subset,
      survivingRaw,
      merged,
      conflicts,
    });
  }

  return { coverage, bySubset };
}

function explicitOriginFixtures() {
  const mainOrigin = {
    repo: REPO_MAIN,
    path: "skills/audit-check",
    contentHash: "sha256:audit-check-main-v1",
  };
  const namesakeOrigin = {
    repo: REPO_MAIN,
    path: "skills/audit-check-legacy",
    contentHash: "sha256:audit-check-legacy-v1",
  };

  return [
    // Primary origin across all four first-release sources:
    // - "audit-check" is claimed only by agentskill.sh (becomes baseline primary).
    // - "audit-shared" is shared across skills-directory and skills.sh.
    // - "audit-sh-only" is claimed only by skills.sh.
    // - "audit-repeat" is repeated twice within skillsmp only.
    listing("agentskill.sh", "audit-check", {
      ...mainOrigin,
      listingUrl: "https://agentskill.sh.example.test/skills/audit-check",
    }),
    listing("skills-directory", "audit-shared", {
      ...mainOrigin,
      listingUrl: "https://skills-directory.example.test/skills/audit-shared",
    }),
    listing("skills.sh", "audit-shared", {
      ...mainOrigin,
      listingUrl: "https://skills.sh.example.test/skills/audit-shared",
    }),
    listing("skills.sh", "audit-sh-only", {
      ...mainOrigin,
      listingUrl: "https://skills.sh.example.test/skills/audit-sh-only",
    }),
    listing("skillsmp", "audit-repeat", {
      ...mainOrigin,
      listingUrl: "https://skillsmp.example.test/skills/audit-repeat-page-1",
    }),
    listing("skillsmp", "audit-repeat", {
      ...mainOrigin,
      listingUrl: "https://skillsmp.example.test/skills/audit-repeat-page-2",
    }),

    // Namesake at a different folder in the same repository, reusing the same
    // primary and alias spellings to confirm origins never merge on name alone.
    listing("agentskill.sh", "audit-check", {
      ...namesakeOrigin,
      listingUrl:
        "https://agentskill.sh.example.test/skills/audit-check-legacy",
    }),
    listing("skills.sh", "audit-check", {
      ...namesakeOrigin,
      listingUrl: "https://skills.sh.example.test/skills/audit-check-legacy",
    }),
    listing("skillsmp", "audit-shared", {
      ...namesakeOrigin,
      listingUrl: "https://skillsmp.example.test/skills/audit-shared-legacy",
    }),
  ];
}

await test("merge-subset-label-conflicts", async (t) => {
  await t.test(
    "reconciles repeated-site aliases, shared aliases, primary-label shifts, and namesake separation across all 16 subsets",
    () => {
      const rawFixtures = explicitOriginFixtures();
      const { coverage, bySubset } = reconcileAllSubsets(rawFixtures);

      assert.deepEqual(coverage.baseline.resolvedOrigins, [
        { repo: REPO_MAIN, path: "skills/audit-check" },
        { repo: REPO_MAIN, path: "skills/audit-check-legacy" },
      ]);

      // 1. Full four-source set: both origins stay separate even though both
      //    use "audit-check" as primary and "audit-shared" as an alias.
      const full = bySubset.get(subsetKey(FIRST_RELEASE_SOURCES));
      assert.equal(full.merged.length, 2);
      const fullMain = findSummaryByOrigin(
        full.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      const fullLegacy = findSummaryByOrigin(
        full.conflicts,
        REPO_MAIN,
        "skills/audit-check-legacy",
      );
      assert.notEqual(fullMain.id, fullLegacy.id);
      assert.equal(fullMain.primaryName, "audit-check");
      assert.deepEqual(fullMain.primarySources, ["agentskill.sh"]);
      assert.equal(fullMain.primaryRepeatedWithinSite, false);
      assert.deepEqual(
        fullMain.aliases.map((alias) => ({
          name: alias.name,
          sources: alias.sources,
          siteCount: alias.siteCount,
          listingCount: alias.listingCount,
          repeatedWithinSite: alias.repeatedWithinSite,
        })),
        [
          {
            name: "audit-repeat",
            sources: ["skillsmp"],
            siteCount: 1,
            listingCount: 2,
            repeatedWithinSite: true,
          },
          {
            name: "audit-sh-only",
            sources: ["skills.sh"],
            siteCount: 1,
            listingCount: 1,
            repeatedWithinSite: false,
          },
          {
            name: "audit-shared",
            sources: ["skills-directory", "skills.sh"],
            siteCount: 2,
            listingCount: 2,
            repeatedWithinSite: false,
          },
        ],
      );
      assert.equal(fullLegacy.primaryName, "audit-check");
      assert.deepEqual(fullLegacy.primarySources, [
        "agentskill.sh",
        "skills.sh",
      ]);
      assert.deepEqual(
        fullLegacy.aliases.map((alias) => [alias.name, alias.sources]),
        [["audit-shared", ["skillsmp"]]],
      );

      // 2. Removing agentskill.sh (the only source claiming "audit-check" on
      //    the main origin) removes "audit-check" from the main origin, shifts
      //    its primary label to "audit-shared" (supported by two sites), and
      //    keeps the namesake folder separate with "audit-check" still primary.
      const withoutAgentskill = bySubset.get(
        subsetKey(["skills-directory", "skills.sh", "skillsmp"]),
      );
      const mainNoAgentskill = findSummaryByOrigin(
        withoutAgentskill.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      const legacyNoAgentskill = findSummaryByOrigin(
        withoutAgentskill.conflicts,
        REPO_MAIN,
        "skills/audit-check-legacy",
      );
      assert.notEqual(mainNoAgentskill.id, legacyNoAgentskill.id);
      assert.equal(mainNoAgentskill.primaryName, "audit-shared");
      assert.deepEqual(mainNoAgentskill.primarySources, [
        "skills-directory",
        "skills.sh",
      ]);
      assert.equal(mainNoAgentskill.primaryRepeatedWithinSite, false);
      assert.equal(findAlias(mainNoAgentskill, "audit-check"), undefined);
      assert.equal(findAlias(mainNoAgentskill, "audit-shared"), undefined);
      assert.deepEqual(
        mainNoAgentskill.aliases.map((alias) => [
          alias.name,
          alias.siteCount,
          alias.listingCount,
          alias.repeatedWithinSite,
        ]),
        [
          ["audit-repeat", 1, 2, true],
          ["audit-sh-only", 1, 1, false],
        ],
      );
      assert.equal(legacyNoAgentskill.primaryName, "audit-check");
      assert.deepEqual(legacyNoAgentskill.primarySources, ["skills.sh"]);
      assert.deepEqual(
        legacyNoAgentskill.aliases.map((alias) => [alias.name, alias.sources]),
        [["audit-shared", ["skillsmp"]]],
      );

      // 3. Removing both agentskill.sh and skills-directory shifts the main
      //    origin's primary label again to "audit-sh-only", while "audit-shared"
      //    reappears as a single-source alias on skills.sh.
      const shAndSkillsmp = bySubset.get(subsetKey(["skills.sh", "skillsmp"]));
      const mainShAndSkillsmp = findSummaryByOrigin(
        shAndSkillsmp.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      assert.equal(mainShAndSkillsmp.primaryName, "audit-sh-only");
      assert.deepEqual(mainShAndSkillsmp.primarySources, ["skills.sh"]);
      assert.deepEqual(
        mainShAndSkillsmp.aliases.map((alias) => ({
          name: alias.name,
          sources: alias.sources,
          siteCount: alias.siteCount,
          listingCount: alias.listingCount,
          repeatedWithinSite: alias.repeatedWithinSite,
        })),
        [
          {
            name: "audit-repeat",
            sources: ["skillsmp"],
            siteCount: 1,
            listingCount: 2,
            repeatedWithinSite: true,
          },
          {
            name: "audit-shared",
            sources: ["skills.sh"],
            siteCount: 1,
            listingCount: 1,
            repeatedWithinSite: false,
          },
        ],
      );

      // 4. Leaving only skillsmp promotes the repeated spelling "audit-repeat"
      //    to primary on the main origin and "audit-shared" to primary on the
      //    namesake folder without merging them.
      const skillsmpOnly = bySubset.get(subsetKey(["skillsmp"]));
      assert.equal(skillsmpOnly.merged.length, 2);
      const mainSkillsmpOnly = findSummaryByOrigin(
        skillsmpOnly.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      const legacySkillsmpOnly = findSummaryByOrigin(
        skillsmpOnly.conflicts,
        REPO_MAIN,
        "skills/audit-check-legacy",
      );
      assert.equal(mainSkillsmpOnly.primaryName, "audit-repeat");
      assert.deepEqual(mainSkillsmpOnly.primarySources, ["skillsmp"]);
      assert.equal(mainSkillsmpOnly.primaryRepeatedWithinSite, true);
      assert.equal(mainSkillsmpOnly.hasConflicts, false);
      assert.deepEqual(mainSkillsmpOnly.aliases, []);
      assert.equal(legacySkillsmpOnly.primaryName, "audit-shared");
      assert.deepEqual(legacySkillsmpOnly.primarySources, ["skillsmp"]);
      assert.equal(legacySkillsmpOnly.hasConflicts, false);

      // 5. Removing skillsmp drops "audit-repeat" completely from the main
      //    origin and drops "audit-shared" from the namesake folder.
      const withoutSkillsmp = bySubset.get(
        subsetKey(["agentskill.sh", "skills-directory", "skills.sh"]),
      );
      const mainNoSkillsmp = findSummaryByOrigin(
        withoutSkillsmp.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      const legacyNoSkillsmp = findSummaryByOrigin(
        withoutSkillsmp.conflicts,
        REPO_MAIN,
        "skills/audit-check-legacy",
      );
      assert.equal(findAlias(mainNoSkillsmp, "audit-repeat"), undefined);
      assert.deepEqual(findAlias(mainNoSkillsmp, "audit-shared")?.sources, [
        "skills-directory",
        "skills.sh",
      ]);
      assert.equal(legacyNoSkillsmp.hasConflicts, false);
      assert.deepEqual(legacyNoSkillsmp.aliases, []);

      // 6. Removing skills.sh drops "audit-sh-only" while keeping "audit-shared"
      //    via skills-directory with siteCount reduced from 2 to 1.
      const withoutSkillsSh = bySubset.get(
        subsetKey(["agentskill.sh", "skills-directory", "skillsmp"]),
      );
      const mainNoSkillsSh = findSummaryByOrigin(
        withoutSkillsSh.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      assert.equal(findAlias(mainNoSkillsSh, "audit-sh-only"), undefined);
      assert.deepEqual(findAlias(mainNoSkillsSh, "audit-shared"), {
        name: "audit-shared",
        sources: ["skills-directory"],
        siteCount: 1,
        listingCount: 1,
        repeatedWithinSite: false,
        listingUrls: [
          "https://skills-directory.example.test/skills/audit-shared",
        ],
        listings: [
          {
            source: "skills-directory",
            listingUrl:
              "https://skills-directory.example.test/skills/audit-shared",
          },
        ],
      });

      // 7. Removing both skills-directory and skills.sh drops "audit-shared"
      //    from the main origin even though the namesake folder still carries
      //    "audit-shared" on skillsmp.
      const agentskillAndSkillsmp = bySubset.get(
        subsetKey(["agentskill.sh", "skillsmp"]),
      );
      const mainAgentskillSkillsmp = findSummaryByOrigin(
        agentskillAndSkillsmp.conflicts,
        REPO_MAIN,
        "skills/audit-check",
      );
      const legacyAgentskillSkillsmp = findSummaryByOrigin(
        agentskillAndSkillsmp.conflicts,
        REPO_MAIN,
        "skills/audit-check-legacy",
      );
      assert.equal(
        findAlias(mainAgentskillSkillsmp, "audit-shared"),
        undefined,
      );
      assert.equal(
        findAlias(mainAgentskillSkillsmp, "audit-sh-only"),
        undefined,
      );
      assert.deepEqual(
        mainAgentskillSkillsmp.aliases.map((alias) => alias.name),
        ["audit-repeat"],
      );
      assert.deepEqual(
        legacyAgentskillSkillsmp.aliases.map((alias) => [
          alias.name,
          alias.sources,
        ]),
        [["audit-shared", ["skillsmp"]]],
      );

      // 8. Empty subset yields no results, no conflicts, and both origins vanished.
      const empty = bySubset.get(subsetKey([]));
      assert.deepEqual(empty.merged, []);
      assert.deepEqual(empty.conflicts, []);
      assert.deepEqual(empty.subset.vanishedOrigins, [
        { repo: REPO_MAIN, path: "skills/audit-check" },
        { repo: REPO_MAIN, path: "skills/audit-check-legacy" },
      ]);
    },
  );

  await t.test(
    "reconciles repo-less content-hash aliases and mixed within-site repetition across all 16 subsets without inventing origins",
    () => {
      const lintHash = "sha256:lint-check-shared-content-v1";
      const otherLintHash = "sha256:other-org-lint-content-v1";
      const rawFixtures = [
        listing("agentskill.sh", "lint-check", {
          repo: REPO_MAIN,
          path: "skills/lint-check",
          contentHash: lintHash,
          listingUrl: "https://agentskill.sh.example.test/skills/lint-check",
        }),
        // Hidden repo/path listing that merges via contentHash when any repo-bearing
        // listing for lintHash survives, and degrades to origin: null alone.
        listing("skills-directory", "Lint Check", {
          contentHash: lintHash,
          listingUrl: "https://skills-directory.example.test/skills/lint-check",
        }),
        // Same alternate spelling shared by skills.sh and repeated twice within skillsmp.
        listing("skills.sh", "Lint Check", {
          repo: REPO_MAIN,
          path: "skills/lint-check",
          contentHash: lintHash,
          listingUrl: "https://skills.sh.example.test/skills/lint-check",
        }),
        listing("skillsmp", "Lint Check", {
          repo: REPO_MAIN,
          path: "skills/lint-check",
          contentHash: lintHash,
          listingUrl: "https://skillsmp.example.test/skills/lint-check-a",
        }),
        listing("skillsmp", "Lint Check", {
          repo: REPO_MAIN,
          path: "skills/lint-check",
          contentHash: lintHash,
          listingUrl: "https://skillsmp.example.test/skills/lint-check-b",
        }),
        // Namesake at a different repository/folder with distinct content hash.
        listing("agentskill.sh", "Lint Check", {
          repo: REPO_OTHER,
          path: "skills/lint-check",
          contentHash: otherLintHash,
          listingUrl: "https://agentskill.sh.example.test/other-org/lint-check",
        }),
        listing("skills.sh", "lint-check", {
          repo: REPO_OTHER,
          path: "skills/lint-check",
          contentHash: otherLintHash,
          listingUrl: "https://skills.sh.example.test/other-org/lint-check",
        }),
      ];

      const { bySubset } = reconcileAllSubsets(rawFixtures);

      // Full set: "Lint Check" combines 3 distinct sources and 4 listing witnesses
      // (repeated within skillsmp), while REPO_OTHER stays completely separate.
      const full = bySubset.get(subsetKey(FIRST_RELEASE_SOURCES));
      const fullMain = findSummaryByOrigin(
        full.conflicts,
        REPO_MAIN,
        "skills/lint-check",
      );
      const fullOther = findSummaryByOrigin(
        full.conflicts,
        REPO_OTHER,
        "skills/lint-check",
      );
      assert.equal(fullMain.primaryName, "lint-check");
      assert.deepEqual(findAlias(fullMain, "Lint Check"), {
        name: "Lint Check",
        sources: ["skills-directory", "skills.sh", "skillsmp"],
        siteCount: 3,
        listingCount: 4,
        repeatedWithinSite: true,
        listingUrls: [
          "https://skills-directory.example.test/skills/lint-check",
          "https://skills.sh.example.test/skills/lint-check",
          "https://skillsmp.example.test/skills/lint-check-a",
          "https://skillsmp.example.test/skills/lint-check-b",
        ],
        listings: [
          {
            source: "skills-directory",
            listingUrl:
              "https://skills-directory.example.test/skills/lint-check",
          },
          {
            source: "skills.sh",
            listingUrl: "https://skills.sh.example.test/skills/lint-check",
          },
          {
            source: "skillsmp",
            listingUrl: "https://skillsmp.example.test/skills/lint-check-a",
          },
          {
            source: "skillsmp",
            listingUrl: "https://skillsmp.example.test/skills/lint-check-b",
          },
        ],
      });
      assert.equal(fullOther.primaryName, "Lint Check");
      assert.deepEqual(
        fullOther.aliases.map((alias) => [alias.name, alias.sources]),
        [["lint-check", ["skills.sh"]]],
      );

      // Dropping skillsmp removes within-site repetition while keeping the
      // two-site cross-site support for "Lint Check" (including the hidden row).
      const withoutSkillsmp = bySubset.get(
        subsetKey(["agentskill.sh", "skills-directory", "skills.sh"]),
      );
      const mainNoSkillsmp = findSummaryByOrigin(
        withoutSkillsmp.conflicts,
        REPO_MAIN,
        "skills/lint-check",
      );
      assert.deepEqual(findAlias(mainNoSkillsmp, "Lint Check"), {
        name: "Lint Check",
        sources: ["skills-directory", "skills.sh"],
        siteCount: 2,
        listingCount: 2,
        repeatedWithinSite: false,
        listingUrls: [
          "https://skills-directory.example.test/skills/lint-check",
          "https://skills.sh.example.test/skills/lint-check",
        ],
        listings: [
          {
            source: "skills-directory",
            listingUrl:
              "https://skills-directory.example.test/skills/lint-check",
          },
          {
            source: "skills.sh",
            listingUrl: "https://skills.sh.example.test/skills/lint-check",
          },
        ],
      });

      // Dropping agentskill.sh removes "lint-check" from REPO_MAIN and promotes
      // "Lint Check" to primary across all three surviving sites, with
      // primaryRepeatedWithinSite true (due to skillsmp).
      const withoutAgentskill = bySubset.get(
        subsetKey(["skills-directory", "skills.sh", "skillsmp"]),
      );
      const mainNoAgentskill = findSummaryByOrigin(
        withoutAgentskill.conflicts,
        REPO_MAIN,
        "skills/lint-check",
      );
      assert.equal(mainNoAgentskill.primaryName, "Lint Check");
      assert.deepEqual(mainNoAgentskill.primarySources, [
        "skills-directory",
        "skills.sh",
        "skillsmp",
      ]);
      assert.equal(mainNoAgentskill.primaryRepeatedWithinSite, true);
      assert.equal(mainNoAgentskill.hasConflicts, false);

      // Leaving only the repo-less skills-directory source keeps the surviving
      // label with origin: null and reports the lost origin as newly unknown.
      const hiddenOnly = bySubset.get(subsetKey(["skills-directory"]));
      assert.equal(hiddenOnly.subset.resolvedOriginCount, 0);
      assert.equal(hiddenOnly.subset.unknownOriginResultCount, 1);
      assert.equal(hiddenOnly.subset.reclassifiedHiddenRowCount, 1);
      assert.deepEqual(hiddenOnly.subset.newlyUnknownOrigins, [
        {
          repo: REPO_MAIN,
          path: "skills/lint-check",
          reason: "no-original-repository",
          survivingSources: ["skills-directory"],
        },
      ]);
      assert.deepEqual(hiddenOnly.subset.vanishedOrigins, [
        { repo: REPO_OTHER, path: "skills/lint-check" },
      ]);
      assert.equal(hiddenOnly.conflicts.length, 1);
      assert.deepEqual(hiddenOnly.conflicts[0], {
        id: hiddenOnly.merged[0].id,
        primaryName: "Lint Check",
        origin: null,
        foundOn: ["skills-directory"],
        hasConflicts: false,
        primarySources: ["skills-directory"],
        primaryRepeatedWithinSite: false,
        aliases: [],
      });
    },
  );

  await t.test(
    "preserves exact case/punctuation claims and produces identical subset reports across input permutations",
    () => {
      const forward = explicitOriginFixtures();
      const reversed = [...forward].reverse();
      const interleaved = [
        forward[6],
        forward[3],
        forward[0],
        forward[8],
        forward[5],
        forward[1],
        forward[7],
        forward[4],
        forward[2],
      ];

      const baseline = reconcileAllSubsets(forward);
      for (const candidate of [reversed, interleaved]) {
        const reordered = reconcileAllSubsets(candidate);
        assert.deepEqual(reordered.coverage, baseline.coverage);
        for (const [key, expected] of baseline.bySubset) {
          const actual = reordered.bySubset.get(key);
          assert.ok(actual);
          assert.deepEqual(actual.merged, expected.merged);
          assert.deepEqual(actual.conflicts, expected.conflicts);
        }
      }

      // Case and punctuation variants stay distinct aliases; dropping the only
      // source for one spelling removes only that exact spelling.
      const spellingFixtures = [
        listing("agentskill.sh", "check-lint", {
          repo: REPO_MAIN,
          path: "skills/check-lint",
        }),
        listing("skills-directory", "Check-Lint", {
          repo: REPO_MAIN,
          path: "skills/check-lint",
        }),
        listing("skills.sh", "check_lint", {
          repo: REPO_MAIN,
          path: "skills/check-lint",
        }),
        listing("skillsmp", "Check-Lint", {
          repo: REPO_MAIN,
          path: "skills/check-lint",
        }),
      ];
      const spellingRun = reconcileAllSubsets(spellingFixtures);

      const withoutSkillsSh = spellingRun.bySubset.get(
        subsetKey(["agentskill.sh", "skills-directory", "skillsmp"]),
      );
      const summaryNoSh = findSummaryByOrigin(
        withoutSkillsSh.conflicts,
        REPO_MAIN,
        "skills/check-lint",
      );
      assert.equal(summaryNoSh.primaryName, "check-lint");
      assert.equal(findAlias(summaryNoSh, "check_lint"), undefined);
      assert.deepEqual(
        summaryNoSh.aliases.map((alias) => ({
          name: alias.name,
          sources: alias.sources,
          siteCount: alias.siteCount,
          listingCount: alias.listingCount,
        })),
        [
          {
            name: "Check-Lint",
            sources: ["skills-directory", "skillsmp"],
            siteCount: 2,
            listingCount: 2,
          },
        ],
      );
    },
  );
});

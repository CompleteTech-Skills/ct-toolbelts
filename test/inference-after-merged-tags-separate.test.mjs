import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { mergedSkillToListing } from "../packages/core/src/index-search-batches.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

// Synthetic fixtures only; this file exercises existing inferFields and
// mergeListings behavior without claiming real-world accuracy.

const REPO = "github.com/example-org/synthetic-skills";
const PATH_A = "skills/entry-a";
const PATH_B = "skills/entry-b";
const INCONCLUSIVE_NAME = "Routine helper";
const INCONCLUSIVE_DESCRIPTION = "Handles routine items across teams.";
const PUBLIC_OPTIONS = { mayBeSaved: true, private: false };

const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });

const makeListing = (source, listingUrl, overrides = {}) => ({
  source,
  name: INCONCLUSIVE_NAME,
  listingUrl,
  repo: REPO,
  description: INCONCLUSIVE_DESCRIPTION,
  ...overrides,
});

const buildFreshEntry = (merged) => {
  const snapshot = structuredClone(merged);
  const listing = mergedSkillToListing(merged);
  const entry = entryFromListing(listing, PUBLIC_OPTIONS);
  assert.deepEqual(
    merged,
    snapshot,
    "merged group must not be mutated when building an index entry",
  );
  return { listing, entry };
};

const runInferFresh = (entry) => {
  const fresh = structuredClone(entry);
  const snapshot = structuredClone(fresh);
  const inferred = inferFields(fresh);
  assert.deepEqual(fresh, snapshot, "inferFields must not mutate input");
  return inferred;
};

const withoutStatedCategory = (entry) => {
  const copy = structuredClone(entry);
  delete copy.category;
  return copy;
};

const findGroupByPath = (groups, path) =>
  groups.find((group) => group.origin?.path === path);

test("decisive tag from a pathless duplicate moves with that duplicate when it resolves to another folder", () => {
  const original = makeListing("alpha", "https://alpha.invalid/entry-a", {
    path: PATH_A,
    tags: ["helper"],
  });
  const duplicateBefore = makeListing("beta", "https://beta.invalid/entry", {
    tags: ["security"],
  });
  const duplicateAfter = makeListing("beta", "https://beta.invalid/entry", {
    path: PATH_B,
    tags: ["security"],
  });

  const beforeGroups = mergeListings([original, duplicateBefore]);
  assert.equal(beforeGroups.length, 1);
  assert.deepEqual(beforeGroups[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(beforeGroups[0].origin, { repo: REPO, path: PATH_A });

  const { entry: beforeEntry } = buildFreshEntry(beforeGroups[0]);
  assert.deepEqual(beforeEntry.sourceTags, ["helper", "security"]);
  const beforeInferred = runInferFresh(beforeEntry);
  assert.deepEqual(beforeInferred.category, workedOut("security"));
  assert.equal(beforeInferred.tasks, undefined);
  assert.equal(beforeInferred.useCases, undefined);

  const afterGroups = mergeListings([original, duplicateAfter]);
  assert.equal(afterGroups.length, 2);

  const groupA = findGroupByPath(afterGroups, PATH_A);
  const groupB = findGroupByPath(afterGroups, PATH_B);
  assert.ok(groupA && groupB);
  assert.deepEqual(groupA.foundOn, ["alpha"]);
  assert.deepEqual(groupB.foundOn, ["beta"]);

  const { entry: entryA } = buildFreshEntry(groupA);
  const { entry: entryB } = buildFreshEntry(groupB);
  assert.deepEqual(entryA.sourceTags, ["helper"]);
  assert.deepEqual(entryB.sourceTags, ["security"]);

  // Original entry returns to empty tasks/useCases and fallback category "other".
  const inferredA = runInferFresh(entryA);
  assert.deepEqual(inferredA.category, workedOut("other"));
  assert.equal(inferredA.tasks, undefined);
  assert.equal(inferredA.useCases, undefined);

  // Separated duplicate keeps its own decisive tag evidence.
  const inferredB = runInferFresh(entryB);
  assert.deepEqual(inferredB.category, workedOut("security"));
  assert.equal(inferredB.tasks, undefined);
  assert.equal(inferredB.useCases, undefined);
});

test("stale worked-out fields from the earlier merge are discarded when re-inferring the separated original", () => {
  const original = makeListing("alpha", "https://alpha.invalid/entry-a", {
    path: PATH_A,
    tags: ["helper"],
  });
  const duplicateAfter = makeListing("beta", "https://beta.invalid/entry", {
    path: PATH_B,
    tags: ["security"],
  });

  const afterGroups = mergeListings([original, duplicateAfter]);
  const groupA = findGroupByPath(afterGroups, PATH_A);
  assert.ok(groupA);

  const { entry: freshA } = buildFreshEntry(groupA);
  const staleEntry = {
    ...freshA,
    category: workedOut("security"),
    tasks: workedOut([{ verb: "audit", object: "stale merged artifact" }]),
    useCases: workedOut(["stale merged workflow"]),
  };

  const reInferred = runInferFresh(staleEntry);
  assert.deepEqual(reInferred.category, workedOut("other"));
  assert.equal(reInferred.tasks, undefined);
  assert.equal(reInferred.useCases, undefined);
});

test("stated category survives disagreement with a decisive tag both before and after separation", () => {
  // "communication" is a valid Category whose slug contributes 0 words to
  // categoryWords.communication, so without the stated override the duplicate's
  // "security" tag decisively guesses "security".
  const original = makeListing("alpha", "https://alpha.invalid/entry-a", {
    path: PATH_A,
    tags: ["helper"],
    categories: ["communication"],
  });
  const duplicateBefore = makeListing("beta", "https://beta.invalid/entry", {
    tags: ["security"],
  });
  const duplicateAfter = makeListing("beta", "https://beta.invalid/entry", {
    path: PATH_B,
    tags: ["security"],
  });

  const beforeGroups = mergeListings([original, duplicateBefore]);
  assert.equal(beforeGroups.length, 1);

  const { entry: beforeEntry } = buildFreshEntry(beforeGroups[0]);
  assert.deepEqual(beforeEntry.sourceTags, ["helper", "security"]);
  assert.deepEqual(beforeEntry.sourceCategories, ["communication"]);
  assert.deepEqual(beforeEntry.category, stated("communication"));

  // Explicit stated category is never replaced by the worked-out tag guess.
  const beforeWithStated = runInferFresh(beforeEntry);
  assert.deepEqual(beforeWithStated.category, stated("communication"));
  assert.equal(beforeWithStated.tasks, undefined);
  assert.equal(beforeWithStated.useCases, undefined);

  // Without the stated category field, the duplicate tag drives a disagreeing guess.
  const beforeGuessOnly = runInferFresh(withoutStatedCategory(beforeEntry));
  assert.deepEqual(beforeGuessOnly.category, workedOut("security"));
  assert.notEqual(beforeGuessOnly.category.value, beforeEntry.category.value);

  const afterGroups = mergeListings([original, duplicateAfter]);
  assert.equal(afterGroups.length, 2);

  const groupA = findGroupByPath(afterGroups, PATH_A);
  const groupB = findGroupByPath(afterGroups, PATH_B);
  assert.ok(groupA && groupB);

  const { entry: entryA } = buildFreshEntry(groupA);
  const { entry: entryB } = buildFreshEntry(groupB);

  assert.deepEqual(entryA.sourceTags, ["helper"]);
  assert.deepEqual(entryA.sourceCategories, ["communication"]);
  assert.deepEqual(entryA.category, stated("communication"));
  assert.deepEqual(runInferFresh(entryA).category, stated("communication"));
  assert.deepEqual(
    runInferFresh(withoutStatedCategory(entryA)).category,
    workedOut("other"),
  );

  assert.deepEqual(entryB.sourceTags, ["security"]);
  assert.equal(entryB.sourceCategories, undefined);
  assert.equal(entryB.category, undefined);
  assert.deepEqual(runInferFresh(entryB).category, workedOut("security"));
});

test("explicit stated fields survive separation when a refAndPath duplicate resolves to another folder", () => {
  const explicitTasks = [{ verb: "review", object: "routing notes" }];
  const explicitUseCases = ["triaging incoming items"];

  const original = makeListing("alpha", "https://alpha.invalid/entry-a", {
    path: PATH_A,
    categories: ["communication"],
  });
  const duplicateBefore = makeListing("beta", "https://beta.invalid/entry", {
    refAndPath: `main/${PATH_A}`,
    tags: ["pdf"],
  });
  const duplicateAfter = makeListing("beta", "https://beta.invalid/entry", {
    path: PATH_B,
    tags: ["pdf"],
  });

  const beforeGroups = mergeListings([original, duplicateBefore]);
  assert.equal(beforeGroups.length, 1);

  const { entry: beforeBase } = buildFreshEntry(beforeGroups[0]);
  const beforeWithExplicit = {
    ...beforeBase,
    tasks: stated(explicitTasks),
    useCases: stated(explicitUseCases),
  };

  assert.deepEqual(
    runInferFresh(beforeWithExplicit).category,
    stated("communication"),
  );
  assert.deepEqual(
    runInferFresh(beforeWithExplicit).tasks,
    stated(explicitTasks),
  );
  assert.deepEqual(
    runInferFresh(beforeWithExplicit).useCases,
    stated(explicitUseCases),
  );
  assert.deepEqual(
    runInferFresh(withoutStatedCategory(beforeBase)).category,
    workedOut("documents-and-files"),
  );

  const afterGroups = mergeListings([original, duplicateAfter]);
  assert.equal(afterGroups.length, 2);

  const groupA = findGroupByPath(afterGroups, PATH_A);
  const groupB = findGroupByPath(afterGroups, PATH_B);
  assert.ok(groupA && groupB);

  const { entry: baseA } = buildFreshEntry(groupA);
  const entryAWithExplicit = {
    ...baseA,
    tasks: stated(explicitTasks),
    useCases: stated(explicitUseCases),
  };
  const inferredA = runInferFresh(entryAWithExplicit);
  assert.deepEqual(inferredA.category, stated("communication"));
  assert.deepEqual(inferredA.tasks, stated(explicitTasks));
  assert.deepEqual(inferredA.useCases, stated(explicitUseCases));
  assert.deepEqual(
    runInferFresh(withoutStatedCategory(baseA)).category,
    workedOut("other"),
  );

  const { entry: entryB } = buildFreshEntry(groupB);
  const inferredB = runInferFresh(entryB);
  assert.deepEqual(inferredB.category, workedOut("documents-and-files"));
  assert.equal(inferredB.tasks, undefined);
  assert.equal(inferredB.useCases, undefined);
});

test("group evidence and inferred results are independent of input listing order", () => {
  const original = makeListing("alpha", "https://alpha.invalid/entry-a", {
    path: PATH_A,
    tags: ["helper"],
    categories: ["communication"],
  });
  const duplicateBefore = makeListing("beta", "https://beta.invalid/entry", {
    tags: ["security"],
  });
  const duplicateAfter = makeListing("beta", "https://beta.invalid/entry", {
    path: PATH_B,
    tags: ["security"],
  });

  const beforeForward = mergeListings([original, duplicateBefore]);
  const beforeReverse = mergeListings([duplicateBefore, original]);
  assert.deepEqual(beforeForward, beforeReverse);
  assert.deepEqual(
    runInferFresh(
      withoutStatedCategory(buildFreshEntry(beforeForward[0]).entry),
    ),
    runInferFresh(
      withoutStatedCategory(buildFreshEntry(beforeReverse[0]).entry),
    ),
  );

  const afterForward = mergeListings([original, duplicateAfter]);
  const afterReverse = mergeListings([duplicateAfter, original]);
  assert.deepEqual(afterForward, afterReverse);
  for (let index = 0; index < afterForward.length; index++) {
    assert.deepEqual(
      runInferFresh(
        withoutStatedCategory(buildFreshEntry(afterForward[index]).entry),
      ),
      runInferFresh(
        withoutStatedCategory(buildFreshEntry(afterReverse[index]).entry),
      ),
    );
  }
});

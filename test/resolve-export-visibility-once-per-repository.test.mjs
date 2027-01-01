import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function makeReadonlyFacade(map, onLookup) {
  return {
    get size() {
      return map.size;
    },
    has(key) {
      onLookup?.("has", key);
      return map.has(key);
    },
    get(key) {
      const value = map.get(key);
      onLookup?.("get", key);
      return value;
    },
    entries() {
      onLookup?.("entries", undefined);
      return map.entries();
    },
    keys() {
      return map.keys();
    },
    values() {
      return map.values();
    },
    forEach(callbackFn, thisArg) {
      map.forEach(callbackFn, thisArg);
    },
    [Symbol.iterator]() {
      return map[Symbol.iterator]();
    },
  };
}

function makeMixedEntry() {
  return {
    id: "entry-mixed-visibility",
    origin: "saved",
    name: "mixed-visibility-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "mixed-visibility-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "priv-alpha",
          repo: "github.com/org/private",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "public-check",
          repo: "github.com/org/public",
          path: "skills/public-check",
          commit: COMMIT_B,
        },
        {
          kind: "skill",
          name: "exact-precedence",
          repo: "github.com/Org/CaseRepo",
          path: "skills/exact",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "normalized-fallback",
          repo: "github.com/Org/FallbackRepo",
          path: "skills/fallback",
          commit: COMMIT_C,
        },
        {
          kind: "skill",
          name: "priv-beta",
          repo: "github.com/org/private",
          path: "skills/beta",
          commit: COMMIT_B,
        },
        {
          kind: "skill",
          name: "invalid-value",
          repo: "github.com/org/invalid",
          path: "skills/invalid",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "missing-fact",
          repo: "github.com/org/missing",
          path: "skills/missing",
          commit: COMMIT_C,
        },
        {
          kind: "tool",
          server: "addressless-server",
          tools: [
            { name: "tool_one", fingerprint: FP_1 },
            { name: "tool_two", fingerprint: FP_2 },
          ],
        },
      ],
    },
  };
}

function makeFactEntries() {
  return [
    ["github.com/org/private", "private"],
    ["github.com/org/public", "public"],
    ["github.com/Org/CaseRepo", "private"],
    ["github.com/org/caserepo", "public"],
    ["  GITHUB.COM/ORG/FALLBACKREPO  ", "private"],
    ["github.com/org/invalid", "internal"],
  ];
}

test("read-only facade, native Map, and plain record produce identical reviews in manifest order", () => {
  const entry = makeMixedEntry();
  const snapshot = structuredClone(entry);
  const entries = makeFactEntries();

  const nativeMap = new Map(entries);
  const facade = makeReadonlyFacade(new Map(entries));
  const record = Object.fromEntries(entries);

  assert.equal(facade instanceof Map, false);

  const fromMap = reviewExportPortability({
    entry,
    repositoryVisibility: nativeMap,
  });
  const fromFacade = reviewExportPortability({
    entry,
    repositoryVisibility: facade,
  });
  const fromRecord = reviewExportPortability({
    entry,
    repositoryVisibility: record,
  });

  assert.deepEqual(fromFacade, fromMap);
  assert.deepEqual(fromRecord, fromMap);

  assert.equal(fromFacade.status, "warnings");
  assert.equal(fromFacade.exported, false);
  assert.equal(fromFacade.hasWarnings, true);
  assert.equal("serialized" in fromFacade, false);
  assert.equal("belt" in fromFacade, false);
  assert.equal(Object.isFrozen(fromFacade), true);
  assert.equal(Object.isFrozen(fromFacade.warnings), true);

  assert.deepEqual(
    fromFacade.skills.map((skill) => [
      skill.name,
      skill.path,
      skill.visibility,
    ]),
    [
      ["priv-alpha", "skills/alpha", "private"],
      ["public-check", "skills/public-check", "public"],
      ["exact-precedence", "skills/exact", "private"],
      ["normalized-fallback", "skills/fallback", "private"],
      ["priv-beta", "skills/beta", "private"],
      ["invalid-value", "skills/invalid", "unknown"],
      ["missing-fact", "skills/missing", "unknown"],
    ],
  );

  assert.deepEqual(
    fromFacade.warnings.map((warning) =>
      warning.code === "non_portable_server_origin"
        ? [warning.code, warning.server, warning.originKind]
        : [warning.code, warning.skillName, warning.path],
    ),
    [
      ["private_repository_skill", "priv-alpha", "skills/alpha"],
      ["private_repository_skill", "exact-precedence", "skills/exact"],
      ["private_repository_skill", "normalized-fallback", "skills/fallback"],
      ["private_repository_skill", "priv-beta", "skills/beta"],
      ["unknown_repository_visibility", "invalid-value", "skills/invalid"],
      ["unknown_repository_visibility", "missing-fact", "skills/missing"],
      ["non_portable_server_origin", "addressless-server", "missing"],
    ],
  );

  assert.deepEqual(fromFacade.nonPortableServers[0].affectedTools, [
    "tool_one",
    "tool_two",
  ]);
  assert.deepEqual(entry, snapshot);
});

test("resolves each exact repository spelling once per review and keeps sibling warnings consistent", () => {
  const entry = makeMixedEntry();
  const backing = new Map(makeFactEntries());
  const counts = new Map();

  const facade = makeReadonlyFacade(backing, (op, key) => {
    if (op === "get") {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (key === "github.com/org/private") {
        backing.set(key, "public");
      }
    }
  });

  const firstReview = reviewExportPortability({
    entry,
    repositoryVisibility: facade,
  });

  assert.equal(counts.get("github.com/org/private"), 1);
  assert.equal(counts.get("github.com/org/public"), 1);
  assert.equal(counts.get("github.com/Org/CaseRepo"), 1);
  assert.equal(counts.get("github.com/org/invalid"), 1);

  const siblingSkills = firstReview.skills.filter(
    (skill) => skill.repo === "github.com/org/private",
  );
  assert.deepEqual(
    siblingSkills.map((skill) => [skill.name, skill.path, skill.visibility]),
    [
      ["priv-alpha", "skills/alpha", "private"],
      ["priv-beta", "skills/beta", "private"],
    ],
  );

  const siblingWarnings = firstReview.warnings.filter(
    (warning) =>
      warning.code === "private_repository_skill" &&
      warning.repo === "github.com/org/private",
  );
  assert.equal(siblingWarnings.length, 2);

  // Fresh review observes the changed fact.
  const secondReview = reviewExportPortability({
    entry,
    repositoryVisibility: facade,
  });

  const updatedSiblings = secondReview.skills.filter(
    (skill) => skill.repo === "github.com/org/private",
  );
  assert.deepEqual(
    updatedSiblings.map((skill) => [skill.name, skill.path, skill.visibility]),
    [
      ["priv-alpha", "skills/alpha", "public"],
      ["priv-beta", "skills/beta", "public"],
    ],
  );
  assert.equal(secondReview.entryRevision, firstReview.entryRevision);
});

test("distinct exact spellings are resolved independently with exact-key precedence", () => {
  const entry = {
    id: "entry-spelling-precedence",
    origin: "saved",
    name: "spelling-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "spelling-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "upper-a",
          repo: "github.com/Org/Same",
          path: "skills/upper-a",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "lower-a",
          repo: "github.com/org/same",
          path: "skills/lower-a",
          commit: COMMIT_B,
        },
        {
          kind: "skill",
          name: "upper-b",
          repo: "github.com/Org/Same",
          path: "skills/upper-b",
          commit: COMMIT_C,
        },
      ],
    },
  };

  const backing = new Map([
    ["github.com/Org/Same", "private"],
    ["github.com/org/same", "public"],
  ]);
  const getCalls = [];
  const facade = makeReadonlyFacade(backing, (op, key) => {
    if (op === "get") getCalls.push(key);
  });

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: facade,
  });

  assert.deepEqual(getCalls, ["github.com/Org/Same", "github.com/org/same"]);
  assert.deepEqual(
    review.skills.map((skill) => [skill.name, skill.visibility]),
    [
      ["upper-a", "private"],
      ["lower-a", "public"],
      ["upper-b", "private"],
    ],
  );
});

test("cancellation, entry revision, and revision verification remain unchanged", () => {
  const entry = makeMixedEntry();
  const expectedRevision = computeExportEntryRevision(entry);
  const controller = new AbortController();
  controller.abort();

  const cancelled = reviewExportPortability({
    entry,
    repositoryVisibility: makeReadonlyFacade(new Map(makeFactEntries())),
    signal: controller.signal,
  });

  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exported, false);
  assert.equal(cancelled.entryRevision, expectedRevision);
  assert.deepEqual(cancelled.warnings, []);
  assert.equal(
    verifyExportPreflightRevision(cancelled, entry).reason,
    "cancelled",
  );

  const active = reviewExportPortability({
    entry,
    repositoryVisibility: makeReadonlyFacade(new Map(makeFactEntries())),
  });
  assert.equal(active.entryRevision, expectedRevision);
  assert.equal(verifyExportPreflightRevision(active, entry).ok, true);

  const postCancelled = cancelExportPortabilityReview(active);
  assert.equal(postCancelled.status, "cancelled");
  assert.equal(postCancelled.entryRevision, expectedRevision);
  assert.equal(
    verifyExportPreflightRevision(postCancelled, entry).reason,
    "cancelled",
  );
});

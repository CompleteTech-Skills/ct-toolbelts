import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields, sameValue } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const TRACKED_FIELDS = ["category", "tasks", "useCases"];

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function roundTripThroughJson(entry) {
  const serialized = JSON.stringify(entry);
  const parsed = JSON.parse(serialized);
  return checkIndexEntry(parsed);
}

function snapshotValues(entry) {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    version: entry.version,
    kind: entry.kind.value,
    provider: entry.provider?.value,
    sources: entry.sources.value,
    sourceTags: entry.sourceTags,
    sourceCategories: entry.sourceCategories,
    private: entry.private,
    mayBeSaved: entry.mayBeSaved,
    category: entry.category?.value,
    tasks: entry.tasks?.value,
    useCases: entry.useCases?.value,
  };
}

function snapshotOrigins(entry) {
  return {
    kind: entry.kind.origin,
    provider: entry.provider?.origin,
    sources: entry.sources.origin,
    category: entry.category?.origin,
    tasks: entry.tasks?.origin,
    useCases: entry.useCases?.origin,
  };
}

function assertFieldsMatchSeparately(actual, expected, label) {
  const actualValues = snapshotValues(actual);
  const expectedValues = snapshotValues(expected);
  const actualOrigins = snapshotOrigins(actual);
  const expectedOrigins = snapshotOrigins(expected);

  for (const field of Object.keys(expectedValues)) {
    assert.equal(
      sameValue(actualValues[field], expectedValues[field]),
      true,
      `${label}: value mismatch for ${field}`,
    );
  }
  assert.deepEqual(
    actualValues.tasks,
    expectedValues.tasks,
    `${label}: task wording or order changed`,
  );
  assert.deepEqual(
    actualValues.useCases,
    expectedValues.useCases,
    `${label}: useCases wording or order changed`,
  );
  assert.deepEqual(actualOrigins, expectedOrigins, `${label}: origin mismatch`);
}

function assertNoDuplicateTasks(entry) {
  const tasks = entry.tasks?.value;
  if (!tasks) return;
  const seen = new Set();
  for (const task of tasks) {
    const key = `${task.verb}\0${task.object.toLowerCase()}`;
    assert.equal(
      seen.has(key),
      false,
      `duplicate task "${task.verb} ${task.object}" on ${entry.id}`,
    );
    seen.add(key);
  }
}

function assertNoDuplicateUseCases(entry) {
  const useCases = entry.useCases?.value;
  if (!useCases) return;
  const seen = new Set();
  for (const item of useCases) {
    const key = item.toLowerCase();
    assert.equal(
      seen.has(key),
      false,
      `duplicate use case "${item}" on ${entry.id}`,
    );
    seen.add(key);
  }
}

function reorderOptionalProperties(entry) {
  const reordered = {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    sources: entry.sources,
    private: entry.private,
    mayBeSaved: entry.mayBeSaved,
  };
  const optionalKeys = [
    "sourceCategories",
    "sourceTags",
    "useCases",
    "category",
    "tasks",
    "provider",
    "version",
    "description",
  ];
  for (const key of optionalKeys) {
    if (!Object.hasOwn(entry, key)) continue;
    if (key === "tasks" && entry.tasks) {
      reordered.tasks = {
        origin: entry.tasks.origin,
        value: entry.tasks.value.map((task) => ({
          object: task.object,
          verb: task.verb,
        })),
      };
    } else if (
      entry[key] !== null &&
      typeof entry[key] === "object" &&
      !Array.isArray(entry[key]) &&
      Object.hasOwn(entry[key], "value") &&
      Object.hasOwn(entry[key], "origin")
    ) {
      reordered[key] = {
        origin: entry[key].origin,
        value: entry[key].value,
      };
    } else {
      reordered[key] = entry[key];
    }
  }
  return reordered;
}

function buildFixtures() {
  return [
    {
      id: 'skill:["repo","example/skills","skills/audit-security"]',
      name: "Security audit helper",
      description:
        "Audits repository permissions and secrets. Use this skill when reviewing contributor access.",
      version: "1.2.0",
      kind: marked("skill"),
      tasks: marked([{ verb: "review", object: "Exact Stated Permissions" }]),
      provider: marked("example-org"),
      sources: marked(["synthetic-fixture"]),
      sourceTags: ["security", "audit"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'tool:["npm","@example/pdf-tools","convert_pdf"]',
      name: "PDF converter",
      description:
        "Converts PDF documents into plain text. Use when extracting searchable text from scans.",
      kind: marked("tool"),
      useCases: marked(["archiving scanned receipts with exact wording"]),
      sources: marked(["synthetic-fixture"]),
      sourceCategories: ["documents"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'tool:["npm","@example/test-suite","verify_build"]',
      name: "verify-regression-suite",
      description:
        "Checks regression coverage before release. Use when validating pull requests.",
      kind: marked("tool"),
      category: marked("testing-and-quality"),
      tasks: marked([{ verb: "check", object: "Regression Coverage" }]),
      useCases: marked(["validating pull requests before tagging"]),
      sources: marked(["synthetic-fixture"]),
      sourceTags: ["testing", "quality"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'belt:["repo","example/belts","belts/budget-review"]',
      name: "Monthly budget belt",
      description:
        "Compares invoices against department budgets. Use when closing monthly accounting books.",
      kind: marked("belt"),
      category: marked("business-and-finance"),
      sources: marked(["synthetic-fixture"]),
      sourceTags: ["finance", "invoice"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'belt:["repo","example/belts","belts/release-notes"]',
      name: "draft-release-notes",
      description: "Drafts concise release notes from changelog summaries.",
      kind: marked("belt"),
      sources: marked(["synthetic-fixture"]),
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'skill:["repo","example/skills","skills/ambiguous-tie"]',
      name: "security testing helper",
      description: "Handles routine checks for the workspace.",
      kind: marked("skill"),
      sources: marked(["synthetic-fixture"]),
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'tool:["npm","@example/explicit-other","misc_util"]',
      name: "PDF security analyzer",
      description:
        "Analyzes PDF documents for security vulnerabilities. Use when inspecting uploaded reports.",
      kind: marked("tool"),
      category: marked("other"),
      sources: marked(["synthetic-fixture"]),
      sourceTags: ["security", "pdf"],
      sourceCategories: ["other"],
      private: false,
      mayBeSaved: true,
    },
  ];
}

test("inferred fields stay separated from stated evidence across JSON and checkIndexEntry round trips", () => {
  const originals = deepFreeze(buildFixtures());
  const originalSnapshot = structuredClone(originals);

  for (const original of originals) {
    const validatedOriginal = checkIndexEntry(original);
    const passOne = inferFields(validatedOriginal);
    const reloadedOne = roundTripThroughJson(passOne);
    const passTwo = inferFields(reloadedOne);
    const reloadedTwo = roundTripThroughJson(passTwo);

    assert.deepEqual(original, originalSnapshot[originals.indexOf(original)]);
    assertFieldsMatchSeparately(passTwo, passOne, `${original.id} pass2`);
    assertFieldsMatchSeparately(
      reloadedTwo,
      reloadedOne,
      `${original.id} reload2`,
    );
    assertFieldsMatchSeparately(
      reloadedTwo,
      passOne,
      `${original.id} reload2-vs-pass1`,
    );

    assertNoDuplicateTasks(reloadedOne);
    assertNoDuplicateTasks(reloadedTwo);
    assertNoDuplicateUseCases(reloadedOne);
    assertNoDuplicateUseCases(reloadedTwo);

    for (const field of TRACKED_FIELDS) {
      if (original[field]?.origin === "stated") {
        assert.equal(
          reloadedOne[field]?.origin,
          "stated",
          `${original.id}.${field} lost stated origin on pass 1`,
        );
        assert.equal(
          reloadedTwo[field]?.origin,
          "stated",
          `${original.id}.${field} lost stated origin on pass 2`,
        );
        assert.deepEqual(
          reloadedOne[field]?.value,
          original[field].value,
          `${original.id}.${field} wording changed on pass 1`,
        );
        assert.deepEqual(
          reloadedTwo[field]?.value,
          original[field].value,
          `${original.id}.${field} wording changed on pass 2`,
        );
      } else {
        assert.equal(
          reloadedTwo[field]?.origin,
          reloadedOne[field]?.origin,
          `${original.id}.${field} origin changed across round trip`,
        );
        if (reloadedOne[field] !== undefined) {
          assert.equal(
            reloadedOne[field].origin,
            "worked-out",
            `${original.id}.${field} must be marked worked-out on pass 1`,
          );
          assert.equal(
            reloadedTwo[field].origin,
            "worked-out",
            `${original.id}.${field} must not be promoted to stated on pass 2`,
          );
        }
      }
    }
  }

  // Ambiguous tie remains unclassified ("other" worked-out) with empty tasks/useCases.
  const ambiguous = roundTripThroughJson(
    inferFields(roundTripThroughJson(inferFields(originals[5]))),
  );
  assert.equal(ambiguous.category?.value, "other");
  assert.equal(ambiguous.category?.origin, "worked-out");
  assert.equal(ambiguous.tasks, undefined);
  assert.equal(ambiguous.useCases, undefined);

  // Explicit "other" category stays stated and is never replaced by inferred category.
  const explicitOther = roundTripThroughJson(
    inferFields(roundTripThroughJson(inferFields(originals[6]))),
  );
  assert.equal(explicitOther.category?.value, "other");
  assert.equal(explicitOther.category?.origin, "stated");
  assert.equal(explicitOther.tasks?.origin, "worked-out");
  assert.equal(explicitOther.useCases?.origin, "worked-out");
});

test("reordered optional properties produce identical values and origins across round trips", () => {
  for (const original of buildFixtures()) {
    const reordered = reorderOptionalProperties(original);
    assert.notDeepEqual(Object.keys(reordered), Object.keys(original));

    const fromOriginal = roundTripThroughJson(
      inferFields(roundTripThroughJson(inferFields(checkIndexEntry(original)))),
    );
    const fromReordered = roundTripThroughJson(
      inferFields(
        roundTripThroughJson(inferFields(checkIndexEntry(reordered))),
      ),
    );

    assertFieldsMatchSeparately(
      fromReordered,
      fromOriginal,
      `${original.id} reordered`,
    );
    assertNoDuplicateTasks(fromReordered);
    assertNoDuplicateUseCases(fromReordered);
  }
});

test("second pass replaces prior worked-out guesses instead of promoting them to stated evidence", () => {
  const guessed = deepFreeze({
    id: 'belt:["repo","example/belts","belts/stale-guess"]',
    name: "Routine workspace helper",
    description: "Handles general items in a workspace.",
    kind: marked("belt"),
    category: marked("security", "worked-out"),
    tasks: marked(
      [{ verb: "audit", object: "firewall policies" }],
      "worked-out",
    ),
    useCases: marked(["responding to incidents"], "worked-out"),
    sources: marked(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
  });

  const validated = roundTripThroughJson(guessed);
  const passOne = inferFields(validated);
  const reloadedOne = roundTripThroughJson(passOne);
  const passTwo = inferFields(reloadedOne);
  const reloadedTwo = roundTripThroughJson(passTwo);

  assert.equal(reloadedOne.category?.value, "other");
  assert.equal(reloadedOne.category?.origin, "worked-out");
  assert.equal(reloadedOne.tasks, undefined);
  assert.equal(reloadedOne.useCases, undefined);
  assertFieldsMatchSeparately(reloadedTwo, reloadedOne, "stale-guess");
});

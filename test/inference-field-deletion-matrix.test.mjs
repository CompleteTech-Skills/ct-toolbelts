import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const fields = ["category", "tasks", "useCases"];

const listings = [
  {
    id: "strong-security-cue",
    entry: {
      id: "skill:strong-security-cue",
      name: "Credential audit helper",
      description:
        "Audits credentials for exposed secrets. Use this skill when checking a deployment before release.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-matrix"], origin: "stated" },
      sourceTags: ["security"],
      private: false,
      mayBeSaved: true,
    },
    expected: {
      category: "security",
      tasks: [{ verb: "audit", object: "credentials for exposed secrets" }],
      useCases: ["checking a deployment before release"],
    },
  },
  {
    id: "conflicting-category-cues",
    entry: {
      id: "skill:conflicting-category-cues",
      name: "Cloud test dashboard",
      description: "Tests server deployments and reports service quality.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-matrix"], origin: "stated" },
      sourceTags: ["security", "testing"],
      private: false,
      mayBeSaved: true,
    },
    expected: { category: "testing-and-quality" },
  },
  {
    id: "no-dependable-task",
    entry: {
      id: "skill:no-dependable-task",
      name: "General workflow helper",
      description: "A compact helper for occasional everyday workflows.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-matrix"], origin: "stated" },
      sourceTags: ["miscellaneous"],
      private: false,
      mayBeSaved: true,
    },
    expected: {
      category: "other",
      tasks: [{ verb: "check", object: "everyday workflows" }],
      useCases: ["reviewing everyday workflows"],
    },
  },
];

function subsets() {
  return Array.from({ length: 1 << fields.length }, (_, mask) =>
    fields.filter((_, index) => mask & (1 << index)),
  );
}

function statedValue(field, listingIndex) {
  if (field === "category") return "business-and-finance";
  if (field === "tasks")
    return [{ verb: "write", object: `stated task ${listingIndex}` }];
  return [`stated use case ${listingIndex}`];
}

function markedEntry(listing, listingIndex) {
  const entry = structuredClone(listing.entry);
  for (const field of fields)
    entry[field] = {
      value: statedValue(field, listingIndex),
      origin: "stated",
    };
  return entry;
}

test("each stated-field deletion subset preserves source data and provenance", () => {
  for (const [listingIndex, listing] of listings.entries()) {
    const original = markedEntry(listing, listingIndex);
    const originalSnapshot = structuredClone(original);

    for (const deletedFields of subsets()) {
      const input = structuredClone(original);
      for (const field of deletedFields) delete input[field];
      const inputSnapshot = structuredClone(input);
      const inferred = inferFields(input);

      assert.deepEqual(
        input,
        inputSnapshot,
        `${listing.id}: input is unchanged`,
      );
      for (const key of [
        "name",
        "description",
        "sourceTags",
        "kind",
        "sources",
      ])
        assert.deepEqual(
          inferred[key],
          original[key],
          `${listing.id}: preserves ${key}`,
        );

      for (const field of fields) {
        if (!deletedFields.includes(field)) {
          assert.deepEqual(
            inferred[field],
            original[field],
            `${listing.id}: preserves stated ${field}`,
          );
          continue;
        }

        const expected = listing.expected[field];
        const actual = inferred[field]?.value;
        const abstains =
          listing.id === "no-dependable-task" && field !== "category";
        if (abstains) {
          assert.equal(
            actual,
            undefined,
            `${listing.id}: abstains on ${field}`,
          );
        } else if (expected === undefined) {
          if (actual !== undefined)
            assert.equal(
              inferred[field].origin,
              "worked-out",
              `${listing.id}: marks inferred ${field}`,
            );
        } else {
          assert.deepEqual(
            actual,
            expected,
            `${listing.id}: inferred ${field}`,
          );
          assert.equal(
            inferred[field].origin,
            "worked-out",
            `${listing.id}: marks ${field} provenance`,
          );
        }
      }
    }

    assert.deepEqual(
      original,
      originalSnapshot,
      `${listing.id}: original stays unchanged`,
    );
  }
});

test("measurement counts deleted labels and abstentions separately from unlabelled fields", () => {
  const examples = [];
  const expectedCounts = Object.fromEntries(
    fields.map((field) => [
      field,
      { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    ]),
  );

  for (const [listingIndex, listing] of listings.entries()) {
    for (const deletedFields of subsets()) {
      const entry = markedEntry(listing, listingIndex);
      for (const field of deletedFields) delete entry[field];
      const labels = {};
      for (const field of fields) {
        if (!deletedFields.includes(field)) {
          expectedCounts[field].unlabelled++;
        } else if (listing.expected[field] === undefined) {
          expectedCounts[field].unlabelled++;
        } else {
          labels[field] = listing.expected[field];
          const inferred = inferFields(structuredClone(entry))[field]?.value;
          if (inferred === undefined) expectedCounts[field].leftEmpty++;
          else if (
            JSON.stringify(inferred) === JSON.stringify(listing.expected[field])
          )
            expectedCounts[field].correct++;
          else expectedCounts[field].wrong++;
        }
      }
      examples.push({ entry, ...labels });
    }
  }

  assert.deepEqual(measureInference(examples), expectedCounts);
  assert.ok(expectedCounts.tasks.leftEmpty > 0);
  assert.ok(expectedCounts.tasks.unlabelled > 0);
  assert.notEqual(
    expectedCounts.tasks.leftEmpty,
    expectedCounts.tasks.unlabelled,
  );
});

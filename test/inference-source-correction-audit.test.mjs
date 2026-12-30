import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceSourceCorrections } from "../packages/core/src/inference-source-correction-audit.ts";

const makeEntry = (id, name, overrides = {}) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-snapshot"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const emptyBucket = () => ({ count: 0, listingIds: [] });

test("empty input returns zeroed report without claiming human validation", () => {
  const report = auditInferenceSourceCorrections([]);
  assert.deepEqual(report, {
    pairedListings: 0,
    evaluatedListings: 0,
    excludedIdentityChanges: [],
    fields: {
      category: {
        agreements: emptyBucket(),
        disagreements: emptyBucket(),
        abstentions: emptyBucket(),
        lackingEvidence: emptyBucket(),
        previouslyStated: emptyBucket(),
      },
      tasks: {
        agreements: emptyBucket(),
        disagreements: emptyBucket(),
        abstentions: emptyBucket(),
        lackingEvidence: emptyBucket(),
        previouslyStated: emptyBucket(),
      },
      useCases: {
        agreements: emptyBucket(),
        disagreements: emptyBucket(),
        abstentions: emptyBucket(),
        lackingEvidence: emptyBucket(),
        previouslyStated: emptyBucket(),
      },
    },
    validationBasis: "supplied-snapshot-pairs-only",
  });
});

test("compares newly inferred fields against later stated labels only and reports IDs separately", () => {
  const pairs = [
    // All three inferred correctly against later stated labels
    {
      before: makeEntry("skill:pdf", "PDF text converter", {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
      }),
      after: makeEntry("skill:pdf", "PDF text converter", {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
        category: { value: "documents-and-files", origin: "stated" },
        tasks: {
          value: [{ verb: "convert", object: "a PDF to text" }],
          origin: "stated",
        },
        useCases: {
          value: ["extracting searchable text"],
          origin: "stated",
        },
      }),
    },
    // Category disagrees, tasks abstains (no verb pattern), useCases lacks evidence in later snapshot
    {
      before: makeEntry("skill:ambig", "Cloud test dashboard", {
        description: "Tests server deployments and reports service quality.",
      }),
      after: makeEntry("skill:ambig", "Cloud test dashboard", {
        description: "Tests server deployments and reports service quality.",
        category: { value: "testing-and-quality", origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "service quality" }],
          origin: "stated",
        },
      }),
    },
    // Inference runs on earlier snapshot ONLY: later description/tags must not be used for inference
    {
      before: makeEntry("skill:earlier-only", "Helpful skill"),
      after: makeEntry("skill:earlier-only", "Helpful skill", {
        description:
          "Scans dependencies for vulnerabilities. Use this skill when auditing packages.",
        sourceTags: ["security"],
        category: { value: "security", origin: "stated" },
        tasks: {
          value: [{ verb: "scan", object: "dependencies for vulnerabilities" }],
          origin: "stated",
        },
        useCases: {
          value: ["auditing packages"],
          origin: "stated",
        },
      }),
    },
    // Worked-out values in the later snapshot are NOT explicitly stated labels
    {
      before: makeEntry("skill:later-worked-out", "Invoice checker", {
        description:
          "Checks invoice totals. Use this skill when reviewing expense reports.",
      }),
      after: makeEntry("skill:later-worked-out", "Invoice checker", {
        description:
          "Checks invoice totals. Use this skill when reviewing expense reports.",
        category: { value: "business-and-finance", origin: "worked-out" },
        tasks: {
          value: [{ verb: "check", object: "invoice totals" }],
          origin: "worked-out",
        },
        useCases: {
          value: ["reviewing expense reports"],
          origin: "worked-out",
        },
      }),
    },
  ];

  const snapshotCopy = structuredClone(pairs);
  const report = auditInferenceSourceCorrections(pairs);

  assert.deepEqual(pairs, snapshotCopy);
  assert.equal(report.pairedListings, 4);
  assert.equal(report.evaluatedListings, 4);
  assert.deepEqual(report.excludedIdentityChanges, []);
  assert.equal(report.validationBasis, "supplied-snapshot-pairs-only");

  assert.deepEqual(report.fields.category, {
    agreements: { count: 1, listingIds: ["skill:pdf"] },
    disagreements: {
      count: 2,
      listingIds: ["skill:ambig", "skill:earlier-only"],
    },
    abstentions: emptyBucket(),
    lackingEvidence: { count: 1, listingIds: ["skill:later-worked-out"] },
    previouslyStated: emptyBucket(),
  });

  assert.deepEqual(report.fields.tasks, {
    agreements: { count: 1, listingIds: ["skill:pdf"] },
    disagreements: emptyBucket(),
    abstentions: {
      count: 2,
      listingIds: ["skill:ambig", "skill:earlier-only"],
    },
    lackingEvidence: { count: 1, listingIds: ["skill:later-worked-out"] },
    previouslyStated: emptyBucket(),
  });

  assert.deepEqual(report.fields.useCases, {
    agreements: { count: 1, listingIds: ["skill:pdf"] },
    disagreements: emptyBucket(),
    abstentions: { count: 1, listingIds: ["skill:earlier-only"] },
    lackingEvidence: {
      count: 2,
      listingIds: ["skill:ambig", "skill:later-worked-out"],
    },
    previouslyStated: emptyBucket(),
  });
});

test("excludes changed identities and tracks them separately", () => {
  const pairs = [
    {
      before: makeEntry("skill:old-id", "CSV helper", {
        description: "Summarizes sales data from a CSV file.",
      }),
      after: makeEntry("skill:new-id", "CSV helper", {
        description: "Summarizes sales data from a CSV file.",
        category: { value: "data-and-analysis", origin: "stated" },
        tasks: {
          value: [{ verb: "summarize", object: "sales data from a CSV file" }],
          origin: "stated",
        },
      }),
    },
    {
      before: makeEntry("skill:same", "CSV helper", {
        description: "Summarizes sales data from a CSV file.",
      }),
      after: makeEntry("skill:same", "CSV helper", {
        description: "Summarizes sales data from a CSV file.",
        category: { value: "data-and-analysis", origin: "stated" },
      }),
    },
  ];

  const report = auditInferenceSourceCorrections(pairs);
  assert.equal(report.pairedListings, 2);
  assert.equal(report.evaluatedListings, 1);
  assert.deepEqual(report.excludedIdentityChanges, [
    {
      beforeId: "skill:old-id",
      afterId: "skill:new-id",
      reason: "identity-changed",
    },
  ]);
  assert.deepEqual(report.fields.category.agreements, {
    count: 1,
    listingIds: ["skill:same"],
  });
  assert.deepEqual(report.fields.tasks.lackingEvidence, {
    count: 1,
    listingIds: ["skill:same"],
  });
});

test("does not count previously stated values as predictions, while still evaluating previously worked-out values", () => {
  const pairs = [
    {
      before: makeEntry("skill:prev-stated", "PDF converter", {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
        category: { value: "documents-and-files", origin: "stated" },
        tasks: {
          value: [{ verb: "convert", object: "a PDF to text" }],
          origin: "stated",
        },
        useCases: {
          value: ["extracting searchable text"],
          origin: "stated",
        },
      }),
      after: makeEntry("skill:prev-stated", "PDF converter", {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
        category: { value: "security", origin: "stated" },
        tasks: {
          value: [{ verb: "convert", object: "a PDF to text" }],
          origin: "stated",
        },
      }),
    },
    {
      before: makeEntry("skill:prev-worked-out", "PDF converter", {
        description: "Converts a PDF to text.",
        category: { value: "security", origin: "worked-out" },
      }),
      after: makeEntry("skill:prev-worked-out", "PDF converter", {
        description: "Converts a PDF to text.",
        category: { value: "documents-and-files", origin: "stated" },
      }),
    },
  ];

  const report = auditInferenceSourceCorrections(pairs);
  assert.equal(report.evaluatedListings, 2);

  // prev-stated must not appear in agreements/disagreements/abstentions/lackingEvidence
  assert.deepEqual(report.fields.category.previouslyStated, {
    count: 1,
    listingIds: ["skill:prev-stated"],
  });
  assert.deepEqual(report.fields.category.agreements, {
    count: 1,
    listingIds: ["skill:prev-worked-out"],
  });
  assert.deepEqual(report.fields.category.disagreements, emptyBucket());
  assert.deepEqual(report.fields.category.abstentions, emptyBucket());
  assert.deepEqual(report.fields.category.lackingEvidence, emptyBucket());

  assert.deepEqual(report.fields.tasks.previouslyStated, {
    count: 1,
    listingIds: ["skill:prev-stated"],
  });
  assert.deepEqual(report.fields.tasks.lackingEvidence, {
    count: 1,
    listingIds: ["skill:prev-worked-out"],
  });

  assert.deepEqual(report.fields.useCases.previouslyStated, {
    count: 1,
    listingIds: ["skill:prev-stated"],
  });
  assert.deepEqual(report.fields.useCases.lackingEvidence, {
    count: 1,
    listingIds: ["skill:prev-worked-out"],
  });
});

test("handles partial updates, changed task order, and missing labels", () => {
  const pairs = [
    // Two tasks inferred in one order, stated in the reverse order -> agreement
    {
      before: makeEntry("skill:task-order", "Document processor", {
        description:
          "Converts a PDF to text. Extracts searchable content. Use this skill when indexing documents. Use this skill when archiving records.",
      }),
      after: makeEntry("skill:task-order", "Document processor", {
        description:
          "Converts a PDF to text. Extracts searchable content. Use this skill when indexing documents. Use this skill when archiving records.",
        tasks: {
          value: [
            { verb: "extract", object: "searchable content" },
            { verb: "convert", object: "a PDF to text" },
          ],
          origin: "stated",
        },
        useCases: {
          value: ["archiving records", "indexing documents"],
          origin: "stated",
        },
      }),
    },
    // Partial update: category already stated before, tasks supplied later, useCases missing in both
    {
      before: makeEntry("skill:partial", "Release notes writer", {
        description: "Drafts release notes for a software build.",
        category: { value: "writing-and-content", origin: "stated" },
      }),
      after: makeEntry("skill:partial", "Release notes writer", {
        description: "Drafts release notes for a software build.",
        category: { value: "writing-and-content", origin: "stated" },
        tasks: {
          value: [
            { verb: "draft", object: "release notes for a software build" },
          ],
          origin: "stated",
        },
      }),
    },
    // Missing labels in both snapshots
    {
      before: makeEntry("skill:missing-labels", "Image resize tool", {
        description: "Resizes product images for a catalog.",
      }),
      after: makeEntry("skill:missing-labels", "Image resize tool", {
        description: "Resizes product images for a catalog.",
      }),
    },
  ];

  const report = auditInferenceSourceCorrections(pairs);
  assert.equal(report.pairedListings, 3);
  assert.equal(report.evaluatedListings, 3);

  assert.deepEqual(report.fields.category, {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: {
      count: 2,
      listingIds: ["skill:task-order", "skill:missing-labels"],
    },
    previouslyStated: {
      count: 1,
      listingIds: ["skill:partial"],
    },
  });

  assert.deepEqual(report.fields.tasks, {
    agreements: {
      count: 2,
      listingIds: ["skill:task-order", "skill:partial"],
    },
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: {
      count: 1,
      listingIds: ["skill:missing-labels"],
    },
    previouslyStated: emptyBucket(),
  });

  assert.deepEqual(report.fields.useCases, {
    agreements: {
      count: 1,
      listingIds: ["skill:task-order"],
    },
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: {
      count: 2,
      listingIds: ["skill:partial", "skill:missing-labels"],
    },
    previouslyStated: emptyBucket(),
  });

  // Invariant: for every field, all buckets sum to evaluatedListings
  for (const field of ["category", "tasks", "useCases"]) {
    const f = report.fields[field];
    const total =
      f.agreements.count +
      f.disagreements.count +
      f.abstentions.count +
      f.lackingEvidence.count +
      f.previouslyStated.count;
    assert.equal(total, report.evaluatedListings, `${field} bucket sum`);
  }
});

test("treats duplicate task mismatches as disagreements rather than set equality", () => {
  const pairs = [
    {
      before: makeEntry("skill:dup-tasks", "PDF converter", {
        description: "Converts a PDF to text.",
      }),
      after: makeEntry("skill:dup-tasks", "PDF converter", {
        description: "Converts a PDF to text.",
        tasks: {
          value: [
            { verb: "convert", object: "a PDF to text" },
            { verb: "convert", object: "a PDF to text" },
          ],
          origin: "stated",
        },
      }),
    },
  ];

  const report = auditInferenceSourceCorrections(pairs);
  assert.deepEqual(report.fields.tasks.disagreements, {
    count: 1,
    listingIds: ["skill:dup-tasks"],
  });
  assert.deepEqual(report.fields.tasks.agreements, emptyBucket());
});

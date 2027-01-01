import assert from "node:assert/strict";
import test from "node:test";
import { measureInferenceInputFieldAgreement } from "../packages/core/src/inference-input-field-agreement.ts";

const entry = (id, name, fields = {}) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...fields,
});

test("only labelled listings with two informative fields enter the conflict rate", () => {
  const report = measureInferenceInputFieldAgreement([
    {
      entry: entry("unanimous", "Cloud", {
        description: "Deploy servers.",
        sourceTags: ["hosting"],
      }),
      label: "infrastructure",
    },
    {
      entry: entry("two", "Calendar", {
        description: "Email customers about a meeting.",
        sourceTags: ["helper"],
      }),
      label: "communication",
    },
    {
      entry: entry("one", "Helper", { sourceTags: ["csv"] }),
      label: "data-and-analysis",
    },
    {
      entry: entry("none", "Helper", {
        description: "A handy tool.",
        sourceTags: ["agent"],
      }),
      label: "other",
    },
    { entry: entry("missing", "Cloud", { sourceTags: ["email"] }) },
    {
      entry: entry("split", "Cloud", { description: "Schedule a meeting." }),
      label: "infrastructure",
    },
  ]);

  assert.equal(report.validationBasis, "caller-supplied-labels-only");
  assert.equal(report.labelled, 5);
  assert.deepEqual(report.unlabelledIds, ["missing"]);
  assert.deepEqual(report.conflictFrequency, {
    conflicts: 1,
    comparable: 3,
    rate: 1 / 3,
  });
  assert.deepEqual(
    report.agreement.map((row) => row.id),
    ["unanimous", "two"],
  );
  assert.deepEqual(report.agreement[0].isolated, {
    name: "infrastructure",
    description: "infrastructure",
    tags: "infrastructure",
  });
  assert.deepEqual(report.singleInformative[0].isolated, {
    name: "other",
    tags: "data-and-analysis",
  });
  assert.deepEqual(report.allAbstained, [
    {
      id: "none",
      label: "other",
      isolated: { name: "other", description: "other", tags: "other" },
      combined: { value: "other", origin: "worked-out" },
    },
  ]);
  assert.deepEqual(report.conflicts.abstains[0].isolated, {
    name: "infrastructure",
    description: "communication",
  });
});

test("rejects a repeated conflict alongside an agreement with the same display name", () => {
  const conflict = {
    entry: entry("a", "Cloud", { sourceTags: ["email"] }),
    label: "infrastructure",
  };
  const agreement = {
    entry: entry("b", "Cloud", { sourceTags: ["hosting"] }),
    label: "infrastructure",
  };

  const report = measureInferenceInputFieldAgreement([conflict, agreement]);
  assert.deepEqual(report.conflictFrequency, {
    conflicts: 1,
    comparable: 2,
    rate: 1 / 2,
  });
  assert.throws(
    () =>
      measureInferenceInputFieldAgreement([
        conflict,
        agreement,
        structuredClone(conflict),
      ]),
    { name: "TypeError", message: "duplicate listing IDs: a" },
  );
});

test("reports each duplicate ID once across labelled and unlabelled listings", () => {
  assert.throws(
    () =>
      measureInferenceInputFieldAgreement([
        { entry: entry("b", "Cloud") },
        { entry: entry("b", "Calendar"), label: "communication" },
        { entry: entry("a", "PDF") },
        { entry: entry("a", "Helper") },
        { entry: entry("a", "Helper") },
      ]),
    { name: "TypeError", message: "duplicate listing IDs: a, b" },
  );
});

test("partitions conflicts by the combined rules even when two fields lose to one", () => {
  const report = measureInferenceInputFieldAgreement([
    {
      entry: entry("minority", "Cloud", {
        description: "Deploy servers.",
        sourceTags: ["email", "chat", "meeting"],
      }),
      label: "communication",
    },
    {
      entry: entry("tie", "Cloud", {
        sourceTags: ["email", "email"],
        category: { value: "communication", origin: "worked-out" },
      }),
      label: "other",
    },
    {
      entry: entry("three-way", "Cloud server", {
        description: "Email a customer.",
        sourceCategories: ["design"],
      }),
      label: "design-and-media",
    },
  ]);

  assert.deepEqual(report.conflictFrequency, {
    conflicts: 3,
    comparable: 3,
    rate: 1,
  });
  assert.deepEqual(report.conflicts, {
    agrees: [
      {
        id: "minority",
        label: "communication",
        isolated: {
          name: "infrastructure",
          description: "infrastructure",
          tags: "communication",
        },
        combined: { value: "communication", origin: "worked-out" },
      },
    ],
    abstains: [
      {
        id: "tie",
        label: "other",
        isolated: { name: "infrastructure", tags: "communication" },
        combined: { value: "other", origin: "worked-out" },
      },
    ],
    different: [
      {
        id: "three-way",
        label: "design-and-media",
        isolated: {
          name: "infrastructure",
          description: "communication",
          tags: "design-and-media",
        },
        combined: { value: "infrastructure", origin: "worked-out" },
      },
    ],
  });
});

test("a stated category survives the combined run without influencing isolated fields", () => {
  const cases = [
    {
      entry: entry("stated", "Calendar", {
        description: "Analyze CSV totals.",
        sourceTags: ["cloud"],
        sourceCategories: ["server"],
        category: { value: "research-and-search", origin: "stated" },
      }),
      label: "research-and-search",
    },
  ];
  const before = structuredClone(cases);
  const report = measureInferenceInputFieldAgreement(cases);
  assert.deepEqual(report.conflicts.agrees, [
    {
      id: "stated",
      label: "research-and-search",
      isolated: {
        name: "communication",
        description: "data-and-analysis",
        tags: "infrastructure",
      },
      combined: before[0].entry.category,
    },
  ]);
  assert.deepEqual(cases, before);
  assert.equal(JSON.stringify(report).includes("Analyze CSV totals."), false);
});

test("no comparable evidence gives an undefined rate represented by null", () => {
  for (const cases of [
    [],
    [{ entry: entry("solo", "PDF"), label: "documents-and-files" }],
  ]) {
    const report = measureInferenceInputFieldAgreement(cases);
    assert.deepEqual(report.conflictFrequency, {
      conflicts: 0,
      comparable: 0,
      rate: null,
    });
  }
});

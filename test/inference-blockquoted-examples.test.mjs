import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  MAX_INFERRED_USE_CASES,
  inferFields,
  inferUseCasesWithoutCutoff,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

function makeEntry(id, description, overrides = {}) {
  return checkIndexEntry({
    id,
    name: "notes-helper",
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-blockquoted-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  });
}

test("abstains on blockquoted and nested-quote examples and resumes on ordinary paragraphs", () => {
  const description = [
    "> Use when copying someone else's instructions.",
    ">",
    "> Use this skill when deleting archives.",
    ">> Use when rotating keys.",
    "> > Use when rewriting history.",
    "   > Use when indented up to three spaces.",
    "",
    "Use when auditing local notes.",
  ].join("\n");

  assert.deepEqual(inferUseCasesWithoutCutoff(description), [
    "auditing local notes",
  ]);

  const entry = makeEntry("skill:blockquote-basic", description);
  const inferred = inferFields(entry);
  assert.equal(inferred.description, description);
  assert.deepEqual(inferred.useCases, {
    value: ["auditing local notes"],
    origin: "worked-out",
  });
  assert.doesNotThrow(() => checkIndexEntry(inferred));
});

test("quoted examples do not consume any of the five inferred use-case slots", () => {
  const description = [
    "> Use when quoted one.",
    "> Use when quoted two.",
    "> Use when quoted three.",
    "> Use when quoted four.",
    "> Use when quoted five.",
    "",
    "Use when checking headers.",
    "Use when verifying links.",
    "Use when validating dates.",
    "Use when listing warnings.",
    "Use when exporting reports.",
    "Use when archiving logs.",
  ].join("\n");

  const expected = [
    "checking headers",
    "verifying links",
    "validating dates",
    "listing warnings",
    "exporting reports",
  ];
  assert.equal(expected.length, MAX_INFERRED_USE_CASES);
  assert.deepEqual(inferUseCasesWithoutCutoff(description), expected);

  const inferred = inferFields(
    makeEntry("skill:blockquote-slots", description),
  );
  assert.equal(inferred.description, description);
  assert.deepEqual(inferred.useCases, {
    value: expected,
    origin: "worked-out",
  });
});

test("quoted boundaries do not continue split cues in either direction", () => {
  const splitCases = [
    "Use\n> when copying files.",
    "Use this\n> skill when copying files.",
    "Use this skill\n> when copying files.",
    "Use\n> quoted note.\nwhen checking configs.",
    "Use when\n> quoted note.\nchecking configs.",
    "> Use when\nchecking configs.",
    "> Use\nwhen checking configs.",
    "> Use this skill\r\nwhen checking configs.",
    "Use\r\n> quoted line.\r\nwhen checking configs.",
  ];

  for (const description of splitCases) {
    assert.equal(
      inferUseCasesWithoutCutoff(description),
      undefined,
      description,
    );
    const inferred = inferFields(
      makeEntry("skill:blockquote-split", description),
    );
    assert.equal(inferred.description, description);
    assert.equal(inferred.useCases, undefined, description);
  }
});

test("keeps greater-than comparisons in ordinary text", () => {
  const description = [
    "Use when latency > 500ms.",
    "> Use when error rate > 50%.",
    "Use this skill when retry count > 3.",
  ].join("\n");

  const expected = ["latency > 500ms", "retry count > 3"];
  assert.deepEqual(inferUseCasesWithoutCutoff(description), expected);

  const inferred = inferFields(makeEntry("skill:blockquote-gt", description));
  assert.equal(inferred.description, description);
  assert.deepEqual(inferred.useCases, {
    value: expected,
    origin: "worked-out",
  });
});

test("handles CRLF, blank lines, negation, repeated conditions, and stated use cases", () => {
  const crlfDescription = [
    "Do not use when skipping review.",
    "",
    "> Use when copying quoted rules.",
    ">",
    "> > Use when deleting backups.",
    "",
    "Use when auditing exports.",
    "Use when auditing exports.",
    "",
    "Use when reviewing logs.",
  ].join("\r\n");

  assert.deepEqual(inferUseCasesWithoutCutoff(crlfDescription), [
    "auditing exports",
    "reviewing logs",
  ]);

  const inferred = inferFields(
    makeEntry("skill:blockquote-crlf", crlfDescription),
  );
  assert.equal(inferred.description, crlfDescription);
  assert.deepEqual(inferred.useCases, {
    value: ["auditing exports", "reviewing logs"],
    origin: "worked-out",
  });

  // Stated use cases survive unchanged even when the description contains quotes.
  const statedEntry = makeEntry("skill:blockquote-stated", crlfDescription, {
    useCases: { value: ["handwritten checklist"], origin: "stated" },
  });
  const statedResult = inferFields(statedEntry);
  assert.equal(statedResult.description, crlfDescription);
  assert.deepEqual(statedResult.useCases, {
    value: ["handwritten checklist"],
    origin: "stated",
  });

  // Previously worked-out stale values are cleared when only quoted cues exist.
  const quoteOnly = "> Use when quoted only.\r\n> > Use when nested only.";
  const staleEntry = makeEntry("skill:blockquote-stale", quoteOnly, {
    useCases: { value: ["quoted only"], origin: "worked-out" },
  });
  const refreshed = inferFields(staleEntry);
  assert.equal(refreshed.description, quoteOnly);
  assert.equal(refreshed.useCases, undefined);
});

test("hand-labelled offline set scores cleanly with measureInference", () => {
  const examples = [
    {
      entry: makeEntry(
        "skill:hl-multiple",
        [
          "> Use when someone else asks for backups.",
          "> Use when rotating tokens.",
          "",
          "Use when auditing exports.",
          "Use when checking manifests.",
        ].join("\n"),
      ),
      useCases: ["auditing exports", "checking manifests"],
    },
    {
      entry: makeEntry(
        "skill:hl-crlf-blank",
        [
          "> Use when quoted in CRLF.",
          ">",
          ">> Use when nested in CRLF.",
          "",
          "Use when validating schemas.",
        ].join("\r\n"),
      ),
      useCases: ["validating schemas"],
    },
    {
      entry: makeEntry(
        "skill:hl-negation",
        [
          "Do not use when editing source files.",
          "> Use when approving releases.",
          "",
          "Use when summarizing reports.",
        ].join("\n"),
      ),
      useCases: ["summarizing reports"],
    },
    {
      entry: makeEntry(
        "skill:hl-repeated",
        [
          "Use when checking CSV headers.",
          "> Use when checking CSV headers.",
          "Use when checking CSV headers.",
          "Use when checking row counts.",
        ].join("\n"),
      ),
      useCases: ["checking CSV headers", "checking row counts"],
    },
    {
      entry: makeEntry(
        "skill:hl-comparison",
        "Use when queue depth > 100.\n> Use when queue depth > 500.",
      ),
      useCases: ["queue depth > 100"],
    },
    {
      entry: makeEntry(
        "skill:hl-stated",
        "> Use when quoted only.\n\nUse when drafting notes.",
        { useCases: { value: ["manual release prep"], origin: "stated" } },
      ),
      useCases: ["drafting notes"],
    },
    {
      entry: makeEntry(
        "skill:hl-split",
        "Use this skill\n> when copying files.\n\n> Use when\nchecking logs.",
      ),
      useCases: undefined,
    },
  ];

  const report = measureInference(examples);
  assert.deepEqual(report.useCases, {
    correct: 6,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 1,
  });

  // Verify every newly inferred label across the non-stated entries carries worked-out origin.
  for (const { entry } of examples) {
    const beforeDescription = entry.description;
    const result = inferFields(entry);
    assert.equal(result.description, beforeDescription);
    if (entry.useCases?.origin === "stated") {
      assert.deepEqual(result.useCases, entry.useCases);
    } else if (result.useCases) {
      assert.equal(result.useCases.origin, "worked-out");
    }
  }
});

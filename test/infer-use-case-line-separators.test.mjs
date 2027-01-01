import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  MAX_INFERRED_USE_CASES,
  inferFields,
  inferUseCasesWithoutCutoff,
} from "../packages/core/src/infer-fields.ts";

const LINE_SEPARATORS = [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
  ["CR", "\r"],
  ["NEL", "\u0085"],
  ["LS", "\u2028"],
  ["PS", "\u2029"],
];

function makeEntry(description, overrides = {}) {
  return checkIndexEntry({
    id: "skill:synthetic-line-separators",
    name: "audit-reports",
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  });
}

function assertDerivedAreWorkedOut(entry) {
  const checked = checkIndexEntry(entry);
  for (const field of ["category", "tasks", "useCases"]) {
    if (checked[field] !== undefined) {
      assert.equal(
        checked[field].origin,
        "worked-out",
        `${field} must remain marked worked-out`,
      );
    }
  }
  return checked;
}

test("equivalent descriptions give identical use-case boundaries across line separators", () => {
  const lines = [
    "Audit security reports for credentials.",
    "Use this skill when checking access logs",
    "Do not use when editing production configs",
    "Use when reviewing alert summaries",
    "Avoid use this skill when rotating keys",
  ];

  const baseline = inferFields(makeEntry(lines.join("\n")));
  assertDerivedAreWorkedOut(baseline);
  assert.deepEqual(baseline.useCases, {
    value: ["checking access logs", "reviewing alert summaries"],
    origin: "worked-out",
  });

  for (const [label, sep] of LINE_SEPARATORS) {
    const inferred = inferFields(makeEntry(lines.join(sep)));
    assertDerivedAreWorkedOut(inferred);
    assert.deepEqual(inferred.useCases, baseline.useCases, label);
    assert.deepEqual(inferred.category, baseline.category, label);
    // Task grammar is intentionally unchanged, so only JS whitespace separators match baseline.tasks.
    if (label !== "NEL") {
      assert.deepEqual(inferred.tasks, baseline.tasks, label);
    }
  }
});

test("adjacent positive and negative instructions do not bleed across line separators", () => {
  for (const [label, sep] of LINE_SEPARATORS) {
    const description = [
      "Use when auditing exports",
      "Do not use when deleting backups",
      "Use this skill when checking permissions",
      "Should not use when changing firewall rules",
    ].join(sep);

    const inferred = inferFields(makeEntry(description));
    assertDerivedAreWorkedOut(inferred);
    assert.deepEqual(
      inferred.useCases,
      {
        value: ["auditing exports", "checking permissions"],
        origin: "worked-out",
      },
      label,
    );
  }

  for (const [label, sep] of LINE_SEPARATORS) {
    const splitNegation = ["Do not", "use when deleting backups"].join(sep);
    assert.equal(
      inferUseCasesWithoutCutoff(splitNegation),
      undefined,
      `split negation with ${label}`,
    );
  }
});

test("mixed CRLF and standalone separators preserve boundaries and blank lines", () => {
  const description =
    "Use when checking CSV headers\r\n" +
    "\r\n" +
    "Use when validating schemas\r" +
    "\r" +
    "Do not use when dropping tables\u2028" +
    "\u2028" +
    "Use when summarizing logs\u2029" +
    "\u0085" +
    "Use when flagging anomalies";

  const inferred = inferFields(makeEntry(description));
  assertDerivedAreWorkedOut(inferred);
  assert.deepEqual(inferred.useCases, {
    value: [
      "checking CSV headers",
      "validating schemas",
      "summarizing logs",
      "flagging anomalies",
    ],
    origin: "worked-out",
  });
});

test("repeated clauses deduplicate and five-value cap is preserved", () => {
  const clauses = [
    "Use when checking headers",
    "Use when checking headers",
    "Use when validating rows",
    "Use when counting nulls",
    "Use when flagging duplicates",
    "Use when exporting reports",
    "Use when archiving logs",
  ];
  const mixedSeparators = ["\r\n", "\r", "\u2028", "\u2029", "\u0085", "\n"];
  let description = clauses[0];
  for (let i = 1; i < clauses.length; i++) {
    description += mixedSeparators[i - 1] + clauses[i];
  }

  const inferred = inferFields(makeEntry(description));
  assertDerivedAreWorkedOut(inferred);
  assert.equal(inferred.useCases.value.length, MAX_INFERRED_USE_CASES);
  assert.deepEqual(inferred.useCases, {
    value: [
      "checking headers",
      "validating rows",
      "counting nulls",
      "flagging duplicates",
      "exporting reports",
    ],
    origin: "worked-out",
  });
});

test("stated useCases are preserved regardless of line separators", () => {
  const stated = ["handwritten triage checklist"];
  const description = [
    "Use when auditing exports",
    "Use when checking permissions",
  ].join("\u2028");

  const inferred = inferFields(
    makeEntry(description, {
      useCases: { value: stated, origin: "stated" },
    }),
  );
  const checked = checkIndexEntry(inferred);
  assert.deepEqual(checked.useCases, {
    value: stated,
    origin: "stated",
  });
  assert.equal(checked.category.origin, "worked-out");
  assert.equal(checked.tasks.origin, "worked-out");
});

test("corrected description passed through inferFields twice is stable and drops stale inferences", () => {
  const initial = inferFields(
    makeEntry(
      "Use when auditing exports\rUse when checking permissions\u2028Do not use when editing rules",
    ),
  );
  assertDerivedAreWorkedOut(initial);
  assert.deepEqual(initial.useCases.value, [
    "auditing exports",
    "checking permissions",
  ]);

  const corrected = {
    ...initial,
    description:
      "Do not use when auditing exports\u2029Use when checking permissions\r\nUse when reviewing incidents",
  };
  const firstPass = inferFields(corrected);
  const secondPass = inferFields(firstPass);

  assertDerivedAreWorkedOut(firstPass);
  assertDerivedAreWorkedOut(secondPass);
  assert.deepEqual(firstPass.useCases, {
    value: ["checking permissions", "reviewing incidents"],
    origin: "worked-out",
  });
  assert.deepEqual(secondPass, firstPass);
});

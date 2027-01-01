import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  inferFieldsWithStrippedMarkdownLinks,
  preprocessMarkdownLinkDescriptions,
  stripMarkdownLinkDestinations,
} from "../packages/core/src/inference-markdown-link-destinations.ts";

const makeEntry = (id, name, description, overrides = {}) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  ...(description !== undefined ? { description } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });

test("strips inline and reference-style link destinations while keeping labels, punctuation, and parentheses", () => {
  assert.equal(
    stripMarkdownLinkDestinations(
      "[Analyze](https://example.com/deploy/kubernetes) CSV datasets.",
    ),
    "Analyze CSV datasets.",
  );
  assert.equal(
    stripMarkdownLinkDestinations(
      'Summarize [quarterly notes](https://example.com/wiki/Notes_(v2) "security audit").',
    ),
    "Summarize quarterly notes.",
  );
  assert.equal(
    stripMarkdownLinkDestinations(
      "Check [docs](<https://example.com/deploy cloud/audit>), compare results (weekly).",
    ),
    "Check docs, compare results (weekly).",
  );
  assert.equal(
    stripMarkdownLinkDestinations(
      "Analyze [monthly reports][ref-doc].\n\n[ref-doc]: https://example.com/security/audit",
    ),
    "Analyze monthly reports.",
  );
  assert.equal(
    stripMarkdownLinkDestinations(
      "Analyze [monthly reports][].\n\n[monthly reports]: https://example.com/deploy/cloud",
    ),
    "Analyze monthly reports.",
  );
  assert.equal(
    stripMarkdownLinkDestinations(
      "Analyze [monthly reports].\n\n[monthly reports]: https://example.com/deploy/cloud",
    ),
    "Analyze monthly reports.",
  );
  // Reference labels are matched case-insensitively with collapsed whitespace.
  assert.equal(
    stripMarkdownLinkDestinations(
      "Analyze [monthly reports][Ref  Doc].\n\n[ref doc]: https://example.com/security",
    ),
    "Analyze monthly reports.",
  );
  // CRLF line endings are accepted and preserved for multi-line bodies.
  assert.equal(
    stripMarkdownLinkDestinations(
      "First sentence.\r\n\r\nSecond [link][doc].\r\n\r\n[doc]: https://example.com/deploy",
    ),
    "First sentence.\r\n\r\nSecond link.",
  );
});

test("leaves ordinary parentheses, incomplete markup, escaped brackets, and images intact", () => {
  const cases = [
    "Analyze (local) CSV files (weekly).",
    "Check [reports](https://example.com/deploy-security",
    "Check [reports](https://example.com/wiki/Foo_(bar",
    "Check [reports](<https://example.com/unclosed",
    "Check [reports][missing-ref].",
    "Check [unclosed reports.",
    "[incomplete]:",
    "Check \\[literal](https://example.com/deploy).",
    "See ![chart](https://example.com/deploy-kubernetes) for details.",
    "Check [reports]() for details.",
  ];
  for (const input of cases) {
    assert.equal(stripMarkdownLinkDestinations(input), input);
  }
});

test("paired descriptions with different URL destinations match plain visible text through inferFields", () => {
  const pairs = [
    {
      name: "report helper",
      plain: "Check CSV datasets.",
      destA:
        "[Check](https://example.com/deploy/kubernetes/terraform/cloud/server) CSV datasets.",
      destB:
        "[Check](https://example.com/security/audit/vulnerability/malware/secret) CSV datasets.",
      expectedCategory: "data-and-analysis",
      expectedTasks: [task("check", "CSV datasets")],
    },
    {
      name: "summary helper",
      plain: "Summarize quarterly reports.",
      destA:
        "Summarize [quarterly reports](https://example.com/deploy/kubernetes/container/terraform/cloud).",
      destB:
        "Summarize [quarterly reports](https://example.com/security/audit/vulnerability/threat/secret).",
      expectedCategory: "other",
      expectedTasks: [task("summarize", "quarterly reports")],
    },
    {
      name: "dataset helper",
      plain: "Analyze monthly reports.",
      destA:
        "Analyze [monthly reports][ref].\n\n[ref]: https://example.com/deploy/kubernetes/container/terraform/cloud",
      destB:
        "Analyze [monthly reports][ref].\n\n[ref]: https://example.com/security/audit/vulnerability/threat/secret",
      expectedCategory: "data-and-analysis",
      expectedTasks: [task("analyze", "monthly reports")],
    },
    {
      name: "notes helper",
      plain: "Check reports, compare results (weekly).",
      destA:
        "[Check](https://example.com/deploy/kubernetes) reports, [compare](https://example.com/security/audit) results (weekly).",
      destB:
        "[Check](https://example.com/finance/invoice) reports, [compare](https://example.com/email/chat) results (weekly).",
      expectedCategory: "other",
      expectedTasks: [task("check", "reports")],
    },
  ];

  for (const [index, pair] of pairs.entries()) {
    const id = `pair-${index}`;
    const plainResult = inferFields(makeEntry(id, pair.name, pair.plain));
    const resultA = inferFieldsWithStrippedMarkdownLinks(
      makeEntry(id, pair.name, pair.destA),
    );
    const resultB = inferFieldsWithStrippedMarkdownLinks(
      makeEntry(id, pair.name, pair.destB),
    );

    assert.deepEqual(resultA.category, plainResult.category);
    assert.deepEqual(resultB.category, plainResult.category);
    assert.equal(resultA.category?.value, pair.expectedCategory);
    assert.equal(resultA.category?.origin, "worked-out");

    assert.deepEqual(resultA.tasks, plainResult.tasks);
    assert.deepEqual(resultB.tasks, plainResult.tasks);
    assert.deepEqual(resultA.tasks?.value, pair.expectedTasks);
    assert.equal(resultA.tasks?.origin, "worked-out");

    assert.deepEqual(resultA.useCases, plainResult.useCases);
    assert.deepEqual(resultB.useCases, plainResult.useCases);
  }
});

test("demonstrates raw inferFields is misled by action words in URL destinations while preprocessing prevents it", () => {
  const withInfraUrl = makeEntry(
    "raw-vs-clean",
    "note helper",
    "Summarize [quarterly notes](https://example.com/deploy/kubernetes/container/terraform/cloud/server).",
  );
  const plain = makeEntry(
    "raw-vs-clean",
    "note helper",
    "Summarize quarterly notes.",
  );

  const rawResult = inferFields(withInfraUrl);
  const cleanResult = inferFieldsWithStrippedMarkdownLinks(withInfraUrl);
  const plainResult = inferFields(plain);

  // Without preprocessing, destination words drive category to infrastructure
  // and leak the URL into the inferred task object.
  assert.equal(rawResult.category?.value, "infrastructure");
  assert.notDeepEqual(rawResult.tasks?.value, plainResult.tasks?.value);

  // With preprocessing, results match plain visible text.
  assert.deepEqual(cleanResult.category, plainResult.category);
  assert.equal(cleanResult.category?.value, "other");
  assert.deepEqual(cleanResult.tasks, plainResult.tasks);
  assert.deepEqual(cleanResult.tasks?.value, [
    task("summarize", "quarterly notes"),
  ]);
});

test("preserves source-stated fields, inferred markers, and caller immutability", () => {
  const statedEntry = makeEntry(
    "stated",
    "note helper",
    "[Check](https://example.com/deploy/kubernetes) reports.",
    {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: {
        value: [{ verb: "write", object: "release notes" }],
        origin: "stated",
      },
      useCases: {
        value: ["preparing weekly updates"],
        origin: "stated",
      },
      sourceTags: ["notes"],
    },
  );
  const before = structuredClone(statedEntry);

  const preprocessed = preprocessMarkdownLinkDescriptions(statedEntry);
  assert.deepEqual(statedEntry, before);
  assert.equal(preprocessed.description, "Check reports.");

  const inferred = inferFieldsWithStrippedMarkdownLinks(statedEntry);
  assert.deepEqual(statedEntry, before);
  assert.deepEqual(inferred.category, {
    value: "writing-and-content",
    origin: "stated",
  });
  assert.deepEqual(inferred.tasks, {
    value: [{ verb: "write", object: "release notes" }],
    origin: "stated",
  });
  assert.deepEqual(inferred.useCases, {
    value: ["preparing weekly updates"],
    origin: "stated",
  });
  assert.deepEqual(inferred.sourceTags, ["notes"]);

  // Previously worked-out fields are recomputed and keep worked-out origin.
  const workedOutEntry = makeEntry(
    "worked-out",
    "note helper",
    "Summarize [quarterly notes](https://example.com/deploy/kubernetes/container/terraform).",
    {
      category: { value: "infrastructure", origin: "worked-out" },
    },
  );
  const recomputed = inferFieldsWithStrippedMarkdownLinks(workedOutEntry);
  assert.equal(recomputed.category?.value, "other");
  assert.equal(recomputed.category?.origin, "worked-out");
  assert.deepEqual(recomputed.tasks, {
    value: [task("summarize", "quarterly notes")],
    origin: "worked-out",
  });
});

test("handles entries without descriptions and incomplete link markup safely through inferFields", () => {
  const withoutDescription = makeEntry("no-desc", "csv-helper", undefined);
  const preprocessed = preprocessMarkdownLinkDescriptions(withoutDescription);
  assert.equal(preprocessed.description, undefined);
  assert.deepEqual(
    inferFieldsWithStrippedMarkdownLinks(withoutDescription),
    inferFields(withoutDescription),
  );

  // Incomplete inline link is left intact and matches raw inferFields.
  const incomplete = makeEntry(
    "incomplete",
    "report helper",
    "Check [reports](https://example.com/deploy-security",
  );
  assert.deepEqual(
    inferFieldsWithStrippedMarkdownLinks(incomplete).tasks,
    inferFields(incomplete).tasks,
  );
});

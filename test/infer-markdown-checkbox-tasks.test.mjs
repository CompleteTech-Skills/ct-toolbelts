import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:markdown-checkbox-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("extracts present-tense tasks from checked Markdown list rows and ignores unchecked rows", () => {
  const description = [
    "- [x] Audits dependency licenses",
    "- [ ] Generates SBOM reports",
    "* [X] Checks package manifests",
    "+ [ ] Exports CSV summaries",
  ].join("\n");

  const result = inferFields(entry({ description }));
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "audit", object: "dependency licenses" },
        { verb: "check", object: "package manifests" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("matches equivalent complete sentences without Markdown checkbox markers", () => {
  const withMarkers = inferFields(
    entry({
      description: [
        "- [x] Audits dependency licenses.",
        "* [X] Checks package manifests.",
        "+ [x] Compares version 2.4 configuration.",
      ].join("\n"),
    }),
  );
  const withoutMarkers = inferFields(
    entry({
      description: [
        "Audits dependency licenses.",
        "Checks package manifests.",
        "Compares version 2.4 configuration.",
      ].join(" "),
    }),
  );

  assert.deepEqual(withMarkers.tasks, withoutMarkers.tasks);
  assert.equal(withMarkers.tasks?.origin, "worked-out");
  assert.doesNotThrow(() => checkIndexEntry(withMarkers));
});

test("keeps adjacent unchecked plans out of checked task objects across LF and CRLF", () => {
  for (const eol of ["\n", "\r\n"]) {
    const result = inferFields(
      entry({
        description: [
          "- [x] Audits dependency licenses",
          "- [ ] Generates SBOM reports",
          "- [x] Scans archive.tar.gz",
          "- [ ] Drafts release notes.",
        ].join(eol),
      }),
    );

    assert.deepEqual(
      result.tasks,
      marked(
        [
          { verb: "audit", object: "dependency licenses" },
          { verb: "scan", object: "archive.tar.gz" },
        ],
        "worked-out",
      ),
    );
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("handles nested lists conservatively", () => {
  const checkedParent = inferFields(
    entry({
      description: [
        "- [x] Audits dependency licenses",
        "  - [x] Checks lockfile integrity",
        "  - [ ] Generates SBOM reports",
        "- [ ] Exports CSV summaries",
      ].join("\n"),
    }),
  );
  assert.deepEqual(
    checkedParent.tasks,
    marked(
      [
        { verb: "audit", object: "dependency licenses" },
        { verb: "check", object: "lockfile integrity" },
      ],
      "worked-out",
    ),
  );

  const uncheckedParent = inferFields(
    entry({
      description: [
        "- [ ] Generates SBOM reports",
        "  - [x] Checks lockfile integrity",
        "- [x] Scans package manifests",
      ].join("\n"),
    }),
  );
  assert.deepEqual(
    uncheckedParent.tasks,
    marked([{ verb: "scan", object: "package manifests" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(uncheckedParent));
});

test("preserves inline bracketed technical names and real links inside checked rows", () => {
  const description = [
    "- [x] Checks [x] flags and array[0] entries.",
    "- [x] Audits [policy docs](https://example.com/policy).",
    "- [ ] Drafts [future docs](https://example.com/future).",
  ].join("\n");
  const plain = [
    "Checks [x] flags and array[0] entries.",
    "Audits [policy docs](https://example.com/policy).",
  ].join(" ");

  const withMarkers = inferFields(entry({ description }));
  const withoutMarkers = inferFields(entry({ description: plain }));

  assert.deepEqual(withMarkers.tasks, withoutMarkers.tasks);
  assert.deepEqual(
    withMarkers.tasks,
    marked(
      [
        { verb: "check", object: "[x] flags and array[0] entries" },
        { verb: "audit", object: "[policy docs]" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(withMarkers));
});

test("excludes explicit future-tense clauses inside checked rows", () => {
  const description = [
    "- [x] Will generate SBOM reports.",
    "- [x] Audits configs, while future releases will generate SBOM reports.",
    "- [x] Checks manifests. Next versions will export CSV summaries.",
  ].join("\n");

  const result = inferFields(entry({ description }));
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "audit", object: "configs" },
        { verb: "check", object: "manifests" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("treats ambiguous or malformed checklist fragments conservatively", () => {
  const result = inferFields(
    entry({
      description: [
        "- [-] Checks dash status",
        "- [?] Audits question status",
        "- [~] Builds partial status",
        "- [xx] Drafts double marker",
        "- [] Compares empty brackets",
        "- [x]Scans missing space",
        "- [x]   ",
        "- [x] Unknown widgets",
        "- [x] [x](https://example.com/x)",
        "- [x] Generates valid reports",
      ].join("\n"),
    }),
  );

  assert.deepEqual(
    result.tasks,
    marked([{ verb: "generate", object: "valid reports" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("does not leak an ambiguous row into the preceding checked row", () => {
  const result = inferFields(
    entry({
      description: [
        "- [x] Audits dependency licenses",
        "- [-] Checks dash status",
        "- [x]Scans missing space",
      ].join("\n"),
    }),
  );

  assert.deepEqual(
    result.tasks,
    marked([{ verb: "audit", object: "dependency licenses" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("handles wrapped continuation lines inside checked and unchecked rows", () => {
  const result = inferFields(
    entry({
      description: [
        "- [x] Audits dependency",
        "  licenses",
        "- [ ] Generates SBOM",
        "  check reports",
      ].join("\n"),
    }),
  );

  assert.deepEqual(
    result.tasks,
    marked([{ verb: "audit", object: "dependency licenses" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("handles ordered Markdown task list prefixes", () => {
  const result = inferFields(
    entry({
      description: [
        "1. [x] Audits dependency licenses",
        "2. [ ] Generates SBOM reports",
        "3) [X] Checks package manifests",
      ].join("\n"),
    }),
  );

  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "audit", object: "dependency licenses" },
        { verb: "check", object: "package manifests" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("retains stated tasks without mutation and marks inferred tasks as worked-out", () => {
  const stated = entry({
    description: [
      "- [x] Audits dependency licenses",
      "- [ ] Generates SBOM reports",
    ].join("\n"),
    tasks: marked([{ verb: "write", object: "a stated report" }], "stated"),
  });
  const snapshot = structuredClone(stated);
  const kept = inferFields(stated);

  assert.deepEqual(kept.tasks, stated.tasks);
  assert.equal(kept.tasks?.origin, "stated");
  assert.deepEqual(stated, snapshot);
  assert.doesNotThrow(() => checkIndexEntry(kept));

  const workedOut = inferFields(
    entry({
      description: "- [x] Audits dependency licenses",
      tasks: marked([{ verb: "write", object: "stale guess" }], "worked-out"),
    }),
  );
  assert.deepEqual(
    workedOut.tasks,
    marked([{ verb: "audit", object: "dependency licenses" }], "worked-out"),
  );
  assert.deepEqual(inferFields(workedOut), workedOut);
  assert.doesNotThrow(() => checkIndexEntry(workedOut));
});

test("does not mistake bracketed tags after bullets for task list checkboxes", () => {
  const result = inferFields(
    entry({
      description: "- [PDF] Converts a file.\n- [CSV] Exports rows.",
    }),
  );
  assert.equal(result.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

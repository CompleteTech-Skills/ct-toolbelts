import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:dotted-task-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("preserves filename extensions across multiple sentences and final punctuation", () => {
  const result = inferFields(
    entry({
      description: "Convert report.csv to JSON. Summarize totals.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "summarize", object: "totals" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves compound extensions, dotted product names and decimal numbers", () => {
  const result = inferFields(
    entry({
      description:
        "Audit Node.js 22.19 apps! Compare 1.5 and 2.0? Check archive.tar.gz.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "audit", object: "Node.js 22.19 apps" },
        { verb: "compare", object: "1.5 and 2.0" },
        { verb: "check", object: "archive.tar.gz" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps real sentence boundaries with CRLF, LF and ellipsis", () => {
  const result = inferFields(
    entry({
      description:
        "Convert report.csv to JSON.\r\nChecks .env files...\nSummarize ASP.NET totals.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "check", object: ".env files" },
        { verb: "summarize", object: "ASP.NET totals" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps use-case sentence separate from inferred tasks", () => {
  const result = inferFields(
    entry({
      description:
        "Convert report.csv to JSON. Use this skill when exporting monthly data.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "convert", object: "report.csv to JSON" }], "worked-out"),
  );
  assert.deepEqual(
    result.useCases,
    marked(["exporting monthly data"], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("deduplicates repeated dotted tasks case-insensitively", () => {
  const result = inferFields(
    entry({
      description:
        "Convert report.csv to JSON. Converts report.csv to json. Check Node.js 22.19.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "check", object: "Node.js 22.19" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("leaves a source-stated task untouched and does not mutate input", () => {
  const input = entry({
    description: "Convert report.csv to JSON. Summarize totals.",
    tasks: marked([{ verb: "write", object: "a summary.txt file" }]),
  });
  const before = structuredClone(input);
  const result = inferFields(input);
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "write", object: "a summary.txt file" }]),
  );
  assert.deepEqual(input, before);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps existing object limits and conservative fallback for unclear objects", () => {
  const unclear = inferFields(
    entry({
      description:
        "Checks ... Audits. Unknown report.csv. Build a.b.c.d.e.f.g.h.i.",
    }),
  );
  assert.equal(unclear.tasks, undefined);

  const tooLong = inferFields(
    entry({
      description: `Checks ${"a".repeat(117)}.csv.`,
    }),
  );
  assert.equal(tooLong.tasks, undefined);

  const atLimit = inferFields(
    entry({
      description: `Checks ${"a".repeat(116)}.csv.`,
    }),
  );
  assert.deepEqual(
    atLimit.tasks,
    marked([{ verb: "check", object: `${"a".repeat(116)}.csv` }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(atLimit));
});

test("keeps the 5-task cap and comma/semicolon/when clause trimming", () => {
  const result = inferFields(
    entry({
      description:
        "Converts report.csv to JSON, when needed. Checks 1.5; notes. Audits Node.js. Scans archive.tar.gz. Builds v2.0. Writes summary.md.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "check", object: "1.5" },
        { verb: "audit", object: "Node.js" },
        { verb: "scan", object: "archive.tar.gz" },
        { verb: "build", object: "v2.0" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("task filter finds the complete inferred dotted object", () => {
  const inferred = inferFields(
    entry({
      id: "skill:csv-converter",
      name: "CSV converter",
      description: "Convert report.csv to JSON. Summarize totals.",
    }),
  );
  const result = searchIndex([inferred], {
    filters: { task: "convert report.csv to JSON" },
  });
  assert.equal(result.total, 1);
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["skill:csv-converter"],
  );
});

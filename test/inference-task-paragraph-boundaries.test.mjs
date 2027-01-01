import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:synthetic-paragraph-boundaries",
  name: "item",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("keeps an ordinary wrapped line within one task object", () => {
  const lf = inferFields(
    entry({
      description: "Convert report.csv\nto JSON",
    }),
  );
  const crlf = inferFields(
    entry({
      description: "Convert report.csv\r\n  to JSON",
    }),
  );
  const expected = marked(
    [{ verb: "convert", object: "report.csv to JSON" }],
    "worked-out",
  );
  assert.deepEqual(lf.tasks, expected);
  assert.deepEqual(crlf.tasks, expected);
  assert.doesNotThrow(() => checkIndexEntry(lf));
  assert.doesNotThrow(() => checkIndexEntry(crlf));
});

test("splits two independent paragraphs starting with known verbs without closing punctuation", () => {
  const lf = inferFields(
    entry({
      description: "Convert report.csv to JSON\n\nAudit config files",
    }),
  );
  const crlf = inferFields(
    entry({
      description: "Convert report.csv to JSON\r\n\r\nAudit config files",
    }),
  );
  const whitespaceSeparator = inferFields(
    entry({
      description: "Convert report.csv to JSON\n  \t  \nAudit config files",
    }),
  );
  const crlfWhitespaceSeparator = inferFields(
    entry({
      description: "Convert report.csv to JSON\r\n \t \r\nAudit config files",
    }),
  );
  const multipleBlankLines = inferFields(
    entry({
      description:
        "\n\nConvert report.csv to JSON\n\n\nAudit config files\n  \n",
    }),
  );
  const expected = marked(
    [
      { verb: "convert", object: "report.csv to JSON" },
      { verb: "audit", object: "config files" },
    ],
    "worked-out",
  );
  for (const result of [
    lf,
    crlf,
    whitespaceSeparator,
    crlfWhitespaceSeparator,
    multipleBlankLines,
  ]) {
    assert.deepEqual(result.tasks, expected);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("keeps a second paragraph containing only a condition separate from tasks and leaves use-case and category inference separate", () => {
  const result = inferFields(
    entry({
      name: "data-helper",
      description:
        "Convert report.csv to JSON\n\nUse this skill when exporting monthly data",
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
  assert.deepEqual(result.category, marked("data-and-analysis", "worked-out"));
  assert.doesNotThrow(() => checkIndexEntry(result));

  const conditionOnly = inferFields(
    entry({
      description:
        "Notes about input format\n\nUse this skill when validating exports",
    }),
  );
  assert.equal(conditionOnly.tasks, undefined);
  assert.deepEqual(
    conditionOnly.useCases,
    marked(["validating exports"], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(conditionOnly));
});

test("deduplicates repeated tasks across paragraphs regardless of case", () => {
  const result = inferFields(
    entry({
      description:
        "Convert report.csv to JSON\n\nConverts REPORT.CSV to json\r\n\r\nCheck Node.js 22.19",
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

test("ignores a paragraph starting with an unrecognized verb", () => {
  const result = inferFields(
    entry({
      description:
        "Convert report.csv to JSON\n\nSynchronize local folders\n\nAudit config files",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "audit", object: "config files" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("enforces the five-task limit across unpunctuated paragraphs", () => {
  const result = inferFields(
    entry({
      description: [
        "Convert report.csv to JSON",
        "Audit config files",
        "Check links",
        "Draft summaries",
        "Build reports",
        "Write release notes",
      ].join("\n\n"),
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "audit", object: "config files" },
        { verb: "check", object: "links" },
        { verb: "draft", object: "summaries" },
        { verb: "build", object: "reports" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves dotted names, empty calls, parenthetical text, and conservative clause handling across paragraphs", () => {
  const dottedAndCalls = inferFields(
    entry({
      description:
        "Check obj.parse() calls (offline only)\n\nCompare v1.5 and v2.0\r\n  in Node.js\n\nBuild setup() (for example,\n\nlocal dev)\n\nScan archive.tar.gz",
    }),
  );
  assert.deepEqual(
    dottedAndCalls.tasks,
    marked(
      [
        { verb: "check", object: "obj.parse() calls" },
        { verb: "compare", object: "v1.5 and v2.0 in Node.js" },
        { verb: "build", object: "setup()" },
        { verb: "scan", object: "archive.tar.gz" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(dottedAndCalls));

  const extraClosingParen = inferFields(
    entry({
      description: "Check parse() (draft))\n\nAudit init()",
    }),
  );
  assert.deepEqual(
    extraClosingParen.tasks,
    marked([{ verb: "audit", object: "init()" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(extraClosingParen));

  const unclosedParen = inferFields(
    entry({
      description: "Check parse() (unclosed\n\nAudit init()",
    }),
  );
  assert.equal(unclosedParen.tasks, undefined);

  const ambiguousClauses = inferFields(
    entry({
      description:
        "Build dashboards, while this tool searches files\n\nConvert CSV to JSON; do not extract headings; check links",
    }),
  );
  assert.deepEqual(
    ambiguousClauses.tasks,
    marked(
      [
        { verb: "search", object: "files" },
        { verb: "convert", object: "CSV to JSON" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(ambiguousClauses));
});

test("keeps stated tasks unchanged, retains worked-out origin, and removes only the dropped paragraph on recomputation", () => {
  const stated = marked([{ verb: "write", object: "a stated summary" }]);
  const withStated = entry({
    description: "Convert report.csv to JSON\n\nAudit config files",
    tasks: stated,
  });
  const snapshot = structuredClone(withStated);
  const statedResult = inferFields(withStated);
  assert.deepEqual(statedResult.tasks, stated);
  assert.deepEqual(withStated, snapshot);
  assert.doesNotThrow(() => checkIndexEntry(statedResult));

  const firstRun = inferFields(
    entry({
      description: "Convert report.csv to JSON\n\nAudit config files",
    }),
  );
  assert.deepEqual(
    firstRun.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "audit", object: "config files" },
      ],
      "worked-out",
    ),
  );

  const withoutSecond = inferFields({
    ...firstRun,
    description: "Convert report.csv to JSON",
  });
  assert.deepEqual(
    withoutSecond.tasks,
    marked([{ verb: "convert", object: "report.csv to JSON" }], "worked-out"),
  );
  assert.equal(withoutSecond.tasks?.origin, "worked-out");
  assert.doesNotThrow(() => checkIndexEntry(withoutSecond));
});

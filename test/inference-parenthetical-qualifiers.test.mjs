import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:synthetic-parenthetical-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("strips an unrelated parenthetical aside between a task and the next sentence", () => {
  const result = inferFields(
    entry({
      description:
        "Convert PDFs (without uploading anything). Summarize notes.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "PDFs" },
        { verb: "summarize", object: "notes" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("recovers a task previously dropped when a long aside pushed the object past 8 words", () => {
  const result = inferFields(
    entry({
      description:
        "Audit API configs (works offline with no API key needed in CI). Check output.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "audit", object: "API configs" },
        { verb: "check", object: "output" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps meaningful format names from surrounding words when removing parentheticals", () => {
  const pdfToText = inferFields(
    entry({
      description: "Convert a PDF (encrypted or scanned) to text.",
    }),
  );
  assert.deepEqual(
    pdfToText.tasks,
    marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(pdfToText));

  const csvToJson = inferFields(
    entry({
      description:
        "Convert report.csv (large or small) to JSON (offline only).",
    }),
  );
  assert.deepEqual(
    csvToJson.tasks,
    marked([{ verb: "convert", object: "report.csv to JSON" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(csvToJson));
});

test("does not turn a parenthetical example with punctuation into a second claimed task", () => {
  const inlineExample = inferFields(
    entry({
      description:
        "Convert reports (e.g. compare old and new versions!). Summarize totals.",
    }),
  );
  assert.deepEqual(
    inlineExample.tasks,
    marked(
      [
        { verb: "convert", object: "reports" },
        { verb: "summarize", object: "totals" },
      ],
      "worked-out",
    ),
  );

  const nestedExampleSentences = inferFields(
    entry({
      description:
        "Check logs (for example, scan error files. Build alerts.). Draft summary.",
    }),
  );
  assert.deepEqual(
    nestedExampleSentences.tasks,
    marked(
      [
        { verb: "check", object: "logs" },
        { verb: "draft", object: "summary" },
      ],
      "worked-out",
    ),
  );

  const standaloneExample = inferFields(
    entry({
      description:
        "Convert report.csv to JSON. (e.g. scan backups.) Summarize totals.",
    }),
  );
  assert.deepEqual(
    standaloneExample.tasks,
    marked(
      [
        { verb: "convert", object: "report.csv to JSON" },
        { verb: "summarize", object: "totals" },
      ],
      "worked-out",
    ),
  );
});

test("handles short descriptions and nested parentheses", () => {
  const shortWithAside = inferFields(
    entry({
      description: "Check (offline) logs",
    }),
  );
  assert.deepEqual(
    shortWithAside.tasks,
    marked([{ verb: "check", object: "logs" }], "worked-out"),
  );

  const shortPlain = inferFields(
    entry({
      description: "Convert PDFs.",
    }),
  );
  assert.deepEqual(
    shortPlain.tasks,
    marked([{ verb: "convert", object: "PDFs" }], "worked-out"),
  );

  const nested = inferFields(
    entry({
      description:
        "Convert reports (without uploading (or caching) files). Summarize totals.",
    }),
  );
  assert.deepEqual(
    nested.tasks,
    marked(
      [
        { verb: "convert", object: "reports" },
        { verb: "summarize", object: "totals" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(nested));
});

test("leaves ambiguous fragments and parenthetical-only descriptions empty", () => {
  for (const description of [
    "()",
    "(Convert PDFs to text.)",
    "Convert (PDFs)",
    "Convert PDFs (draft.",
    "Convert reports (for example, scan logs. Summarize totals.",
    "Checks (",
    "Convert PDFs)",
  ]) {
    const result = inferFields(entry({ description }));
    assert.equal(result.tasks, undefined, `expected empty for: ${description}`);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("skips unbalanced parenthetical sentences while keeping clean independent sentences", () => {
  const unclosedTail = inferFields(
    entry({
      description:
        "Summarize notes. Convert reports (for example, scan logs. Build alerts.",
    }),
  );
  assert.deepEqual(
    unclosedTail.tasks,
    marked([{ verb: "summarize", object: "notes" }], "worked-out"),
  );

  const strayCloseFirst = inferFields(
    entry({
      description: "Convert reports). Summarize totals.",
    }),
  );
  assert.deepEqual(
    strayCloseFirst.tasks,
    marked([{ verb: "summarize", object: "totals" }], "worked-out"),
  );

  const extraCloseAfterGroup = inferFields(
    entry({
      description: "Convert reports (draft)) to PDF.\r\nSummarize totals.",
    }),
  );
  assert.deepEqual(
    extraCloseAfterGroup.tasks,
    marked([{ verb: "summarize", object: "totals" }], "worked-out"),
  );
});

test("works with source tags, CRLF, and keeps use-case extraction separate", () => {
  const result = inferFields(
    entry({
      name: "report tool",
      sourceTags: ["pdf", "markdown"],
      description:
        "Convert a PDF (scanned or digital) to markdown.\r\nUse this skill when extracting searchable text.",
    }),
  );
  assert.deepEqual(
    result.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "convert", object: "a PDF to markdown" }], "worked-out"),
  );
  assert.deepEqual(
    result.useCases,
    marked(["extracting searchable text"], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves existing stated fields without mutating input and is idempotent", () => {
  const input = entry({
    description:
      "Convert reports (e.g. scan logs. Unclosed aside. Summarize totals.",
    category: marked("security"),
    tasks: marked([{ verb: "write", object: "a stated task" }]),
    useCases: marked(["a stated use case"]),
  });
  const snapshot = structuredClone(input);
  const once = inferFields(input);
  assert.deepEqual(once, input);
  assert.deepEqual(inferFields(once), once);
  assert.deepEqual(input, snapshot);
});

test("measureInference reports counts on explicitly labelled synthetic parenthetical cases", () => {
  // Synthetic cases only; these counts do not claim real-world accuracy.
  const syntheticExamples = [
    {
      entry: entry({
        id: "syn-paren-1",
        sourceTags: ["pdf"],
        description:
          "Convert a PDF (encrypted or scanned) to text. Summarize notes.",
      }),
      category: "documents-and-files",
      tasks: [
        { verb: "convert", object: "a PDF to text" },
        { verb: "summarize", object: "notes" },
      ],
    },
    {
      entry: entry({
        id: "syn-paren-2",
        description:
          "Audit API configs (works offline with no API key needed in CI). Check output.",
      }),
      tasks: [
        { verb: "audit", object: "API configs" },
        { verb: "check", object: "output" },
      ],
    },
    {
      entry: entry({
        id: "syn-paren-3",
        description:
          "Convert reports (e.g. compare old and new versions!). Summarize totals.",
      }),
      tasks: [
        { verb: "convert", object: "reports" },
        { verb: "summarize", object: "totals" },
      ],
    },
    {
      entry: entry({
        id: "syn-paren-4",
        description: "Convert PDFs (incomplete aside",
      }),
      tasks: [{ verb: "convert", object: "PDFs" }],
    },
    {
      entry: entry({
        id: "syn-paren-5",
        description:
          "Convert report.csv to JSON (without uploading (or caching) files).",
      }),
    },
  ];

  const metrics = measureInference(syntheticExamples);
  assert.deepEqual(metrics.category, {
    correct: 1,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 4,
  });
  assert.deepEqual(metrics.tasks, {
    correct: 3,
    wrong: 0,
    leftEmpty: 1,
    unlabelled: 1,
  });
  assert.deepEqual(metrics.useCases, {
    correct: 0,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 5,
  });
});

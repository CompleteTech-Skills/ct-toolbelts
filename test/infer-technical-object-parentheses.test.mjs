import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:technical-object-parens-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("preserves literal empty call suffixes attached to identifiers in task objects", () => {
  const result = inferFields(entry({ description: "Check parse() calls." }));
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "parse() calls" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));

  const dotted = inferFields(entry({ description: "Audit obj.parse() calls" }));
  assert.deepEqual(
    dotted.tasks,
    marked([{ verb: "audit", object: "obj.parse() calls" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(dotted));

  const underscoreAndDigit = inferFields(
    entry({ description: "Scan read_v2() handlers." }),
  );
  assert.deepEqual(
    underscoreAndDigit.tasks,
    marked([{ verb: "scan", object: "read_v2() handlers" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(underscoreAndDigit));
});

test("handles adjacent punctuation and CRLF sentence boundaries", () => {
  const result = inferFields(
    entry({
      description:
        "Check parse()! Audit init()?\r\nCompare render(), format().\nBuild setup(); notes.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "check", object: "parse()" },
        { verb: "audit", object: "init()" },
        { verb: "compare", object: "render()" },
        { verb: "build", object: "setup()" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves several calls in one task object", () => {
  const result = inferFields(
    entry({
      description: "Compare parse() and format() calls.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [{ verb: "compare", object: "parse() and format() calls" }],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("omits trailing explanatory parenthetical prose while keeping literal calls", () => {
  const trailing = inferFields(
    entry({
      description: "Check parse() (for example, JSON input).",
    }),
  );
  assert.deepEqual(
    trailing.tasks,
    marked([{ verb: "check", object: "parse()" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(trailing));

  const nestedCallInExplanation = inferFields(
    entry({
      description:
        "Check parse() (for example, compare format() output). Summarize notes.",
    }),
  );
  assert.deepEqual(
    nestedCallInExplanation.tasks,
    marked(
      [
        { verb: "check", object: "parse()" },
        { verb: "summarize", object: "notes" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(nestedCallInExplanation));

  const inlineAside = inferFields(
    entry({
      description: "Check parse() calls (offline only) for errors.",
    }),
  );
  assert.deepEqual(
    inlineAside.tasks,
    marked(
      [{ verb: "check", object: "parse() calls for errors" }],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(inlineAside));
});

test("continues to omit non-empty, spaced, standalone, and numeric parentheticals", () => {
  const nonEmpty = inferFields(
    entry({ description: "Check parse(input) calls." }),
  );
  assert.deepEqual(
    nonEmpty.tasks,
    marked([{ verb: "check", object: "parse calls" }], "worked-out"),
  );

  const spacedBefore = inferFields(
    entry({ description: "Check parse () calls." }),
  );
  assert.deepEqual(
    spacedBefore.tasks,
    marked([{ verb: "check", object: "parse calls" }], "worked-out"),
  );

  const spacedInside = inferFields(
    entry({ description: "Check parse( ) calls." }),
  );
  assert.deepEqual(
    spacedInside.tasks,
    marked([{ verb: "check", object: "parse calls" }], "worked-out"),
  );

  const numericPrefix = inferFields(
    entry({ description: "Check 123() calls." }),
  );
  assert.deepEqual(
    numericPrefix.tasks,
    marked([{ verb: "check", object: "123 calls" }], "worked-out"),
  );

  const standalone = inferFields(entry({ description: "()" }));
  assert.equal(standalone.tasks, undefined);

  const insideParen = inferFields(
    entry({ description: "(Check parse() calls.)" }),
  );
  assert.equal(insideParen.tasks, undefined);
});

test("abstains on unbalanced prose while keeping clean sentences", () => {
  for (const description of [
    "Check parse() (draft.",
    "Check parse()).",
    "Check parse() (for example, JSON)).",
    "Check parse() (",
    ") Check parse().",
  ]) {
    const result = inferFields(entry({ description }));
    assert.equal(result.tasks, undefined, `expected empty for: ${description}`);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }

  const partial = inferFields(
    entry({
      description: "Check parse() (draft)).\r\nAudit init().",
    }),
  );
  assert.deepEqual(
    partial.tasks,
    marked([{ verb: "audit", object: "init()" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(partial));
});

test("does not infer a negated sentence as a task and suppresses matching name fallback", () => {
  const negatedOnly = inferFields(
    entry({
      name: "check-parse",
      description: "Does not check parse().",
    }),
  );
  assert.equal(negatedOnly.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(negatedOnly));

  const negatedWithCalls = inferFields(
    entry({
      name: "check-parse-calls",
      description: "This tool does not check parse() calls.",
    }),
  );
  assert.equal(negatedWithCalls.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(negatedWithCalls));

  const negatedSentenceOnly = inferFields(
    entry({
      name: "helper",
      description: "Never check parse() calls.",
    }),
  );
  assert.equal(negatedSentenceOnly.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(negatedSentenceOnly));
});

test("stated tasks always win and inferred provenance survives", () => {
  const input = entry({
    description: "Check parse() calls.",
    tasks: marked([{ verb: "write", object: "a stated task" }]),
  });
  const snapshot = structuredClone(input);
  const result = inferFields(input);
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "write", object: "a stated task" }], "stated"),
  );
  assert.deepEqual(input, snapshot);
  assert.doesNotThrow(() => checkIndexEntry(result));

  const staleWorkedOut = entry({
    description: "Check parse() calls.",
    tasks: marked([{ verb: "check", object: "parse calls" }], "worked-out"),
  });
  const refreshed = inferFields(staleWorkedOut);
  assert.deepEqual(
    refreshed.tasks,
    marked([{ verb: "check", object: "parse() calls" }], "worked-out"),
  );
  assert.equal(refreshed.tasks?.origin, "worked-out");
  assert.deepEqual(inferFields(refreshed), refreshed);
  assert.doesNotThrow(() => checkIndexEntry(refreshed));
});

test("measureInference evaluates a small hand-labelled synthetic set", () => {
  const examples = [
    {
      entry: entry({
        id: "syn-call-1",
        description: "Check parse() calls.",
      }),
      tasks: [{ verb: "check", object: "parse() calls" }],
    },
    {
      entry: entry({
        id: "syn-call-2",
        description: "Compare parse() and format() calls (offline only).",
      }),
      tasks: [{ verb: "compare", object: "parse() and format() calls" }],
    },
    {
      entry: entry({
        id: "syn-call-3",
        description: "Audit obj.load() (for example, check init()).",
      }),
      tasks: [{ verb: "audit", object: "obj.load()" }],
    },
    {
      entry: entry({
        id: "syn-call-4",
        name: "check-parse",
        description: "Does not check parse().",
      }),
    },
    {
      entry: entry({
        id: "syn-call-5",
        description: "Check parse() (unclosed explanation.",
      }),
      tasks: [{ verb: "check", object: "parse()" }],
    },
  ];

  const metrics = measureInference(examples);
  assert.deepEqual(metrics.tasks, {
    correct: 3,
    wrong: 0,
    leftEmpty: 1,
    unlabelled: 1,
  });
});
